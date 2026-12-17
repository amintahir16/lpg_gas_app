'use client';

import React from 'react';
import { Button } from '@/components/ui/button';

export interface UndoSummaryRow {
  label: string;
  value: string;
  highlight?: boolean;
}

export interface UndoTransactionModalProps {
  open: boolean;
  title?: string;
  subtitle?: string;
  description: string;
  summaryRows: UndoSummaryRow[];
  reason: string;
  onReasonChange: (value: string) => void;
  error: string | null;
  submitting: boolean;
  placeholder?: string;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: () => void;
}

/**
 * Shared confirmation & mandatory-reason modal for undoing B2B and B2C customer transactions.
 * Mirrors the Vendor Purchase Undo modal UI/UX for visual and behavioral consistency.
 */
export function UndoTransactionModal({
  open,
  title = 'Undo Transaction',
  subtitle = 'Full entry undo: reversing balance, inventory & cylinder updates',
  description,
  summaryRows,
  reason,
  onReasonChange,
  error,
  submitting,
  placeholder = 'e.g. Wrong quantity or bill details entered',
  confirmLabel = 'Confirm Undo Transaction',
  onClose,
  onConfirm,
}: UndoTransactionModalProps) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-gray-900/60 backdrop-blur-sm overflow-y-auto h-full w-full z-[60] flex items-center justify-center p-4">
      <div className="relative mx-auto p-6 border border-gray-100 w-full max-w-lg shadow-2xl rounded-xl bg-white animate-in fade-in zoom-in-95 duration-150">
        <div>
          <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-100">
            <div>
              <h3 className="text-lg font-bold text-gray-900">{title}</h3>
              <p className="text-[11px] font-medium text-amber-700 mt-0.5">{subtitle}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (submitting) return;
                onClose();
              }}
              className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 transition-colors"
              aria-label="Close undo modal"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            </button>
          </div>

          <div className="space-y-3 mb-4">
            <p className="text-xs text-gray-600">{description}</p>

            <div className="rounded-lg border border-gray-200 bg-gray-50 p-3.5 text-xs space-y-1.5">
              {summaryRows.map((row) => (
                <div key={row.label} className="flex justify-between gap-3">
                  <span className="text-gray-500">{row.label}</span>
                  <span
                    className={`font-semibold text-right ${
                      row.highlight ? 'text-red-700' : 'text-gray-900'
                    }`}
                  >
                    {row.value}
                  </span>
                </div>
              ))}
            </div>

            <div>
              <label className="block text-xs font-semibold text-gray-700 mb-1">
                Reason for undo *
              </label>
              <textarea
                value={reason}
                onChange={(e) => onReasonChange(e.target.value)}
                rows={3}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                placeholder={placeholder}
                disabled={submitting}
                autoFocus
              />
            </div>

            {error && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {error}
              </div>
            )}
          </div>

          <div className="flex gap-3 justify-end pt-3 border-t border-gray-100">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9 px-4 text-xs font-medium"
              disabled={submitting}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-9 px-4 text-xs font-medium text-white shadow-sm bg-red-600 hover:bg-red-700 disabled:opacity-50"
              disabled={submitting || !reason.trim()}
              onClick={onConfirm}
            >
              {submitting ? 'Undoing...' : confirmLabel}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

