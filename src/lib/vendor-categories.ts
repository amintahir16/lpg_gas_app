const CYLINDER_PATTERNS = [
  'cylinderpurchase',
  'cylinderspurchase',
  'cylinderpurchases',
  'cylinderspurchases',
];

const GAS_PATTERNS = [
  'gaspurchase',
  'gasfilling',
  'gasrefill',
  'gasrefilling',
];

function normalizeCategoryText(value?: string | null): string {
  return value?.toLowerCase().replace(/[_-]/g, '') || '';
}

export function isCylinderPurchaseCategory(
  categorySlug?: string | null,
  categoryName?: string | null,
): boolean {
  const slug = normalizeCategoryText(categorySlug);
  const name = normalizeCategoryText(categoryName);
  return CYLINDER_PATTERNS.some(
    (pattern) => slug.includes(pattern) || name.includes(pattern),
  );
}

export function isGasPurchaseCategory(
  categorySlug?: string | null,
  categoryName?: string | null,
): boolean {
  const slug = normalizeCategoryText(categorySlug);
  const name = normalizeCategoryText(categoryName);
  return GAS_PATTERNS.some(
    (pattern) => slug.includes(pattern) || name.includes(pattern),
  );
}

export function isCylinderOrGasVendorCategory(
  categorySlug?: string | null,
  categoryName?: string | null,
): boolean {
  return (
    isCylinderPurchaseCategory(categorySlug, categoryName) ||
    isGasPurchaseCategory(categorySlug, categoryName)
  );
}

export interface VendorItemFormGuidance {
  isCylinderOrGas: boolean;
  requireCategory: boolean;
  bannerText: string;
  namePlaceholder: string;
  nameHint: string;
  categoryLabel: string;
  categoryPlaceholder: string;
  categoryHint: string;
}

export function getVendorItemFormGuidance(
  categorySlug?: string | null,
  categoryName?: string | null,
): VendorItemFormGuidance {
  const isCylinderOrGas = isCylinderOrGasVendorCategory(categorySlug, categoryName);

  if (isCylinderOrGas) {
    return {
      isCylinderOrGas: true,
      requireCategory: false,
      bannerText:
        'Cylinder & Gas Integration: Item Name must match your Inventory cylinder names and weights (e.g., Domestic (11.8kg), Standard 15kg, Commercial 45.4kg, Other 15kg) so purchases automatically update cylinder stock.',
      namePlaceholder: 'e.g., Domestic (11.8kg), Standard 15kg, Commercial 45.4kg',
      nameHint:
        'Match your Inventory cylinder name & weight exactly for seamless stock integration.',
      categoryLabel: 'Category',
      categoryPlaceholder: 'e.g., Cylinder, Gas',
      categoryHint: 'Optional for cylinder and gas purchase vendors.',
    };
  }

  return {
    isCylinderOrGas: false,
    requireCategory: true,
    bannerText:
      'Both Item Name and Category are required: Use Item Name for the quality/variant (e.g., Quality 1, 5 Star) and Category for the product group (e.g., Stove, Regulator).',
    namePlaceholder: 'e.g., Quality 1, 5 Star',
    nameHint: 'Enter the item quality, model, or variant (e.g., Quality 1, 5 Star).',
    categoryLabel: 'Category *',
    categoryPlaceholder: 'e.g., Stove, Regulator, Gas Pipes',
    categoryHint:
      'Required — enter the product category (e.g., Stove, Regulator, Gas Pipes).',
  };
}

