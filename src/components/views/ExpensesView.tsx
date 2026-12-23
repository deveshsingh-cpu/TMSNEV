import React, { useState, useEffect, useRef } from 'react';
import { 
  IndianRupee, Plus, Search, Calendar, Tag, X, Upload, Eye, Trash2, Lock, Check, Ban, ShieldCheck, Pencil,
  ScanText, Loader2, CheckCircle2, AlertTriangle, RefreshCw
} from 'lucide-react';
import { ExpenseRecord, ExpenseHead, Vehicle, Route, Student, SchoolConfig, FuelBillExtractionResult } from '../../types/index.js';
import { api } from '../../services/api.js';
import { PrintExportToolbar, FilterPopover } from '../../utils/exportPrint.js';
import { readFileCompressed } from '../../utils/fileCompressor.js';
import { getIstDateTimeParts, getRateForFuelType, inferFuelTypeFromText } from '../../utils/logBookReconciliation.js';
import { sanitizeBillExtractedSummary } from '../../utils/billOcrUtils.js';
import { DeleteReasonModal } from '../common/DeleteReasonModal.js';
import {
  normalizeCampus,
  formatCampusLabel,
  getExpenseCampus,
  matchesCampusFilter,
  CampusFilter,
  ResolvedCampus,
} from '../../utils/campus.js';

interface ExpensesViewProps {
  schoolName?: string;
  config?: SchoolConfig;
  onUpdateConfig?: (cfg: Partial<SchoolConfig>) => Promise<any>;
  isAdmin?: boolean;
  currentRole?: string;
  userCampus?: string;
  routes?: Route[];
  students?: Student[];
  initialTab?: 'expenses' | 'expense_heads';
  expenses?: ExpenseRecord[];
  expenseHeads?: ExpenseHead[];
  vehicles?: Vehicle[];
  onAddExpense: (data: Omit<ExpenseRecord, 'id' | 'expenseNo'>) => Promise<any>;
  onUpdateExpense?: (
    id: string,
    data: Partial<ExpenseRecord> & { removeBillPhoto?: boolean }
  ) => Promise<any>;
  onUpdateExpenseApproval?: (
    id: string,
    payload: { status: 'Approved' | 'Rejected'; approvedBy?: string; rejectionReason?: string }
  ) => Promise<any>;
  onDeleteExpense?: (id: string, reason?: string) => Promise<void>;
  onSaveExpenseHead: (data: { id?: string; name: string; category?: string; requiresApproval?: boolean }) => Promise<ExpenseHead>;
  onDeleteExpenseHead: (id: string) => Promise<void>;
  onRefreshExpenses?: () => Promise<void>;
  isRefreshingExpenses?: boolean;
}

export const ExpensesView: React.FC<ExpensesViewProps> = ({
  schoolName,
  config,
  onUpdateConfig,
  isAdmin = true,
  currentRole = 'Admin',
  userCampus,
  routes = [],
  students = [],
  initialTab = 'expenses',
  expenses = [],
  expenseHeads: rawExpenseHeads = [],
  vehicles = [],
  onAddExpense,
  onUpdateExpense,
  onUpdateExpenseApproval,
  onDeleteExpense,
  onSaveExpenseHead,
  onDeleteExpenseHead,
  onRefreshExpenses,
  isRefreshingExpenses = false,
}) => {
  const expenseHeads = React.useMemo(() => {
    const getBucket = (h: ExpenseHead) => {
      const n = String(h?.name || '').trim().toLowerCase();
      if (h?.id === 'eh-1' || /^fuel\b/.test(n) || n.includes('fuel (diesel')) return 0;
      if (
        n.includes('rental due to breakdown') ||
        (n.includes('rental') && n.includes('breakdown'))
      ) {
        return 2;
      }
      return 1;
    };
    return rawExpenseHeads
      .map((head, idx) => ({ head, idx, bucket: getBucket(head) }))
      .sort((a, b) => (a.bucket !== b.bucket ? a.bucket - b.bucket : a.idx - b.idx))
      .map((item) => item.head);
  }, [rawExpenseHeads]);
  const todayStr = getIstDateTimeParts().dateStr;
  const isAssistant = currentRole === 'Transport Assistant';
  const lockedCampus: ResolvedCampus | null = isAssistant
    ? normalizeCampus(userCampus) || 'Sr'
    : null;
  const [selectedCampus, setSelectedCampus] = useState<CampusFilter>(lockedCampus || 'all');
  const [expenseCampus, setExpenseCampus] = useState<ResolvedCampus>(lockedCampus || 'Sr');

  useEffect(() => {
    if (lockedCampus) {
      setSelectedCampus(lockedCampus);
      setExpenseCampus(lockedCampus);
    } else if (selectedCampus === 'Sr' || selectedCampus === 'Jr') {
      setExpenseCampus(selectedCampus);
    }
  }, [lockedCampus, selectedCampus]);
  const [activeTab, setActiveTab] = useState<'expenses' | 'expense_heads'>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const modalOverlayRef = useRef<HTMLDivElement | null>(null);
  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [selectedVehicle, setSelectedVehicle] = useState<string>('all');
  const [selectedApprovalStatus, setSelectedApprovalStatus] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');

  // New Expense form state
  const [expenseDate, setExpenseDate] = useState(todayStr);
  const [category, setCategory] = useState<string>(expenseHeads[0]?.name || 'Fuel (Diesel / CNG)');
  const [vehicleNumber, setVehicleNumber] = useState('General');
  const [amount, setAmount] = useState('');
  const [paymentMode, setPaymentMode] = useState<ExpenseRecord['paymentMode']>('Cash');
  const [vendorName, setVendorName] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [billPhoto, setBillPhoto] = useState<string>('');
  const [billFileName, setBillFileName] = useState<string>('');
  const [narration, setNarration] = useState('');
  const [odometerReading, setOdometerReading] = useState<string>('');
  const [fuelLitres, setFuelLitres] = useState<string>('');
  const [fuelTypeFed, setFuelTypeFed] = useState<'Diesel' | 'Petrol' | 'CNG' | 'Electric'>('Diesel');
  const [fuelRateInput, setFuelRateInput] = useState<string>('');
  const [driverName, setDriverName] = useState<string>('');
  const [editingExpense, setEditingExpense] = useState<ExpenseRecord | null>(null);
  const [editApprovalStatus, setEditApprovalStatus] = useState<'Approved' | 'Pending Approval' | 'Rejected'>('Approved');
  const [removeExistingBill, setRemoveExistingBill] = useState(false);
  const [expenseFormError, setExpenseFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitInFlightRef = useRef(false);
  const pendingClientReqIdRef = useRef<string>('');
  const [expenseToDelete, setExpenseToDelete] = useState<ExpenseRecord | null>(null);
  const [isDeletingExpense, setIsDeletingExpense] = useState(false);
  const [previewBill, setPreviewBill] = useState<{ title: string; url: string } | null>(null);
  const [isReadingBillModal, setIsReadingBillModal] = useState(false);
  const [billReadStatus, setBillReadStatus] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
    extraction?: FuelBillExtractionResult;
  } | null>(null);
  const [saveExtractedRateToConfig, setSaveExtractedRateToConfig] = useState(true);
  const [scanningRowId, setScanningRowId] = useState<string | null>(null);
  const [isBatchScanningBills, setIsBatchScanningBills] = useState(false);
  const [batchScanBanner, setBatchScanBanner] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Expense Head creator / editor state
  const [editingHead, setEditingHead] = useState<ExpenseHead | null>(null);
  const [newHeadName, setNewHeadName] = useState('');
  const [newHeadDesc, setNewHeadDesc] = useState('Direct Expense');
  const [newHeadRequiresApproval, setNewHeadRequiresApproval] = useState(false);
  const [isSavingHead, setIsSavingHead] = useState(false);
  const [headError, setHeadError] = useState<string | null>(null);
  const [headSuccess, setHeadSuccess] = useState<string | null>(null);
  const [showInlineHeadCreator, setShowInlineHeadCreator] = useState(false);

  useEffect(() => {
    if (!category && expenseHeads.length > 0) {
      setCategory(expenseHeads[0].name);
    }
  }, [expenseHeads, category]);

  useEffect(() => {
    if (!isAdmin && !editingExpense) {
      setExpenseDate(todayStr);
    }
    if (isModalOpen) {
      requestAnimationFrame(() => {
        if (modalOverlayRef.current) modalOverlayRef.current.scrollTop = 0;
        if (modalBodyRef.current) modalBodyRef.current.scrollTop = 0;
      });
    }
  }, [isAdmin, todayStr, isModalOpen, editingExpense]);

  const handleOpenAddModal = () => {
    setEditingExpense(null);
    setExpenseFormError(null);
    setRemoveExistingBill(false);
    setCategory(expenseHeads[0]?.name || 'Fuel (Diesel / CNG)');
    setVehicleNumber('General');
    setDriverName('');
    setOdometerReading('');
    setFuelLitres('');
    setFuelTypeFed('Diesel');
    setFuelRateInput('');
    setAmount('');
    setPaymentMode('Cash');
    setVendorName('');
    setBillNumber('');
    setBillPhoto('');
    setBillFileName('');
    setBillReadStatus(null);
    setSaveExtractedRateToConfig(true);
    setNarration('');
    setShowInlineHeadCreator(false);
    setExpenseDate(todayStr);
    if (!lockedCampus) {
      setExpenseCampus(selectedCampus === 'Jr' ? 'Jr' : 'Sr');
    }
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (exp: ExpenseRecord) => {
    if (!isAdmin) return;
    setEditingExpense(exp);
    setExpenseFormError(null);
    setRemoveExistingBill(false);
    setExpenseDate(exp.date || todayStr);
    setExpenseCampus(getExpenseCampus(exp, vehicles, routes, students));
    setCategory(exp.category || expenseHeads[0]?.name || 'General Operations');
    setVehicleNumber(exp.vehicleNumber || 'General');
    const matchedVeh = vehicles.find((v) => v.registrationNumber === exp.vehicleNumber);
    setDriverName(exp.driverName || matchedVeh?.assignedDriverName || '');
    const resolvedFt =
      exp.fuelType || inferFuelTypeFromText(exp.narration) || matchedVeh?.fuelType || 'Diesel';
    setFuelTypeFed(resolvedFt);
    const cfgRate = getRateForFuelType(config?.fuelRates, resolvedFt);
    const resolvedRate = exp.fuelRate && exp.fuelRate > 0 ? exp.fuelRate : cfgRate;
    setFuelRateInput(resolvedRate > 0 ? String(resolvedRate) : '');
    setOdometerReading(
      exp.odometerReading !== undefined && exp.odometerReading !== null && exp.odometerReading > 0
        ? String(exp.odometerReading)
        : ''
    );
    setFuelLitres(
      exp.fuelLitres !== undefined && exp.fuelLitres !== null && exp.fuelLitres > 0
        ? String(exp.fuelLitres)
        : ''
    );
    setAmount(String(exp.amount || ''));
    setPaymentMode(exp.paymentMode || 'Cash');
    setVendorName(exp.vendorName || '');
    setBillNumber(exp.billNumber || '');
    setBillPhoto(exp.billPhoto || '');
    setBillFileName('');
    const cleanExistingOcr = sanitizeBillExtractedSummary(exp.billExtractedSummary);
    setBillReadStatus(
      cleanExistingOcr ? { type: 'success', message: cleanExistingOcr } : null
    );
    setSaveExtractedRateToConfig(true);
    setNarration(exp.narration || '');
    setEditApprovalStatus(exp.approvalStatus || 'Approved');
    setShowInlineHeadCreator(false);
    setIsModalOpen(true);
  };

  const selectedHeadObj = expenseHeads.find((h) => h.name === category);
  const categoryNeedsApproval = !!selectedHeadObj?.requiresApproval;

  const runReadBillInModal = async (
    overrideDataUrl?: string,
    options?: { isAutoOnUpload?: boolean }
  ) => {
    const imgSrc = overrideDataUrl ?? billPhoto;
    if (!imgSrc) return;
    setIsReadingBillModal(true);
    setBillReadStatus(null);
    try {
      const payload =
        imgSrc.startsWith('data:')
          ? {
              imageDataUrl: imgSrc,
              expectedAmount: Number(amount) > 0 ? Number(amount) : undefined,
              vehicleNumber,
              narrationHint: narration,
            }
          : editingExpense?.id
          ? {
              expenseId: editingExpense.id,
              expectedAmount: Number(amount) > 0 ? Number(amount) : undefined,
              vehicleNumber,
              narrationHint: narration,
            }
          : null;

      if (!payload) {
        setBillReadStatus({
          type: 'warning',
          message: 'Please attach or re-upload the bill photo to read.',
        });
        return;
      }

      const { extraction } = await api.readFuelBill(payload);

      if (
        extraction.fuelType === 'Diesel' ||
        extraction.fuelType === 'Petrol' ||
        extraction.fuelType === 'CNG'
      ) {
        setFuelTypeFed(extraction.fuelType);
      }

      const effectiveAmt = Number(amount) > 0 ? Number(amount) : Number(extraction.totalAmount || 0);
      if (extraction.ratePerUnit && extraction.ratePerUnit > 0) {
        setFuelRateInput(String(extraction.ratePerUnit));
      }
      if (extraction.quantity && extraction.quantity > 0) {
        setFuelLitres(String(extraction.quantity));
      } else if (extraction.ratePerUnit && extraction.ratePerUnit > 0 && effectiveAmt > 0) {
        setFuelLitres(String(Math.round((effectiveAmt / extraction.ratePerUnit) * 100) / 100));
      }

      if ((!amount || Number(amount) <= 0) && extraction.totalAmount && extraction.totalAmount > 0) {
        setAmount(String(extraction.totalAmount));
      }
      if (!vendorName.trim() && extraction.vendorName) {
        setVendorName(extraction.vendorName);
      }
      if (!billNumber.trim() && extraction.billNumber) {
        setBillNumber(extraction.billNumber);
      }

      const unit = extraction.fuelType === 'CNG' ? 'kg' : 'L';
      const detailBits = [
        extraction.fuelType !== 'Unknown' ? extraction.fuelType : null,
        extraction.ratePerUnit ? `₹${extraction.ratePerUnit}/${unit}` : null,
        extraction.quantity ? `${extraction.quantity} ${unit}` : null,
        extraction.totalAmount ? `Bill ₹${extraction.totalAmount}` : null,
      ].filter(Boolean);

      setBillReadStatus({
        type: extraction.isReadableBill ? 'success' : 'warning',
        message:
          detailBits.length > 0
            ? `${detailBits.join(' · ')} — ${extraction.summary}`
            : extraction.summary,
        extraction,
      });
    } catch (err: any) {
      const rawMsg = String(err?.message || '').trim();
      if (options?.isAutoOnUpload) {
        const isConfigOrServiceError =
          /gemini|api key|secrets|environment variables|quota|rate limit|unavailable|503/i.test(
            rawMsg
          );
        setBillReadStatus({
          type: 'warning',
          message: isConfigOrServiceError
            ? 'Bill photo attached. Auto-reading fuel price from bill is unavailable right now — enter Rate / Litres manually and save.'
            : rawMsg ||
              'Bill photo attached, but automatic scan could not read it. Enter Rate / Litres manually and save.',
        });
      } else {
        setBillReadStatus({
          type: 'error',
          message: rawMsg || 'Could not read bill automatically.',
        });
      }
    } finally {
      setIsReadingBillModal(false);
    }
  };

  const handleBillPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBillFileName(file.name);
    setRemoveExistingBill(false);
    setBillReadStatus(null);
    try {
      const compressed = await readFileCompressed(file, 900, 0.72);
      if (compressed.startsWith('data:text/plain')) {
        setBillPhoto('');
        setBillFileName('');
        setBillReadStatus({
          type: 'error',
          message:
            'Attached PDF/file is too large (> 2.5 MB). Please upload a JPG/PNG bill photo or a smaller PDF.',
        });
        return;
      }
      setBillPhoto(compressed);
      if (String(category || '').toLowerCase().includes('fuel')) {
        void runReadBillInModal(compressed, { isAutoOnUpload: true });
      }
    } catch {
      setBillPhoto('');
      setBillFileName('');
      setBillReadStatus({
        type: 'error',
        message: 'Could not read the selected file. Please attach a valid JPG, PNG, or PDF bill.',
      });
    }
  };

  const scopedExpenses = expenses.filter((exp) =>
    matchesCampusFilter(getExpenseCampus(exp, vehicles, routes, students), selectedCampus)
  );

  const filteredExpenses = scopedExpenses
    .filter((exp) => {
      const matchesSearch =
        exp.vendorName.toLowerCase().includes(searchQuery.toLowerCase()) ||
        exp.narration.toLowerCase().includes(searchQuery.toLowerCase()) ||
        exp.expenseNo.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (exp.billNumber && exp.billNumber.toLowerCase().includes(searchQuery.toLowerCase())) ||
        (exp.vehicleNumber && exp.vehicleNumber.toLowerCase().includes(searchQuery.toLowerCase()));
      const matchesCategory = selectedCategory === 'all' || exp.category === selectedCategory;
      const matchesVehicle = selectedVehicle === 'all' || exp.vehicleNumber === selectedVehicle;
      const statusVal = exp.approvalStatus || 'Approved';
      const matchesStatus = selectedApprovalStatus === 'all' || statusVal === selectedApprovalStatus;
      const matchesFrom = !dateFrom || exp.date >= dateFrom;
      const matchesTo = !dateTo || exp.date <= dateTo;
      return matchesSearch && matchesCategory && matchesVehicle && matchesStatus && matchesFrom && matchesTo;
    })
    .sort((a, b) => {
      const dateA = String(a.date || '').trim().slice(0, 10);
      const dateB = String(b.date || '').trim().slice(0, 10);
      if (dateA !== dateB) return dateB.localeCompare(dateA);
      const idNumA = Number(String(a.id || '').match(/(\d{10,14})/)?.[1] || 0);
      const idNumB = Number(String(b.id || '').match(/(\d{10,14})/)?.[1] || 0);
      if (idNumA !== idNumB) return idNumB - idNumA;
      return String(b.expenseNo || '').localeCompare(String(a.expenseNo || ''));
    });

  // Paid / Approved totals only incorporate Approved expenses
  const approvedExpenses = filteredExpenses.filter(
    (e) => e.approvalStatus !== 'Pending Approval' && e.approvalStatus !== 'Rejected'
  );
  const pendingExpensesCount = scopedExpenses.filter((e) => e.approvalStatus === 'Pending Approval').length;
  const pendingFuelBillsCount = scopedExpenses.filter((e) => {
    if (!String(e.category || '').toLowerCase().includes('fuel')) return false;
    if (!e.billPhoto) return false;
    const hasPriceAndQty = Number(e.fuelRate) > 0 && Number(e.fuelLitres) > 0;
    return !e.billScannedAt && !hasPriceAndQty;
  }).length;
  const totalFilteredSpend = approvedExpenses.reduce((sum, e) => sum + e.amount, 0);
  const totalCashSpend = approvedExpenses.filter((e) => e.paymentMode === 'Cash').reduce((sum, e) => sum + e.amount, 0);
  const totalOnlineSpend = totalFilteredSpend - totalCashSpend;

  const handleScanSingleExpenseRow = async (exp: ExpenseRecord) => {
    setBatchScanBanner(null);
    setScanningRowId(exp.id);
    try {
      const { extraction, updatedRates } = await api.scanExpenseBill(exp.id, {
        apply: true,
        savePumpRateToConfig: Boolean(onUpdateConfig),
        updatedBy: currentRole,
      });
      const rateBits = Object.entries(updatedRates || {})
        .filter(([, v]) => Number(v) > 0)
        .map(([k, v]) => `${k} ₹${v}/${k === 'CNG' ? 'kg' : 'L'}`);
      setBatchScanBanner({
        type: 'success',
        message: `${exp.expenseNo}: ${extraction.summary}${
          rateBits.length > 0 ? ` (Updated local rate: ${rateBits.join(', ')})` : ''
        }`,
      });
    } catch (err: any) {
      setBatchScanBanner({
        type: 'error',
        message: `${exp.expenseNo}: ${err?.message || 'Failed to read attached bill.'}`,
      });
    } finally {
      setScanningRowId(null);
    }
  };

  const handleBatchScanAttachedFuelBills = async () => {
    setBatchScanBanner(null);
    setIsBatchScanningBills(true);
    try {
      const res = await api.scanAttachedFuelBills({
        limit: 15,
        saveLatestPumpRatesToConfig: Boolean(onUpdateConfig),
        updatedBy: currentRole,
      });
      const rateBits = Object.entries(res.updatedRates || {})
        .filter(([, v]) => Number(v) > 0)
        .map(([k, v]) => `${k} ₹${v}/${k === 'CNG' ? 'kg' : 'L'}`);
      setBatchScanBanner({
        type: 'success',
        message:
          res.scannedCount === 0
            ? 'All attached fuel bills have already been read.'
            : `Read ${res.updatedCount} of ${res.scannedCount} fuel bill(s)${
                rateBits.length > 0 ? ` · Pump rates found: ${rateBits.join(', ')}` : ''
              }.${
                res.remainingPendingCount > 0
                  ? ` ${res.remainingPendingCount} more bill(s) left — click again to continue.`
                  : ''
              }`,
      });
    } catch (err: any) {
      setBatchScanBanner({
        type: 'error',
        message: err?.message || 'Failed to scan attached fuel bills.',
      });
    } finally {
      setIsBatchScanningBills(false);
    }
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitInFlightRef.current || isSubmitting) return;
    setExpenseFormError(null);
    if (!amount || Number(amount) <= 0) {
      setExpenseFormError('Amount must be greater than ₹0.');
      return;
    }

    try {
      submitInFlightRef.current = true;
      setIsSubmitting(true);
      const selectedVehObj = vehicles.find((v) => v.registrationNumber === vehicleNumber);
      const targetCamp = lockedCampus || expenseCampus;

      const isFuelCategory = String(category || '').toLowerCase().includes('fuel');
      const numericAmt = Number(amount);
      const numericRate = Number(fuelRateInput);
      const computedOrTypedLitres =
        vehicleNumber !== 'General' && fuelLitres.trim() !== ''
          ? Number(fuelLitres)
          : vehicleNumber !== 'General' && isFuelCategory && numericAmt > 0 && numericRate > 0
          ? Math.round((numericAmt / numericRate) * 100) / 100
          : undefined;

      const hasFreshSuccessfulScan =
        billReadStatus?.type === 'success' && Boolean(billReadStatus.extraction);
      const freshScanSummary = hasFreshSuccessfulScan
        ? sanitizeBillExtractedSummary(billReadStatus?.message)
        : undefined;

      if (editingExpense && onUpdateExpense) {
        const preservedExistingSummary = sanitizeBillExtractedSummary(
          editingExpense.billExtractedSummary
        );
        await onUpdateExpense(editingExpense.id, {
          date: expenseDate,
          campus: targetCamp,
          category: category || expenseHeads[0]?.name || 'General Operations',
          vehicleId: vehicleNumber !== 'General' ? selectedVehObj?.id : undefined,
          vehicleNumber,
          driverName:
            vehicleNumber !== 'General'
              ? driverName || selectedVehObj?.assignedDriverName || ''
              : undefined,
          odometerReading:
            vehicleNumber !== 'General' && odometerReading.trim() !== ''
              ? Number(odometerReading)
              : undefined,
          fuelLitres: computedOrTypedLitres,
          fuelType: vehicleNumber !== 'General' && isFuelCategory ? fuelTypeFed : undefined,
          fuelRate:
            vehicleNumber !== 'General' && isFuelCategory && numericRate > 0
              ? numericRate
              : undefined,
          amount: numericAmt,
          paymentMode,
          vendorName: vendorName.trim() || 'Direct Vendor',
          billNumber,
          billPhoto: removeExistingBill ? '' : billPhoto || undefined,
          billExtractedSummary: removeExistingBill
            ? undefined
            : freshScanSummary || preservedExistingSummary,
          billScannedAt: removeExistingBill
            ? undefined
            : freshScanSummary
            ? new Date().toISOString()
            : preservedExistingSummary
            ? editingExpense.billScannedAt
            : undefined,
          removeBillPhoto: removeExistingBill,
          narration: narration.trim() || `${category} expenditure (${targetCamp} Campus)`,
          approvalStatus: editApprovalStatus,
        });
      } else {
        if (!pendingClientReqIdRef.current) {
          pendingClientReqIdRef.current = `exp-req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        }
        await onAddExpense({
          date: isAdmin ? expenseDate : todayStr,
          campus: targetCamp,
          category: category || expenseHeads[0]?.name || 'General Operations',
          vehicleId: selectedVehObj?.id,
          vehicleNumber,
          driverName:
            vehicleNumber !== 'General'
              ? driverName || selectedVehObj?.assignedDriverName || ''
              : undefined,
          odometerReading:
            vehicleNumber !== 'General' && odometerReading.trim() !== ''
              ? Number(odometerReading)
              : undefined,
          fuelLitres: computedOrTypedLitres,
          fuelType: vehicleNumber !== 'General' && isFuelCategory ? fuelTypeFed : undefined,
          fuelRate:
            vehicleNumber !== 'General' && isFuelCategory && numericRate > 0
              ? numericRate
              : undefined,
          amount: numericAmt,
          paymentMode,
          vendorName: vendorName.trim() || 'Direct Vendor',
          billNumber,
          billPhoto: billPhoto || undefined,
          billExtractedSummary: freshScanSummary,
          billScannedAt: freshScanSummary ? new Date().toISOString() : undefined,
          narration: narration.trim() || `${category} expenditure (${targetCamp} Campus)`,
          recordedBy: `${currentRole} (${targetCamp} Campus)`,
          requiresApproval: categoryNeedsApproval,
          clientRequestId: pendingClientReqIdRef.current,
        });
        pendingClientReqIdRef.current = '';
      }
      if (
        onUpdateConfig &&
        saveExtractedRateToConfig &&
        isFuelCategory &&
        numericRate > 0 &&
        (fuelTypeFed === 'Diesel' || fuelTypeFed === 'Petrol' || fuelTypeFed === 'CNG')
      ) {
        await onUpdateConfig({
          fuelRates: {
            ...(config?.fuelRates || {}),
            [fuelTypeFed]: Math.round(numericRate * 100) / 100,
            location: config?.fuelRates?.location || 'Chainpur, Siwan, Bihar 841203',
            updatedAt: new Date().toISOString(),
            updatedBy: currentRole,
          },
        }).catch(() => {
          // Do not fail expense creation if config rate save fails separately
        });
      }
      setIsModalOpen(false);
      setEditingExpense(null);
      setRemoveExistingBill(false);
      setVehicleNumber('General');
      setDriverName('');
      setAmount('');
      setVendorName('');
      setBillNumber('');
      setBillPhoto('');
      setBillFileName('');
      setNarration('');
      setOdometerReading('');
      setFuelLitres('');
      setFuelTypeFed('Diesel');
      setFuelRateInput('');
      setShowInlineHeadCreator(false);
    } catch (err: any) {
      console.error('Failed to save expense:', err);
      setExpenseFormError(err?.message || 'Failed to save expense bill. Please try again.');
    } finally {
      submitInFlightRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleCreateExpenseHead = async (e: React.FormEvent) => {
    e.preventDefault();
    setHeadError(null);
    setHeadSuccess(null);
    if (!newHeadName.trim()) {
      setHeadError('Expense Category Name is required.');
      return;
    }
    try {
      setIsSavingHead(true);
      const saved = await onSaveExpenseHead({
        id: editingHead?.id,
        name: newHeadName.trim(),
        category: newHeadDesc.trim() || 'Direct Expense',
        requiresApproval: newHeadRequiresApproval,
      });
      setCategory(saved.name);
      setHeadSuccess(
        editingHead
          ? `Updated category "${saved.name}".`
          : `Added new category "${saved.name}".`
      );
      setEditingHead(null);
      setNewHeadName('');
      setNewHeadDesc('Direct Expense');
      setNewHeadRequiresApproval(false);
      setShowInlineHeadCreator(false);
    } catch (err: any) {
      setHeadError(err?.message || 'Failed to save Expense Category');
    } finally {
      setIsSavingHead(false);
    }
  };

  const handleToggleHeadApproval = async (head: ExpenseHead) => {
    if (!isAdmin) return;
    setHeadError(null);
    try {
      await onSaveExpenseHead({
        id: head.id,
        name: head.name,
        category: head.category,
        requiresApproval: !head.requiresApproval,
      });
    } catch (err: any) {
      setHeadError(err?.message || 'Failed to update category approval rule');
    }
  };

  const hasActiveFilters =
    searchQuery.trim() !== '' ||
    selectedCategory !== 'all' ||
    selectedVehicle !== 'all' ||
    selectedApprovalStatus !== 'all' ||
    dateFrom !== '' ||
    dateTo !== '';

  return (
    <div className="space-y-5">
      {/* Header & Unified Toolbar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200/80 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-bold text-slate-900 tracking-tight">
            {activeTab === 'expense_heads'
              ? 'Expense Approval Categories'
              : `Expenses Register — ${formatCampusLabel(selectedCampus)}`}
          </h2>
          <span className="px-2.5 py-0.5 rounded-md text-xs font-mono font-bold bg-indigo-50 text-indigo-700 border border-indigo-200/60">
            {activeTab === 'expense_heads' ? `${expenseHeads.length} Categories` : `${filteredExpenses.length} Records`}
          </span>
          {lockedCampus ? (
            <span className="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 text-xs font-bold flex items-center gap-1">
              <Lock className="w-3 h-3" />
              <span>Campus Locked: {formatCampusLabel(lockedCampus)}</span>
            </span>
          ) : (
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200">
              {(['all', 'Sr', 'Jr'] as CampusFilter[]).map((camp) => (
                <button
                  key={camp}
                  type="button"
                  onClick={() => setSelectedCampus(camp)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    selectedCampus === camp
                      ? 'bg-slate-900 text-amber-400 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {camp === 'all' ? 'All Campuses' : camp === 'Sr' ? 'Senior (Sr)' : 'Junior (Jr)'}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeTab === 'expenses' && (
            <>
              <div className="relative w-48 sm:w-60">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Search vendor, invoice..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-8 pr-3 py-2 rounded-xl border border-slate-200 text-xs bg-slate-50 focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>

              <FilterPopover
                isFiltered={
                  selectedCategory !== 'all' ||
                  selectedVehicle !== 'all' ||
                  selectedApprovalStatus !== 'all' ||
                  dateFrom !== '' ||
                  dateTo !== ''
                }
                onReset={() => {
                  setSelectedCategory('all');
                  setSelectedVehicle('all');
                  setSelectedApprovalStatus('all');
                  setDateFrom('');
                  setDateTo('');
                }}
              >
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Expense Category
                  </label>
                  <select
                    value={selectedCategory}
                    onChange={(e) => setSelectedCategory(e.target.value)}
                    className="w-full py-2 px-3 rounded-xl border border-slate-200 text-xs font-medium text-slate-700 bg-slate-50"
                  >
                    <option value="all">All Categories</option>
                    {expenseHeads.map((h) => (
                      <option key={h.id} value={h.name}>
                        {h.name} {h.requiresApproval ? '(Approval Req.)' : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Vehicle
                  </label>
                  <select
                    value={selectedVehicle}
                    onChange={(e) => setSelectedVehicle(e.target.value)}
                    className="w-full py-2 px-3 rounded-xl border border-slate-200 text-xs font-mono font-bold text-slate-800 bg-slate-50"
                  >
                    <option value="all">All Vehicles</option>
                    <option value="General">General (Non-Vehicle)</option>
                    {vehicles.map((v) => (
                      <option key={v.id} value={v.registrationNumber}>
                        {v.registrationNumber}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Approval Status
                  </label>
                  <select
                    value={selectedApprovalStatus}
                    onChange={(e) => setSelectedApprovalStatus(e.target.value)}
                    className="w-full py-2 px-3 rounded-xl border border-slate-200 text-xs font-medium text-slate-800 bg-slate-50"
                  >
                    <option value="all">All Statuses</option>
                    <option value="Approved">Approved (Paid/Accepted)</option>
                    <option value="Pending Approval">Pending Admin Approval</option>
                    <option value="Rejected">Rejected</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Date From
                    </label>
                    <input
                      type="date"
                      value={dateFrom}
                      onChange={(e) => setDateFrom(e.target.value)}
                      className="w-full py-1.5 px-2.5 rounded-xl border border-slate-200 text-xs font-mono bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Date To
                    </label>
                    <input
                      type="date"
                      value={dateTo}
                      onChange={(e) => setDateTo(e.target.value)}
                      className="w-full py-1.5 px-2.5 rounded-xl border border-slate-200 text-xs font-mono bg-slate-50"
                    />
                  </div>
                </div>
              </FilterPopover>

              <PrintExportToolbar
                title="Transport Expense Register"
                filename="transport_expenses_ledger"
                schoolName={schoolName}
                filteredData={filteredExpenses}
                allData={expenses}
                hasActiveFilters={hasActiveFilters}
                columns={[
                  { header: 'Expense No', accessor: (e) => e.expenseNo },
                  { header: 'Date', accessor: (e) => e.date },
                  { header: 'Expense Category', accessor: (e) => e.category },
                  { header: 'Vehicle', accessor: (e) => e.vehicleNumber || 'General' },
                  { header: 'Vendor / Payee', accessor: (e) => e.vendorName },
                  { header: 'Invoice / Bill No', accessor: (e) => e.billNumber || '—' },
                  { header: 'Payment Mode', accessor: (e) => e.paymentMode },
                  { header: 'Approval Status', accessor: (e) => e.approvalStatus || 'Approved' },
                  { header: 'Amount (INR)', accessor: (e) => e.amount },
                ]}
              />

              {onRefreshExpenses && (
                <button
                  type="button"
                  disabled={isRefreshingExpenses}
                  onClick={() => onRefreshExpenses()}
                  className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 disabled:opacity-60 text-slate-800 font-bold text-xs rounded-xl border border-slate-200 transition-colors cursor-pointer whitespace-nowrap"
                  title="Fetch latest expenses from server"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingExpenses ? 'animate-spin text-indigo-600' : ''}`} />
                  <span>{isRefreshingExpenses ? 'Syncing...' : 'Refresh'}</span>
                </button>
              )}
            </>
          )}

          {activeTab === 'expenses' && currentRole !== 'Principal' && pendingFuelBillsCount > 0 && (
            <button
              type="button"
              disabled={isBatchScanningBills}
              onClick={handleBatchScanAttachedFuelBills}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl transition-colors shadow-xs cursor-pointer whitespace-nowrap"
              title="Use bill reader to extract pump price, fuel type & litres from attached fuel slips"
            >
              {isBatchScanningBills ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ScanText className="w-3.5 h-3.5" />
              )}
              <span>
                {isBatchScanningBills
                  ? 'Reading Fuel Bills...'
                  : `Read Attached Fuel Bills (${pendingFuelBillsCount})`}
              </span>
            </button>
          )}

          {activeTab === 'expenses' && currentRole !== 'Principal' && (
            <button
              onClick={handleOpenAddModal}
              className="flex items-center gap-1.5 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl transition-colors shadow-xs cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>+ Add Expense</span>
            </button>
          )}
        </div>
      </div>

      {/* =================================================================== */}
      {/* TAB 1: EXPENSES REGISTER & APPROVALS                                */}
      {/* =================================================================== */}
      {activeTab === 'expenses' && (
        <div className="space-y-4">
          {batchScanBanner && (
            <div
              className={`rounded-xl px-4 py-3 border text-xs flex items-center justify-between gap-3 ${
                batchScanBanner.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {batchScanBanner.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
                )}
                <span>{batchScanBanner.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setBatchScanBanner(null)}
                className="p-1 rounded hover:bg-black/5 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {/* Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-2xs flex items-center justify-between">
              <div>
                <span className="text-[11px] font-bold text-slate-400 uppercase">
                  Approved &amp; Paid Total ({selectedCampus === 'all' ? 'All' : selectedCampus})
                </span>
                <div className="text-xl font-bold text-slate-900 mt-0.5">
                  ₹{totalFilteredSpend.toLocaleString('en-IN')}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                  Cash: ₹{totalCashSpend.toLocaleString('en-IN')} • Online: ₹{totalOnlineSpend.toLocaleString('en-IN')}
                </div>
              </div>
              <span className="text-xs font-semibold text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-lg">
                {approvedExpenses.length} Approved
              </span>
            </div>

            <div className="bg-amber-50/70 rounded-xl p-4 border border-amber-200 shadow-2xs flex items-center justify-between">
              <div>
                <span className="text-[11px] font-bold text-amber-800 uppercase">Awaiting Admin Approval</span>
                <div className="text-xl font-bold text-amber-900 mt-0.5">{pendingExpensesCount}</div>
              </div>
              <button
                type="button"
                onClick={() =>
                  setSelectedApprovalStatus(
                    selectedApprovalStatus === 'Pending Approval' ? 'all' : 'Pending Approval'
                  )
                }
                className="text-xs font-bold text-amber-900 bg-amber-200/80 hover:bg-amber-300 px-3 py-1.5 rounded-lg cursor-pointer"
              >
                {selectedApprovalStatus === 'Pending Approval' ? 'Show All' : 'Filter Pending'}
              </button>
            </div>

            <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-2xs flex items-center justify-between">
              <div>
                <span className="text-[11px] font-bold text-slate-400 uppercase">Approval Rule Categories</span>
                <div className="text-xl font-bold text-slate-900 mt-0.5">
                  {expenseHeads.filter((h) => h.requiresApproval).length} / {expenseHeads.length}
                </div>
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setActiveTab('expense_heads')}
                  className="text-xs font-bold text-indigo-600 hover:underline cursor-pointer"
                >
                  Configure Categories →
                </button>
              )}
            </div>
          </div>

          {/* Expenses Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider">
                    <th className="py-3 px-4">Expense No &amp; Date</th>
                    <th className="py-3 px-3">Expense Category</th>
                    <th className="py-3 px-3">Vehicle</th>
                    <th className="py-3 px-3">Vendor &amp; Invoice</th>
                    <th className="py-3 px-3">Description</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 px-3 text-right">Amount</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        No expense records found matching criteria.
                      </td>
                    </tr>
                  ) : (
                    filteredExpenses.map((exp) => {
                      const status = exp.approvalStatus || 'Approved';
                      return (
                        <tr key={exp.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="py-3 px-4">
                            <div className="font-mono font-bold text-slate-900">{exp.expenseNo}</div>
                            <div className="text-slate-500 text-[11px] flex items-center gap-1 mt-0.5">
                              <Calendar className="w-3 h-3" />
                              <span>{exp.date}</span>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-800">
                              <Tag className="w-3 h-3" />
                              <span>{exp.category}</span>
                            </span>
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`font-mono font-semibold px-2 py-0.5 rounded-sm ${
                                exp.vehicleNumber && exp.vehicleNumber !== 'General'
                                  ? 'bg-indigo-50 text-indigo-900 border border-indigo-200'
                                  : 'bg-slate-100 text-slate-600'
                              }`}
                            >
                              {exp.vehicleNumber || 'General'}
                            </span>
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-semibold text-slate-900">{exp.vendorName}</div>
                            <div className="flex items-center gap-2 mt-0.5">
                              {exp.billNumber && (
                                <span className="text-[11px] text-slate-500 font-mono">
                                  Inv: {exp.billNumber}
                                </span>
                              )}
                              {exp.billPhoto && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewBill({
                                      title: `Bill — ${exp.expenseNo} (${exp.vendorName})`,
                                      url: exp.billPhoto!,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 hover:bg-amber-200 text-[10px] font-bold cursor-pointer"
                                >
                                  <Eye className="w-2.5 h-2.5" />
                                  <span>Bill</span>
                                </button>
                              )}
                              {exp.billPhoto &&
                                currentRole !== 'Principal' &&
                                String(exp.category || '').toLowerCase().includes('fuel') && (
                                  <button
                                    type="button"
                                    disabled={scanningRowId === exp.id || isBatchScanningBills}
                                    onClick={() => handleScanSingleExpenseRow(exp)}
                                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 hover:bg-indigo-200 disabled:opacity-50 text-[10px] font-bold cursor-pointer"
                                    title="Read fuel price & qty from attached bill"
                                  >
                                    {scanningRowId === exp.id ? (
                                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                    ) : (
                                      <ScanText className="w-2.5 h-2.5" />
                                    )}
                                    <span>{exp.billScannedAt ? 'Re-read' : 'Read Bill'}</span>
                                  </button>
                                )}
                            </div>
                          </td>
                          <td className="py-3 px-3 text-slate-700 max-w-xs">
                            <div>{exp.narration}</div>
                            {(Number(exp.fuelLitres) > 0 || Number(exp.fuelRate) > 0) && (
                              <div className="text-[11px] font-mono font-bold text-emerald-700 mt-0.5">
                                {exp.fuelType || inferFuelTypeFromText(exp.narration) || 'Fuel'}
                                {Number(exp.fuelLitres) > 0
                                  ? ` · ${Number(exp.fuelLitres).toFixed(2)} ${exp.fuelType === 'CNG' ? 'kg' : 'L'}`
                                  : ''}
                                {Number(exp.fuelRate) > 0
                                  ? ` @ ₹${Number(exp.fuelRate).toFixed(2)}/${exp.fuelType === 'CNG' ? 'kg' : 'L'}`
                                  : ''}
                              </div>
                            )}
                            {sanitizeBillExtractedSummary(exp.billExtractedSummary) && (
                              <div
                                className="text-[10px] text-indigo-700 mt-0.5 truncate"
                                title={sanitizeBillExtractedSummary(exp.billExtractedSummary)}
                              >
                                Bill OCR: {sanitizeBillExtractedSummary(exp.billExtractedSummary)}
                              </div>
                            )}
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              Mode: {exp.paymentMode} • By {exp.recordedBy}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <span
                              className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
                                status === 'Approved'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : status === 'Pending Approval'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {status === 'Approved' ? 'Approved (Paid)' : status}
                            </span>
                          </td>
                          <td className="py-3 px-3 text-right font-mono font-bold text-slate-900 text-sm">
                            ₹{exp.amount.toLocaleString('en-IN')}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {status === 'Pending Approval' && isAdmin && onUpdateExpenseApproval && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateExpenseApproval(exp.id, {
                                        status: 'Approved',
                                        approvedBy: 'Admin',
                                      })
                                    }
                                    className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                    title="Approve & Proceed for Payment"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>Approve</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateExpenseApproval(exp.id, {
                                        status: 'Rejected',
                                        approvedBy: 'Admin',
                                        rejectionReason: 'Rejected by Admin',
                                      })
                                    }
                                    className="px-2.5 py-1 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                                    title="Reject Expense"
                                  >
                                    <Ban className="w-3 h-3" />
                                    <span>Reject</span>
                                  </button>
                                </>
                              )}
                              {isAdmin && onUpdateExpense && (
                                <button
                                  type="button"
                                  onClick={() => handleOpenEditModal(exp)}
                                  className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                                  title="Edit Expense Bill (Admin Only)"
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                              )}
                              {isAdmin && onDeleteExpense && (
                                <button
                                  type="button"
                                  onClick={() => setExpenseToDelete(exp)}
                                  className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                                  title="Delete Expense (Reason Required)"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: EXPENSE CATEGORIES & APPROVAL RULE CONFIGURATION             */}
      {/* =================================================================== */}
      {activeTab === 'expense_heads' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left: Add Expense Category Form with Approval Checkbox (Admin Only) */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4 h-fit">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900">
                {editingHead ? 'Edit Expense Category' : 'Add Expense Type / Category'}
              </h3>
              {editingHead && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingHead(null);
                    setNewHeadName('');
                    setNewHeadDesc('Direct Expense');
                    setNewHeadRequiresApproval(false);
                    setHeadError(null);
                  }}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            {!isAdmin ? (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-center gap-2">
                <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                <span>Only Admin can create or modify Expense Categories.</span>
              </div>
            ) : (
              <>
                {headError && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
                    {headError}
                  </div>
                )}
                {headSuccess && (
                  <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
                    {headSuccess}
                  </div>
                )}

                <form onSubmit={handleCreateExpenseHead} className="space-y-3.5 text-xs">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Expense Category Name *
                    </label>
                    <input
                      type="text"
                      required
                      value={newHeadName}
                      onChange={(e) => setNewHeadName(e.target.value)}
                      placeholder="e.g. Rental Due to Breakdown/Other"
                      className="w-full p-2.5 border border-slate-300 rounded-xl text-xs"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      Accounting Classification
                    </label>
                    <select
                      value={newHeadDesc}
                      onChange={(e) => setNewHeadDesc(e.target.value)}
                      className="w-full p-2.5 border border-slate-300 rounded-xl text-xs bg-white font-semibold"
                    >
                      <option value="Direct Expense">Direct Fleet Expense</option>
                      <option value="Indirect Expense">Indirect / Operational Expense</option>
                    </select>
                  </div>

                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                    <label className="flex items-start gap-2.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newHeadRequiresApproval}
                        onChange={(e) => setNewHeadRequiresApproval(e.target.checked)}
                        className="mt-0.5 rounded accent-slate-900"
                      />
                      <div>
                        <div className="font-bold text-slate-900">
                          Require Admin Approval for this Category
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5">
                          If checked, all expenses in this category are sent to Admin for approval before payment &amp; ledger posting. If unchecked, entries are directly accepted.
                        </div>
                      </div>
                    </label>
                  </div>

                  <button
                    type="submit"
                    disabled={isSavingHead}
                    className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-bold rounded-xl shadow-xs cursor-pointer"
                  >
                    {isSavingHead
                      ? 'Saving Category...'
                      : editingHead
                      ? 'Update Expense Category'
                      : 'Save Expense Category'}
                  </button>
                </form>
              </>
            )}
          </div>

          {/* Right: Expense Categories List with Approval Toggle */}
          <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">
                Configured Expense Categories ({expenseHeads.length})
              </h3>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider">
                    <th className="py-3 px-4">Expense Category</th>
                    <th className="py-3 px-3">Type</th>
                    <th className="py-3 px-3">Admin Approval Required?</th>
                    <th className="py-3 px-3">Entries</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expenseHeads.map((h) => {
                    const count = expenses.filter((e) => e.category === h.name).length;
                    return (
                      <tr key={h.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4 font-bold text-slate-900">{h.name}</td>
                        <td className="py-3 px-3 text-slate-600">{h.category}</td>
                        <td className="py-3 px-3">
                          <label className="inline-flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={!!h.requiresApproval}
                              disabled={!isAdmin}
                              onChange={() => handleToggleHeadApproval(h)}
                              className="rounded accent-amber-600"
                            />
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                h.requiresApproval
                                  ? 'bg-amber-100 text-amber-900'
                                  : 'bg-emerald-100 text-emerald-800'
                              }`}
                            >
                              {h.requiresApproval ? 'Approval Required' : 'Direct Acceptance'}
                            </span>
                          </label>
                        </td>
                        <td className="py-3 px-3 font-mono font-bold text-slate-700">{count}</td>
                        <td className="py-3 px-4 text-right">
                          {isAdmin && (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingHead(h);
                                  setNewHeadName(h.name);
                                  setNewHeadDesc(h.category || 'Direct Expense');
                                  setNewHeadRequiresApproval(!!h.requiresApproval);
                                  setHeadError(null);
                                  setHeadSuccess(null);
                                }}
                                className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50 cursor-pointer"
                                title="Edit Expense Category"
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  setHeadError(null);
                                  setHeadSuccess(null);
                                  try {
                                    await onDeleteExpenseHead(h.id);
                                  } catch (err: any) {
                                    setHeadError(err.message || 'Failed to delete Expense Category');
                                  }
                                }}
                                className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 cursor-pointer"
                                title="Delete Expense Category"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Expense Modal */}
      {isModalOpen && (
        <div
          ref={modalOverlayRef}
          className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/60 backdrop-blur-xs p-2.5 sm:p-4 overflow-y-auto"
        >
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-xl border border-slate-200 flex flex-col max-h-[92dvh] sm:max-h-[90vh] my-auto overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5 shrink-0 bg-white">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-amber-500 text-slate-950 flex items-center justify-center font-bold shrink-0">
                  <IndianRupee className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {editingExpense
                      ? `Edit Expense Bill — ${editingExpense.expenseNo}`
                      : 'Record Transport Expense'}
                  </h3>
                  {editingExpense && (
                    <p className="text-[10px] text-slate-500">
                      Saving updates Cash/Bank balance, Journal Voucher &amp; Vehicle Log Book automatically.
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsModalOpen(false);
                  setEditingExpense(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddSubmit} className="flex flex-col flex-1 min-h-0 text-xs">
              <div
                ref={modalBodyRef}
                className="p-4 sm:p-5 space-y-4 overflow-y-auto flex-1 overscroll-contain"
              >
              {expenseFormError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  {expenseFormError}
                </div>
              )}

              {!lockedCampus && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Campus *</label>
                    <select
                      value={expenseCampus}
                      onChange={(e) => setExpenseCampus(e.target.value as ResolvedCampus)}
                      className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 font-semibold text-slate-800"
                    >
                      <option value="Sr">Senior Campus (Sr)</option>
                      <option value="Jr">Junior Campus (Jr)</option>
                    </select>
                  </div>
                  {editingExpense && isAdmin && (
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Approval Status *
                      </label>
                      <select
                        value={editApprovalStatus}
                        onChange={(e) =>
                          setEditApprovalStatus(
                            e.target.value as 'Approved' | 'Pending Approval' | 'Rejected'
                          )
                        }
                        className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 font-semibold text-slate-800"
                      >
                        <option value="Approved">Approved (Paid &amp; Posted)</option>
                        <option value="Pending Approval">Pending Admin Approval</option>
                        <option value="Rejected">Rejected (Excluded from Balances)</option>
                      </select>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-semibold text-slate-700">Expense Category *</label>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => setShowInlineHeadCreator((prev) => !prev)}
                        className="text-[10px] font-bold text-amber-700 hover:underline cursor-pointer"
                      >
                        {showInlineHeadCreator ? 'Cancel' : '+ New Category'}
                      </button>
                    )}
                  </div>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 font-semibold text-slate-800"
                  >
                    {category &&
                      !expenseHeads.some((h) => h.name === category) && (
                        <option value={category}>{category}</option>
                      )}
                    {expenseHeads.map((h) => (
                      <option key={h.id} value={h.name}>
                        {h.name} {h.requiresApproval ? '(Approval Req.)' : '(Direct)'}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Select Vehicle (Syncs to Log Book &amp; Ledger)
                  </label>
                  <select
                    value={vehicleNumber}
                    onChange={(e) => {
                      const val = e.target.value;
                      setVehicleNumber(val);
                      const v = vehicles.find((veh) => veh.registrationNumber === val);
                      if (v) {
                        setDriverName(v.assignedDriverName || '');
                        const ft = v.fuelType || 'Diesel';
                        setFuelTypeFed(ft);
                        const cfgRate = getRateForFuelType(config?.fuelRates, ft);
                        setFuelRateInput(cfgRate > 0 ? String(cfgRate) : '');
                        if (cfgRate > 0 && Number(amount) > 0) {
                          setFuelLitres(String(Math.round((Number(amount) / cfgRate) * 100) / 100));
                        }
                      } else {
                        setDriverName('');
                      }
                      setOdometerReading('');
                    }}
                    className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 font-mono font-bold text-slate-900"
                  >
                    <option value="General">General (All Fleet)</option>
                    {vehicleNumber &&
                      vehicleNumber !== 'General' &&
                      !vehicles.some((v) => v.registrationNumber === vehicleNumber) && (
                        <option value={vehicleNumber}>{vehicleNumber}</option>
                      )}
                    {vehicles.map((v) => (
                      <option key={v.id} value={v.registrationNumber}>
                        {v.registrationNumber} ({v.type} · {v.fuelType || 'Diesel'})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {vehicleNumber !== 'General' && (
                <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-bold text-indigo-950 mb-1 text-[11px]">
                        Assigned Driver (Auto)
                      </label>
                      <input
                        type="text"
                        value={driverName}
                        onChange={(e) => setDriverName(e.target.value)}
                        placeholder="Driver Name"
                        className="w-full p-2 rounded-lg border border-indigo-200 bg-white text-xs font-bold text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-indigo-950 mb-1 text-[11px]">
                        Current Odometer (km)
                      </label>
                      <input
                        type="number"
                        min="0"
                        value={odometerReading}
                        onChange={(e) => setOdometerReading(e.target.value)}
                        placeholder="Optional"
                        className="w-full p-2 rounded-lg border border-indigo-200 bg-white text-xs font-mono font-bold text-slate-900"
                      />
                    </div>
                  </div>

                  {String(category || '').toLowerCase().includes('fuel') && (
                    <div className="pt-2 border-t border-indigo-200/70 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block font-bold text-indigo-950 mb-1 text-[11px]">
                            Fuel Fed in Vehicle *
                          </label>
                          <select
                            value={fuelTypeFed}
                            onChange={(e) => {
                              const nextFt = e.target.value as any;
                              setFuelTypeFed(nextFt);
                              const cfgRate = getRateForFuelType(config?.fuelRates, nextFt);
                              if (cfgRate > 0) {
                                setFuelRateInput(String(cfgRate));
                                if (Number(amount) > 0) {
                                  setFuelLitres(
                                    String(Math.round((Number(amount) / cfgRate) * 100) / 100)
                                  );
                                }
                              }
                            }}
                            className="w-full p-2 rounded-lg border border-indigo-200 bg-white text-xs font-bold text-slate-900"
                          >
                            <option value="Diesel">Diesel (Litres)</option>
                            <option value="Petrol">Petrol (Litres)</option>
                            <option value="CNG">CNG (Kg)</option>
                          </select>
                        </div>
                        <div>
                          <label className="block font-bold text-indigo-950 mb-1 text-[11px]">
                            Pump Rate ({fuelTypeFed === 'CNG' ? '₹/kg' : '₹/L'})
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={fuelRateInput}
                            onChange={(e) => {
                              const nextRate = e.target.value;
                              setFuelRateInput(nextRate);
                              if (Number(nextRate) > 0 && Number(amount) > 0) {
                                setFuelLitres(
                                  String(Math.round((Number(amount) / Number(nextRate)) * 100) / 100)
                                );
                              }
                            }}
                            placeholder="Chainpur pump rate"
                            className="w-full p-2 rounded-lg border border-indigo-200 bg-white text-xs font-mono font-bold text-slate-900"
                          />
                        </div>
                        <div>
                          <label className="block font-bold text-indigo-950 mb-1 text-[11px]">
                            Fuel Qty ({fuelTypeFed === 'CNG' ? 'kg' : 'Litres'})
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={fuelLitres}
                            onChange={(e) => setFuelLitres(e.target.value)}
                            placeholder="Exact bill qty or auto"
                            className="w-full p-2 rounded-lg border border-indigo-200 bg-white text-xs font-mono font-bold text-emerald-800"
                          />
                        </div>
                      </div>
                      <p className="text-[11px] text-indigo-900/80">
                        Qty is taken directly from bill qty above, or calculated as Amount ÷ Chainpur/Siwan pump rate for {fuelTypeFed}. Saved rates (Chainpur 841203): Diesel{' '}
                        <strong>
                          {config?.fuelRates?.Diesel ? `₹${config.fuelRates.Diesel}/L` : 'Not set'}
                        </strong>{' '}
                        · Petrol{' '}
                        <strong>
                          {config?.fuelRates?.Petrol ? `₹${config.fuelRates.Petrol}/L` : 'Not set'}
                        </strong>{' '}
                        · CNG{' '}
                        <strong>
                          {config?.fuelRates?.CNG ? `₹${config.fuelRates.CNG}/kg` : 'Not set'}
                        </strong>
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* Approval Policy Indicator */}
              {!editingExpense && (
                <div
                  className={`p-2.5 rounded-xl border flex items-center justify-between text-[11px] font-semibold ${
                    categoryNeedsApproval
                      ? 'bg-amber-50 border-amber-200 text-amber-900'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  }`}
                >
                  <span className="flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    {categoryNeedsApproval
                      ? 'Admin Approval Required: Entry will be sent to Admin before payment & ledger posting.'
                      : 'Direct Acceptance Category: Entry will be accepted and posted to ledgers immediately.'}
                  </span>
                </div>
              )}

              {showInlineHeadCreator && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
                  <div className="font-bold text-amber-950 text-[11px]">
                    Create New Expense Category
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newHeadName}
                      onChange={(e) => setNewHeadName(e.target.value)}
                      placeholder="Category name"
                      className="flex-1 p-2 rounded-lg border border-amber-300 bg-white text-xs"
                    />
                    <button
                      type="button"
                      disabled={isSavingHead}
                      onClick={handleCreateExpenseHead}
                      className="px-3 py-1.5 bg-slate-900 text-white font-bold rounded-lg text-xs cursor-pointer disabled:opacity-50"
                    >
                      {isSavingHead ? 'Saving...' : 'Add'}
                    </button>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer text-[11px] font-semibold text-amber-900">
                    <input
                      type="checkbox"
                      checked={newHeadRequiresApproval}
                      onChange={(e) => setNewHeadRequiresApproval(e.target.checked)}
                    />
                    <span>Require Admin Approval for this category</span>
                  </label>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Amount (₹) *
                  </label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="any"
                    placeholder="e.g. 2500"
                    value={amount}
                    onChange={(e) => {
                      const nextAmt = e.target.value;
                      setAmount(nextAmt);
                      if (
                        vehicleNumber !== 'General' &&
                        String(category || '').toLowerCase().includes('fuel') &&
                        Number(nextAmt) > 0 &&
                        Number(fuelRateInput) > 0
                      ) {
                        setFuelLitres(
                          String(Math.round((Number(nextAmt) / Number(fuelRateInput)) * 100) / 100)
                        );
                      }
                    }}
                    className="w-full p-2.5 rounded-xl border border-slate-200 font-mono font-bold text-slate-900"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Payment Mode *
                  </label>
                  <select
                    value={paymentMode}
                    onChange={(e) => setPaymentMode(e.target.value as ExpenseRecord['paymentMode'])}
                    className="w-full p-2.5 rounded-xl border border-slate-200 bg-slate-50 font-semibold text-slate-800"
                  >
                    <option value="Cash">Cash</option>
                    <option value="UPI">UPI</option>
                    <option value="Bank">Bank Transfer</option>
                    <option value="Fuel Advance">Fuel Advance</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1 flex items-center justify-between">
                    <span>Date *</span>
                    {!isAdmin && <Lock className="w-3 h-3 text-slate-400" />}
                  </label>
                  <input
                    type="date"
                    required
                    value={isAdmin ? expenseDate : todayStr}
                    disabled={!isAdmin}
                    onChange={(e) => setExpenseDate(e.target.value)}
                    className={`w-full p-2.5 rounded-xl border font-mono ${
                      isAdmin
                        ? 'border-slate-200 bg-white text-slate-900'
                        : 'border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed'
                    }`}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Vendor / Payee Name *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Indian Oil / Auto Workshop"
                    value={vendorName}
                    onChange={(e) => setVendorName(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Invoice / Bill Number
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. INV-9942"
                    value={billNumber}
                    onChange={(e) => setBillNumber(e.target.value)}
                    className="w-full p-2.5 rounded-xl border border-slate-200 font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Description / Narration *
                </label>
                <textarea
                  rows={2}
                  required
                  placeholder="Enter details..."
                  value={narration}
                  onChange={(e) => setNarration(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-slate-200"
                />
              </div>

              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-2">
                <label className="block font-bold text-slate-700">
                  Attach Bill / Voucher Photo
                </label>
                <div className="flex flex-wrap items-center gap-2.5">
                  <label className="flex items-center gap-1.5 px-3 py-2 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-xl text-xs font-bold cursor-pointer shadow-2xs">
                    <Upload className="w-3.5 h-3.5 text-amber-600" />
                    <span>
                      {billPhoto && !removeExistingBill ? 'Replace Bill Photo' : 'Upload Bill Photo'}
                    </span>
                    <input
                      type="file"
                      accept="image/*,.pdf"
                      onChange={handleBillPhotoUpload}
                      className="hidden"
                    />
                  </label>
                  {billPhoto && !removeExistingBill && (
                    <>
                      <span className="text-[11px] text-emerald-700 font-semibold truncate">
                        ✓ {billFileName || 'Bill Attached'}
                      </span>
                      <button
                        type="button"
                        onClick={() => runReadBillInModal()}
                        disabled={isReadingBillModal}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50 text-[11px] font-bold cursor-pointer"
                      >
                        {isReadingBillModal ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <ScanText className="w-3 h-3" />
                        )}
                        <span>{isReadingBillModal ? 'Reading Bill...' : 'Read Price & Qty from Bill'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setPreviewBill({
                            title: editingExpense
                              ? `Bill — ${editingExpense.expenseNo}`
                              : 'Bill Preview',
                            url: billPhoto,
                          })
                        }
                        className="px-2 py-1 rounded-lg bg-amber-100 text-amber-900 hover:bg-amber-200 text-[11px] font-bold cursor-pointer"
                      >
                        View
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBillPhoto('');
                          setBillFileName('');
                          setBillReadStatus(null);
                          setRemoveExistingBill(true);
                        }}
                        className="px-2 py-1 rounded-lg bg-rose-50 text-rose-700 hover:bg-rose-100 text-[11px] font-semibold cursor-pointer"
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
                {isReadingBillModal && (
                  <div className="text-[11px] text-indigo-700 font-semibold flex items-center gap-1.5 pt-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Reading fuel type, pump rate (₹/L), quantity &amp; vendor from attached bill...</span>
                  </div>
                )}
                {!isReadingBillModal && billReadStatus && (
                  <div
                    className={`p-2 rounded-lg border text-[11px] font-medium flex items-start gap-2 ${
                      billReadStatus.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : billReadStatus.type === 'warning'
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-rose-50 border-rose-200 text-rose-800'
                    }`}
                  >
                    {billReadStatus.type === 'success' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    )}
                    <div className="flex-1 space-y-1">
                      <div>{billReadStatus.message}</div>
                      {onUpdateConfig &&
                        billReadStatus.extraction?.ratePerUnit &&
                        billReadStatus.extraction.fuelType !== 'Unknown' && (
                          <label className="inline-flex items-center gap-1.5 text-[10px] font-bold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={saveExtractedRateToConfig}
                              onChange={(e) => setSaveExtractedRateToConfig(e.target.checked)}
                              className="rounded accent-emerald-600"
                            />
                            <span>
                              Update saved Chainpur {billReadStatus.extraction.fuelType} rate to ₹
                              {billReadStatus.extraction.ratePerUnit} on Save
                            </span>
                          </label>
                        )}
                    </div>
                  </div>
                )}
              </div>

              </div>

              <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-slate-100 bg-slate-50/80 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false);
                    setEditingExpense(null);
                  }}
                  className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-slate-600 font-semibold hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting
                    ? 'Saving...'
                    : editingExpense
                    ? 'Save Changes & Recalculate'
                    : categoryNeedsApproval
                    ? 'Submit for Admin Approval'
                    : 'Save & Post Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bill Preview Modal */}
      {previewBill && (
        <div className="fixed inset-0 z-50 bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-xl w-full p-5 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h4 className="font-bold text-slate-900 text-sm">{previewBill.title}</h4>
              <button
                onClick={() => setPreviewBill(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="bg-slate-100 rounded-2xl p-4 flex items-center justify-center max-h-[65vh] overflow-auto">
              {previewBill.url.startsWith('data:application/pdf') || /\.pdf(\?|$)/i.test(previewBill.url) ? (
                <iframe
                  src={previewBill.url}
                  title={previewBill.title}
                  className="w-full h-[55vh] rounded-lg bg-white border border-slate-200"
                />
              ) : (
                <img
                  src={previewBill.url}
                  alt={previewBill.title}
                  className="max-w-full max-h-[55vh] object-contain rounded-lg shadow-sm"
                />
              )}
            </div>
          </div>
        </div>
      )}
      <DeleteReasonModal
        target={
          expenseToDelete
            ? {
                entityType: 'Expense',
                id: expenseToDelete.id,
                referenceNo: expenseToDelete.expenseNo,
                title: expenseToDelete.vendorName || expenseToDelete.narration || 'Expense Entry',
                subtitle: `${expenseToDelete.category}${
                  expenseToDelete.vehicleNumber ? ` (${expenseToDelete.vehicleNumber})` : ''
                }`,
                date: expenseToDelete.date,
                paymentMode: expenseToDelete.paymentMode,
                amount: expenseToDelete.amount,
                campus: expenseToDelete.campus === 'Jr' ? 'Junior (Jr)' : 'Senior (Sr)',
                warningText:
                  'Deleting this expense removes its linked journal voucher and restores the selected Cash/Bank balance.',
              }
            : null
        }
        isDeleting={isDeletingExpense}
        onClose={() => {
          if (!isDeletingExpense) setExpenseToDelete(null);
        }}
        onConfirm={async (reason) => {
          if (!expenseToDelete || !onDeleteExpense) return;
          setIsDeletingExpense(true);
          try {
            await onDeleteExpense(expenseToDelete.id, reason);
            setExpenseToDelete(null);
          } finally {
            setIsDeletingExpense(false);
          }
        }}
      />
    </div>
  );
};
