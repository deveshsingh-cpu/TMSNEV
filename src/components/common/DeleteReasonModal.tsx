import React, { useEffect, useState } from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';

export interface DeleteTargetSummary {
  entityType: 'Expense' | 'Fee Receipt' | 'Other Income' | 'Journal Voucher';
  id: string;
  referenceNo?: string;
  title: string;
  subtitle?: string;
  date?: string;
  paymentMode?: string;
  amount?: number;
  campus?: string;
  warningText?: string;
}

interface DeleteReasonModalProps {
  target: DeleteTargetSummary | null;
  isDeleting?: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void> | void;
}

const MIN_REASON_LENGTH = 3;

export const DeleteReasonModal: React.FC<DeleteReasonModalProps> = ({
  target,
  isDeleting = false,
  onClose,
  onConfirm,
}) => {
  const [reason, setReason] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setReason('');
    setErrorMsg(null);
  }, [target?.id, target?.entityType]);

  if (!target) return null;

  const trimmedReason = reason.trim();
  const isReasonValid = trimmedReason.length >= MIN_REASON_LENGTH;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDeleting) return;
    if (!isReasonValid) {
      setErrorMsg(`Please enter a clear deletion reason (at least ${MIN_REASON_LENGTH} characters).`);
      return;
    }
    setErrorMsg(null);
    try {
      await onConfirm(trimmedReason);
    } catch (err: any) {
      setErrorMsg(err?.message || `Failed to delete ${target.entityType.toLowerCase()}.`);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!isDeleting) onClose();
      }}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-rose-200 space-y-4 text-xs"
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-700 flex items-center justify-center shrink-0">
              <Trash2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-black text-slate-900">
                Delete {target.entityType} — Reason Required
              </h3>
              <p className="text-[11px] text-slate-500">
                Accidental delete protection • Mandatory audit note for Admin &amp; Staff
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isDeleting}
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer disabled:opacity-40"
            title="Cancel"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="bg-rose-50/75 border border-rose-200 rounded-xl p-3.5 space-y-1.5 text-slate-800">
          {target.referenceNo && (
            <div className="flex justify-between gap-3">
              <span className="font-semibold text-slate-500">Voucher / Ref No:</span>
              <span className="font-mono font-bold text-slate-900">{target.referenceNo}</span>
            </div>
          )}
          <div className="flex justify-between gap-3">
            <span className="font-semibold text-slate-500">Entry / Party:</span>
            <span className="font-bold text-slate-900 text-right">{target.title || '—'}</span>
          </div>
          {target.subtitle && (
            <div className="flex justify-between gap-3">
              <span className="font-semibold text-slate-500">Head / Category:</span>
              <span className="font-semibold text-slate-700 text-right">{target.subtitle}</span>
            </div>
          )}
          {(target.date || target.paymentMode || target.campus) && (
            <div className="flex justify-between gap-3">
              <span className="font-semibold text-slate-500">Date &amp; Mode:</span>
              <span className="font-semibold text-slate-800 text-right">
                {[target.date, target.paymentMode, target.campus].filter(Boolean).join(' • ')}
              </span>
            </div>
          )}
          {typeof target.amount === 'number' && !Number.isNaN(target.amount) && (
            <div className="flex justify-between gap-3 pt-1 border-t border-rose-200/70">
              <span className="font-semibold text-slate-600">Amount:</span>
              <span className="font-mono font-black text-rose-700 text-sm">
                ₹{target.amount.toLocaleString('en-IN')}
              </span>
            </div>
          )}
        </div>

        {target.warningText && (
          <div className="flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>{target.warningText}</span>
          </div>
        )}

        <div>
          <label className="block font-bold text-slate-800 mb-1.5">
            Reason for Deleting this {target.entityType} <span className="text-rose-600">*</span>
          </label>
          <textarea
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            disabled={isDeleting}
            rows={3}
            autoFocus
            placeholder="Type why you are deleting this entry (e.g., Duplicate entry, Wrong amount, Wrong campus/payment mode)..."
            className="w-full p-2.5 border border-slate-300 focus:border-rose-500 focus:ring-2 focus:ring-rose-500/20 rounded-xl outline-none text-slate-900 bg-white resize-none"
          />
          <div className="flex items-center justify-between mt-1 text-[10px]">
            <span className={isReasonValid ? 'text-emerald-700 font-semibold' : 'text-slate-500'}>
              {isReasonValid
                ? 'Reason entered — deletion unlocked.'
                : `Enter at least ${MIN_REASON_LENGTH} characters to enable Delete.`}
            </span>
            <span className="text-slate-400 font-mono">{trimmedReason.length} chars</span>
          </div>
        </div>

        {errorMsg && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={isDeleting}
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isDeleting || !isReasonValid}
            className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:bg-rose-300 disabled:cursor-not-allowed text-white font-bold inline-flex items-center gap-1.5 cursor-pointer shadow-xs transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{isDeleting ? 'Deleting...' : `Confirm Delete ${target.entityType}`}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
