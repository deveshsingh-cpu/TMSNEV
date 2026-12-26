import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Sidebar, NavItemKey } from './components/Sidebar.js';
import { DashboardView } from './components/views/DashboardView.js';
import { MastersView } from './components/views/MastersView.js';
import { MembersView } from './components/views/MembersView.js';
import { VehiclesView } from './components/views/VehiclesView.js';
import { RoutesView } from './components/views/RoutesView.js';
import { DailyOperationsView } from './components/views/DailyOperationsView.js';
import { FeesView } from './components/views/FeesView.js';
import { ExpensesView } from './components/views/ExpensesView.js';
import { StaffView } from './components/views/StaffView.js';
import { ResumesView } from './components/views/ResumesView.js';
import { AccountsView } from './components/views/AccountsView.js';
import { ReportsView } from './components/views/ReportsView.js';
import { SetupView } from './components/views/SetupView.js';
import { LoginView } from './components/views/LoginView.js';
import { PublicWebsiteView } from './components/views/PublicWebsiteView.js';
import {
  api,
  ReportsSummary,
  SheetsStatus,
  subscribeToBootstrapUpdates,
  getLastMutationBootstrapAt,
  getCachedBootstrap,
  patchCachedBootstrap,
} from './services/api.js';
import {
  SchoolConfig,
  CampusMaster,
  MemberTypeMaster,
  TripMaster,
  DesignationMaster,
  Village,
  TransportStop,
  Vehicle,
  Route,
  ScheduledService,
  StudentMember,
  Employee,
  CandidateResume,
  DailyTrip,
  TripAttendanceRecord,
  FeeInvoice,
  FeeReceipt,
  WarningLetter,
  ExpenseRecord,
  ExpenseHead,
  IncomeHead,
  IncomeRecord,
  OdometerLog,
  FuelAdvanceAndPurchase,
  MaintenanceRequest,
  AccountHead,
  JournalVoucher,
  DashboardSummary,
  FeeFollowUpRecord,
  DisciplineRecord,
  VehicleAssignmentRecord,
  StaffAttendanceRecord,
  StaffAttendanceStatus,
  StaffAdvanceRecord,
  StaffPayrollRecord,
  HolidayRecord,
  SystemUser,
  UserRole,
  MemberLifecycleRequest,
  SessionMonthCode,
  AbsenteeCallRecord,
  MemberComplaintRecord,
} from './types/index.js';
import {
  Bus,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  Shield,
  LogOut,
  KeyRound,
  UserCheck,
  Smartphone,
  Download,
  Copy,
  Check,
  ExternalLink,
  X,
  QrCode,
  AlertTriangle,
  BellRing,
  ArrowRight,
  ArrowLeft,
  Home,
  Loader2,
} from 'lucide-react';
import {
  AttendanceChangeRequest,
  AttendanceAcknowledgement,
  MemberAttendanceDiscrepancyItem,
  analyzeAttendanceForDate,
  getPreviousWorkingDate,
  loadAttendanceChangeRequests,
  saveAttendanceChangeRequests,
  loadAttendanceAcknowledgements,
  saveAttendanceAcknowledgements,
} from './utils/attendanceAlerts.js';
import { normalizeCampus } from './utils/campus.js';

const AUTH_STORAGE_KEY = 'tms_authenticated_user_v2';

export function App() {
  const [currentUser, setCurrentUser] = useState<SystemUser | null>(() => {
    try {
      const saved = localStorage.getItem(AUTH_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.username && parsed.role) {
          if (
            parsed.id === 'usr-principal' ||
            String(parsed.username).trim().toLowerCase() === 'principal'
          ) {
            const fixed: SystemUser = {
              ...parsed,
              role: 'Principal',
              campus: 'All Campuses',
            };
            try {
              localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(fixed));
            } catch {
              // ignore storage errors
            }
            return fixed;
          }
          return parsed;
        }
      }
    } catch {
      // ignore storage errors
    }
    return null;
  });

  const [activeNav, setActiveNav] = useState<NavItemKey>('dashboard');
  const [activeSubTab, setActiveSubTab] = useState<string>('');
  const [navHistory, setNavHistory] = useState<Array<{ navKey: NavItemKey; subTab: string }>>([]);
  const [memberProfileOpenedExternally, setMemberProfileOpenedExternally] = useState<boolean>(false);
  const [unauthScreen, setUnauthScreen] = useState<'public_website' | 'transport_login'>('public_website');
  const [loading, setLoading] = useState<boolean>(() => !getCachedBootstrap());
  const [error, setError] = useState<string | null>(null);
  const [isShowingOfflineCache, setIsShowingOfflineCache] = useState<boolean>(false);
  const [isRefreshingExpenses, setIsRefreshingExpenses] = useState<boolean>(false);
  const [isRefreshingData, setIsRefreshingData] = useState<boolean>(false);
  const lastLiveSyncAtRef = useRef<number>(0);
  const syncInFlightRef = useRef<Promise<void> | null>(null);
  const attendanceBackfilledRef = useRef<boolean>(false);

  // Android PWA / APK Installer State
  const [deferredPrompt, setDeferredPrompt] = useState<any>(() =>
    typeof window !== 'undefined' ? (window as any).__deferredPwaPrompt || null : null
  );
  const [isAndroidModalOpen, setIsAndroidModalOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('install') === 'apk';
  });
  const [isAppInstalled, setIsAppInstalled] = useState<boolean>(false);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true;
    setIsAppInstalled(isStandalone);

    if ((window as any).__deferredPwaPrompt) {
      setDeferredPrompt((window as any).__deferredPwaPrompt);
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      (window as any).__deferredPwaPrompt = e;
      setDeferredPrompt(e);
    };
    const handleGlobalPromptReady = () => {
      if ((window as any).__deferredPwaPrompt) {
        setDeferredPrompt((window as any).__deferredPwaPrompt);
      }
    };
    const handleAppInstalled = () => {
      (window as any).__deferredPwaPrompt = null;
      setIsAppInstalled(true);
      setDeferredPrompt(null);
      setIsAndroidModalOpen(false);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('pwa-prompt-ready', handleGlobalPromptReady);
    window.addEventListener('appinstalled', handleAppInstalled);
    window.addEventListener('pwa-app-installed', handleAppInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('pwa-prompt-ready', handleGlobalPromptReady);
      window.removeEventListener('appinstalled', handleAppInstalled);
      window.removeEventListener('pwa-app-installed', handleAppInstalled);
    };
  }, []);

  const handleInstallAndroidApp = async () => {
    const promptEvent = deferredPrompt || (window as any).__deferredPwaPrompt;
    if (promptEvent) {
      try {
        await promptEvent.prompt();
        const choiceResult = await promptEvent.userChoice;
        if (choiceResult?.outcome === 'accepted') {
          (window as any).__deferredPwaPrompt = null;
          setDeferredPrompt(null);
          setIsAndroidModalOpen(false);
        }
        return;
      } catch {
        // Fall through to modal if prompt failed
      }
    }
    setIsAndroidModalOpen(true);
  };

  const activeRole: UserRole = currentUser?.role || 'Admin';
  const isAdmin = activeRole === 'Admin';
  const isPrincipal = activeRole === 'Principal';

  // Cross-view deep links
  const [externalOpenMemberId, setExternalOpenMemberId] = useState<string | null>(null);
  const [externalOpenMemberTab, setExternalOpenMemberTab] = useState<string | null>(null);
  const [preselectedFeeMemberId, setPreselectedFeeMemberId] = useState<string | null>(null);
  const [externalTargetRoute, setExternalTargetRoute] = useState<{
    routeId: string;
    date: string;
    mode: 'arrival' | 'departure';
  } | null>(null);

  // Attendance Change Requests & Acknowledgements (persisted in localStorage + state)
  const [attendanceChangeRequests, setAttendanceChangeRequests] = useState<
    AttendanceChangeRequest[]
  >(() => loadAttendanceChangeRequests());
  const [attendanceAcknowledgements, setAttendanceAcknowledgements] = useState<
    AttendanceAcknowledgement[]
  >(() => loadAttendanceAcknowledgements());
  const [isStartupAttendancePopupDismissed, setIsStartupAttendancePopupDismissed] =
    useState<boolean>(false);
  const [startupPopupTab, setStartupPopupTab] = useState<'today_partial' | 'yesterday_audit'>(
    'today_partial'
  );
  const [startupChangeReqModal, setStartupChangeReqModal] = useState<{
    item: MemberAttendanceDiscrepancyItem;
    shift: 'arrival' | 'departure';
    requestedStatus: 'Present' | 'Absent' | 'Leave';
    reason: string;
  } | null>(null);
  const [isStartupBatchSaving, setIsStartupBatchSaving] = useState<boolean>(false);
  const [hasLiveAttendanceSettled, setHasLiveAttendanceSettled] = useState<boolean>(false);

  // Core Masters & State (Hydrated once from localStorage cache if available)
  const initialBoot = useMemo(() => getCachedBootstrap(), []);
  const hasLoadedDataRef = useRef<boolean>(
    Boolean(
      (initialBoot?.students && initialBoot.students.length > 0) ||
        (initialBoot?.expenses && initialBoot.expenses.length > 0)
    )
  );
  const didInitStartupRef = useRef<boolean>(false);
  const appMountedAtRef = useRef<number>(Date.now());
  const [config, setConfig] = useState<SchoolConfig>(
    initialBoot?.masters?.config || {
      schoolName: 'Narendra Edu Valley',
      tagline: 'The Future Begins Here..',
      academicYear: '2026-2027',
      currentAcademicSession: '2026-2027',
      address: 'Nayagaon , Chainpur , Siwan , Bihar -841203',
      phone: '+91 7050421421',
      email: 'narendra.eduvalley@gmail.com',
      lateFeePerDay: 10,
      autoSuspendAfterMonths: 2,
    }
  );
  const [campuses, setCampuses] = useState<CampusMaster[]>(initialBoot?.masters?.campuses || []);
  const [memberTypes, setMemberTypes] = useState<MemberTypeMaster[]>(
    initialBoot?.masters?.memberTypes || []
  );
  const [classes, setClasses] = useState<string[]>(initialBoot?.masters?.classes || []);
  const [sections, setSections] = useState<string[]>(initialBoot?.masters?.sections || []);
  const [trips, setTrips] = useState<TripMaster[]>(initialBoot?.masters?.trips || []);
  const [designations, setDesignations] = useState<DesignationMaster[]>(
    initialBoot?.masters?.designations || []
  );
  const [users, setUsers] = useState<SystemUser[]>(initialBoot?.masters?.users || []);
  const [villages, setVillages] = useState<Village[]>(initialBoot?.masters?.villages || []);
  const [stops, setStops] = useState<TransportStop[]>(() =>
    (initialBoot?.masters?.villages || []).flatMap((v: Village) =>
      (v.stops || []).map((s: TransportStop) => ({ ...s, villageName: v.name }))
    )
  );
  const [vehicles, setVehicles] = useState<Vehicle[]>(initialBoot?.masters?.vehicles || []);
  const [routes, setRoutes] = useState<Route[]>(initialBoot?.masters?.routes || []);
  const [services, setServices] = useState<ScheduledService[]>(initialBoot?.services || []);

  // Operational Entities
  const [students, setStudents] = useState<StudentMember[]>(initialBoot?.students || []);
  const [employees, setEmployees] = useState<Employee[]>(initialBoot?.employees || []);
  const [resumes, setResumes] = useState<CandidateResume[]>(initialBoot?.resumes || []);
  const [dailyTrips, setDailyTrips] = useState<DailyTrip[]>(initialBoot?.trips || []);
  const [attendanceRecords, setAttendanceRecords] = useState<TripAttendanceRecord[]>(
    initialBoot?.attendance || []
  );
  const [selectedTripId, setSelectedTripId] = useState<string>(
    initialBoot?.trips?.[0]?.id || ''
  );
  const [invoices, setInvoices] = useState<FeeInvoice[]>(initialBoot?.invoices || []);
  const [receipts, setReceipts] = useState<FeeReceipt[]>(initialBoot?.receipts || []);
  const [warningLetters, setWarningLetters] = useState<WarningLetter[]>(
    initialBoot?.warningLetters || []
  );
  const [expenses, setExpenses] = useState<ExpenseRecord[]>(initialBoot?.expenses || []);
  const [expenseHeads, setExpenseHeads] = useState<ExpenseHead[]>(
    initialBoot?.expenseHeads || []
  );
  const [incomeHeads, setIncomeHeads] = useState<IncomeHead[]>(initialBoot?.incomeHeads || []);
  const [otherIncomes, setOtherIncomes] = useState<IncomeRecord[]>(initialBoot?.incomes || []);
  const [odometerLogs, setOdometerLogs] = useState<OdometerLog[]>(
    initialBoot?.odometerLogs || []
  );
  const [fuelRecords, setFuelRecords] = useState<FuelAdvanceAndPurchase[]>(
    initialBoot?.fuelAdvances || []
  );
  const [maintenance, setMaintenance] = useState<MaintenanceRequest[]>(
    initialBoot?.maintenance || []
  );
  const [accounts, setAccounts] = useState<AccountHead[]>(initialBoot?.accounts || []);
  const [vouchers, setVouchers] = useState<JournalVoucher[]>(initialBoot?.vouchers || []);
  const [feeFollowUps, setFeeFollowUps] = useState<FeeFollowUpRecord[]>(
    initialBoot?.followUps || []
  );
  const [disciplineRecords, setDisciplineRecords] = useState<DisciplineRecord[]>(
    initialBoot?.disciplineRecords || []
  );
  const [vehicleAssignments, setVehicleAssignments] = useState<VehicleAssignmentRecord[]>(
    initialBoot?.vehicleAssignments || []
  );
  const [staffAttendance, setStaffAttendance] = useState<StaffAttendanceRecord[]>(
    initialBoot?.staffAttendance || []
  );
  const [staffAdvances, setStaffAdvances] = useState<StaffAdvanceRecord[]>(
    initialBoot?.staffAdvances || []
  );
  const [staffPayrolls, setStaffPayrolls] = useState<StaffPayrollRecord[]>(
    initialBoot?.staffPayrolls || []
  );
  const [holidays, setHolidays] = useState<HolidayRecord[]>(initialBoot?.holidays || []);
  const [memberRequests, setMemberRequests] = useState<MemberLifecycleRequest[]>(
    initialBoot?.memberRequests || []
  );
  const [absenteeCalls, setAbsenteeCalls] = useState<AbsenteeCallRecord[]>(
    initialBoot?.absenteeCalls || []
  );
  const [complaints, setComplaints] = useState<MemberComplaintRecord[]>(
    initialBoot?.complaints || []
  );

  // Analytics & Sync
  const [reportsSummary, setReportsSummary] = useState<ReportsSummary | null>(null);
  const [sheetsStatus, setSheetsStatus] = useState<SheetsStatus | null>(null);

  const applyBootstrapPayload = useCallback(
    (boot: any) => {
      if (!boot) return;
      if (boot?.status?.isConfigured && boot?.status?.hasHydrated === false) {
        return;
      }
      const mastersData = boot?.masters;

      if (mastersData?.config) setConfig(mastersData.config);
      setCampuses(mastersData?.campuses || []);
      setMemberTypes(mastersData?.memberTypes || []);
      setClasses(mastersData?.classes || []);
      setSections(mastersData?.sections || []);
      setTrips(mastersData?.trips || []);
      setDesignations(mastersData?.designations || []);
      if (Array.isArray(mastersData?.users)) {
        setUsers(mastersData.users);
        setCurrentUser((prev) => {
          if (!prev) return prev;
          const matched = (mastersData.users as SystemUser[]).find(
            (u) =>
              u.id === prev.id ||
              u.username.trim().toLowerCase() === prev.username.trim().toLowerCase()
          );
          if (
            matched &&
            (matched.role !== prev.role ||
              matched.campus !== prev.campus ||
              matched.fullName !== prev.fullName)
          ) {
            const synced: SystemUser = {
              ...prev,
              role: matched.role,
              campus: matched.campus,
              fullName: matched.fullName,
            };
            try {
              localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(synced));
            } catch {
              // ignore storage errors
            }
            return synced;
          }
          return prev;
        });
      }
      const rawVills: Village[] = mastersData?.villages || [];
      const vills: Village[] = [...rawVills]
        .map((v) => ({
          ...v,
          stops: [...(v.stops || [])].sort((a, b) =>
            String(a.name || '').trim().localeCompare(String(b.name || '').trim(), undefined, {
              sensitivity: 'base',
              numeric: true,
            })
          ),
        }))
        .sort((a, b) =>
          String(a.name || '').trim().localeCompare(String(b.name || '').trim(), undefined, {
            sensitivity: 'base',
            numeric: true,
          })
        );
      setVillages(vills);
      setStops(
        vills.flatMap((v) =>
          (v.stops || []).map((s) => ({ ...s, villageName: v.name }))
        )
      );
      setVehicles(mastersData?.vehicles || []);
      setRoutes(mastersData?.routes || []);
      setSheetsStatus(boot?.status || null);

      setStudents(boot?.students || []);
      setEmployees(boot?.employees || []);
      setResumes(boot?.resumes || []);
      const tripsList = boot?.trips || [];
      setDailyTrips(tripsList);
      setServices(boot?.services || []);
      setInvoices(boot?.invoices || []);
      setReceipts(boot?.receipts || []);
      setWarningLetters(boot?.warningLetters || []);
      setExpenses(boot?.expenses || []);
      setExpenseHeads(boot?.expenseHeads || []);
      setIncomeHeads(boot?.incomeHeads || []);
      setOtherIncomes(boot?.incomes || []);
      setOdometerLogs(boot?.odometerLogs || []);
      setFuelRecords(boot?.fuelAdvances || []);
      setMaintenance(boot?.maintenance || []);
      setAccounts(boot?.accounts || []);
      setVouchers(boot?.vouchers || []);
      setReportsSummary(boot?.reportsSummary || null);
      setFeeFollowUps(boot?.followUps || []);
      setDisciplineRecords(boot?.disciplineRecords || []);
      setVehicleAssignments(boot?.vehicleAssignments || []);
      setStaffAttendance(boot?.staffAttendance || []);
      setStaffAdvances(boot?.staffAdvances || []);
      setStaffPayrolls(boot?.staffPayrolls || []);
      setHolidays(boot?.holidays || []);
      setMemberRequests(boot?.memberRequests || []);
      setAbsenteeCalls(boot?.absenteeCalls || []);
      setComplaints(boot?.complaints || []);

      const nextStudents = boot?.students || [];
      const nextExpenses = boot?.expenses || [];
      if (nextStudents.length > 0 || nextExpenses.length > 0) {
        hasLoadedDataRef.current = true;
      }

      if (boot?.attendanceIsPartial && Array.isArray(boot?.attendance)) {
        setAttendanceRecords((prev) => {
          if (!prev || prev.length === 0) return boot.attendance;
          const byId = new Map(prev.map((r) => [r.id, r]));
          (boot.attendance as TripAttendanceRecord[]).forEach((r) => byId.set(r.id, r));
          return Array.from(byId.values());
        });
      } else if (Array.isArray(boot?.attendance)) {
        setAttendanceRecords(boot.attendance);
      }
      if (tripsList && tripsList.length > 0) {
        setSelectedTripId((prev) => prev || tripsList[0].id);
      }

      if (boot.__startupCache) {
        setIsShowingOfflineCache(false);
      } else if (boot.__fromCache) {
        setIsShowingOfflineCache(true);
      } else {
        lastLiveSyncAtRef.current = Date.now();
        setIsShowingOfflineCache(false);
        if (!boot?.attendanceIsPartial) {
          setHasLiveAttendanceSettled(true);
        }
      }
    },
    []
  );

  useEffect(() => {
    subscribeToBootstrapUpdates(applyBootstrapPayload);
    return () => subscribeToBootstrapUpdates(null);
  }, [applyBootstrapPayload]);

  const scheduleAttendanceBackfill = useCallback(() => {
    if (attendanceBackfilledRef.current) {
      setHasLiveAttendanceSettled(true);
      return;
    }
    attendanceBackfilledRef.current = true;
    setTimeout(() => {
      api
        .getAllAttendance()
        .then((allAtt) => {
          if (Array.isArray(allAtt) && allAtt.length > 0) {
            setAttendanceRecords(allAtt);
            patchCachedBootstrap((b) => {
              b.attendance = allAtt;
            });
          }
        })
        .catch(() => {
          attendanceBackfilledRef.current = false;
        })
        .finally(() => {
          setHasLiveAttendanceSettled(true);
        });
    }, 250);
  }, []);

  const loadAllData = useCallback(
    async (forceSync = false) => {
      // If state was already updated synchronously from a mutation envelope response within the last 4s,
      // skip a second HTTP round-trip that could hit a stale serverless container.
      if (!forceSync && getLastMutationBootstrapAt() > 0 && Date.now() - getLastMutationBootstrapAt() < 4000) {
        setLoading(false);
        return;
      }
      if (syncInFlightRef.current) {
        return syncInFlightRef.current;
      }
      const work = (async () => {
        try {
          setError(null);
          const boot = await api.getBootstrap(true, true);
          if (boot?.__fromCache) {
            setIsShowingOfflineCache(true);
            if (!hasLoadedDataRef.current) {
              applyBootstrapPayload(boot);
            }
          } else {
            applyBootstrapPayload(boot);
            if (boot?.attendanceIsPartial) {
              scheduleAttendanceBackfill();
            } else {
              setHasLiveAttendanceSettled(true);
            }
          }
        } catch (err: any) {
          setError(err.message || 'Failed to load application data');
        } finally {
          setLoading(false);
        }
      })();
      syncInFlightRef.current = work;
      if (forceSync) setIsRefreshingData(true);
      try {
        await work;
      } finally {
        syncInFlightRef.current = null;
        if (forceSync) setIsRefreshingData(false);
      }
    },
    [applyBootstrapPayload, scheduleAttendanceBackfill]
  );

  const refreshExpensesQuick = useCallback(
    async (preserveExpense?: ExpenseRecord | null) => {
      setIsRefreshingExpenses(true);
      setIsRefreshingData(true);
      try {
        const live = await api.getFinanceLive();
        if (live && Array.isArray(live.expenses)) {
          let mergedExpenses: ExpenseRecord[] = live.expenses;
          if (
            preserveExpense &&
            preserveExpense.id &&
            !mergedExpenses.some((e) => e.id === preserveExpense.id)
          ) {
            mergedExpenses = [preserveExpense, ...mergedExpenses];
          }
          setExpenses(mergedExpenses);
          if (mergedExpenses.length > 0) {
            hasLoadedDataRef.current = true;
          }
          if (Array.isArray(live.expenseHeads)) setExpenseHeads(live.expenseHeads);
          if (Array.isArray(live.incomeHeads)) setIncomeHeads(live.incomeHeads);
          if (Array.isArray(live.incomes)) setOtherIncomes(live.incomes);
          if (Array.isArray(live.receipts)) setReceipts(live.receipts);
          if (Array.isArray(live.vouchers)) setVouchers(live.vouchers);
          if (Array.isArray(live.accounts)) setAccounts(live.accounts);
          if (Array.isArray(live.odometerLogs)) setOdometerLogs(live.odometerLogs);
          if (Array.isArray(live.vehicles)) setVehicles(live.vehicles);
          patchCachedBootstrap((b) => {
            b.expenses = mergedExpenses;
            if (Array.isArray(live.expenseHeads)) b.expenseHeads = live.expenseHeads;
            if (Array.isArray(live.incomeHeads)) b.incomeHeads = live.incomeHeads;
            if (Array.isArray(live.incomes)) b.incomes = live.incomes;
            if (Array.isArray(live.receipts)) b.receipts = live.receipts;
            if (Array.isArray(live.vouchers)) b.vouchers = live.vouchers;
            if (Array.isArray(live.accounts)) b.accounts = live.accounts;
            if (Array.isArray(live.odometerLogs)) b.odometerLogs = live.odometerLogs;
            if (Array.isArray(live.vehicles) && b.masters) b.masters.vehicles = live.vehicles;
          });
          lastLiveSyncAtRef.current = Date.now();
          setIsShowingOfflineCache(false);
        } else {
          await loadAllData(true);
        }
      } catch {
        await loadAllData(true);
      } finally {
        setIsRefreshingExpenses(false);
        setIsRefreshingData(false);
      }
    },
    [loadAllData]
  );

  useEffect(() => {
    if (didInitStartupRef.current) return;
    didInitStartupRef.current = true;
    if (initialBoot) {
      setLoading(false);
    }
    loadAllData();
    // Safety fallback: never block the UI on the loading spinner past 3.5 seconds even on 0.10 KB/s mobile networks
    const maxLoadingTimer = setTimeout(() => {
      setLoading(false);
    }, 3500);
    return () => clearTimeout(maxLoadingTimer);
  }, [initialBoot, loadAllData]);

  // Auto-refresh live records when returning to the app/tab or periodically while active
  useEffect(() => {
    if (!currentUser) return;
    const syncIfStale = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - appMountedAtRef.current < 8000) return;
      if (syncInFlightRef.current) return;
      if (Date.now() - lastLiveSyncAtRef.current < 5000) return;
      if (activeNav === 'expenses' || activeNav === 'accounts' || activeNav === 'vehicles') {
        refreshExpensesQuick().catch(() => {});
      } else {
        loadAllData(true).catch(() => {});
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncIfStale();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', syncIfStale);
    const interval = setInterval(() => {
      if (
        document.visibilityState === 'visible' &&
        !syncInFlightRef.current &&
        Date.now() - lastLiveSyncAtRef.current >= 25000
      ) {
        if (activeNav === 'expenses' || activeNav === 'accounts' || activeNav === 'vehicles') {
          refreshExpensesQuick().catch(() => {});
        } else {
          loadAllData(true).catch(() => {});
        }
      }
    }, 25000);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', syncIfStale);
      clearInterval(interval);
    };
  }, [currentUser, activeNav, loadAllData, refreshExpensesQuick]);

  const handleSelectTrip = (tripId: string) => {
    setSelectedTripId(tripId);
  };

  const handleSelectRouteForDate = async (date: string, routeId: string) => {
    if (isPrincipal) {
      const existingTrip = dailyTrips.find((t) => t.date === date && t.routeId === routeId);
      if (existingTrip) {
        setSelectedTripId(existingTrip.id);
      }
      return;
    }
    const res = await api.getOrCreateTripForRoute(date, routeId);
    if (res?.trip?.id) {
      setSelectedTripId(res.trip.id);
      setDailyTrips((prev) => {
        const idx = prev.findIndex((t) => t.id === res.trip.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = res.trip;
          return copy;
        }
        return [...prev, res.trip];
      });
    }
    if (Array.isArray(res?.attendance) && res.attendance.length > 0) {
      setAttendanceRecords((prev) => {
        const byId = new Map(prev.map((r) => [r.id, r]));
        res.attendance.forEach((r: TripAttendanceRecord) => byId.set(r.id, r));
        const merged = Array.from(byId.values());
        patchCachedBootstrap((boot) => {
          boot.attendance = merged;
          if (res?.trip?.id) {
            const tripsList = Array.isArray(boot.trips) ? [...boot.trips] : [];
            const tIdx = tripsList.findIndex((t: DailyTrip) => t.id === res.trip.id);
            if (tIdx >= 0) tripsList[tIdx] = res.trip;
            else tripsList.push(res.trip);
            boot.trips = tripsList;
          }
        });
        return merged;
      });
    }
  };

  // --- Authentication Handlers ---
  const handleLogin = async (username: string, password: string) => {
    const authenticatedUser = await api.login(username, password);
    setCurrentUser(authenticatedUser);
    setIsStartupAttendancePopupDismissed(false);
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(authenticatedUser));
    } catch {
      // ignore storage errors
    }
    setActiveNav('dashboard');
    setActiveSubTab('');
    setNavHistory([]);
    setMemberProfileOpenedExternally(false);
    await loadAllData();
  };

  const handleLogout = (goToWebsite = false) => {
    setCurrentUser(null);
    setUnauthScreen(goToWebsite ? 'public_website' : 'transport_login');
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    setActiveNav('dashboard');
    setActiveSubTab('');
    setNavHistory([]);
    setMemberProfileOpenedExternally(false);
  };

  const pushCurrentToHistory = (overrideSubTab?: string) => {
    const entry = {
      navKey: activeNav,
      subTab: overrideSubTab !== undefined ? overrideSubTab : activeSubTab,
    };
    setNavHistory((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.navKey === entry.navKey && last.subTab === entry.subTab) {
        return prev;
      }
      return [...prev.slice(-39), entry];
    });
  };

  // --- Navigation Handler with Sub-Tab & Role Authorization Guard ---
  const handleNavigate = (navKey: string, subTab?: string) => {
    let normalizedKey: NavItemKey =
      navKey === 'students'
        ? 'members'
        : navKey === 'daily_ops'
        ? 'operations'
        : navKey === 'sheets_sync'
        ? 'setup'
        : (navKey as NavItemKey);

    let targetSubTab = subTab !== undefined ? subTab : '';

    // Enforce role-based access boundaries:
    // 0. Attendance Incharge is strictly restricted to Non-Financial Attendance Dashboard & Attendance Module
    if (activeRole === 'Attendance Incharge') {
      if (normalizedKey !== 'dashboard' && normalizedKey !== 'operations') {
        normalizedKey = 'operations';
      }
      if (
        normalizedKey === 'operations' &&
        targetSubTab !== 'arrival' &&
        targetSubTab !== 'departure' &&
        targetSubTab !== 'unmarked_mismatch' &&
        targetSubTab !== 'mark_holiday' &&
        targetSubTab !== 'call_absentees' &&
        targetSubTab !== 'calendar' &&
        targetSubTab !== 'summary'
      ) {
        targetSubTab = 'arrival';
      }
      if (normalizedKey !== activeNav || targetSubTab !== activeSubTab) {
        pushCurrentToHistory();
      }
      setMemberProfileOpenedExternally(false);
      setExternalOpenMemberId(null);
      setExternalOpenMemberTab(null);
      setActiveNav(normalizedKey);
      setActiveSubTab(targetSubTab);
      return;
    }

    // 1. Neither Transport Coordinator nor Transport Assistant has rights to change Masters or Setup
    if (activeRole !== 'Admin' && (normalizedKey === 'masters' || normalizedKey === 'setup')) {
      normalizedKey = 'dashboard';
      targetSubTab = '';
    } else if (activeRole === 'Transport Assistant') {
      const allowedAssistantNavs: NavItemKey[] = [
        'dashboard',
        'members',
        'resumes',
        'staff',
        'routes',
        'operations',
        'fees',
        'expenses',
        'vehicles',
        'accounts',
      ];
      if (!allowedAssistantNavs.includes(normalizedKey)) {
        normalizedKey = 'dashboard';
        targetSubTab = '';
      } else if (normalizedKey === 'routes') {
        if (!['routes', 'services', 'pack', 'villages_stops'].includes(targetSubTab)) {
          targetSubTab = 'routes';
        }
      } else if (normalizedKey === 'staff') {
        targetSubTab = 'attendance';
      } else if (normalizedKey === 'expenses') {
        targetSubTab = 'expenses';
      } else if (normalizedKey === 'accounts') {
        if (
          targetSubTab !== 'day_book' &&
          targetSubTab !== 'student_ledger' &&
          targetSubTab !== 'vehicle_ledger' &&
          targetSubTab !== 'trial_balance' &&
          targetSubTab !== 'route_outstanding' &&
          targetSubTab !== 'demand_slip'
        ) {
          targetSubTab = 'day_book';
        }
      } else if (normalizedKey === 'members' && !targetSubTab) {
        targetSubTab = 'all';
      }
    } else if (activeRole === 'Transport Coordinator') {
      if (normalizedKey === 'staff' && targetSubTab === 'payroll') {
        targetSubTab = 'employees';
      } else if (normalizedKey === 'accounts' && !targetSubTab) {
        targetSubTab = 'day_book';
      }
    } else if (activeRole === 'Principal') {
      if (normalizedKey === 'operations' && targetSubTab === 'mark_holiday') {
        targetSubTab = 'arrival';
      } else if (normalizedKey === 'expenses' && targetSubTab === 'expense_heads') {
        targetSubTab = 'expenses';
      } else if (normalizedKey === 'accounts' && !targetSubTab) {
        targetSubTab = 'day_book';
      }
    }

    // Route Vehicle Cost Center & Fleet statutory shortcuts directly to the unified Fleet Management module
    if (normalizedKey === 'accounts' && targetSubTab === 'vehicle_ledger') {
      normalizedKey = 'vehicles';
      targetSubTab = 'cost_center';
    } else if (normalizedKey === 'vehicles' && (targetSubTab === 'directory' || targetSubTab === 'fleet')) {
      targetSubTab = 'statutory';
    } else if (normalizedKey === 'vehicles' && !targetSubTab) {
      targetSubTab = 'odometer';
    } else if (normalizedKey === 'reports' && !targetSubTab) {
      targetSubTab = 'members';
    }

    if (normalizedKey !== activeNav || targetSubTab !== activeSubTab) {
      pushCurrentToHistory();
    }
    setMemberProfileOpenedExternally(false);
    setExternalOpenMemberId(null);
    setExternalOpenMemberTab(null);
    setActiveNav(normalizedKey);
    setActiveSubTab(targetSubTab);

    if (Date.now() - lastLiveSyncAtRef.current > 1500) {
      if (normalizedKey === 'expenses' || normalizedKey === 'accounts' || normalizedKey === 'vehicles') {
        refreshExpensesQuick().catch(() => {});
      } else if (
        normalizedKey === 'fees' ||
        normalizedKey === 'dashboard' ||
        normalizedKey === 'operations'
      ) {
        loadAllData(true).catch(() => {});
      }
    }
  };

  const handleGoHome = () => {
    if (activeNav !== 'dashboard' || memberProfileOpenedExternally) {
      if (!memberProfileOpenedExternally) {
        pushCurrentToHistory();
      }
      setMemberProfileOpenedExternally(false);
      setExternalOpenMemberId(null);
      setExternalOpenMemberTab(null);
      setActiveNav('dashboard');
      setActiveSubTab('');
    }
  };

  const handleGoBack = () => {
    setMemberProfileOpenedExternally(false);
    setExternalOpenMemberId(null);
    setExternalOpenMemberTab(null);
    if (navHistory.length > 0) {
      const target = navHistory[navHistory.length - 1];
      setNavHistory((prev) => prev.slice(0, -1));
      setActiveNav(target.navKey);
      setActiveSubTab(target.subTab);
    } else if (activeNav !== 'dashboard') {
      setActiveNav('dashboard');
      setActiveSubTab('');
    }
  };

  const handleOpenMemberProfileFromAnywhere = (
    memberIdOrAdmNo: string,
    initialTab?: string,
    returnSubTab?: string
  ) => {
    const cleanKey = String(memberIdOrAdmNo || '').trim();
    if (!cleanKey) return;
    const matched =
      students.find((s) => s.id === cleanKey) ||
      students.find(
        (s) => String(s.admissionNo || '').trim().toLowerCase() === cleanKey.toLowerCase()
      );
    const resolvedId = matched ? matched.id : cleanKey;

    if (activeNav !== 'members' || !memberProfileOpenedExternally) {
      pushCurrentToHistory(returnSubTab);
    }
    setMemberProfileOpenedExternally(activeNav !== 'members' || memberProfileOpenedExternally);
    setExternalOpenMemberId(resolvedId);
    setExternalOpenMemberTab(
      activeRole === 'Attendance Incharge' &&
        initialTab &&
        ['fees', 'fee_structure', 'followups', 'warning_letters'].includes(initialTab)
        ? 'attendance'
        : initialTab || (activeRole === 'Attendance Incharge' ? 'attendance' : 'general')
    );
    setActiveNav('members');
    setActiveSubTab('all');
  };

  const handleQuickCollectFeeForMember = (memberId: string) => {
    pushCurrentToHistory();
    setMemberProfileOpenedExternally(false);
    setExternalOpenMemberId(null);
    setExternalOpenMemberTab(null);
    setPreselectedFeeMemberId(memberId);
    setActiveNav('fees');
    setActiveSubTab('collect');
  };

  // --- Masters Handlers ---
  const handleUpdateConfig = async (cfg: Partial<SchoolConfig>) => {
    const updated = await api.updateConfig(cfg);
    await loadAllData();
    if (updated) setConfig(updated);
  };

  const handleAddCampus = async (data: Partial<CampusMaster>) => {
    const updated = await api.addCampus(data);
    if (Array.isArray(updated)) setCampuses(updated);
    await loadAllData();
  };
  const handleUpdateCampus = async (id: string, data: Partial<CampusMaster>) => {
    const updated = await api.updateCampus(id, data);
    if (Array.isArray(updated)) setCampuses(updated);
    await loadAllData();
  };
  const handleRemoveCampus = async (id: string) => {
    const updated = await api.removeCampus(id);
    if (Array.isArray(updated)) setCampuses(updated);
    await loadAllData();
  };

  const handleAddMemberType = async (name: string) => {
    const updated = await api.addMemberType(name);
    if (Array.isArray(updated)) setMemberTypes(updated);
    await loadAllData();
  };
  const handleUpdateMemberType = async (id: string, name: string) => {
    const updated = await api.updateMemberType(id, name);
    if (Array.isArray(updated)) setMemberTypes(updated);
    await loadAllData();
  };
  const handleRemoveMemberType = async (id: string) => {
    const updated = await api.removeMemberType(id);
    if (Array.isArray(updated)) setMemberTypes(updated);
    await loadAllData();
  };

  const handleAddClass = async (name: string) => {
    const updated = await api.addClass(name);
    if (Array.isArray(updated)) setClasses(updated);
    await loadAllData();
  };
  const handleUpdateClass = async (oldName: string, newName: string) => {
    const updated = await api.updateClass(oldName, newName);
    if (Array.isArray(updated)) setClasses(updated);
    await loadAllData();
  };
  const handleRemoveClass = async (name: string) => {
    const updated = await api.removeClass(name);
    if (Array.isArray(updated)) setClasses(updated);
    await loadAllData();
  };
  const handleAddSection = async (name: string) => {
    const updated = await api.addSection(name);
    if (Array.isArray(updated)) setSections(updated);
    await loadAllData();
  };
  const handleUpdateSection = async (oldName: string, newName: string) => {
    const updated = await api.updateSection(oldName, newName);
    if (Array.isArray(updated)) setSections(updated);
    await loadAllData();
  };
  const handleRemoveSection = async (name: string) => {
    const updated = await api.removeSection(name);
    if (Array.isArray(updated)) setSections(updated);
    await loadAllData();
  };
  const handleAddTrip = async (trip: Partial<TripMaster>) => {
    const updated = await api.addTripMaster(trip);
    if (Array.isArray(updated)) setTrips(updated);
    await loadAllData();
  };
  const handleUpdateTrip = async (id: string, trip: Partial<TripMaster>) => {
    const updated = await api.updateTripMaster(id, trip);
    if (Array.isArray(updated)) setTrips(updated);
    await loadAllData();
  };
  const handleRemoveTrip = async (id: string) => {
    const updated = await api.removeTripMaster(id);
    if (Array.isArray(updated)) setTrips(updated);
    await loadAllData();
  };
  const handleSaveDesignation = async (des: Partial<DesignationMaster>) => {
    await api.saveDesignation(des);
    await loadAllData();
  };
  const handleRemoveDesignation = async (id: string) => {
    await api.removeDesignation(id);
    await loadAllData();
  };
  const handleSaveUser = async (userData: Partial<SystemUser>) => {
    const saved = await api.saveUser(userData);
    if (currentUser && saved.id === currentUser.id) {
      setCurrentUser(saved);
      try {
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(saved));
      } catch {
        // ignore
      }
    }
    await loadAllData();
    return saved;
  };
  const handleDeleteUser = async (id: string) => {
    await api.deleteUser(id);
    await loadAllData();
  };
  const handleSaveVillage = async (
    data: Partial<Village> & { effectiveFromDate?: string; acknowledged?: boolean }
  ) => {
    await api.saveVillage(data);
    await loadAllData();
  };
  const handleDeleteVillage = async (id: string) => {
    await api.deleteVillage(id);
    await loadAllData();
  };
  const handleSaveVehicle = async (data: Partial<Vehicle>) => {
    await api.saveVehicle(data);
    await loadAllData();
  };
  const handleDeleteVehicle = async (id: string) => {
    await api.deleteVehicle(id);
    await loadAllData();
  };
  const handleSaveRoute = async (data: any) => {
    await api.saveRoute(data);
    await loadAllData();
  };
  const handleDeleteRoute = async (id: string) => {
    await api.deleteRoute(id);
    await loadAllData();
  };
  const handleUpdateRouteTimings = async (
    routeIdOrCode: string,
    payload: { arrivalTime?: string; departureTime?: string }
  ) => {
    await api.updateRouteTimings(routeIdOrCode, payload);
    await loadAllData();
  };

  const handleSaveVehicleAssignment = async (data: Partial<VehicleAssignmentRecord>) => {
    await api.assignVehicleDriverHelper({
      vehicleId: data.vehicleId || '',
      driverId: data.driverId || '',
      helperId: data.helperId,
      fromDate: data.startDate || data.fromDate || new Date().toISOString().split('T')[0],
      toDate: data.endDate || data.toDate,
      remarks: data.remarks,
      assignedBy: activeRole,
    });
    await loadAllData();
  };

  // --- Member (Student/Staff) Handlers ---
  const handleSaveStudent = async (student: Partial<StudentMember>) => {
    await api.saveStudent(student);
    await loadAllData();
  };
  const handleDeleteStudent = async (id: string) => {
    await api.deleteStudent(id);
    await loadAllData();
  };
  const handleReactivateStudent = async (id: string, reason: string) => {
    await api.reactivateStudent(id, activeRole, reason);
    await loadAllData();
  };
  const handleGrantPermissionLetter = async (
    id: string,
    payload: {
      allowedUntilDate: string;
      letterAttachment: string;
      letterFileName?: string;
      approvedBy: string;
      reason: string;
    }
  ) => {
    await api.grantPermissionLetter(id, payload);
    await loadAllData();
  };
  const handleSuspendStudent = async (id: string, reason: string) => {
    await api.suspendStudent(id, reason, activeRole);
    await loadAllData();
  };
  const handleReviewSuspensionRequest = async (
    id: string,
    action: 'Approve' | 'Reject',
    reason?: string
  ) => {
    await api.reviewSuspensionRequest(id, action, activeRole, reason);
    await loadAllData();
  };
  const handleChangeMemberStatus = async (
    id: string,
    status: StudentMember['transportStatus'],
    reason?: string
  ) => {
    if (status === 'Suspended') {
      await api.suspendStudent(id, reason || 'Status changed from directory/profile', activeRole);
    } else if (status === 'Active') {
      const existing = students.find((s) => s.id === id);
      if (existing && existing.transportStatus === 'Suspended') {
        await api.reactivateStudent(id, activeRole, reason || 'Reactivated by user');
      } else if (existing) {
        await api.saveStudent({ ...existing, transportStatus: 'Active' });
      }
    } else {
      const existing = students.find((s) => s.id === id);
      if (existing) {
        await api.saveStudent({ ...existing, transportStatus: status });
      }
    }
    await loadAllData();
  };

  // --- Follow-Ups & Discipline Handlers ---
  const handleAddFeeFollowUp = async (data: Partial<FeeFollowUpRecord>) => {
    const saved = await api.addFollowUp(data);
    if (saved && saved.id) {
      setFeeFollowUps((prev) => [saved as any, ...prev.filter((f) => f.id !== saved.id)]);
      patchCachedBootstrap((boot) => {
        const prevFu = Array.isArray(boot.followUps) ? [...boot.followUps] : [];
        boot.followUps = [saved, ...prevFu.filter((f: any) => f.id !== saved.id)];
      });
    }
    try {
      const liveList = await api.getFollowUps(true);
      if (Array.isArray(liveList)) {
        setFeeFollowUps(liveList as any);
        patchCachedBootstrap((boot) => {
          boot.followUps = liveList;
        });
      }
    } catch {
      // Saved record is already applied in local state
    }
    return saved;
  };
  const handleDeleteFeeFollowUp = async (id: string) => {
    await api.deleteFollowUp(id);
    setFeeFollowUps((prev) => prev.filter((f) => f.id !== id));
    patchCachedBootstrap((boot) => {
      if (Array.isArray(boot.followUps)) {
        boot.followUps = boot.followUps.filter((f: any) => f.id !== id);
      }
    });
    try {
      const liveList = await api.getFollowUps(true);
      if (Array.isArray(liveList)) {
        setFeeFollowUps(liveList as any);
        patchCachedBootstrap((boot) => {
          boot.followUps = liveList;
        });
      }
    } catch {
      // Deletion already applied in local state
    }
  };
  const handleAddDisciplineRecord = async (data: Partial<DisciplineRecord>) => {
    await api.saveDisciplineRecord(data);
    await loadAllData();
  };
  const handleDeleteDisciplineRecord = async (id: string) => {
    await api.deleteDisciplineRecord(id);
    await loadAllData();
  };

  // --- Absentee Calls & Complaints/Feedback Handlers ---
  const handleSaveAbsenteeCall = async (
    payload: Partial<AbsenteeCallRecord> & {
      callerRole?: UserRole;
      callerName?: string;
      clearExpectedReturn?: boolean;
    }
  ) => {
    const resolvedRole = payload.calledByRole || payload.callerRole || activeRole;
    const resolvedName =
      payload.calledByName ||
      payload.callerName ||
      payload.calledBy ||
      currentUser?.fullName ||
      resolvedRole;
    const res = await api.saveAbsenteeCall({
      ...payload,
      studentId: payload.studentId || '',
      date: payload.date || new Date().toISOString().split('T')[0],
      calledBy: resolvedName,
      calledByName: resolvedName,
      callerName: resolvedName,
      calledByRole: resolvedRole,
      callerRole: resolvedRole,
      consecutiveAbsentDays:
        payload.consecutiveAbsentDays ?? payload.consecutiveDaysAbsent ?? 1,
      consecutiveDaysAbsent:
        payload.consecutiveDaysAbsent ?? payload.consecutiveAbsentDays ?? 1,
    } as any);

    if (res && res.id) {
      setAbsenteeCalls((prev) => {
        const idx = prev.findIndex(
          (c) => c.id === res.id || (c.studentId === res.studentId && c.date === res.date)
        );
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = res;
          return copy;
        }
        return [res, ...prev];
      });
      setStudents((prev) =>
        prev.map((s) =>
          s.id === res.studentId
            ? {
                ...s,
                expectedReturnDate: payload.clearExpectedReturn
                  ? undefined
                  : res.expectedReturnDate ?? s.expectedReturnDate,
                expectedReturnReason: payload.clearExpectedReturn
                  ? undefined
                  : res.expectedReturnReason ?? s.expectedReturnReason,
                lastAbsentAssistantRemark:
                  res.assistantRemarks || s.lastAbsentAssistantRemark,
                lastAbsentCoordinatorRemark:
                  res.coordinatorRemarks || s.lastAbsentCoordinatorRemark,
              }
            : s
        )
      );
      patchCachedBootstrap((boot) => {
        const prevCalls = Array.isArray(boot.absenteeCalls) ? [...boot.absenteeCalls] : [];
        const cIdx = prevCalls.findIndex(
          (c: AbsenteeCallRecord) => c.id === res.id || (c.studentId === res.studentId && c.date === res.date)
        );
        if (cIdx >= 0) prevCalls[cIdx] = res;
        else prevCalls.unshift(res);
        boot.absenteeCalls = prevCalls;

        if (Array.isArray(boot.students)) {
          boot.students = boot.students.map((s: StudentMember) =>
            s.id === res.studentId
              ? {
                  ...s,
                  expectedReturnDate: payload.clearExpectedReturn
                    ? undefined
                    : res.expectedReturnDate ?? s.expectedReturnDate,
                  expectedReturnReason: payload.clearExpectedReturn
                    ? undefined
                    : res.expectedReturnReason ?? s.expectedReturnReason,
                  lastAbsentAssistantRemark: res.assistantRemarks || s.lastAbsentAssistantRemark,
                  lastAbsentCoordinatorRemark: res.coordinatorRemarks || s.lastAbsentCoordinatorRemark,
                }
              : s
          );
        }
      });
    }

    return res;
  };

  const handleConfirmEarlyArrival = async (payload: {
    studentId: string;
    date: string;
    confirmedBy?: string;
    remarks?: string;
  }) => {
    const res = await api.confirmEarlyArrival({
      ...payload,
      confirmedBy: payload.confirmedBy || currentUser?.fullName || activeRole,
    });
    if (res?.student) {
      setStudents((prev) => prev.map((s) => (s.id === res.student.id ? res.student : s)));
    }
    if (res?.callRecord) {
      setAbsenteeCalls((prev) => {
        const idx = prev.findIndex((c) => c.id === res.callRecord!.id);
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = res.callRecord!;
          return copy;
        }
        return [res.callRecord!, ...prev];
      });
    }
    patchCachedBootstrap((boot) => {
      if (res?.student && Array.isArray(boot.students)) {
        boot.students = boot.students.map((s: StudentMember) =>
          s.id === res.student.id ? res.student : s
        );
      }
      if (res?.callRecord && Array.isArray(boot.absenteeCalls)) {
        const cIdx = boot.absenteeCalls.findIndex((c: AbsenteeCallRecord) => c.id === res.callRecord!.id);
        if (cIdx >= 0) boot.absenteeCalls[cIdx] = res.callRecord!;
        else boot.absenteeCalls.unshift(res.callRecord!);
      }
    });
    return res;
  };

  const handleSaveComplaint = async (payload: Partial<MemberComplaintRecord>) => {
    const res = await api.saveComplaint({
      ...payload,
      loggedBy: payload.loggedBy || currentUser?.fullName || activeRole,
      loggedByRole: payload.loggedByRole || activeRole,
    });
    await loadAllData();
    return res;
  };

  const handleResolveComplaint = async (
    id: string,
    payload: {
      status?: 'Pending' | 'Resolved';
      actionTakenRemarks?: string;
      resolvedBy?: string;
      resolvedByRole?: UserRole;
    }
  ) => {
    const res = await api.resolveComplaint(id, {
      status: payload.status || 'Resolved',
      actionTaken: payload.actionTakenRemarks || (payload as { actionTaken?: string }).actionTaken || 'Resolved',
      resolvedBy: payload.resolvedBy || currentUser?.fullName || activeRole,
    });
    await loadAllData();
    return res;
  };

  const handleDeleteComplaint = async (id: string) => {
    await api.deleteComplaint(id);
    await loadAllData();
  };

  // --- Fees Setup & Member Lifecycle Requests Handlers ---
  const handleUpdateFeesSetup = async (payload: {
    attachedSessionMonths?: SessionMonthCode[];
    applyToAllStops?: boolean;
    stopId?: string;
    villageId?: string;
    transportName?: string;
    distanceRoute?: string;
    selectedMonths?: SessionMonthCode[];
    monthlyFee?: number;
    effectiveFromDate?: string;
    acknowledged?: boolean;
  }) => {
    const res = await api.updateFeesSetup({
      ...payload,
      applyMonthsToAllStops: payload.applyToAllStops,
    });
    await loadAllData();
    return res;
  };

  const handleCreateMemberRequest = async (payload: {
    requestType: 'ADD_MEMBER' | 'DROP_MEMBER' | 'SUSPEND_MEMBER';
    memberId?: string;
    memberData?: Partial<StudentMember>;
    memberPayload?: Partial<StudentMember>;
    reason?: string;
    requestReason?: string;
    effectiveDate?: string;
    leavingDate?: string;
    requestedBy?: string;
    requestedByRole?: UserRole;
  }) => {
    const res = await api.createMemberRequest({
      requestType: payload.requestType,
      memberId: payload.memberId,
      memberPayload: payload.memberPayload || payload.memberData,
      requestReason: payload.requestReason || payload.reason || 'Member lifecycle request',
      leavingDate: payload.leavingDate || payload.effectiveDate,
      requestedBy: payload.requestedBy || currentUser?.fullName || activeRole,
      requestedByRole: payload.requestedByRole || activeRole,
    });
    await loadAllData();
    return res;
  };

  const handleCoordinatorReviewMemberRequest = async (
    id: string,
    payload: {
      action: 'Approve' | 'Reject';
      remarks: string;
      reviewedBy?: string;
      coordinatorName?: string;
    }
  ) => {
    const res = await api.coordinatorReviewMemberRequest(id, {
      action: payload.action,
      remarks: payload.remarks,
      coordinatorName: payload.coordinatorName || payload.reviewedBy || currentUser?.fullName || 'Transport Coordinator',
    });
    await loadAllData();
    return res;
  };

  const handleAdminReviewMemberRequest = async (
    id: string,
    payload: {
      action: 'Approve' | 'Reject';
      remarks?: string;
      approvedBy?: string;
      adminName?: string;
    }
  ) => {
    const res = await api.adminReviewMemberRequest(id, {
      action: payload.action,
      remarks: payload.remarks,
      adminName: payload.adminName || payload.approvedBy || currentUser?.fullName || 'Admin',
    });
    await loadAllData();
    return res;
  };

  // --- Employees & Resumes Handlers ---
  const handleSaveEmployee = async (data: Partial<Employee>) => {
    await api.saveEmployee(data);
    await loadAllData();
  };
  const handleDeleteEmployee = async (id: string) => {
    await api.deleteEmployee(id);
    await loadAllData();
  };
  const handleSaveResume = async (data: Partial<CandidateResume>) => {
    await api.saveResume(data);
    await loadAllData();
  };
  const handleDeleteResume = async (id: string) => {
    await api.deleteResume(id);
    await loadAllData();
  };
  const handleHireResume = async (
    resumeId: string,
    salaryOverride?: number,
    designationIdOverride?: string
  ) => {
    await api.hireResumeAsEmployee(resumeId, salaryOverride, designationIdOverride);
    await loadAllData();
  };
  const handleMarkStaffAttendance = async (
    employeeId: string,
    date: string,
    status: StaffAttendanceStatus,
    remarks?: string
  ) => {
    await api.markStaffAttendance({
      employeeId,
      date,
      status,
      remarks,
      markedBy: activeRole,
    });
    await loadAllData();
  };
  const handleDeclareHoliday = async (date: string, occasion: string, campus?: string) => {
    await api.addHoliday({ date, occasion, campus, declaredBy: activeRole });
    await loadAllData();
  };
  const handleRemoveHoliday = async (dateOrId: string) => {
    await api.deleteHoliday(dateOrId);
    await loadAllData();
  };
  const handleGiveStaffAdvance = async (data: Omit<StaffAdvanceRecord, 'id'>) => {
    await api.giveStaffAdvance(data);
    await loadAllData();
  };
  const handleFinalizePayroll = async (record: StaffPayrollRecord) => {
    await api.finalizeStaffPayroll(record);
    await loadAllData();
  };

  // --- Daily Operations & Attendance Handlers ---
  const handleMarkAttendance = async (
    recordId: string,
    source: 'driver' | 'assistant',
    value: string,
    reason?: string
  ) => {
    const updated = await api.markAttendance(recordId, source, value, reason, activeRole);
    if (updated && updated.id) {
      setAttendanceRecords((prev) => {
        const idx = prev.findIndex((r) => r.id === updated.id);
        const next = idx >= 0 ? prev.map((r) => (r.id === updated.id ? updated : r)) : [...prev, updated];
        patchCachedBootstrap((boot) => {
          boot.attendance = next;
        });
        return next;
      });
    }
    return updated;
  };

  const handleBatchSaveAttendance = async (
    entries: Array<{
      recordId: string;
      source: 'driver' | 'assistant';
      value: string;
      reason?: string;
    }>,
    tripTiming?: {
      tripId: string;
      notes?: string;
      statusOverride?: 'Arrived' | 'Departed' | 'Completed';
      inTime?: string;
      outTime?: string;
    }
  ) => {
    const result = await api.batchSaveAttendance(entries, activeRole, tripTiming);
    const updatedRecords = Array.isArray(result) ? result : result?.records || [];
    const updatedTrips = Array.isArray(result) ? [] : result?.trips || [];

    let nextAttendanceSnapshot: TripAttendanceRecord[] = [];
    setAttendanceRecords((prev) => {
      const sortedStudents = [...students].sort((a, b) => b.id.length - a.id.length);
      const list = prev.map((r) => ({ ...r }));

      for (const item of entries) {
        let rec = list.find((r) => r.id === item.recordId);
        if (!rec && item.recordId.startsWith('att-')) {
          const matchedStu = sortedStudents.find((s) => item.recordId.endsWith(`-${s.id}`));
          if (matchedStu) {
            const tripIdPart = item.recordId.slice(4, item.recordId.length - matchedStu.id.length - 1);
            const datePart =
              tripIdPart.length >= 10
                ? tripIdPart.slice(-10)
                : new Date().toISOString().split('T')[0];

            rec = list.find(
              (r) =>
                r.studentId === matchedStu.id &&
                (r.tripId === tripIdPart || r.date === datePart)
            );
            if (!rec) {
              rec = {
                id: item.recordId,
                tripId: tripIdPart,
                date: datePart,
                studentId: matchedStu.id,
                admissionNo: matchedStu.admissionNo,
                studentName: matchedStu.name,
                classSection: `${matchedStu.class}-${matchedStu.section}`,
                stopName: matchedStu.pickupDropStopName || matchedStu.villageName || '—',
                transportStatus: matchedStu.transportStatus,
                driverStatus: 'Pending',
                assistantStatus: 'Pending',
                reconciliationStatus: 'Assistant_Pending',
              };
              list.push(rec);
            } else if (!rec.date) {
              rec.date = datePart;
            }
          }
        }
        if (rec) {
          if (item.source === 'driver') {
            rec.driverStatus = item.value as any;
          } else {
            rec.assistantStatus = item.value as any;
          }
          if (item.reason !== undefined) {
            rec.resolutionReason = item.reason;
            rec.notes = item.reason;
          }
          const arr = rec.driverStatus || 'Pending';
          const dep = rec.assistantStatus || 'Pending';
          if (arr === 'Present' || dep === 'Present') {
            rec.resolvedStatus = 'Present';
          } else if (dep !== 'Pending') {
            rec.resolvedStatus = dep;
          } else if (arr !== 'Pending') {
            rec.resolvedStatus = arr;
          } else {
            rec.resolvedStatus = 'Pending';
          }
        }
      }

      if (updatedRecords.length > 0) {
        const byId = new Map(list.map((r) => [r.id, r]));
        updatedRecords.forEach((r) => byId.set(r.id, r));
        nextAttendanceSnapshot = Array.from(byId.values());
        return nextAttendanceSnapshot;
      }
      nextAttendanceSnapshot = list;
      return list;
    });

    let nextTripsSnapshot: DailyTrip[] | null = null;
    if (updatedTrips.length > 0) {
      setDailyTrips((prev) => {
        const byId = new Map(prev.map((t) => [t.id, t]));
        updatedTrips.forEach((t) => byId.set(t.id, t));
        nextTripsSnapshot = Array.from(byId.values());
        return nextTripsSnapshot;
      });
    }

    patchCachedBootstrap((boot) => {
      if (nextAttendanceSnapshot.length > 0) {
        boot.attendance = nextAttendanceSnapshot;
      }
      if (nextTripsSnapshot) {
        boot.trips = nextTripsSnapshot;
      }
    });
  };

  const handleResolveMismatch = async (recordId: string, value: string, reason: string) => {
    const updated = await api.resolveAttendanceMismatch(recordId, value, activeRole, reason);
    if (updated && updated.id) {
      setAttendanceRecords((prev) => {
        const idx = prev.findIndex((r) => r.id === updated.id);
        const next = idx >= 0 ? prev.map((r) => (r.id === updated.id ? updated : r)) : [...prev, updated];
        patchCachedBootstrap((boot) => {
          boot.attendance = next;
        });
        return next;
      });
    }
    return updated;
  };

  // --- Attendance Change Requests, Acknowledgements & Direct Route Jump Handlers ---
  const handleSelectRouteForAttendance = (target: {
    routeId: string;
    date: string;
    mode: 'arrival' | 'departure';
  }) => {
    setExternalTargetRoute(target);
    setActiveNav('operations');
    setActiveSubTab(target.mode);
  };

  const handleSubmitAttendanceChangeRequest = (
    req: Omit<AttendanceChangeRequest, 'id' | 'requestedAt' | 'status'>
  ) => {
    const newReq: AttendanceChangeRequest = {
      ...req,
      classSection: req.classSection || req.className || '',
      currentArrivalStatus:
        req.currentArrivalStatus || (req.shift === 'arrival' ? req.currentStatus : 'Present') || 'Pending',
      currentDepartureStatus:
        req.currentDepartureStatus || (req.shift === 'departure' ? req.currentStatus : 'Present') || 'Pending',
      proposedArrivalStatus:
        req.proposedArrivalStatus ||
        (req.shift === 'arrival' ? req.requestedStatus : req.currentArrivalStatus || 'Present'),
      proposedDepartureStatus:
        req.proposedDepartureStatus ||
        (req.shift === 'departure' ? req.requestedStatus : req.currentDepartureStatus || 'Present'),
      id: `acr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      requestedAt: new Date().toISOString(),
      status: 'Pending Admin Approval',
    };
    setAttendanceChangeRequests((prev) => {
      const next = [newReq, ...prev];
      saveAttendanceChangeRequests(next);
      return next;
    });
  };

  const handleReviewAttendanceChangeRequest = async (
    id: string,
    action: 'Approve' | 'Reject',
    remarks?: string
  ) => {
    const targetReq = attendanceChangeRequests.find((r) => r.id === id);
    if (!targetReq) return;

    if (action === 'Approve') {
      const entries: Array<{
        recordId: string;
        source: 'driver' | 'assistant';
        value: string;
        reason?: string;
      }> = [];
      const reasonStr = `Admin Approved Change Request: ${targetReq.reason}${
        remarks ? ` (${remarks})` : ''
      }`;
      if (targetReq.shift && targetReq.requestedStatus) {
        entries.push({
          recordId: targetReq.recordId,
          source: targetReq.shift === 'arrival' ? 'driver' : 'assistant',
          value: targetReq.requestedStatus,
          reason: reasonStr,
        });
      } else {
        if (targetReq.proposedArrivalStatus && targetReq.proposedArrivalStatus !== 'Pending') {
          entries.push({
            recordId: targetReq.recordId,
            source: 'driver',
            value: targetReq.proposedArrivalStatus,
            reason: reasonStr,
          });
        }
        if (targetReq.proposedDepartureStatus && targetReq.proposedDepartureStatus !== 'Pending') {
          entries.push({
            recordId: targetReq.recordId,
            source: 'assistant',
            value: targetReq.proposedDepartureStatus,
            reason: reasonStr,
          });
        }
      }
      if (entries.length > 0) {
        await handleBatchSaveAttendance(entries);
      }
    }

    setAttendanceChangeRequests((prev) => {
      const next = prev.map((r) =>
        r.id === id
          ? {
              ...r,
              status: (action === 'Approve' ? 'Approved' : 'Rejected') as 'Approved' | 'Rejected',
              reviewedBy: currentUser?.fullName || 'Admin',
              reviewedAt: new Date().toISOString(),
              reviewRemarks: remarks,
              adminRemarks: remarks,
            }
          : r
      );
      saveAttendanceChangeRequests(next);
      return next;
    });
  };

  const handleAcknowledgeUnmarkedAttendance = (payload: {
    date: string;
    routeId: string;
    routeCode: string;
    campus: string;
    note: string;
  }) => {
    const newAck: AttendanceAcknowledgement = {
      id: `ack-${Date.now()}`,
      date: payload.date,
      routeId: payload.routeId,
      routeCode: payload.routeCode,
      campus: payload.campus,
      acknowledgedBy: currentUser?.fullName || activeRole,
      acknowledgedByRole: activeRole,
      acknowledgedAt: new Date().toISOString(),
      note: payload.note,
    };
    setAttendanceAcknowledgements((prev) => {
      const next = [newAck, ...prev];
      saveAttendanceAcknowledgements(next);
      return next;
    });
  };

  const handleVerifyTrip = async (
    tripId: string,
    notes?: string,
    statusOverride?: 'Arrived' | 'Departed' | 'Completed',
    timingPayload?: {
      inTime?: string;
      outTime?: string;
      inStrength?: number;
      outStrength?: number;
      strengthMismatchRemark?: string;
    }
  ) => {
    const nowHHMM = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    // Optimistically update dailyTrips immediately in 0ms so Arrival/Departure Time is marked right away
    setDailyTrips((prev) => {
      const next = [...prev];
      const existingIdx = next.findIndex((t) => t.id === tripId);
      if (existingIdx >= 0) {
        const cur = { ...next[existingIdx] };
        if (statusOverride) cur.status = statusOverride;
        if (notes !== undefined) cur.notes = notes;
        if (timingPayload?.inTime !== undefined) cur.inTime = timingPayload.inTime;
        else if (statusOverride === 'Arrived' && !cur.inTime) cur.inTime = nowHHMM;
        if (timingPayload?.outTime !== undefined) cur.outTime = timingPayload.outTime;
        else if (statusOverride === 'Departed' && !cur.outTime) cur.outTime = nowHHMM;
        if (timingPayload?.inStrength !== undefined) cur.inStrength = timingPayload.inStrength;
        if (timingPayload?.outStrength !== undefined) cur.outStrength = timingPayload.outStrength;
        if (timingPayload?.strengthMismatchRemark !== undefined) {
          cur.strengthMismatchRemark = timingPayload.strengthMismatchRemark;
        }
        next[existingIdx] = cur;
        return next;
      }
      if (tripId.startsWith('dt-') && tripId.length > 14) {
        const datePart = tripId.slice(-10);
        const routeIdPart = tripId.slice(3, -11);
        const route = routes.find((r) => r.id === routeIdPart || r.code === routeIdPart);
        if (route) {
          const veh = vehicles.find(
            (v) => v.id === route.vehicleId || v.registrationNumber === route.vehicleNumber
          );
          next.push({
            id: `dt-${route.id}-${datePart}`,
            date: datePart,
            campus: route.campus,
            routeId: route.id,
            routeName: route.code,
            vehicleId: route.vehicleId,
            vehicleNumber: route.vehicleNumber,
            driverName: veh?.assignedDriverName || 'Assigned Driver',
            helperName: veh?.assignedHelperName,
            tripNumber: route.tripNumber,
            shiftName: `Trip ${route.tripNumber} — ${route.name || route.code}`,
            status: statusOverride || 'Arrived',
            rosterCount: 0,
            presentCount: 0,
            absentCount: 0,
            mismatchCount: 0,
            plannedStartTime: '06:40 AM',
            plannedEndTime: '07:30 AM',
            inTime:
              timingPayload?.inTime !== undefined
                ? timingPayload.inTime
                : statusOverride === 'Arrived'
                ? nowHHMM
                : undefined,
            outTime:
              timingPayload?.outTime !== undefined
                ? timingPayload.outTime
                : statusOverride === 'Departed'
                ? nowHHMM
                : undefined,
            inStrength: timingPayload?.inStrength,
            outStrength: timingPayload?.outStrength,
            strengthMismatchRemark: timingPayload?.strengthMismatchRemark,
            notes,
            verifiedBy: activeRole,
            verifiedAt: new Date().toISOString(),
          });
        }
      }
      return next;
    });

    const verified = await api.verifyTrip(tripId, activeRole, notes, statusOverride, timingPayload);
    if (verified && verified.id) {
      setDailyTrips((prev) => {
        const idx = prev.findIndex((t) => t.id === verified.id);
        const next =
          idx >= 0 ? prev.map((t) => (t.id === verified.id ? verified : t)) : [...prev, verified];
        patchCachedBootstrap((boot) => {
          boot.trips = next;
        });
        return next;
      });
    }
  };

  const handleCancelTrip = async (tripId: string, reason: string) => {
    const cancelled = await api.cancelTrip(tripId, reason, activeRole);
    if (cancelled && cancelled.id) {
      setDailyTrips((prev) => {
        const idx = prev.findIndex((t) => t.id === cancelled.id);
        const next =
          idx >= 0 ? prev.map((t) => (t.id === cancelled.id ? cancelled : t)) : [...prev, cancelled];
        patchCachedBootstrap((boot) => {
          boot.trips = next;
        });
        return next;
      });
    }
  };

  const handleOpenPrintPack = async (
    routeId: string,
    shiftName: string,
    weekStartDate: string,
    weekEndDate?: string
  ) => {
    await api.getDriverRegisterPack(routeId, shiftName, weekStartDate, weekEndDate);
  };

  // --- Fees & Collection Handlers ---
  const handleRunBilling = async (month: string) => {
    const res = await api.runMonthlyBilling(month, activeRole);
    await loadAllData();
    return res;
  };

  const handleRecordReceipt = async (data: any) => {
    const res = await api.recordReceipt(data);
    if (res && res.id) {
      setReceipts((prev) => {
        const next = prev.some((r) => r.id === res.id) ? prev : [res, ...prev];
        patchCachedBootstrap((boot) => {
          boot.receipts = next;
        });
        return next;
      });
      if (res.studentId && res.balanceDueAfter !== undefined) {
        setStudents((prev) => {
          const next = prev.map((s) =>
            s.id === res.studentId ? { ...s, balanceDue: Number(res.balanceDueAfter) } : s
          );
          patchCachedBootstrap((boot) => {
            boot.students = next;
          });
          return next;
        });
      }
    }
    await Promise.all([
      refreshExpensesQuick(),
      api.getInvoices().then((invs) => {
        if (Array.isArray(invs)) {
          setInvoices(invs);
          patchCachedBootstrap((boot) => {
            boot.invoices = invs;
          });
        }
      }).catch(() => {}),
    ]);
    return res;
  };

  const handleDeleteReceipt = async (receiptId: string, reason?: string) => {
    const prevReceipts = receipts;
    setReceipts((prev) => prev.filter((r) => r.id !== receiptId && r.receiptNo !== receiptId));
    try {
      const res = await api.deleteReceipt(receiptId, reason, activeRole);
      setReceipts((prev) => {
        const next = prev.filter((r) => r.id !== receiptId && r.receiptNo !== receiptId);
        patchCachedBootstrap((boot) => {
          boot.receipts = next;
        });
        return next;
      });
      if (res && res.studentId && res.updatedBalanceDue !== undefined) {
        setStudents((prev) => {
          const next = prev.map((s) =>
            s.id === res.studentId ? { ...s, balanceDue: Number(res.updatedBalanceDue) } : s
          );
          patchCachedBootstrap((boot) => {
            boot.students = next;
          });
          return next;
        });
      }
      await Promise.all([
        refreshExpensesQuick(),
        api.getInvoices().then((invs) => {
          if (Array.isArray(invs)) {
            setInvoices(invs);
            patchCachedBootstrap((boot) => {
              boot.invoices = invs;
            });
          }
        }).catch(() => {}),
      ]);
      return res;
    } catch (err) {
      setReceipts(prevReceipts);
      throw err;
    }
  };

  const handleIssueWarningLetter = async (data: Partial<WarningLetter>) => {
    const res = await api.issueWarningLetter(data);
    if (res && res.id) {
      setWarningLetters((prev) => {
        const next = [res, ...prev.filter((w) => w.id !== res.id)];
        patchCachedBootstrap((boot) => {
          boot.warningLetters = next;
        });
        return next;
      });
    }
    return res;
  };

  const handleIssueWarningLettersBulk = async (entries: Partial<WarningLetter>[]) => {
    const res = await api.issueWarningLettersBulk(entries);
    if (Array.isArray(res) && res.length > 0) {
      const newIds = new Set(res.map((w) => w.id));
      setWarningLetters((prev) => {
        const next = [...res.slice().reverse(), ...prev.filter((w) => !newIds.has(w.id))];
        patchCachedBootstrap((boot) => {
          boot.warningLetters = next;
        });
        return next;
      });
    }
    return res;
  };

  const handleUploadWarningLetterAcknowledgement = async (
    id: string,
    payload: {
      acknowledgementSlip: string;
      acknowledgementFileName?: string;
      acknowledgementReceivedDate?: string;
      acknowledgementUploadedBy?: string;
      acknowledgementRemarks?: string;
    }
  ) => {
    const res = await api.uploadWarningLetterAcknowledgement(id, payload);
    if (res && res.id) {
      setWarningLetters((prev) => {
        const next = prev.map((w) => (w.id === res.id || w.id === id ? { ...w, ...res } : w));
        patchCachedBootstrap((boot) => {
          boot.warningLetters = next;
        });
        return next;
      });
    }
    return res;
  };

  const handleDeleteWarningLetter = async (id: string) => {
    const prevList = warningLetters;
    setWarningLetters((prev) => prev.filter((w) => w.id !== id));
    try {
      const res = await api.deleteWarningLetter(id);
      patchCachedBootstrap((boot) => {
        if (Array.isArray(boot.warningLetters)) {
          boot.warningLetters = boot.warningLetters.filter((w: WarningLetter) => w.id !== id);
        }
      });
      return res;
    } catch (err) {
      setWarningLetters(prevList);
      throw err;
    }
  };

  const handleClearAllWarningLetters = async () => {
    const prevList = warningLetters;
    setWarningLetters([]);
    try {
      const res = await api.clearAllWarningLetters();
      patchCachedBootstrap((boot) => {
        boot.warningLetters = [];
      });
      return res;
    } catch (err) {
      setWarningLetters(prevList);
      throw err;
    }
  };

  const handleEvaluateSuspensions = async (threshold: number) => {
    const res = await api.evaluateSuspensions(threshold, activeRole);
    await loadAllData();
    return res;
  };

  // --- Expenses, Income & Fleet Logs Handlers ---
  const handleSaveExpenseHead = async (data: {
    id?: string;
    name: string;
    category?: string;
    requiresApproval?: boolean;
  }) => {
    const saved = await api.saveExpenseHead(data);
    await refreshExpensesQuick();
    return saved;
  };
  const handleDeleteExpenseHead = async (id: string) => {
    await api.deleteExpenseHead(id);
    await refreshExpensesQuick();
  };
  const handleAddExpense = async (data: Omit<ExpenseRecord, 'id' | 'expenseNo'>) => {
    const saved = await api.addExpense(data);
    lastLiveSyncAtRef.current = Date.now();
    if (saved && saved.id) {
      hasLoadedDataRef.current = true;
      setExpenses((prev) => [saved, ...prev.filter((e) => e.id !== saved.id)]);
      patchCachedBootstrap((boot) => {
        const prevExp = Array.isArray(boot.expenses) ? [...boot.expenses] : [];
        boot.expenses = [saved, ...prevExp.filter((e: ExpenseRecord) => e.id !== saved.id)];
      });
    }
    await refreshExpensesQuick(saved);
  };
  const handleUpdateExpense = async (
    id: string,
    data: Partial<ExpenseRecord> & { removeBillPhoto?: boolean }
  ) => {
    const updated = await api.updateExpense(id, data);
    lastLiveSyncAtRef.current = Date.now();
    await refreshExpensesQuick(updated);
    return updated;
  };
  const handleUpdateExpenseApproval = async (
    id: string,
    payload: {
      status?: 'Approved' | 'Rejected';
      approvalStatus?: 'Approved' | 'Rejected';
      approvedBy?: string;
      rejectionReason?: string;
    }
  ) => {
    const status = payload.status || payload.approvalStatus || 'Approved';
    await api.updateExpenseApproval(id, {
      status,
      approvedBy: payload.approvedBy || activeRole,
      rejectionReason: payload.rejectionReason,
    });
    await refreshExpensesQuick();
  };
  const handleDeleteExpense = async (id: string, reason?: string) => {
    await api.deleteExpense(id, reason, activeRole);
    await refreshExpensesQuick();
  };

  const handleSaveIncomeHead = async (data: Partial<IncomeHead>) => {
    const saved = await api.saveIncomeHead({
      id: data.id,
      name: data.name || 'Other Income',
      category: data.category,
      description: data.description,
    });
    setIncomeHeads((prev) => {
      const rest = prev.filter((h) => h.id !== saved.id && h.name.toLowerCase() !== saved.name.toLowerCase());
      return [saved, ...rest];
    });
    patchCachedBootstrap((boot) => {
      const prevH = Array.isArray(boot.incomeHeads) ? [...boot.incomeHeads] : [];
      boot.incomeHeads = [
        saved,
        ...prevH.filter((h: IncomeHead) => h.id !== saved.id && h.name.toLowerCase() !== saved.name.toLowerCase()),
      ];
      return boot;
    });
    await refreshExpensesQuick();
    return saved;
  };
  const handleDeleteIncomeHead = async (id: string) => {
    await api.deleteIncomeHead(id);
    setIncomeHeads((prev) => prev.filter((h) => h.id !== id));
    patchCachedBootstrap((boot) => {
      if (Array.isArray(boot.incomeHeads)) {
        boot.incomeHeads = boot.incomeHeads.filter((h: IncomeHead) => h.id !== id);
      }
      return boot;
    });
    await refreshExpensesQuick();
  };
  const handleAddOtherIncome = async (data: Omit<IncomeRecord, 'id' | 'incomeNo'>) => {
    const saved = await api.addIncome(data);
    setOtherIncomes((prev) => [saved, ...prev.filter((i) => i.id !== saved.id)]);
    patchCachedBootstrap((boot) => {
      const prevI = Array.isArray(boot.otherIncomes) ? [...boot.otherIncomes] : [];
      boot.otherIncomes = [saved, ...prevI.filter((i: IncomeRecord) => i.id !== saved.id)];
      return boot;
    });
    await refreshExpensesQuick();
    return saved;
  };
  const handleDeleteOtherIncome = async (id: string, reason?: string) => {
    await api.deleteIncome(id, reason, activeRole);
    setOtherIncomes((prev) => prev.filter((i) => i.id !== id));
    patchCachedBootstrap((boot) => {
      if (Array.isArray(boot.otherIncomes)) {
        boot.otherIncomes = boot.otherIncomes.filter((i: IncomeRecord) => i.id !== id);
      }
      return boot;
    });
    await refreshExpensesQuick();
  };

  const handleRecordOdometer = async (data: Omit<OdometerLog, 'id'>) => {
    await api.recordOdometer(data);
    await refreshExpensesQuick();
  };
  const handleSettleFuelAdvance = async (data: any) => {
    await api.settleFuelAdvance(data);
    await loadAllData();
  };
  const handleAddMaintenance = async (data: any) => {
    await api.addMaintenance(data);
    await loadAllData();
  };
  const handleUpdateMaintenanceStatus = async (
    id: string,
    payload: {
      status: MaintenanceRequest['status'];
      approvedBy?: string;
      rejectionReason?: string;
      actualCost?: number;
      workDoneDetails?: string;
      invoiceNumber?: string;
      vendorName?: string;
    }
  ) => {
    await api.updateMaintenanceStatus(id, payload);
    await loadAllData();
  };

  // --- Accounts & Vouchers Handlers ---
  const handleCreateVoucher = async (data: any) => {
    await api.postVoucher(data);
    await refreshExpensesQuick();
  };

  const applyContraVoucherResponse = async (res: { voucher: JournalVoucher; accounts?: AccountHead[] }) => {
    if (res?.voucher) {
      setVouchers((prev) => [res.voucher, ...prev.filter((v) => v.id !== res.voucher.id)]);
      if (Array.isArray(res.accounts)) {
        setAccounts(res.accounts);
      }
      patchCachedBootstrap((boot) => {
        const prevV = Array.isArray(boot.vouchers) ? [...boot.vouchers] : [];
        boot.vouchers = [res.voucher, ...prevV.filter((v: JournalVoucher) => v.id !== res.voucher.id)];
        if (Array.isArray(res.accounts)) {
          boot.accounts = res.accounts;
        }
        return boot;
      });
    }
    await refreshExpensesQuick();
    return res;
  };

  const handleDepositCashToBank = async (data: {
    campus: 'Sr' | 'Jr';
    date?: string;
    amount: number;
    bankAccountName?: string;
    referenceNo?: string;
    narration?: string;
    depositedBy?: string;
  }) => {
    const res = await api.recordCashBankDeposit({
      ...data,
      role: activeRole,
    });
    return applyContraVoucherResponse(res);
  };

  const handleWithdrawBankToCash = async (data: {
    campus: 'Sr' | 'Jr';
    date?: string;
    amount: number;
    bankAccountName?: string;
    referenceNo?: string;
    narration?: string;
    depositedBy?: string;
  }) => {
    const res = await api.recordBankCashWithdrawal({
      ...data,
      role: activeRole,
    });
    return applyContraVoucherResponse(res);
  };

  const handleInterCampusTransfer = async (data: {
    fromCampus: 'Sr' | 'Jr';
    fromMode: 'Cash' | 'Bank';
    toCampus: 'Sr' | 'Jr';
    toMode: 'Cash' | 'Bank';
    date?: string;
    amount: number;
    bankAccountName?: string;
    referenceNo?: string;
    narration?: string;
    transferredBy?: string;
  }) => {
    if (!isAdmin) {
      throw new Error('Access Denied: Only Admin can transfer funds between campuses.');
    }
    const res = await api.recordInterCampusTransfer({
      ...data,
      role: activeRole,
    });
    return applyContraVoucherResponse(res);
  };

  const handleDeleteVoucher = async (id: string, reason?: string) => {
    await api.deleteVoucher(id, reason, activeRole);
    setVouchers((prev) => prev.filter((v) => v.id !== id));
    patchCachedBootstrap((boot) => {
      if (Array.isArray(boot.vouchers)) {
        boot.vouchers = boot.vouchers.filter((v: JournalVoucher) => v.id !== id);
      }
      return boot;
    });
    await refreshExpensesQuick();
  };

  // Computed counts for sidebar & dashboard
  const suspendedCount = students.filter(
    (s) =>
      (s.transportStatus === 'Suspended' ||
        s.pendingSuspensionRequest?.status === 'Pending Approval') &&
      !s.activePermissionLetter
  ).length;
  const pendingSuspensionCount = students.filter(
    (s) => s.pendingSuspensionRequest?.status === 'Pending Approval' && !s.activePermissionLetter
  ).length;
  const pendingExpensesCount = expenses.filter((e) => e.approvalStatus === 'Pending Approval').length;
  const pendingMaintCount = maintenance.filter(
    (m) => m.status === 'Pending Approval' || m.status === 'Open'
  ).length;
  const pendingMemberReqCount = memberRequests.filter(
    (r) => r.status === 'Pending Coordinator Approval' || r.status === 'Pending Admin Approval'
  ).length;
  const pendingApprovalsCount =
    pendingExpensesCount + pendingMaintCount + pendingSuspensionCount + pendingMemberReqCount;

  const dashboardSummary: DashboardSummary | null = reportsSummary
    ? {
        totalActiveMembers: reportsSummary.metrics.activeStudents,
        suspendedMembersCount: reportsSummary.metrics.suspendedStudents,
        totalVehicles: reportsSummary.metrics.totalVehicles,
        activeRoutesCount: routes.length,
        monthlyRevenueCollected: reportsSummary.metrics.totalCollected,
        totalPendingDues: reportsSummary.metrics.totalOutstanding,
        monthlyExpensesTotal: reportsSummary.metrics.totalExpensesAll,
        openMaintenanceCount: pendingMaintCount,
      }
    : null;

  const androidInstallerModal = isAndroidModalOpen ? (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-xl w-full overflow-hidden">
        <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-emerald-400">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold">Install Android App Directly to Phone</h3>
              <p className="text-xs text-slate-300">
                Narendra Edu Valley Transit ERP • Standalone Android Package (WebAPK)
              </p>
            </div>
          </div>
          <button
            onClick={() => setIsAndroidModalOpen(false)}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[82vh] overflow-y-auto text-xs text-slate-700">
          {/* Option 1: Direct .APK File Download + 1-Tap Phone Install */}
          <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <span className="inline-block px-2 py-0.5 rounded-md bg-emerald-700 text-white text-[10px] font-bold uppercase tracking-wider mb-1">
                  Direct Android APK File Download &amp; Phone Installer
                </span>
                <h4 className="text-sm font-bold text-slate-900">
                  Download `Narendra-Edu-Valley-Transport.apk` Directly to Phone / Computer
                </h4>
                <p className="text-slate-600 mt-0.5">
                  Click below to directly download the `.apk` file or install the standalone Android app straight into your phone&apos;s app drawer.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <a
                href="/api/download-apk"
                download="Narendra-Edu-Valley-Transport.apk"
                className="w-full py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-md cursor-pointer text-center"
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>Download .APK File Directly</span>
              </a>

              {deferredPrompt ? (
                <button
                  type="button"
                  onClick={handleInstallAndroidApp}
                  className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs flex items-center justify-center gap-2 shadow-md cursor-pointer"
                >
                  <Smartphone className="w-4 h-4 shrink-0" />
                  <span>1-Tap Direct Phone Install</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    const promptEvent = (window as any).__deferredPwaPrompt;
                    if (promptEvent) {
                      setDeferredPrompt(promptEvent);
                      promptEvent.prompt();
                      return;
                    }
                    const link = document.createElement('a');
                    link.href = '/api/download-apk';
                    link.download = 'Narendra-Edu-Valley-Transport.apk';
                    document.body.appendChild(link);
                    link.click();
                    document.body.removeChild(link);
                  }}
                  className="w-full py-3 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                >
                  <Smartphone className="w-4 h-4 shrink-0" />
                  <span>Install Directly on Android</span>
                </button>
              )}
            </div>

            <div className="bg-white/90 rounded-lg p-3 border border-emerald-200 text-slate-700 space-y-1.5">
              <p className="font-bold text-slate-900">
                How to Open / Install on Android Phone:
              </p>
              <ol className="list-decimal list-inside space-y-1 text-slate-700">
                <li>
                  Tap <strong>&quot;Download .APK File Directly&quot;</strong> above to download <code className="font-mono font-bold">Narendra-Edu-Valley-Transport.apk</code> directly to your device, or tap <strong>1-Tap Direct Phone Install</strong>.
                </li>
                <li>
                  In Chrome on Android, you can also tap the <strong>⋮ (Three Dots Menu)</strong> at the top-right and select <strong>&quot;Install app&quot;</strong> to install the full-screen app directly into your phone&apos;s app drawer.
                </li>
              </ol>
            </div>
          </div>

          {/* Shareable App URL + QR Code for Android Phones */}
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row items-center gap-4">
            <div className="bg-white p-2 rounded-xl border border-slate-200 shrink-0">
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=140x140&data=${encodeURIComponent(
                  `${window.location.origin}/api/download-apk`
                )}`}
                alt="Scan QR to download Android APK"
                className="w-28 h-28 rounded-lg"
              />
            </div>
            <div className="flex-1 space-y-2 w-full">
              <div className="flex items-center gap-1.5 font-bold text-slate-900 text-xs">
                <QrCode className="w-4 h-4 text-slate-700" />
                <span>Scan QR Code or Copy Direct .APK Download Link</span>
              </div>
              <p className="text-slate-600">
                Scan with your Android camera or share this direct `.apk` download link on WhatsApp:
              </p>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={`${window.location.origin}/api/download-apk`}
                  className="flex-1 px-3 py-2 rounded-lg border border-slate-300 bg-white font-mono text-[11px] text-slate-800"
                />
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(`${window.location.origin}/api/download-apk`);
                    setCopiedUrl(true);
                    setTimeout(() => setCopiedUrl(false), 2500);
                  }}
                  className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  {copiedUrl ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedUrl ? 'Copied' : 'Copy Link'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end">
          <button
            onClick={() => setIsAndroidModalOpen(false)}
            className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  ) : null;

  // Render Public School Website or Transport Login View if not authenticated
  if (!currentUser) {
    if (unauthScreen === 'public_website') {
      return (
        <>
          <PublicWebsiteView
            config={config}
            campuses={campuses}
            routesCount={routes.length}
            vehiclesCount={vehicles.length}
            villagesCount={villages.length}
            onOpenTransportLogin={() => setUnauthScreen('transport_login')}
            onInstallAndroidApk={handleInstallAndroidApp}
            isAppInstalled={isAppInstalled}
          />
          {androidInstallerModal}
        </>
      );
    }
    return (
      <>
        <LoginView
          config={config}
          onLogin={handleLogin}
          onBackToWebsite={() => setUnauthScreen('public_website')}
          onInstallAndroidApk={handleInstallAndroidApp}
          isAppInstalled={isAppInstalled}
        />
        {androidInstallerModal}
      </>
    );
  }

  return (
    <div className="min-h-screen flex bg-slate-100 text-slate-900 font-sans">
      {/* Left Navigation Sidebar */}
      <Sidebar
        activeKey={activeNav}
        activeSubTab={activeSubTab}
        onSelect={handleNavigate}
        currentRole={activeRole}
        suspendedCount={suspendedCount}
        resumesCount={resumes.length}
        pendingApprovalsCount={pendingApprovalsCount}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header Bar */}
        <header className="bg-white border-b border-slate-200/80 px-3 py-2.5 sm:px-6 sm:py-3.5 sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2.5 sm:gap-4 shadow-2xs print:hidden">
          <div className="flex items-center gap-2 sm:gap-3">
            {/* Home & Back Navigation Buttons */}
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200 shrink-0">
              <button
                type="button"
                onClick={handleGoHome}
                title="Go to Home / Dashboard"
                className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                  activeNav === 'dashboard' && !memberProfileOpenedExternally
                    ? 'bg-slate-900 text-amber-400 shadow-2xs'
                    : 'text-slate-700 hover:bg-white hover:text-slate-950'
                }`}
              >
                <Home className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Home</span>
              </button>
              <button
                type="button"
                onClick={handleGoBack}
                disabled={navHistory.length === 0 && activeNav === 'dashboard' && !memberProfileOpenedExternally}
                title="Back to Previous Screen"
                className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  navHistory.length > 0 || activeNav !== 'dashboard' || memberProfileOpenedExternally
                    ? 'bg-white text-slate-900 hover:bg-amber-50 hover:text-amber-900 border border-slate-200/80 shadow-2xs cursor-pointer'
                    : 'text-slate-400 cursor-not-allowed opacity-60'
                }`}
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleGoHome}
              title="Go to Home / Dashboard"
              className="flex items-center gap-2 sm:gap-2.5 text-left cursor-pointer group"
            >
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-slate-900 text-amber-400 flex items-center justify-center font-bold shadow-xs shrink-0 group-hover:bg-slate-800 transition-colors">
                <Bus className="w-4 h-4 sm:w-5 sm:h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h1 className="text-sm sm:text-base font-bold text-slate-900 tracking-tight group-hover:text-amber-700 transition-colors">
                    {config.schoolName}
                  </h1>
                  <span className="px-2 py-0.5 text-[10px] sm:text-[11px] font-mono font-semibold bg-amber-100 text-amber-900 rounded-md">
                    {config.currentAcademicSession || config.academicYear || '2026-2027'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 hidden sm:block">
                  {config.tagline} {config.address ? `• ${config.address}` : ''}
                </p>
              </div>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Signed-In User & Active Role Badge */}
            <div className="flex items-center gap-1.5 sm:gap-2 bg-slate-100 px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-xl border border-slate-200">
              <UserCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-700" />
              <div className="text-xs">
                <span className="font-bold text-slate-900">{currentUser.fullName}</span>
                <span className="text-slate-500 font-mono text-[11px] ml-1 hidden md:inline">(@{currentUser.username})</span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                  activeRole === 'Admin'
                    ? 'bg-amber-500 text-slate-950'
                    : activeRole === 'Principal'
                    ? 'bg-teal-600 text-white'
                    : activeRole === 'Transport Coordinator'
                    ? 'bg-sky-600 text-white'
                    : activeRole === 'Attendance Incharge'
                    ? 'bg-violet-600 text-white'
                    : 'bg-emerald-600 text-white'
                }`}
              >
                {activeRole}
              </span>
              {isPrincipal && (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-teal-50 text-teal-800 border border-teal-200">
                  All Campuses • View-Only
                </span>
              )}
              {currentUser.campus && currentUser.campus !== 'All Campuses' && (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-200">
                  Campus: {currentUser.campus}
                </span>
              )}
            </div>

            {/* Android App / APK Installer Button */}
            <button
              onClick={handleInstallAndroidApp}
              className="flex items-center gap-1.5 px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white transition-colors cursor-pointer shadow-2xs"
              title="Install Android App Directly to Phone (WebAPK)"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isAppInstalled ? 'Android App Active' : 'Download Android APK'}</span>
            </button>

            {/* Admin Quick Button: Manage Users & Passwords */}
            {isAdmin && (
              <button
                onClick={() => handleNavigate('masters', 'users')}
                className="flex items-center gap-1.5 px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 text-amber-400 transition-colors cursor-pointer shadow-2xs"
                title="Create or Edit Usernames, Names & Passwords for Admin, Coordinator, and Assistant"
              >
                <KeyRound className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Users &amp; Passwords</span>
              </button>
            )}

            <button
              onClick={() => handleLogout(false)}
              className="flex items-center gap-1.5 px-2.5 py-1 sm:px-3 sm:py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 text-xs font-bold transition-colors cursor-pointer"
              title="Sign Out or Switch Role Account"
            >
              <LogOut className="w-3.5 h-3.5 text-rose-600" />
              <span className="hidden sm:inline">Switch User /</span>
              <span>Logout</span>
            </button>
          </div>
        </header>

        {/* Main Workspace Container */}
        <main
          onSubmitCapture={(e) => {
            if (isPrincipal) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          className="flex-1 p-3 sm:p-6 max-w-[1600px] w-full mx-auto"
        >
          {isPrincipal && (
            <div className="mb-4 px-4 py-2.5 rounded-xl bg-teal-50 border border-teal-200 text-teal-900 flex flex-wrap items-center justify-between gap-2 text-xs print:hidden">
              <div className="flex items-center gap-2 font-semibold">
                <Shield className="w-4 h-4 text-teal-700 shrink-0" />
                <span>
                  View-Only Mode (Principal): Full viewing, print &amp; export access across All Campuses, Senior (Sr), and Junior (Jr). Adding, editing, and deleting records are disabled.
                </span>
              </div>
              <span className="px-2 py-0.5 rounded bg-teal-700 text-white font-bold text-[10px] uppercase tracking-wider">
                Read-Only Access
              </span>
            </div>
          )}

          {error && (
            <div className="mb-6 p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 flex items-center justify-between gap-4 text-xs">
              <div className="flex items-center gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{error}</span>
              </div>
              <button
                onClick={() => setError(null)}
                className="px-2.5 py-1 rounded-lg bg-rose-100 hover:bg-rose-200 font-semibold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {isShowingOfflineCache && !loading && (
            <div className="mb-4 px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex flex-wrap items-center justify-between gap-2 text-xs print:hidden">
              <div className="flex items-center gap-2 font-medium">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Showing saved offline data because the network connection timed out. Recent entries from other devices may not be visible yet.
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  activeNav === 'expenses' ? refreshExpensesQuick() : loadAllData(true)
                }
                className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold cursor-pointer flex items-center gap-1.5"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Retry Live Sync</span>
              </button>
            </div>
          )}

          {loading ? (
            <div className="py-24 flex flex-col items-center justify-center gap-3 text-slate-500">
              <RefreshCw className="w-7 h-7 animate-spin text-amber-500" />
              <p className="text-sm font-medium">Loading Transport ERP Modules...</p>
              <button
                type="button"
                onClick={() => setLoading(false)}
                className="mt-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs cursor-pointer shadow-xs"
              >
                Open Dashboard Immediately
              </button>
            </div>
          ) : (
            <>
              {activeNav === 'dashboard' && (
                <DashboardView
                  summary={dashboardSummary}
                  students={students}
                  vehicles={vehicles}
                  routes={routes}
                  dailyTrips={dailyTrips}
                  attendanceRecords={attendanceRecords}
                  memberRequests={memberRequests}
                  absenteeCalls={absenteeCalls}
                  complaints={complaints}
                  feeReceipts={receipts}
                  incomes={otherIncomes}
                  vouchers={vouchers}
                  expenses={expenses}
                  maintenance={maintenance}
                  feeFollowUps={feeFollowUps}
                  disciplineRecords={disciplineRecords}
                  isAdmin={isAdmin}
                  currentRoleName={activeRole}
                  userCampus={currentUser?.campus}
                  onNavigate={handleNavigate as any}
                  onOpenMemberProfile={handleOpenMemberProfileFromAnywhere}
                  onSelectRouteForAttendance={handleSelectRouteForAttendance}
                  onBatchSaveAttendance={isPrincipal ? undefined : handleBatchSaveAttendance}
                  attendanceChangeRequests={attendanceChangeRequests}
                  attendanceAcknowledgements={attendanceAcknowledgements}
                  onSubmitAttendanceChangeRequest={isPrincipal ? undefined : handleSubmitAttendanceChangeRequest}
                  onReviewAttendanceChangeRequest={isPrincipal ? undefined : handleReviewAttendanceChangeRequest}
                  onAcknowledgeUnmarkedAttendance={isPrincipal ? undefined : handleAcknowledgeUnmarkedAttendance}
                  onUpdateExpenseApproval={isPrincipal ? undefined : handleUpdateExpenseApproval}
                  onUpdateMaintenanceStatus={isPrincipal ? undefined : handleUpdateMaintenanceStatus}
                  onAddMaintenance={isPrincipal ? undefined : handleAddMaintenance}
                  onReviewSuspensionRequest={isPrincipal ? undefined : handleReviewSuspensionRequest}
                  onCoordinatorReviewMemberRequest={isPrincipal ? undefined : handleCoordinatorReviewMemberRequest}
                  onAdminReviewMemberRequest={isPrincipal ? undefined : handleAdminReviewMemberRequest}
                  onResolveComplaint={isPrincipal ? undefined : handleResolveComplaint}
                  onSaveAbsenteeCall={isPrincipal ? undefined : handleSaveAbsenteeCall}
                />
              )}

              {activeNav === 'masters' && (
                <MastersView
                  config={config}
                  campuses={campuses}
                  memberTypes={memberTypes}
                  classes={classes}
                  sections={sections}
                  trips={trips}
                  designations={designations}
                  villages={villages}
                  vehicles={vehicles}
                  routes={routes}
                  students={students}
                  employees={employees}
                  vehicleAssignments={vehicleAssignments}
                  onSaveVehicleAssignment={handleSaveVehicleAssignment}
                  users={users}
                  onSaveUser={handleSaveUser}
                  onDeleteUser={handleDeleteUser}
                  isAdmin={isAdmin}
                  currentRole={activeRole}
                  initialSubTab={activeSubTab || undefined}
                  onUpdateConfig={handleUpdateConfig}
                  onUpdateFeesSetup={handleUpdateFeesSetup}
                  onAddCampus={handleAddCampus}
                  onUpdateCampus={handleUpdateCampus}
                  onRemoveCampus={handleRemoveCampus}
                  onAddMemberType={handleAddMemberType}
                  onUpdateMemberType={handleUpdateMemberType}
                  onRemoveMemberType={handleRemoveMemberType}
                  onAddClass={handleAddClass}
                  onUpdateClass={handleUpdateClass}
                  onRemoveClass={handleRemoveClass}
                  onAddSection={handleAddSection}
                  onUpdateSection={handleUpdateSection}
                  onRemoveSection={handleRemoveSection}
                  onAddTrip={handleAddTrip}
                  onUpdateTrip={handleUpdateTrip}
                  onRemoveTrip={handleRemoveTrip}
                  onSaveDesignation={handleSaveDesignation}
                  onRemoveDesignation={handleRemoveDesignation}
                  onSaveVillage={handleSaveVillage}
                  onDeleteVillage={handleDeleteVillage}
                  onSaveVehicle={handleSaveVehicle}
                  onDeleteVehicle={handleDeleteVehicle}
                  onSaveRoute={handleSaveRoute}
                  onDeleteRoute={handleDeleteRoute}
                />
              )}

              {activeNav === 'members' && (
                <MembersView
                  schoolName={config.schoolName}
                  isAdmin={isAdmin}
                  currentRole={activeRole}
                  userCampus={currentUser?.campus}
                  students={students}
                  employees={employees}
                  villages={villages}
                  routes={routes}
                  vehicles={vehicles}
                  campuses={campuses}
                  memberTypes={memberTypes}
                  classes={classes}
                  sections={sections}
                  invoices={invoices}
                  receipts={receipts}
                  attendanceRecords={attendanceRecords}
                  feeFollowUps={feeFollowUps}
                  warningLetters={warningLetters}
                  disciplineRecords={disciplineRecords}
                  complaints={complaints}
                  memberRequests={memberRequests}
                  onCreateMemberRequest={handleCreateMemberRequest}
                  onCoordinatorReviewMemberRequest={isPrincipal ? undefined : handleCoordinatorReviewMemberRequest}
                  onAdminReviewMemberRequest={isPrincipal ? undefined : handleAdminReviewMemberRequest}
                  onSaveComplaint={isPrincipal ? undefined : handleSaveComplaint}
                  onResolveComplaint={isPrincipal ? undefined : handleResolveComplaint}
                  onDeleteComplaint={handleDeleteComplaint}
                  initialStatusFilter={
                    activeSubTab === 'Suspended' || activeSubTab === 'suspended'
                      ? 'Suspended'
                      : activeSubTab === 'discipline'
                      ? 'discipline'
                      : activeSubTab === 'requests'
                      ? 'requests'
                      : activeSubTab === 'complaints'
                      ? 'complaints'
                      : 'all'
                  }
                  externalOpenMemberId={externalOpenMemberId}
                  externalOpenProfileTab={externalOpenMemberTab}
                  openedExternally={memberProfileOpenedExternally}
                  canGoBack={navHistory.length > 0 || memberProfileOpenedExternally}
                  onGoBack={handleGoBack}
                  onClearExternalMemberId={() => {
                    setExternalOpenMemberId(null);
                    setExternalOpenMemberTab(null);
                  }}
                  onSaveStudent={handleSaveStudent}
                  onDeleteStudent={handleDeleteStudent}
                  onReactivateStudent={handleReactivateStudent}
                  onGrantPermissionLetter={handleGrantPermissionLetter}
                  onSuspendStudent={isPrincipal ? undefined : handleSuspendStudent}
                  onReviewSuspensionRequest={isPrincipal ? undefined : handleReviewSuspensionRequest}
                  onChangeMemberStatus={isPrincipal ? undefined : handleChangeMemberStatus}
                  onAddFeeFollowUp={isPrincipal ? undefined : (handleAddFeeFollowUp as any)}
                  onDeleteFeeFollowUp={isPrincipal ? undefined : handleDeleteFeeFollowUp}
                  onIssueWarningLetter={isPrincipal ? undefined : handleIssueWarningLetter}
                  onUploadWarningLetterAck={isPrincipal ? undefined : handleUploadWarningLetterAcknowledgement}
                  onDeleteWarningLetter={isAdmin ? handleDeleteWarningLetter : undefined}
                  onAddDisciplineRecord={isPrincipal ? undefined : (handleAddDisciplineRecord as any)}
                  onDeleteDisciplineRecord={isPrincipal ? undefined : handleDeleteDisciplineRecord}
                  onQuickCollectFeeForMember={isPrincipal ? undefined : handleQuickCollectFeeForMember}
                  onNavigateToMasters={() => handleNavigate('masters')}
                  onAddClass={handleAddClass}
                  onAddSection={handleAddSection}
                  onAddCampus={handleAddCampus}
                  onAddMemberType={handleAddMemberType}
                />
              )}

              {activeNav === 'resumes' && (
                <ResumesView
                  resumes={resumes}
                  designations={designations}
                  isAdmin={isAdmin}
                  isReadOnly={isPrincipal}
                  onSaveResume={handleSaveResume}
                  onDeleteResume={isAdmin ? handleDeleteResume : undefined}
                  onHireResume={handleHireResume}
                  onNavigateToEmployees={() => handleNavigate('staff')}
                />
              )}

              {activeNav === 'staff' && (
                <StaffView
                  schoolName={config.schoolName}
                  isAdmin={activeRole === 'Admin'}
                  currentRole={activeRole}
                  campuses={campuses}
                  employees={employees}
                  designations={designations}
                  resumes={resumes}
                  staffAttendance={staffAttendance}
                  staffAdvances={staffAdvances}
                  staffPayrolls={staffPayrolls}
                  holidays={holidays}
                  initialSubTab={activeSubTab || undefined}
                  onSaveEmployee={handleSaveEmployee}
                  onDeleteEmployee={isPrincipal ? undefined : handleDeleteEmployee}
                  onSaveResume={handleSaveResume}
                  onDeleteResume={isPrincipal ? undefined : handleDeleteResume}
                  onHireResume={handleHireResume}
                  onMarkStaffAttendance={isPrincipal ? undefined : handleMarkStaffAttendance}
                  onDeclareHoliday={isPrincipal ? undefined : handleDeclareHoliday}
                  onRemoveHoliday={isPrincipal ? undefined : handleRemoveHoliday}
                  onGiveStaffAdvance={isPrincipal ? undefined : handleGiveStaffAdvance}
                  onFinalizePayroll={isPrincipal ? undefined : handleFinalizePayroll}
                  onNavigateToResumes={() => handleNavigate('resumes')}
                />
              )}

              {activeNav === 'routes' && (
                <RoutesView
                  schoolName={config.schoolName}
                  campuses={campuses}
                  routes={routes}
                  services={services}
                  villages={villages}
                  stops={stops}
                  vehicles={vehicles}
                  students={students}
                  isReadOnly={isPrincipal}
                  initialSubTab={activeSubTab || 'routes'}
                  onOpenPrintPack={handleOpenPrintPack}
                  onUpdateRouteTimings={isPrincipal ? undefined : handleUpdateRouteTimings}
                  onOpenMemberProfile={(memberId, tab) =>
                    handleOpenMemberProfileFromAnywhere(memberId, tab)
                  }
                />
              )}

              {activeNav === 'vehicles' && (
                <VehiclesView
                  schoolName={config.schoolName}
                  config={config}
                  onUpdateConfig={isAdmin || activeRole === 'Transport Coordinator' ? handleUpdateConfig : undefined}
                  currentRole={activeRole}
                  vehicles={vehicles}
                  odometerLogs={odometerLogs}
                  fuelAdvances={fuelRecords}
                  maintenanceRequests={maintenance}
                  expenses={expenses}
                  initialSubTab={activeSubTab || 'odometer'}
                  onRecordOdometer={handleRecordOdometer}
                  onSettleFuelAdvance={handleSettleFuelAdvance}
                  onAddMaintenance={handleAddMaintenance}
                  onUpdateMaintenanceStatus={handleUpdateMaintenanceStatus}
                  onSaveVehicle={isPrincipal ? undefined : handleSaveVehicle}
                  onDeleteExpense={isAdmin ? handleDeleteExpense : undefined}
                />
              )}

              {activeNav === 'operations' && (
                <DailyOperationsView
                  schoolName={config.schoolName}
                  isAdmin={isAdmin}
                  currentRole={activeRole}
                  userCampus={currentUser?.campus}
                  campuses={campuses}
                  vehicles={vehicles}
                  trips={dailyTrips}
                  attendanceRecords={attendanceRecords}
                  absenteeCalls={absenteeCalls}
                  routes={routes}
                  services={services}
                  students={students}
                  initialSubTab={activeSubTab || 'board'}
                  externalTargetRoute={externalTargetRoute}
                  onClearExternalTargetRoute={() => setExternalTargetRoute(null)}
                  attendanceChangeRequests={attendanceChangeRequests}
                  attendanceAcknowledgements={attendanceAcknowledgements}
                  onSubmitAttendanceChangeRequest={isPrincipal ? undefined : handleSubmitAttendanceChangeRequest}
                  onReviewAttendanceChangeRequest={isPrincipal ? undefined : handleReviewAttendanceChangeRequest}
                  onAcknowledgeUnmarkedAttendance={isPrincipal ? undefined : handleAcknowledgeUnmarkedAttendance}
                  onSelectTrip={handleSelectTrip}
                  onSelectRouteForDate={handleSelectRouteForDate}
                  onMarkAttendance={handleMarkAttendance}
                  onBatchSaveAttendance={isPrincipal ? undefined : handleBatchSaveAttendance}
                  onResolveMismatch={handleResolveMismatch}
                  onVerifyTrip={handleVerifyTrip}
                  onCancelTrip={handleCancelTrip}
                  onOpenPrintPack={handleOpenPrintPack}
                  onSaveAbsenteeCall={handleSaveAbsenteeCall}
                  onConfirmEarlyArrival={handleConfirmEarlyArrival}
                  onOpenMemberProfile={(memberId, tab, returnSubTab) =>
                    handleOpenMemberProfileFromAnywhere(memberId, tab, returnSubTab)
                  }
                />
              )}

              {activeNav === 'fees' && (
                <FeesView
                  schoolName={config.schoolName}
                  currentRole={activeRole}
                  userCampus={currentUser?.campus}
                  campuses={campuses}
                  classes={classes}
                  sections={sections}
                  routes={routes}
                  vehicles={vehicles}
                  memberTypes={memberTypes}
                  invoices={invoices}
                  receipts={receipts}
                  followUps={feeFollowUps}
                  warningLetters={warningLetters}
                  students={students}
                  initialSubTab={activeSubTab || 'collect'}
                  preselectedStudentIdForCollect={isPrincipal ? null : preselectedFeeMemberId}
                  onClearPreselectedStudent={() => setPreselectedFeeMemberId(null)}
                  onRunBilling={handleRunBilling}
                  onRecordReceipt={handleRecordReceipt}
                  onDeleteReceipt={isPrincipal ? undefined : handleDeleteReceipt}
                  onAddFollowUp={isPrincipal ? undefined : handleAddFeeFollowUp}
                  onDeleteFollowUp={isPrincipal ? undefined : handleDeleteFeeFollowUp}
                  onIssueWarningLetter={isPrincipal ? undefined : handleIssueWarningLetter}
                  onIssueWarningLettersBulk={isPrincipal ? undefined : handleIssueWarningLettersBulk}
                  onDeleteWarningLetter={isAdmin ? handleDeleteWarningLetter : undefined}
                  onClearAllWarningLetters={isAdmin ? handleClearAllWarningLetters : undefined}
                  onEvaluateSuspensions={handleEvaluateSuspensions}
                  onSuspendStudent={isPrincipal ? undefined : handleSuspendStudent}
                  onPrintReceipt={() => window.print()}
                  onPrintWarningLetter={() => window.print()}
                  onOpenStudentProfile={(studentId, initialTab, returnSubTab) =>
                    handleOpenMemberProfileFromAnywhere(studentId, initialTab, returnSubTab)
                  }
                />
              )}

              {activeNav === 'expenses' && (
                <ExpensesView
                  schoolName={config.schoolName}
                  config={config}
                  onUpdateConfig={isAdmin || activeRole === 'Transport Coordinator' ? handleUpdateConfig : undefined}
                  isAdmin={isAdmin}
                  currentRole={activeRole}
                  userCampus={currentUser?.campus}
                  routes={routes}
                  students={students}
                  initialTab={activeSubTab === 'expense_heads' && isAdmin ? 'expense_heads' : 'expenses'}
                  expenses={expenses}
                  expenseHeads={expenseHeads}
                  vehicles={vehicles}
                  onSaveExpenseHead={handleSaveExpenseHead}
                  onDeleteExpenseHead={handleDeleteExpenseHead}
                  onAddExpense={handleAddExpense}
                  onUpdateExpense={isPrincipal ? undefined : handleUpdateExpense}
                  onUpdateExpenseApproval={isPrincipal ? undefined : handleUpdateExpenseApproval}
                  onDeleteExpense={isPrincipal ? undefined : handleDeleteExpense}
                  onRefreshExpenses={refreshExpensesQuick}
                  isRefreshingExpenses={isRefreshingExpenses}
                />
              )}

              {activeNav === 'accounts' && (
                <AccountsView
                  schoolName={config.schoolName}
                  isAdmin={isAdmin}
                  currentRole={activeRole}
                  userCampus={currentUser?.campus}
                  campuses={campuses}
                  classes={classes}
                  sections={sections}
                  routes={routes}
                  followUps={feeFollowUps}
                  onAddFollowUp={isPrincipal ? undefined : handleAddFeeFollowUp}
                  initialTab={
                    activeSubTab === 'income'
                      ? 'income'
                      : activeSubTab === 'vouchers'
                      ? 'vouchers'
                      : activeSubTab === 'vehicle_ledger'
                      ? 'vehicle_ledger'
                      : activeSubTab === 'student_ledger'
                      ? 'student_ledger'
                      : activeSubTab === 'route_outstanding'
                      ? 'route_outstanding'
                      : activeSubTab === 'demand_slip'
                      ? 'demand_slip'
                      : activeSubTab === 'trial_balance'
                      ? 'trial_balance'
                      : 'day_book'
                  }
                  onOpenMemberProfile={(memberId, tab, returnSubTab) =>
                    handleOpenMemberProfileFromAnywhere(memberId, tab, returnSubTab)
                  }
                  onTabChange={(tab) => {
                    setActiveSubTab(tab);
                    if (
                      (tab === 'day_book' || tab === 'income' || tab === 'vouchers') &&
                      Date.now() - lastLiveSyncAtRef.current > 1500
                    ) {
                      refreshExpensesQuick().catch(() => {});
                    }
                  }}
                  onRefreshData={() => refreshExpensesQuick()}
                  isRefreshingData={isRefreshingData}
                  accounts={accounts}
                  vouchers={vouchers}
                  vehicles={vehicles}
                  students={students}
                  invoices={invoices}
                  receipts={receipts}
                  expenses={expenses}
                  expenseHeads={expenseHeads}
                  odometerLogs={odometerLogs}
                  incomeHeads={incomeHeads}
                  incomes={otherIncomes}
                  onSaveIncomeHead={handleSaveIncomeHead}
                  onDeleteIncomeHead={handleDeleteIncomeHead}
                  onAddIncome={handleAddOtherIncome}
                  onDeleteIncome={isPrincipal ? undefined : handleDeleteOtherIncome}
                  onUpdateExpense={isPrincipal ? undefined : handleUpdateExpense}
                  onDeleteExpense={isPrincipal ? undefined : handleDeleteExpense}
                  onCreateVoucher={handleCreateVoucher}
                  onDepositCashToBank={isPrincipal ? undefined : handleDepositCashToBank}
                  onWithdrawFromBank={isPrincipal ? undefined : handleWithdrawBankToCash}
                  onInterCampusTransfer={isAdmin ? handleInterCampusTransfer : undefined}
                  onDeleteVoucher={isAdmin ? handleDeleteVoucher : undefined}
                />
              )}

              {activeNav === 'reports' && (
                <ReportsView
                  schoolName={config.schoolName}
                  summary={reportsSummary}
                  students={students}
                  trips={dailyTrips}
                  vehicles={vehicles}
                  routes={routes}
                  invoices={invoices}
                  receipts={receipts}
                  expenses={expenses}
                  incomes={otherIncomes}
                  vouchers={vouchers}
                  employees={employees}
                  staffPayrolls={staffPayrolls}
                  staffAdvances={staffAdvances}
                  odometerLogs={odometerLogs}
                  initialSubTab={activeSubTab || 'members'}
                  onOpenMemberProfile={(memberId, tab, returnSubTab) =>
                    handleOpenMemberProfileFromAnywhere(memberId, tab, returnSubTab)
                  }
                />
              )}

              {activeNav === 'setup' && (
                <SetupView
                  config={config}
                  sheetsStatus={sheetsStatus}
                  onUpdateConfig={handleUpdateConfig}
                  onProvisionSheets={async () => {
                    const res = await api.provisionSheets();
                    await loadAllData();
                    return res;
                  }}
                  onSyncSheets={async () => {
                    const res = await api.syncSheets();
                    await loadAllData();
                    return res;
                  }}
                  onConfigureCredentials={async (creds) => {
                    const status = await api.configureCredentials(creds);
                    setSheetsStatus(status);
                    await loadAllData();
                    return status;
                  }}
                />
              )}
            </>
          )}
        </main>
      </div>

      {/* App Startup Popup: Partially Marked Routes & Yesterday Unmarked/Mismatched Attendance */}
      {!loading &&
        hasLiveAttendanceSettled &&
        !isPrincipal &&
        !isStartupAttendancePopupDismissed &&
        (() => {
          const todayStr = new Date().toISOString().split('T')[0];
          const yesterdayStr = getPreviousWorkingDate(todayStr);
          const roleCampusFilter: 'all' | 'Sr' | 'Jr' =
            activeRole === 'Transport Assistant' || activeRole === 'Attendance Incharge'
              ? normalizeCampus(currentUser?.campus) || 'Sr'
              : 'all';

          const todayAnalysis = analyzeAttendanceForDate({
            date: todayStr,
            students,
            routes,
            trips: dailyTrips,
            attendanceRecords,
            campusFilter: roleCampusFilter,
          });

          const yesterdayAnalysis = analyzeAttendanceForDate({
            date: yesterdayStr,
            students,
            routes,
            trips: dailyTrips,
            attendanceRecords,
            campusFilter: roleCampusFilter,
          });

          const isYesterdayAcked = attendanceAcknowledgements.some(
            (a) =>
              a.date === yesterdayStr &&
              (a.campus === 'All' || roleCampusFilter === 'all' || a.campus === roleCampusFilter)
          );

          const hasTodayPartial = todayAnalysis.partiallyMarkedRoutes.length > 0;
          const hasYesterdayIssues =
            !isYesterdayAcked &&
            (yesterdayAnalysis.partiallyMarkedRoutes.length > 0 ||
              yesterdayAnalysis.singleShiftNotMarked.length > 0 ||
              yesterdayAnalysis.statusMismatches.length > 0);

          if (!hasTodayPartial && !hasYesterdayIssues) return null;

          const effectiveTab =
            startupPopupTab === 'today_partial' && !hasTodayPartial
              ? 'yesterday_audit'
              : startupPopupTab === 'yesterday_audit' && !hasYesterdayIssues
              ? 'today_partial'
              : startupPopupTab;

          return (
            <div className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
              <div className="relative bg-white rounded-2xl max-w-3xl w-full shadow-2xl border-2 border-amber-400 overflow-hidden flex flex-col max-h-[88vh]">
                {isStartupBatchSaving && (
                  <div className="absolute inset-0 z-30 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl px-6 py-5 flex flex-col items-center gap-3 text-center max-w-xs">
                      <Loader2 className="w-10 h-10 text-indigo-600 animate-spin" />
                      <div className="text-sm font-bold text-slate-900">
                        Please wait, record is getting saved...
                      </div>
                      <p className="text-[11px] text-slate-500">
                        Updating attendance records in cloud sheet.
                      </p>
                    </div>
                  </div>
                )}
                <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-400 shrink-0">
                      <BellRing className="w-5 h-5 animate-bounce" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold">
                          Pending Route Attendance &amp; Shift Mismatch Alert
                        </h3>
                        <span className="px-2 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-extrabold uppercase">
                          {roleCampusFilter === 'all'
                            ? 'All Campuses (Sr + Jr)'
                            : `${roleCampusFilter} Campus`}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300">
                        Proceed directly to mark remaining unmarked members, acknowledge yesterday&apos;s unmarked records, or edit saved mismatches with a mandatory reason.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsStartupAttendancePopupDismissed(true)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Popup Mode Switcher */}
                <div className="px-6 py-3 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setStartupPopupTab('today_partial')}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                        effectiveTab === 'today_partial'
                          ? 'bg-slate-900 text-amber-400'
                          : 'bg-white text-slate-700 border border-slate-300'
                      }`}
                    >
                      Today&apos;s Partially Marked Routes ({todayAnalysis.partiallyMarkedRoutes.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setStartupPopupTab('yesterday_audit')}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-bold cursor-pointer ${
                        effectiveTab === 'yesterday_audit'
                          ? 'bg-slate-900 text-amber-400'
                          : 'bg-white text-slate-700 border border-slate-300'
                      }`}
                    >
                      Yesterday ({yesterdayStr}) Unmarked &amp; Mismatches (
                      {yesterdayAnalysis.singleShiftNotMarked.length +
                        yesterdayAnalysis.statusMismatches.length +
                        yesterdayAnalysis.bothNotMarked.length}
                      )
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIsStartupAttendancePopupDismissed(true);
                      handleNavigate('operations', 'unmarked_mismatch');
                    }}
                    className="text-xs font-bold text-indigo-700 hover:underline cursor-pointer"
                  >
                    Open Full Unmarked &amp; Mismatch Module &rarr;
                  </button>
                </div>

                <div className="p-5 overflow-y-auto space-y-4 flex-1 text-xs">
                  {effectiveTab === 'today_partial' ? (
                    todayAnalysis.partiallyMarkedRoutes.length === 0 ? (
                      <div className="p-6 text-center text-slate-500">
                        No partially marked routes pending right now for today ({todayStr}).
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <p className="text-slate-700 font-medium">
                          The following route(s) have a few members marked today ({todayStr}) while other members on the same route are still left unmarked:
                        </p>
                        {todayAnalysis.partiallyMarkedRoutes.map((pr) => (
                          <div
                            key={pr.routeId}
                            className="p-4 rounded-xl bg-amber-50/70 border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="space-y-1">
                              <div className="flex items-center gap-2">
                                <span className="px-2 py-0.5 rounded bg-slate-900 text-amber-400 font-mono font-bold text-xs">
                                  {pr.routeCode}
                                </span>
                                <span className="font-bold text-slate-900 text-sm">
                                  {pr.routeName}
                                </span>
                                <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 font-bold text-[10px]">
                                  {pr.campus} Campus
                                </span>
                              </div>
                              <div className="text-slate-700">
                                Morning Arrival: <strong>{pr.arrivalMarkedCount} marked</strong>,{' '}
                                <strong className="text-rose-700">
                                  {pr.arrivalUnmarkedCount} left unmarked
                                </strong>{' '}
                                • Afternoon Departure:{' '}
                                <strong>{pr.departureMarkedCount} marked</strong>,{' '}
                                <strong className="text-rose-700">
                                  {pr.departureUnmarkedCount} left unmarked
                                </strong>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={isStartupBatchSaving}
                                onClick={async () => {
                                  const unmarkedEntries: Array<{
                                    recordId: string;
                                    source: 'driver' | 'assistant';
                                    value: string;
                                    reason?: string;
                                  }> = [];
                                  [
                                    ...todayAnalysis.bothNotMarked,
                                    ...todayAnalysis.singleShiftNotMarked,
                                  ]
                                    .filter((i) => i.routeId === pr.routeId)
                                    .forEach((item) => {
                                      if (item.arrivalStatus === 'Pending' && pr.arrivalMarkedCount > 0) {
                                        unmarkedEntries.push({
                                          recordId: item.recordId,
                                          source: 'driver',
                                          value: 'Present',
                                          reason: `Marked remaining unmarked Arrival from Startup Popup by ${activeRole}`,
                                        });
                                      }
                                      if (
                                        item.departureStatus === 'Pending' &&
                                        pr.departureMarkedCount > 0
                                      ) {
                                        unmarkedEntries.push({
                                          recordId: item.recordId,
                                          source: 'assistant',
                                          value: 'Present',
                                          reason: `Marked remaining unmarked Departure from Startup Popup by ${activeRole}`,
                                        });
                                      }
                                    });
                                  if (unmarkedEntries.length === 0) return;
                                  setIsStartupBatchSaving(true);
                                  try {
                                    await handleBatchSaveAttendance(unmarkedEntries);
                                  } finally {
                                    setIsStartupBatchSaving(false);
                                  }
                                }}
                                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer"
                              >
                                Mark Only Unmarked as Present
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setIsStartupAttendancePopupDismissed(true);
                                  handleSelectRouteForAttendance({
                                    routeId: pr.routeId,
                                    date: todayStr,
                                    mode: pr.arrivalUnmarkedCount > 0 ? 'arrival' : 'departure',
                                  });
                                }}
                                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                              >
                                <span>Proceed to Mark Route</span>
                                <ArrowRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )
                  ) : (
                    <div className="space-y-4">
                      {/* Yesterday's Unmarked Attendance Section */}
                      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h4 className="font-bold text-slate-900 text-sm">
                              Yesterday ({yesterdayStr}) Unmarked Attendance
                            </h4>
                            <p className="text-slate-600 text-[11px]">
                              Both Unmarked: <strong>{yesterdayAnalysis.bothNotMarked.length}</strong> • Single Shift Unmarked:{' '}
                              <strong>{yesterdayAnalysis.singleShiftNotMarked.length}</strong>
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                handleAcknowledgeUnmarkedAttendance({
                                  date: yesterdayStr,
                                  routeId: 'all',
                                  routeCode: 'All Routes',
                                  campus: roleCampusFilter === 'all' ? 'All' : roleCampusFilter,
                                  note: `Acknowledged yesterday (${yesterdayStr}) unmarked attendance from startup popup by ${activeRole}`,
                                });
                              }}
                              className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
                            >
                              Acknowledge Yesterday&apos;s Unmarked
                            </button>
                            <button
                              type="button"
                              disabled={isStartupBatchSaving}
                              onClick={async () => {
                                const entries: Array<{
                                  recordId: string;
                                  source: 'driver' | 'assistant';
                                  value: string;
                                  reason?: string;
                                }> = [];
                                [
                                  ...yesterdayAnalysis.bothNotMarked,
                                  ...yesterdayAnalysis.singleShiftNotMarked,
                                ].forEach((item) => {
                                  if (item.arrivalStatus === 'Pending') {
                                    entries.push({
                                      recordId: item.recordId,
                                      source: 'driver',
                                      value: 'Present',
                                      reason: `Marked yesterday unmarked Arrival only by ${activeRole}`,
                                    });
                                  }
                                  if (item.departureStatus === 'Pending') {
                                    entries.push({
                                      recordId: item.recordId,
                                      source: 'assistant',
                                      value: 'Present',
                                      reason: `Marked yesterday unmarked Departure only by ${activeRole}`,
                                    });
                                  }
                                });
                                if (entries.length === 0) return;
                                setIsStartupBatchSaving(true);
                                try {
                                  await handleBatchSaveAttendance(entries);
                                } finally {
                                  setIsStartupBatchSaving(false);
                                }
                              }}
                              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs cursor-pointer"
                            >
                              Mark Only Unmarked (Keep Marked Unchanged)
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Yesterday's Mismatched Attendance Section */}
                      {yesterdayAnalysis.statusMismatches.length > 0 && (
                        <div className="p-4 rounded-xl bg-violet-50/70 border border-violet-200 space-y-2.5">
                          <div className="flex items-center justify-between">
                            <div>
                              <h4 className="font-bold text-violet-950 text-sm">
                                Yesterday ({yesterdayStr}) Arrival vs. Departure Mismatches (
                                {yesterdayAnalysis.statusMismatches.length})
                              </h4>
                            </div>
                          </div>

                          <div className="divide-y divide-violet-200/60 max-h-48 overflow-y-auto">
                            {yesterdayAnalysis.statusMismatches.slice(0, 10).map((m) => (
                              <div
                                key={m.recordId}
                                className="py-2 flex flex-wrap items-center justify-between gap-2"
                              >
                                <div>
                                  <span className="font-bold text-slate-900">
                                    {m.student.name} ({m.student.admissionNo})
                                  </span>{' '}
                                  <span className="font-mono text-slate-600">• {m.routeCode}</span>
                                  <div className="text-[11px] text-slate-600">
                                    Arrival: <strong>{m.arrivalStatus}</strong> vs Departure:{' '}
                                    <strong>{m.departureStatus}</strong>
                                  </div>
                                </div>

                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={isStartupBatchSaving}
                                    onClick={() =>
                                      setStartupChangeReqModal({
                                        item: m,
                                        shift: 'departure',
                                        requestedStatus:
                                          m.arrivalStatus === 'Present' ? 'Present' : 'Absent',
                                        reason: '',
                                      })
                                    }
                                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs cursor-pointer disabled:opacity-60"
                                  >
                                    Edit Attendance with Reason
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Inline Direct Change Form with Mandatory Reason inside Startup Popup */}
                {startupChangeReqModal && (
                  <div className="px-6 py-4 bg-amber-50 border-t border-amber-300 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">
                        Change Attendance (Mandatory Reason) for {startupChangeReqModal.item.student.name} (
                        {startupChangeReqModal.item.student.admissionNo})
                      </span>
                      <button
                        type="button"
                        onClick={() => setStartupChangeReqModal(null)}
                        className="text-slate-500 hover:text-slate-800 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <select
                        value={startupChangeReqModal.shift}
                        onChange={(e) =>
                          setStartupChangeReqModal((prev) =>
                            prev ? { ...prev, shift: e.target.value as 'arrival' | 'departure' } : null
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold"
                      >
                        <option value="arrival">Morning Arrival</option>
                        <option value="departure">Afternoon Departure</option>
                      </select>
                      <select
                        value={startupChangeReqModal.requestedStatus}
                        onChange={(e) =>
                          setStartupChangeReqModal((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  requestedStatus: e.target.value as 'Present' | 'Absent' | 'Leave',
                                }
                              : null
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold"
                      >
                        <option value="Present">Change to Present</option>
                        <option value="Absent">Change to Absent</option>
                        <option value="Leave">Change to Leave</option>
                      </select>
                      <input
                        type="text"
                        required
                        value={startupChangeReqModal.reason}
                        onChange={(e) =>
                          setStartupChangeReqModal((prev) =>
                            prev ? { ...prev, reason: e.target.value } : null
                          )
                        }
                        placeholder="Mandatory reason for change (shown in Remarks)..."
                        className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={isStartupBatchSaving || startupChangeReqModal.reason.trim().length < 2}
                        onClick={async () => {
                          const { item, shift, requestedStatus, reason } = startupChangeReqModal;
                          if (reason.trim().length < 2) return;
                          setIsStartupBatchSaving(true);
                          try {
                            await handleBatchSaveAttendance([
                              {
                                recordId: item.recordId,
                                source: shift === 'arrival' ? 'driver' : 'assistant',
                                value: requestedStatus,
                                reason: reason.trim(),
                              },
                            ]);
                            setStartupChangeReqModal(null);
                          } finally {
                            setIsStartupBatchSaving(false);
                          }
                        }}
                        className="px-4 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-amber-400 font-bold cursor-pointer"
                      >
                        {isStartupBatchSaving ? 'Saving...' : 'Save Change & Update Remark'}
                      </button>
                    </div>
                  </div>
                )}

                <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setIsStartupAttendancePopupDismissed(true);
                        handleNavigate('operations', 'unmarked_mismatch');
                      }}
                      className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer"
                    >
                      Open Unmarked &amp; Mismatch Report
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsStartupAttendancePopupDismissed(true)}
                      className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs cursor-pointer"
                    >
                      Skip for Now
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

      {/* Android App (WebAPK) & Standalone APK Installer Modal */}
      {androidInstallerModal}
    </div>
  );
}

export default App;
