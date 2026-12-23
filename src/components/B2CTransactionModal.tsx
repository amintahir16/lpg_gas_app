'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { PlusIcon, CalculatorIcon, XMarkIcon, TrashIcon, CubeIcon, ArrowPathIcon, CreditCardIcon } from '@heroicons/react/24/outline';
import { useInventoryValidation } from '@/hooks/useInventoryValidation';
import { ProfessionalAccessorySelector, AccessoryItem } from '@/components/ui/ProfessionalAccessorySelector';
import { getCylinderWeight, getCapacityFromTypeString, getCylinderTypeDisplayName } from '@/lib/cylinder-utils';
import { buildCylinderVariantKey, parseCylinderVariantKey } from '@/lib/cylinder-variant-key';
import { computeB2cInventoryPlan } from '@/lib/b2c-cylinder-inventory';
import { CustomSelect } from '@/components/ui/select-custom';
import { todayLocalDate } from '@/lib/financial-period';
import { PAYMENT_METHOD_OPTIONS } from '@/lib/payment-methods';
import { usePaymentWallets } from '@/hooks/usePaymentWallets';

interface B2CTransactionModalProps {
    customerId: string;
    customerName: string;
    customer: any; // Using any for customer object flexibility as exact type might vary slightly
    onClose: () => void;
    onSuccess: () => void;
}

interface GasItem {
    cylinderType: string;
    cylinderVariantKey: string;
    quantity: number | '';
    pricePerItem: number | '';
    costPrice: number;
    forceRefillSwap?: boolean;
}

interface SecurityItem {
    cylinderType: string;
    cylinderVariantKey: string;
    quantity: number | '';
    pricePerItem: number | '';
    isReturn: boolean;
}

function b2cModalHoldingKey(h: { cylinderType: string; cylinderVariantKey?: string | null }) {
    if (h.cylinderVariantKey?.trim()) return h.cylinderVariantKey.trim();
    return buildCylinderVariantKey({
        cylinderType: h.cylinderType,
        typeName: null,
        capacity: getCapacityFromTypeString(h.cylinderType),
    });
}

export function B2CTransactionModal({ customerId, customerName, customer, onClose, onSuccess }: B2CTransactionModalProps) {
    const { options: paymentOptions } = usePaymentWallets();
    const [submitting, setSubmitting] = useState(false);
    const isSubmittingRef = useRef(false);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);

    // Form data
    const [date, setDate] = useState(todayLocalDate);
    const [time, setTime] = useState(new Date().toTimeString().slice(0, 5));
    const [deliveryCharges, setDeliveryCharges] = useState<number | ''>('');
    const [discountInput, setDiscountInput] = useState(0);
    const [deliveryCost, setDeliveryCost] = useState<number | ''>('');
    const [paymentMethod, setPaymentMethod] = useState('CASH');
    const [notes, setNotes] = useState('');

    // Transaction items
    const [gasItems, setGasItems] = useState<GasItem[]>([]);
    // Initialize with one empty security item instead of empty array
    const [securityItems, setSecurityItems] = useState<SecurityItem[]>([]);
    // Accessories transaction form data
    const [accessoryItems, setAccessoryItems] = useState<AccessoryItem[]>([]);

    // Pricing information
    const [pricingInfo, setPricingInfo] = useState<any>(null);

    // State for Collapsible Sections
    const [gasExpanded, setGasExpanded] = useState(false);
    const [securityExpanded, setSecurityExpanded] = useState(false);
    const [accessoriesExpanded, setAccessoriesExpanded] = useState(false);

    // Dynamic cylinder types from inventory
    const [inventoryCylinderTypes, setInventoryCylinderTypes] = useState<any[]>([]);

    // Inventory validation
    const { validateInventory, isFieldValid, hasAnyErrors, clearAllValidationErrors } = useInventoryValidation();

    // Security return validation state
    const [hasSecurityReturnErrors, setHasSecurityReturnErrors] = useState(false);
    const [firstInvalidSecurityIndex, setFirstInvalidSecurityIndex] = useState<number | null>(null);

    // Inventory validation state
    const [hasInventoryErrors, setHasInventoryErrors] = useState(false);
    const [firstInvalidInventoryItem, setFirstInvalidInventoryItem] = useState<{ category: string, index: number } | null>(null);

    // Accessory validation state
    const [hasAccessoryErrors, setHasAccessoryErrors] = useState(false);

    useEffect(() => {
        const initData = async () => {
            try {
                setLoading(true);
                await Promise.all([
                    fetchCalculatedPrices(),
                    fetchCylinderTypes()
                ]);
                // Initialize all sections with one empty item
                addGasItem();
                addSecurityItem();
                setAccessoryItems([{
                    id: `item-${Date.now()}`,
                    category: '',
                    itemType: '',
                    quantity: 0,
                    costPerPiece: 0,
                    pricePerItem: 0,
                    totalPrice: 0,
                    availableStock: 0,
                    isVaporizer: false,
                    usagePrice: 0,
                    sellingPrice: 0,
                    markup: 20
                }]);
            } catch (err) {
                console.error("Error initializing modal data", err);
            } finally {
                setLoading(false);
            }
        };
        if (customerId) {
            initData();
        }
    }, [customerId]);


    // Check for security return / deposit stock errors when securityItems or inventory change
    useEffect(() => {
        checkSecurityReturnErrors();
    }, [securityItems, customer?.cylinderHoldings, inventoryCylinderTypes]);

    // Handle inventory validation changes from ProfessionalAccessorySelector
    const handleInventoryValidationChange = (hasErrors: boolean, firstInvalidItem?: { category: string, index: number }) => {
        setHasInventoryErrors(hasErrors);
        setFirstInvalidInventoryItem(firstInvalidItem || null);
    };

    const fetchCylinderTypes = async () => {
        try {
            const response = await fetch('/api/inventory/cylinder-types');
            if (response.ok) {
                const data = await response.json();
                if (data.success && data.types) {
                    setInventoryCylinderTypes(data.types);
                }
            }
        } catch (error) {
            console.error('Error fetching cylinder types:', error);
        }
    };

    const fetchCalculatedPrices = async () => {
        try {
            const response = await fetch(`/api/pricing/calculate?customerId=${customerId}&customerType=B2C`);

            if (response.ok) {
                const pricingData = await response.json();
                setPricingInfo(pricingData);
                return;
            }

            const errorData = await response.json().catch(() => ({}));
            const message =
                errorData.message ||
                errorData.error ||
                'Failed to load cylinder prices. Check plant price and All Homes margin in Pricing.';
            setError(message);
            setPricingInfo(null);
        } catch (error) {
            console.error('Error fetching calculated prices:', error);
            setError('Failed to load cylinder prices. Please try again.');
            setPricingInfo(null);
        }
    };

    const addGasItem = () => {
        setGasItems([...gasItems, { cylinderType: '', cylinderVariantKey: '', quantity: '', pricePerItem: '', costPrice: 0, forceRefillSwap: false }]);
    };

    const removeGasItem = (index: number) => {
        setGasItems(gasItems.filter((_, i) => i !== index));
    };

    const updateGasItem = (index: number, field: keyof GasItem, value: any) => {
        if (error) setError(null); // Clear error when user makes changes
        const updated = [...gasItems];
        updated[index] = { ...updated[index], [field]: value };

        // Auto-apply calculated price when a variant row is selected
        if (field === 'cylinderVariantKey' && pricingInfo) {
            const inventoryType = inventoryCylinderTypes.find(t => t.variantKey === value);
            const cylinderType = inventoryType?.cylinderType ?? '';
            updated[index].cylinderType = cylinderType;
            updated[index].forceRefillSwap = false;
            let calculatedPrice = 0;
            const costBase118 =
                Number(pricingInfo?.costBasePrice?.price118kg ?? pricingInfo?.plantPrice?.price118kg) || 0;
            const costPerKg = costBase118 > 0 ? (costBase118 / 11.8) : 0;

            let cylinderWeightForCost =
                cylinderType ? getCylinderWeight(cylinderType) || 0 : 0;
            if (inventoryType) {
                cylinderWeightForCost = inventoryType.capacity;
            }

            if (pricingInfo.calculation && pricingInfo.calculation.endPricePerKg && cylinderWeightForCost > 0) {
                calculatedPrice = pricingInfo.calculation.endPricePerKg * cylinderWeightForCost;
            } else if (cylinderType) {
                switch (cylinderType) {
                    case 'DOMESTIC_11_8KG':
                        calculatedPrice = pricingInfo.finalPrices.domestic118kg;
                        break;
                    case 'STANDARD_15KG':
                        calculatedPrice = pricingInfo.finalPrices.standard15kg;
                        break;
                    case 'COMMERCIAL_45_4KG':
                        calculatedPrice = pricingInfo.finalPrices.commercial454kg;
                        break;
                    case 'CYLINDER_6KG':
                    case 'CYLINDER_30KG':
                        if (pricingInfo.finalPrices.standard15kg && cylinderWeightForCost > 0) {
                            calculatedPrice = (pricingInfo.finalPrices.standard15kg / 15.0) * cylinderWeightForCost;
                        }
                        break;
                }
            }

            if (calculatedPrice > 0) {
                updated[index].pricePerItem = Math.round(calculatedPrice);
            }

            if (costPerKg > 0 && cylinderWeightForCost > 0) {
                const autoCost = costPerKg * cylinderWeightForCost;
                updated[index].costPrice = Math.round(autoCost);
            } else {
                updated[index].costPrice = 0;
            }
        }

        setGasItems(updated);

        const runCylinderValidation = (rows: GasItem[]) => {
            const cylinders = rows
                .filter(item => item.cylinderType && Number(item.quantity) > 0)
                .map(item => ({
                    cylinderType: item.cylinderType,
                    cylinderVariantKey: item.cylinderVariantKey || undefined,
                    requested: Number(item.quantity)
                }));
            validateInventory(cylinders, []);
        };

        if (field === 'quantity') {
            runCylinderValidation(updated);
            setTimeout(() => runCylinderValidation(updated), 100);
        }
        if (field === 'cylinderVariantKey') {
            runCylinderValidation(updated);
        }
    };

    const applyCalculatedPrices = () => {
        if (!pricingInfo) return;

        const costBase118 =
            Number(pricingInfo?.costBasePrice?.price118kg ?? pricingInfo?.plantPrice?.price118kg) || 0;
        const costPerKg = costBase118 > 0 ? (costBase118 / 11.8) : 0;

        const updatedItems = gasItems.map(item => {
            let calculatedPrice = 0;
            const inventoryType = item.cylinderVariantKey
                ? inventoryCylinderTypes.find(t => t.variantKey === item.cylinderVariantKey)
                : inventoryCylinderTypes.find(t => t.cylinderType === item.cylinderType);
            let cylinderWeightForCost =
                item.cylinderType ? getCylinderWeight(item.cylinderType) || 0 : 0;
            if (inventoryType) {
                cylinderWeightForCost = inventoryType.capacity;
            }

            // Calculate price based on weight (Universal calculation)
            if (pricingInfo.calculation && pricingInfo.calculation.endPricePerKg && cylinderWeightForCost > 0) {
                calculatedPrice = pricingInfo.calculation.endPricePerKg * cylinderWeightForCost;
            } else {
                // Fallback
                switch (item.cylinderType) {
                    case 'DOMESTIC_11_8KG':
                        calculatedPrice = pricingInfo.finalPrices.domestic118kg;
                        break;
                    case 'STANDARD_15KG':
                        calculatedPrice = pricingInfo.finalPrices.standard15kg;
                        break;
                    case 'COMMERCIAL_45_4KG':
                        calculatedPrice = pricingInfo.finalPrices.commercial454kg;
                        break;
                    case 'CYLINDER_6KG':
                    case 'CYLINDER_30KG':
                        // For new types, calculate price based on weight ratio
                        // Fallback: use cost-based calculation if pricing not available
                        if (pricingInfo.finalPrices.standard15kg && cylinderWeightForCost > 0) {
                            calculatedPrice = (pricingInfo.finalPrices.standard15kg / 15.0) * cylinderWeightForCost;
                        }
                        break;
                }
            }

            return {
                ...item,
                pricePerItem: calculatedPrice > 0 ? Math.round(calculatedPrice) : item.pricePerItem,
                // Also apply Option 1 cost auto-calculation if possible
                costPrice: (costPerKg > 0 && cylinderWeightForCost > 0)
                    ? Math.round(costPerKg * cylinderWeightForCost)
                    : item.costPrice
            };
        });

        setGasItems(updatedItems);
    };

    const addSecurityItem = () => {
        setSecurityItems([...securityItems, { cylinderType: '', cylinderVariantKey: '', quantity: '', pricePerItem: '', isReturn: false }]);
    };

    const removeSecurityItem = (index: number) => {
        setSecurityItems(securityItems.filter((_, i) => i !== index));
    };

    interface ModalHoldingLike {
        id?: string;
        cylinderType: string;
        cylinderVariantKey?: string | null;
        issueDate: string | Date;
        quantity?: number | string;
        securityAmount?: number | string;
        isReturned?: boolean;
        initialGasPending?: number;
    }

    function compareHoldingsNewestFirst(a: ModalHoldingLike, b: ModalHoldingLike): number {
        const timeDiff = new Date(b.issueDate).getTime() - new Date(a.issueDate).getTime();
        if (timeDiff !== 0) return timeDiff;
        return String(b.id || '').localeCompare(String(a.id || ''));
    }

    // Get actual security amount from customer's holdings (variant-aligned, newest-first)
    const getActualSecurityAmount = (variantKey: string): number => {
        if (customer?.cylinderHoldings) {
            const activeHoldings = (customer.cylinderHoldings as ModalHoldingLike[])
                .filter((holding) => b2cModalHoldingKey(holding) === variantKey && !holding.isReturned)
                .sort(compareHoldingsNewestFirst);

            if (activeHoldings.length > 0) {
                return Number(activeHoldings[0].securityAmount);
            }
        }

        const inventoryType = inventoryCylinderTypes.find(t => t.variantKey === variantKey);
        if (inventoryType && inventoryType.securityPrice) {
            return inventoryType.securityPrice;
        }

        return 0;
    };

    const getHeldSecurityForReturn = (
        variantKey: string,
        qty: number
    ): { totalHeldAmount: number; matchedQty: number } => {
        if (!customer?.cylinderHoldings || qty <= 0) {
            return { totalHeldAmount: 0, matchedQty: 0 };
        }

        const sortedDesc = (customer.cylinderHoldings as ModalHoldingLike[])
            .filter((holding) => b2cModalHoldingKey(holding) === variantKey && !holding.isReturned)
            .sort(compareHoldingsNewestFirst);

        let remQty = qty;
        let totalHeldAmount = 0;
        let matchedQty = 0;

        for (const h of sortedDesc) {
            if (remQty <= 0) break;
            const take = Math.min(remQty, Number(h.quantity) || 0);
            if (take <= 0) continue;
            totalHeldAmount += Number(h.securityAmount || 0) * take;
            matchedQty += take;
            remQty -= take;
        }

        return { totalHeldAmount, matchedQty };
    };

    const stockByVariantKey = useMemo(() => {
        const list = inventoryCylinderTypes as Array<{ variantKey: string; fullCount?: number }>;
        return new Map<string, number>(
            list.map((t) => [t.variantKey, Math.max(0, Number(t.fullCount) || 0)])
        );
    }, [inventoryCylinderTypes]);

    const priorPendingByVariant = useMemo(() => {
        const map = new Map<string, number>();
        if (!customer?.cylinderHoldings) return map;
        for (const h of customer.cylinderHoldings as ModalHoldingLike[]) {
            if (h.isReturned) continue;
            const pending = Math.max(0, Math.floor(Number(h.initialGasPending) || 0));
            if (pending <= 0) continue;
            const vk = b2cModalHoldingKey(h);
            map.set(vk, (map.get(vk) ?? 0) + pending);
        }
        return map;
    }, [customer?.cylinderHoldings]);

    const depositQtyByVariant = useMemo(() => {
        const map = new Map<string, number>();
        for (const item of securityItems) {
            if (item.isReturn || !item.cylinderVariantKey) continue;
            const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
            if (qty <= 0) continue;
            map.set(item.cylinderVariantKey, (map.get(item.cylinderVariantKey) ?? 0) + qty);
        }
        return map;
    }, [securityItems]);

    const inventoryPlan = useMemo(
        () =>
            computeB2cInventoryPlan({
                gasItems: gasItems.map((g) => ({
                    cylinderType: g.cylinderType,
                    cylinderVariantKey: g.cylinderVariantKey,
                    quantity: Number(g.quantity) || 0,
                    forceRefillSwap: Boolean(g.forceRefillSwap),
                })),
                depositQtyByVariant,
                priorPendingByVariant,
            }),
        [gasItems, depositQtyByVariant, priorPendingByVariant],
    );

    const getRemainingDepositStockForRow = (
        items: SecurityItem[],
        rowIndex: number,
        variantKey: string
    ): number => {
        if (!variantKey) return 0;
        const totalStock = stockByVariantKey.get(variantKey) ?? 0;
        const usedByOthers = items.reduce((sum, other, i) => {
            if (i === rowIndex || other.isReturn || other.cylinderVariantKey !== variantKey) {
                return sum;
            }
            return sum + Math.max(0, Number(other.quantity) || 0);
        }, 0);
        return Math.max(0, totalStock - usedByOthers);
    };

    const getAvailableHoldings = (variantKey: string): number => {
        if (!customer?.cylinderHoldings) return 0;

        return customer.cylinderHoldings
            .filter((holding: any) => b2cModalHoldingKey(holding) === variantKey && !holding.isReturned)
            .reduce((sum: number, holding: any) => sum + holding.quantity, 0);
    };

    const formatVariantLabel = (variantKey: string): string => {
        const inv = inventoryCylinderTypes.find(t => t.variantKey === variantKey);
        if (inv?.label) return inv.label;
        const parsed = parseCylinderVariantKey(variantKey);
        if (parsed?.normalizedTypeNameLower && parsed.normalizedTypeNameLower !== 'null') {
            const tn = parsed.normalizedTypeNameLower.replace(/\b\w/g, (c) => c.toUpperCase());
            const cap = parsed.capacity ?? getCapacityFromTypeString(parsed.cylinderType);
            return `${tn} (${cap}kg)`;
        }
        if (parsed?.cylinderType) {
            const cap = parsed.capacity ?? getCapacityFromTypeString(parsed.cylinderType);
            return `${getCylinderTypeDisplayName(parsed.cylinderType)} (${cap}kg)`;
        }
        return variantKey;
    };

    const getReturnableHoldingOptions = (): { value: string; label: string }[] => {
        if (!customer?.cylinderHoldings) return [];
        const map = new Map<string, number>();
        for (const h of customer.cylinderHoldings) {
            if (h?.isReturned) continue;
            const k = b2cModalHoldingKey(h);
            map.set(k, (map.get(k) || 0) + (Number(h?.quantity) || 0));
        }
        return Array.from(map.entries())
            .filter(([, qty]) => qty > 0)
            .map(([vk, qty]) => ({
                value: vk,
                label: `${formatVariantLabel(vk)}`,
            }))
            .sort((a, b) => a.label.localeCompare(b.label));
    };

    // Check if security return or deposit quantities exceed available holdings / stock
    const checkSecurityReturnErrors = () => {
        let firstInvalidIndex: number | null = null;
        const cumulativeDepositByVariant = new Map<string, number>();

        const hasErrors = securityItems.some((item, index) => {
            if (!item.cylinderVariantKey) return false;
            const qty = Number(item.quantity) || 0;

            if (item.isReturn) {
                if (!customer?.cylinderHoldings) return false;
                const available = getAvailableHoldings(item.cylinderVariantKey);
                if (qty > available) {
                    if (firstInvalidIndex === null) {
                        firstInvalidIndex = index;
                    }
                    return true;
                }
                return false;
            }

            const totalStock = stockByVariantKey.get(item.cylinderVariantKey) ?? 0;
            const nextCumulative = (cumulativeDepositByVariant.get(item.cylinderVariantKey) ?? 0) + qty;
            cumulativeDepositByVariant.set(item.cylinderVariantKey, nextCumulative);
            if (qty > 0 && nextCumulative > totalStock) {
                if (firstInvalidIndex === null) {
                    firstInvalidIndex = index;
                }
                return true;
            }
            return false;
        });

        setHasSecurityReturnErrors(hasErrors);
        setFirstInvalidSecurityIndex(firstInvalidIndex);
    };

    const updateSecurityItem = (index: number, field: keyof SecurityItem, value: any) => {
        if (error) setError(null); // Clear error when user makes changes
        const updated = [...securityItems];
        updated[index] = { ...updated[index], [field]: value };

        if (field === 'cylinderVariantKey') {
            const inv = inventoryCylinderTypes.find(t => t.variantKey === value);
            updated[index].cylinderType = inv?.cylinderType ?? '';
            updated[index].pricePerItem = updated[index].isReturn
                ? getActualSecurityAmount(value) * 0.75
                : '';
        }

        if (field === 'isReturn') {
            const vk = updated[index].cylinderVariantKey;
            if (value === true) {
                const stillHeld = vk ? getAvailableHoldings(vk) > 0 : false;
                if (!stillHeld) {
                    updated[index].cylinderVariantKey = '';
                    updated[index].cylinderType = '';
                    updated[index].quantity = '';
                    updated[index].pricePerItem = '';
                } else {
                    updated[index].pricePerItem = getActualSecurityAmount(vk) * 0.75;
                }
            } else {
                updated[index].pricePerItem = '';
            }
        }

        const activeRow = updated[index];
        if (activeRow.cylinderVariantKey && activeRow.quantity !== '') {
            const currentQty = Number(activeRow.quantity) || 0;
            if (!activeRow.isReturn) {
                const maxStock = getRemainingDepositStockForRow(updated, index, activeRow.cylinderVariantKey);
                if (currentQty > maxStock) {
                    updated[index].quantity = maxStock > 0 ? maxStock : '';
                }
            } else if (field === 'cylinderVariantKey' || field === 'isReturn') {
                const maxHoldings = getAvailableHoldings(activeRow.cylinderVariantKey);
                if (currentQty > maxHoldings) {
                    updated[index].quantity = maxHoldings > 0 ? maxHoldings : '';
                }
            }
        }

        setSecurityItems(updated);

        // Check for security return validation errors after update
        setTimeout(() => {
            checkSecurityReturnErrors();
        }, 0);
    };

    const calculateTotal = (items: any[], priceField: string, quantityField: string) => {
        return items.reduce((sum, item) => {
            return sum + (Number(item[priceField]) * Number(item[quantityField]));
        }, 0);
    };

    // Calculate revenue totals
    const gasTotal = calculateTotal(gasItems, 'pricePerItem', 'quantity');
    const securityTotal = calculateTotal(securityItems, 'pricePerItem', 'quantity');
    // Accessories: use totalPrice which is already calculated (includes vaporizer logic)
    const accessoryTotal = accessoryItems.reduce((sum, item) => sum + (item.totalPrice || 0), 0);
    const subtotal = gasTotal + securityTotal + accessoryTotal;
    const saleGross = gasTotal + accessoryTotal + Number(deliveryCharges || 0);
    const discountAmount = saleGross > 0
        ? Math.min(Math.max(0, Math.round(Number(discountInput) || 0)), Math.round(saleGross))
        : 0;
    const finalTotal = subtotal + Number(deliveryCharges || 0) - discountAmount;

    // Validate security returns against customer holdings and deposits against full stock
    const validateSecurityReturns = () => {
        const depositByVariant = new Map<string, number>();

        for (const securityItem of securityItems) {
            if (!securityItem.isReturn && securityItem.cylinderVariantKey && Number(securityItem.quantity) > 0) {
                const vk = securityItem.cylinderVariantKey;
                depositByVariant.set(vk, (depositByVariant.get(vk) ?? 0) + (Number(securityItem.quantity) || 0));
                continue;
            }

            if (securityItem.isReturn && securityItem.cylinderVariantKey) {
                if (!customer?.cylinderHoldings) continue;
                const activeHoldings = customer.cylinderHoldings.filter(
                    (holding: any) => b2cModalHoldingKey(holding) === securityItem.cylinderVariantKey && !holding.isReturned
                );

                if (activeHoldings.length === 0) {
                    setError(`Cannot return — customer has no active security holdings for this cylinder`);
                    return false;
                }

                const totalAvailable = activeHoldings.reduce((sum: number, holding: any) => sum + holding.quantity, 0);
                if (securityItem.quantity > totalAvailable) {
                    setError(`Cannot return ${securityItem.quantity} — customer only has ${totalAvailable} active holdings for this cylinder`);
                    return false;
                }

                // Validate total entered return amount does not exceed total held deposit (newest-first, matching backend)
                const returnQty = Number(securityItem.quantity) || 0;
                const { totalHeldAmount } = getHeldSecurityForReturn(securityItem.cylinderVariantKey, returnQty);
                const totalReturnAmount = (Number(securityItem.pricePerItem) || 0) * returnQty;
                if (totalHeldAmount > 0 && totalReturnAmount > totalHeldAmount) {
                    setError(`Return amount (Rs ${totalReturnAmount.toLocaleString()}) cannot exceed held security deposit (Rs ${totalHeldAmount.toLocaleString()})`);
                    return false;
                }
            }
        }

        for (const [vk, requiredFull] of inventoryPlan.requiredFullByVariant.entries()) {
            const availableStock = stockByVariantKey.get(vk) ?? 0;
            if (requiredFull > availableStock) {
                setError(`Insufficient stock for ${formatVariantLabel(vk)} — need ${requiredFull} full cylinder(s), only ${availableStock} in stock`);
                return false;
            }
        }

        return true;
    };

    // Scroll to and focus on the first invalid security item
    const scrollToInvalidSecurityItem = () => {
        if (firstInvalidSecurityIndex !== null) {
            const elementId = `security-item-${firstInvalidSecurityIndex}`;
            const element = document.getElementById(elementId);

            if (element) {
                // Smooth scroll to the element
                element.scrollIntoView({
                    behavior: 'smooth',
                    block: 'center'
                });

                // Add a temporary highlight effect
                element.classList.add('ring-2', 'ring-red-500', 'ring-opacity-75');

                // Focus on the quantity input within that security item
                const quantityInput = element.querySelector('input[type="number"]') as HTMLInputElement;
                if (quantityInput) {
                    setTimeout(() => {
                        quantityInput.focus();
                        quantityInput.select(); // Select the text for easy editing
                    }, 500); // Wait for scroll to complete
                }

                // Remove highlight after 3 seconds
                setTimeout(() => {
                    element.classList.remove('ring-2', 'ring-red-500', 'ring-opacity-75');
                }, 3000);
            }
        }
    };

    // Scroll to and focus on the first invalid inventory item
    const scrollToInvalidInventoryItem = () => {
        if (firstInvalidInventoryItem) {
            const { category, index } = firstInvalidInventoryItem;
            const elementId = `inventory-item-${category}-${index}`;
            const element = document.getElementById(elementId);

            if (element) {
                // Smooth scroll to the element
                element.scrollIntoView({
                    behavior: 'smooth',
                    block: 'center'
                });

                // Add a temporary highlight effect
                element.classList.add('ring-2', 'ring-red-500', 'ring-opacity-75');

                // Focus on the quantity input within that inventory item
                const quantityInput = element.querySelector('input[type="number"]') as HTMLInputElement;
                if (quantityInput) {
                    setTimeout(() => {
                        quantityInput.focus();
                        quantityInput.select(); // Select the text for easy editing
                    }, 500); // Wait for scroll to complete
                }

                // Remove highlight after 3 seconds
                setTimeout(() => {
                    element.classList.remove('ring-2', 'ring-red-500', 'ring-opacity-75');
                }, 3000);
            }
        }
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (isSubmittingRef.current || submitting) {
            return;
        }
        isSubmittingRef.current = true;
        setSubmitting(true);

        try {
            const validGasItems = gasItems.filter(item => item.cylinderType && item.cylinderVariantKey && Number(item.quantity) > 0);
            const validSecurityItems = securityItems.filter(item => item.cylinderType && item.cylinderVariantKey && Number(item.quantity) > 0);
            const validAccessoryItems = accessoryItems.filter(item => item.quantity > 0);

            if (validGasItems.length === 0 && validSecurityItems.length === 0 && validAccessoryItems.length === 0) {
                setError('Please add at least one item before creating a transaction');
                return;
            }

            // Check for security return errors and scroll to first invalid item
            if (hasSecurityReturnErrors) {
                scrollToInvalidSecurityItem();
                return;
            }

            // Check for inventory errors and scroll to first invalid item
            if (hasInventoryErrors) {
                scrollToInvalidInventoryItem();
                return;
            }

            // Check for accessory errors
            if (hasAccessoryErrors) {
                // Error is already displayed by the component
                return;
            }

            // Validate security returns (additional backend validation)
            if (!validateSecurityReturns()) {
                return;
            }

            setError(null);

            const transactionData = {
                customerId,
                date: new Date(date),
                time: time ? new Date(`${date}T${time}`) : new Date(date),
                deliveryCharges: Number(deliveryCharges),
                deliveryCost: Number(deliveryCost),
                discountAmount,
                paymentMethod,
                notes: notes || null,
                gasItems: gasItems.filter(item => item.cylinderType && item.cylinderVariantKey && Number(item.quantity) > 0).map(({ cylinderType, cylinderVariantKey, quantity, pricePerItem, costPrice, forceRefillSwap }) => ({
                    cylinderType,
                    cylinderVariantKey,
                    quantity: Number(quantity),
                    pricePerItem: Number(pricePerItem),
                    costPrice,
                    forceRefillSwap: Boolean(forceRefillSwap),
                })),
                securityItems: securityItems.filter(item => item.cylinderType && item.cylinderVariantKey && Number(item.quantity) > 0).map(({ cylinderType, cylinderVariantKey, quantity, pricePerItem, isReturn }) => ({
                    cylinderType,
                    cylinderVariantKey,
                    quantity: Number(quantity),
                    pricePerItem: Number(pricePerItem),
                    isReturn,
                })),
                accessoryItems: accessoryItems.filter(item => item.quantity > 0).map(item => ({
                    itemName: `${item.category} - ${item.itemType}`,
                    itemType: item.itemType,
                    quality: '', // Not used in new structure but kept for compatibility
                    quantity: item.quantity,
                    pricePerItem: item.pricePerItem,
                    totalPrice: item.totalPrice,
                    costPrice: item.costPerPiece,
                    // Vaporizer-specific fields
                    isVaporizer: item.isVaporizer,
                    usagePrice: item.usagePrice,
                    sellingPrice: item.sellingPrice
                }))
            };

            const response = await fetch('/api/customers/b2c/transactions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(transactionData),
            });

            if (!response.ok) {
                const errorData = await response.json();
                throw new Error(errorData.error || 'Failed to create transaction');
            }

            // Success
            onSuccess();
            onClose();

        } catch (err) {
            setError(err instanceof Error ? err.message : 'An error occurred');
        } finally {
            isSubmittingRef.current = false;
            setSubmitting(false);
        }
    };

    return (
        <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-50">
            <div className="relative top-6 mx-auto p-0 border-0 w-11/12 max-w-3xl shadow-2xl rounded-xl bg-white mb-10 overflow-hidden">
                {/* Header */}
                <div className="bg-white px-6 py-4 border-b flex items-center justify-between">
                    <div>
                        <h3 className="text-xl font-bold text-gray-900">New Transaction</h3>
                        <p className="text-sm text-gray-500">Customer: <span className="font-semibold text-gray-700">{customerName}</span></p>
                    </div>
                    <button
                        type="button"
                        disabled={submitting}
                        onClick={onClose}
                        className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        <XMarkIcon className="w-6 h-6" />
                    </button>
                </div>

                {/* Error Display */}
                {error && (
                    <div className="mx-6 mt-4 p-3 bg-red-50 border-l-4 border-red-500 rounded-sm flex justify-between items-center">
                        <div className="flex items-center">
                            <XMarkIcon className="h-5 w-5 text-red-500 mr-2" />
                            <p className="text-sm font-medium text-red-800">{error}</p>
                        </div>
                        <button onClick={() => setError(null)} className="text-red-400 hover:text-red-500">
                            <XMarkIcon className="h-5 w-5" />
                        </button>
                    </div>
                )}

                <div className="p-6 max-h-[80vh] overflow-y-auto">
                    <form onSubmit={handleSubmit} className="space-y-6">
                        {/* Top Controls: Date, Time, Payment, Delivery */}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-semibold text-gray-600 mb-1">Date</label>
                                <Input
                                    type="date"
                                    value={date}
                                    onChange={(e) => setDate(e.target.value)}
                                    required
                                    className="h-9 text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-gray-600 mb-1">Time</label>
                                <Input
                                    type="time"
                                    value={time}
                                    onChange={(e) => setTime(e.target.value)}
                                    required
                                    className="h-9 text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-gray-600 mb-1">Payment Method</label>
                                <CustomSelect
                                    value={paymentMethod}
                                    onChange={(val) => setPaymentMethod(val)}
                                    options={paymentOptions}
                                    className="h-9 text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-semibold text-gray-600 mb-1">Delivery Charges</label>
                                <div className="flex gap-2">
                                    <Input
                                        type="number"
                                        min="0"
                                        value={deliveryCharges}
                                        onChange={(e) => setDeliveryCharges(e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="h-9 text-sm"
                                        placeholder="Charge"
                                    />
                                    <Input
                                        type="number"
                                        min="0"
                                        value={deliveryCost}
                                        onChange={(e) => setDeliveryCost(e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="h-9 text-sm bg-gray-50"
                                        placeholder="Cost"
                                        title="Actual Delivery Cost (Internal)"
                                    />
                                </div>
                            </div>
                        </div>

                        {/* Gas Items Accordion */}
                        <div className={`border rounded-xl overflow-hidden transition-all ${gasExpanded ? 'border-green-200 bg-green-50/30' : 'border-gray-200'}`}>
                            <button
                                type="button"
                                onClick={() => setGasExpanded(!gasExpanded)}
                                className={`w-full flex items-center justify-between px-3 py-2 text-left transition-colors ${gasExpanded ? 'bg-green-100/50' : 'hover:bg-gray-50'}`}
                            >
                                <div className="flex items-center gap-3">
                                    <div className={`w-6 h-6 rounded flex items-center justify-center ${gasExpanded ? 'bg-green-600' : 'bg-gray-300'}`}>
                                        <CubeIcon className="w-3.5 h-3.5 text-white" />
                                    </div>
                                    <div className="flex items-center">
                                        <span className="font-medium text-sm text-gray-900">Gas Cylinders</span>
                                        {gasItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0) > 0 && (
                                            <Badge className="ml-2 bg-green-50 text-green-700 border-green-200 text-[10px] px-2 py-0.5 font-normal rounded-full hover:bg-green-100">
                                                {gasItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)} cylinders
                                            </Badge>
                                        )}
                                    </div>
                                </div>
                                <svg className={`w-4 h-4 text-gray-500 transition-transform ${gasExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                </svg>
                            </button>

                            {gasExpanded && (
                                <div className="p-4 border-t border-green-200">

                                    <Table className="min-w-[600px]">
                                        <TableHeader>
                                            <TableRow className="bg-gray-50/50 hover:bg-gray-50/50">
                                                <TableHead className="py-2 h-8 w-[40%]">Type</TableHead>
                                                <TableHead className="py-2 h-8 w-[15%]">Quantity</TableHead>
                                                <TableHead className="py-2 h-8 w-[20%]">Price</TableHead>
                                                <TableHead className="py-2 h-8 w-[20%]">Total</TableHead>
                                                <TableHead className="py-2 h-8 w-[5%]"></TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {gasItems.map((item, index) => {
                                                return (
                                                    <TableRow key={index} className="hover:bg-transparent">
                                                        <TableCell className="py-2 align-top">
                                                            <div className="relative">
                                                                <CustomSelect
                                                                    value={item.cylinderVariantKey}
                                                                    onChange={(val) => updateGasItem(index, 'cylinderVariantKey', val)}
                                                                    placeholder="Select Type"
                                                                    options={inventoryCylinderTypes.map((type) => {
                                                                        const label = type.label;
                                                                        const displayLabel = label.includes(type.capacity.toString()) || label.includes('kg')
                                                                            ? label
                                                                            : `${label} (${type.capacity}kg)`;

                                                                        return {
                                                                            value: type.variantKey,
                                                                            label: displayLabel
                                                                        };
                                                                    })}
                                                                    className="h-9 text-sm"
                                                                />
                                                            </div>
                                                            {item.cylinderVariantKey && (() => {
                                                                const rowPlan = inventoryPlan.rows[index];
                                                                const qty = Number(item.quantity) || 0;
                                                                const availableFull = stockByVariantKey.get(item.cylinderVariantKey) ?? 0;
                                                                const requiredFull = inventoryPlan.requiredFullByVariant.get(item.cylinderVariantKey) ?? 0;
                                                                const stockShort = availableFull === 0 || (qty > 0 && requiredFull > availableFull);
                                                                const initialCount = (rowPlan?.coveredBySameBillDeposit ?? 0) + (rowPlan?.coveredByPriorDeposit ?? 0);
                                                                const swapCount = rowPlan?.refillSwapQuantity ?? 0;
                                                                const holdingsCount = getAvailableHoldings(item.cylinderVariantKey);
                                                                const hasSameBillDeposit = (depositQtyByVariant.get(item.cylinderVariantKey) ?? 0) > 0;

                                                                return (
                                                                    <div className="mt-1 space-y-0.5">
                                                                        <div className={`text-[10px] ${stockShort ? 'text-red-500 font-semibold' : 'text-gray-400'}`}>
                                                                            Stock: {availableFull}
                                                                            {qty > 0 && requiredFull > availableFull && ` (need ${requiredFull})`}
                                                                        </div>
                                                                        {qty > 0 && rowPlan && (
                                                                            <>
                                                                                {swapCount === 0 && rowPlan.coveredByPriorDeposit === 0 && (
                                                                                    <div className="text-[10px] text-blue-600">
                                                                                        Issued with security deposit (Full → Customer)
                                                                                    </div>
                                                                                )}
                                                                                {swapCount === 0 && rowPlan.coveredBySameBillDeposit === 0 && rowPlan.coveredByPriorDeposit > 0 && (
                                                                                    <div className="text-[10px] text-blue-600">
                                                                                        Initial fill for prior security deposit (no empty swap)
                                                                                    </div>
                                                                                )}
                                                                                {swapCount === 0 && rowPlan.coveredBySameBillDeposit > 0 && rowPlan.coveredByPriorDeposit > 0 && (
                                                                                    <div className="text-[10px] text-blue-600">
                                                                                        {rowPlan.coveredBySameBillDeposit} same-bill deposit · {rowPlan.coveredByPriorDeposit} prior deposit (no empty swap)
                                                                                    </div>
                                                                                )}
                                                                                {initialCount === 0 && swapCount > 0 && (
                                                                                    <div className="text-[10px] text-gray-500">
                                                                                        Refill swap ({swapCount} Full → Empty)
                                                                                    </div>
                                                                                )}
                                                                                {initialCount > 0 && swapCount > 0 && (
                                                                                    <div className="text-[10px] text-gray-600">
                                                                                        {initialCount} initial fill · {swapCount} refill swap (Full → Empty)
                                                                                    </div>
                                                                                )}
                                                                                {initialCount === 0 && swapCount > 0 && holdingsCount === 0 && !hasSameBillDeposit && (
                                                                                    <div className="text-[10px] text-amber-700">
                                                                                        No holding yet — add Security Deposit below if first-time customer
                                                                                    </div>
                                                                                )}
                                                                            </>
                                                                        )}
                                                                        {rowPlan?.hasPriorPendingAvailable && (
                                                                            <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-amber-800 cursor-pointer select-none">
                                                                                <input
                                                                                    type="checkbox"
                                                                                    checked={Boolean(item.forceRefillSwap)}
                                                                                    onChange={(e) => updateGasItem(index, 'forceRefillSwap', e.target.checked)}
                                                                                    className="h-3.5 w-3.5 rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                                                                                />
                                                                                <span>Customer returned empty (Refill swap)</span>
                                                                            </label>
                                                                        )}
                                                                    </div>
                                                                );
                                                            })()}
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top">
                                                            <Input
                                                                type="number"
                                                                min="0"
                                                                value={item.quantity || ''}
                                                                onChange={(e) => updateGasItem(index, 'quantity', e.target.value === '' ? '' : Math.max(0, parseInt(e.target.value)))}
                                                                className="h-9 text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500"
                                                                placeholder="0"
                                                            />
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top">
                                                            <Input
                                                                type="number"
                                                                min="0"
                                                                step="1"
                                                                inputMode="numeric"
                                                                value={item.pricePerItem}
                                                                onChange={(e) =>
                                                                    updateGasItem(
                                                                        index,
                                                                        'pricePerItem',
                                                                        e.target.value === ''
                                                                            ? ''
                                                                            : Math.max(0, Math.round(Number(e.target.value)) || 0)
                                                                    )
                                                                }
                                                                onWheel={(e) => (e.target as HTMLInputElement).blur()}
                                                                className="h-9 text-sm focus:outline-none focus:ring-2 focus:ring-green-500 focus:border-green-500 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none [-moz-appearance:textfield]"
                                                                placeholder="0"
                                                                title="Defaults from margin pricing; you can adjust the unit price"
                                                            />
                                                            {item.costPrice > 0 && (
                                                                <div className="text-[10px] text-gray-400 mt-0.5">Cost: {item.costPrice}</div>
                                                            )}
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top font-medium text-gray-700">
                                                            Rs {(Number(item.quantity) * Number(item.pricePerItem)) || 0}
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top text-right">
                                                            <button
                                                                type="button"
                                                                onClick={() => removeGasItem(index)}
                                                                className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded"
                                                            >
                                                                <XMarkIcon className="w-4 h-4" />
                                                            </button>
                                                        </TableCell>
                                                    </TableRow>
                                                );
                                            })}
                                            {gasItems.length === 0 && (
                                                <TableRow>
                                                    <TableCell colSpan={5} className="text-center py-4 text-gray-400 text-sm">
                                                        No gas items added
                                                    </TableCell>
                                                </TableRow>
                                            )}
                                        </TableBody>
                                    </Table>
                                    <div className="mt-3">
                                        <Button
                                            type="button"
                                            onClick={addGasItem}
                                            variant="outline"
                                            size="sm"
                                            className="h-7 text-xs text-green-700 border-green-300 hover:bg-green-50"
                                        >
                                            <PlusIcon className="w-3 h-3 mr-1" />
                                            Add Gas
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Security Accordion */}
                        <div className={`border rounded-xl overflow-hidden transition-all ${securityExpanded ? 'border-orange-200 bg-orange-50/30' : 'border-gray-200'}`}>
                            <button
                                type="button"
                                onClick={() => setSecurityExpanded(!securityExpanded)}
                                className={`w-full flex items-center justify-between px-3 py-2 text-left transition-colors ${securityExpanded ? 'bg-orange-100/50' : 'hover:bg-gray-50'}`}
                            >
                                <div className="flex items-center gap-3">
                                    <div className={`w-6 h-6 rounded flex items-center justify-center ${securityExpanded ? 'bg-orange-500' : 'bg-gray-300'}`}>
                                        <ArrowPathIcon className="w-3.5 h-3.5 text-white" />
                                    </div>
                                    <div className="flex items-center">
                                        <span className="font-medium text-sm text-gray-900">Security Deposits / Returns</span>
                                        {securityItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0) > 0 && (
                                            <Badge className="ml-2 bg-orange-50 text-orange-700 border-orange-200 text-[10px] px-2 py-0.5 font-normal rounded-full hover:bg-orange-100">
                                                {securityItems.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)} cylinders
                                            </Badge>
                                        )}
                                    </div>
                                </div>
                                <svg className={`w-4 h-4 text-gray-500 transition-transform ${securityExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                </svg>
                            </button>

                            {securityExpanded && (
                                <div className="p-4 border-t border-orange-200">
                                    <Table className="min-w-[650px]">
                                        <TableHeader>
                                            <TableRow className="bg-gray-50/50 hover:bg-gray-50/50">
                                                <TableHead className="py-2 h-8 w-[20%]">Action</TableHead>
                                                <TableHead className="py-2 h-8 w-[30%]">Type</TableHead>
                                                <TableHead className="py-2 h-8 w-[15%]">Quantity</TableHead>
                                                <TableHead className="py-2 h-8 w-[20%]">
                                                    {securityItems.some((item) => item.isReturn) ? 'Return Amount' : 'Amount (ea)'}
                                                </TableHead>
                                                <TableHead className="py-2 h-8 w-[10%]">Total</TableHead>
                                                <TableHead className="py-2 h-8 w-[5%]"></TableHead>
                                            </TableRow>
                                        </TableHeader>
                                        <TableBody>
                                            {securityItems.map((item, index) => {
                                                const availableHoldings = item.isReturn && item.cylinderVariantKey ? getAvailableHoldings(item.cylinderVariantKey) : 0;
                                                const availableStock = !item.isReturn && item.cylinderVariantKey ? (stockByVariantKey.get(item.cylinderVariantKey) ?? 0) : 0;
                                                const maxDepositForRow = !item.isReturn && item.cylinderVariantKey ? getRemainingDepositStockForRow(securityItems, index, item.cylinderVariantKey) : 0;
                                                const isReturnInvalid = item.isReturn && item.cylinderVariantKey && Number(item.quantity) > availableHoldings;
                                                const isDepositInvalid = !item.isReturn && Boolean(item.cylinderVariantKey) && Number(item.quantity) > maxDepositForRow;
                                                const isQtyInvalid = Boolean(isReturnInvalid || isDepositInvalid);
                                                return (
                                                    <TableRow key={index} id={`security-item-${index}`} className="hover:bg-transparent">
                                                        <TableCell className="py-2 align-top">
                                                            <CustomSelect
                                                                value={item.isReturn ? 'return' : 'deposit'}
                                                                onChange={(val) => updateSecurityItem(index, 'isReturn', val === 'return')}
                                                                options={[
                                                                    { value: 'deposit', label: 'Deposit' },
                                                                    { value: 'return', label: 'Return' }
                                                                ]}
                                                                className="h-9 text-sm"
                                                            />
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top">
                                                            <CustomSelect
                                                                value={item.cylinderVariantKey}
                                                                onChange={(val) => updateSecurityItem(index, 'cylinderVariantKey', val)}
                                                                placeholder="Select Type"
                                                                options={(item.isReturn ? getReturnableHoldingOptions() : inventoryCylinderTypes.map((type) => ({
                                                                    value: type.variantKey,
                                                                    label: type.label
                                                                })))}
                                                                className="h-9 text-sm"
                                                            />
                                                            {item.isReturn && item.cylinderVariantKey && (
                                                                <div className={`text-[10px] mt-0.5 ${availableHoldings === 0 ? "text-red-500 font-bold" : "text-gray-400"}`}>
                                                                    Holdings: {availableHoldings}
                                                                </div>
                                                            )}
                                                            {!item.isReturn && item.cylinderVariantKey && (
                                                                <div className="text-[10px] mt-0.5 text-gray-400">
                                                                    <span className={availableStock === 0 || availableStock <= 10 ? "text-red-500 font-bold" : ""}>
                                                                        Stock: {availableStock}
                                                                    </span>
                                                                </div>
                                                            )}
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top">
                                                            <Input
                                                                type="number"
                                                                min="0"
                                                                max={item.cylinderVariantKey ? (item.isReturn ? availableHoldings : maxDepositForRow) : undefined}
                                                                value={item.quantity || ''}
                                                                onChange={(e) => {
                                                                    const raw = e.target.value;
                                                                    if (raw === '') {
                                                                        updateSecurityItem(index, 'quantity', '');
                                                                        return;
                                                                    }
                                                                    const n = Math.max(0, parseInt(raw, 10) || 0);
                                                                    const maxAllowed = item.isReturn ? availableHoldings : maxDepositForRow;
                                                                    const clamped = item.cylinderVariantKey
                                                                        ? Math.min(n, maxAllowed)
                                                                        : n;
                                                                    updateSecurityItem(
                                                                        index,
                                                                        'quantity',
                                                                        clamped === 0 && item.cylinderVariantKey && maxAllowed === 0 ? '' : clamped
                                                                    );
                                                                }}
                                                                className={`h-9 text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 ${isQtyInvalid ? 'border-red-500' : ''}`}
                                                                placeholder="0"
                                                            />
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top">
                                                            <Input
                                                                type="number"
                                                                min="0"
                                                                aria-label={item.isReturn ? 'Return Amount' : 'Amount'}
                                                                value={item.pricePerItem}
                                                                onChange={(e) => {
                                                                    const raw = e.target.value;
                                                                    if (raw === '') {
                                                                        updateSecurityItem(index, 'pricePerItem', '');
                                                                        return;
                                                                    }
                                                                    const parsed = parseFloat(raw);
                                                                    updateSecurityItem(index, 'pricePerItem', Number.isFinite(parsed) ? Math.max(0, parsed) : '');
                                                                }}
                                                                className="h-9 text-sm"
                                                                placeholder="0"
                                                            />
                                                            {item.isReturn && item.cylinderVariantKey && (() => {
                                                                const qty = Number(item.quantity) || 0;
                                                                const enteredReturn = Number(item.pricePerItem) || 0;
                                                                const { totalHeldAmount } = getHeldSecurityForReturn(
                                                                    item.cylinderVariantKey,
                                                                    qty > 0 ? qty : 1
                                                                );
                                                                if (qty <= 1) {
                                                                    const heldPerUnit = totalHeldAmount || getActualSecurityAmount(item.cylinderVariantKey);
                                                                    const retainedPerUnit = Math.max(0, heldPerUnit - enteredReturn);
                                                                    const exceedsHeld = heldPerUnit > 0 && enteredReturn > heldPerUnit;
                                                                    return (
                                                                        <div className={`text-[10px] mt-0.5 ${exceedsHeld ? 'text-red-500 font-semibold' : 'text-gray-500'}`}>
                                                                            {exceedsHeld
                                                                                ? `Max return: Rs ${heldPerUnit.toLocaleString()}`
                                                                                : `Deposit: Rs ${heldPerUnit.toLocaleString()} · Retained: Rs ${retainedPerUnit.toLocaleString()}`}
                                                                        </div>
                                                                    );
                                                                }
                                                                const totalReturn = enteredReturn * qty;
                                                                const retainedTotal = Math.max(0, totalHeldAmount - totalReturn);
                                                                const exceedsHeld = totalHeldAmount > 0 && totalReturn > totalHeldAmount;
                                                                return (
                                                                    <div className={`text-[10px] mt-0.5 ${exceedsHeld ? 'text-red-500 font-semibold' : 'text-gray-500'}`}>
                                                                        {exceedsHeld
                                                                            ? `Max return: Rs ${totalHeldAmount.toLocaleString()} total`
                                                                            : `Deposit: Rs ${totalHeldAmount.toLocaleString()} · Retained: Rs ${retainedTotal.toLocaleString()}`}
                                                                    </div>
                                                                );
                                                            })()}
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top font-medium">
                                                            Rs {(Number(item.pricePerItem) * Number(item.quantity)) || 0}
                                                        </TableCell>
                                                        <TableCell className="py-2 align-top text-right">
                                                            <button
                                                                type="button"
                                                                onClick={() => removeSecurityItem(index)}
                                                                className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded"
                                                            >
                                                                <XMarkIcon className="w-4 h-4" />
                                                            </button>
                                                        </TableCell>
                                                    </TableRow>
                                                );
                                            })}
                                            {securityItems.length === 0 && (
                                                <TableRow>
                                                    <TableCell colSpan={6} className="text-center py-4 text-gray-400 text-sm">
                                                        No security items added
                                                    </TableCell>
                                                </TableRow>
                                            )}
                                        </TableBody>
                                    </Table>
                                    <div className="mt-3">
                                        <Button
                                            type="button"
                                            onClick={addSecurityItem}
                                            variant="outline"
                                            size="sm"
                                            className="h-7 text-xs text-orange-700 border-orange-300 hover:bg-orange-50"
                                        >
                                            <PlusIcon className="w-3 h-3 mr-1" />
                                            Add Security
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Accessories Accordion */}
                        <div className={`border rounded-xl overflow-hidden transition-all ${accessoriesExpanded ? 'border-purple-200 bg-purple-50/30' : 'border-gray-200'}`}>
                            <button
                                type="button"
                                onClick={() => setAccessoriesExpanded(!accessoriesExpanded)}
                                className={`w-full flex items-center justify-between px-3 py-2 text-left transition-colors ${accessoriesExpanded ? 'bg-purple-100/50' : 'hover:bg-gray-50'}`}
                            >
                                <div className="flex items-center gap-3">
                                    <div className={`w-6 h-6 rounded flex items-center justify-center ${accessoriesExpanded ? 'bg-purple-600' : 'bg-gray-300'}`}>
                                        <CubeIcon className="w-3.5 h-3.5 text-white" />
                                    </div>
                                    <div className="flex items-center">
                                        <span className="font-medium text-sm text-gray-900">Accessories</span>
                                        {accessoryItems.some(i => i.quantity > 0) && (
                                            <Badge className="ml-2 bg-purple-100 text-purple-700 border-purple-200 text-[10px] px-1.5 py-0 h-5">
                                                {accessoryItems.filter(i => i.quantity > 0).length}
                                            </Badge>
                                        )}
                                    </div>
                                </div>
                                <svg className={`w-4 h-4 text-gray-500 transition-transform ${accessoriesExpanded ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                                </svg>
                            </button>

                            {accessoriesExpanded && (
                                <div className="p-4 border-t border-purple-200">
                                    <ProfessionalAccessorySelector
                                        accessoryItems={accessoryItems}
                                        setAccessoryItems={(items) => {
                                            if (error) setError(null);
                                            setAccessoryItems(items);
                                        }}
                                        onValidationChange={setHasAccessoryErrors}
                                        onInventoryValidationChange={handleInventoryValidationChange}
                                    />
                                </div>
                            )}
                        </div>

                        {/* Summary & Footer */}
                        <div className="bg-gray-50 p-4 rounded-lg border flex flex-col md:flex-row gap-6">
                            <div className="flex-1">
                                <label className="block text-xs font-semibold text-gray-600 mb-1">Reference (Optional)</label>
                                <Input
                                    value={notes}
                                    onChange={(e) => setNotes(e.target.value)}
                                    placeholder="Page #, Check #, Trans ID..."
                                    className="bg-white h-9"
                                />
                            </div>
                            <div className="md:w-1/3 flex flex-col justify-between">
                                <div className="space-y-1 text-sm">
                                    <div className="flex justify-between text-gray-600">
                                        <span>Subtotal:</span>
                                        <span>Rs {subtotal.toFixed(2)}</span>
                                    </div>
                                    <div className="flex justify-between text-gray-600">
                                        <span>Delivery:</span>
                                        <span>Rs {Number(deliveryCharges).toFixed(2)}</span>
                                    </div>
                                    {saleGross > 0 && (
                                        <div className="flex items-center justify-between gap-2 text-gray-600">
                                            <label htmlFor="b2c-bill-discount" className="shrink-0">Discount:</label>
                                            <Input
                                                id="b2c-bill-discount"
                                                type="number"
                                                min={0}
                                                step={1}
                                                inputMode="numeric"
                                                value={discountInput || ''}
                                                onChange={(e) => {
                                                    const raw = e.target.value;
                                                    if (raw === '') {
                                                        setDiscountInput(0);
                                                        return;
                                                    }
                                                    const n = Math.round(Number(raw));
                                                    setDiscountInput(Number.isFinite(n) && n > 0 ? n : 0);
                                                }}
                                                placeholder="0"
                                                className="bg-white h-8 w-24 text-right"
                                            />
                                        </div>
                                    )}
                                    {discountAmount > 0 && (
                                        <div className="flex justify-between text-emerald-700">
                                            <span>Less discount:</span>
                                            <span>-Rs {discountAmount.toFixed(2)}</span>
                                        </div>
                                    )}
                                    {discountInput > discountAmount && saleGross > 0 && (
                                        <p className="text-[11px] text-amber-700">
                                            Discount is limited to the gas, accessory, and delivery total.
                                        </p>
                                    )}
                                    <div className="flex justify-between font-bold text-lg text-gray-900 border-t pt-2 mt-2">
                                        <span>Total:</span>
                                        <span className="text-blue-600">Rs {finalTotal.toFixed(2)}</span>
                                    </div>
                                </div>
                                <div className="flex gap-3 mt-4">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        onClick={onClose}
                                        disabled={submitting}
                                        className="flex-1 h-9"
                                    >
                                        Cancel
                                    </Button>
                                    <Button
                                        type="submit"
                                        disabled={submitting}
                                        className="flex-1 bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 text-white shadow-md h-9 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                    >
                                        {submitting ? (
                                            <>
                                                <div className="animate-spin rounded-full h-4 w-4 border-2 border-white border-t-transparent mr-1" />
                                                <span>Creating Transaction...</span>
                                            </>
                                        ) : (
                                            'Create Transaction'
                                        )}
                                    </Button>
                                </div>
                            </div>
                        </div>

                    </form>
                </div>
            </div>
        </div>
    );


}
