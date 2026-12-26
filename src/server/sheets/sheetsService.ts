import { google } from 'googleapis';
import fs from 'fs';
import path from 'path';
import { 
  initialSchoolConfig, initialCampusesMaster, initialMemberTypesMaster,
  initialClassesMaster, initialSectionsMaster,
  initialTripsMaster, initialDesignationsMaster, initialVillages, initialVehicles, 
  initialRoutes, initialStudents, initialEmployees, initialDailyTrips, 
  initialTripAttendanceRecords, initialOdometerLogs, initialExpenses,
  initialFuelAdvances, initialMaintenanceRequests, initialInvoices, 
  initialReceipts, initialFollowUps, initialWarningLetters, initialAccountHeads, 
  initialJournalVouchers, initialResumes, initialScheduledServices,
  initialVehicleAssignments, initialDisciplineRecords, initialExpenseHeads,
  initialIncomeHeads, initialIncomeRecords, initialSystemUsers
} from '../data/syntheticData.js';
import { 
  StudentMember, DailyTrip, TripAttendanceRecord, Vehicle, OdometerLog,
  FuelAdvanceAndPurchase, MaintenanceRequest, Employee, FeeInvoice, FeeReceipt,
  JournalVoucher, AccountHead, FollowUpRecord, WarningLetter, Route,
  Village, TransportStop, SchoolConfig, DriverRegisterWeekPack,
  ExpenseRecord, DesignationMaster, TripMaster, CampusId, CampusMaster, MemberTypeMaster,
  CandidateResume, ScheduledService, SuspensionAndPermissionEvent,
  VehicleAssignmentRecord, DisciplineRecord, ExpenseHead, IncomeHead, IncomeRecord,
  StaffAttendanceRecord, StaffAttendanceStatus, StaffAdvanceRecord, StaffPayrollRecord, HolidayRecord,
  SystemUser, UserRole, SessionMonthCode, MemberLifecycleRequest, AbsenteeCallRecord, MemberComplaintRecord,
  LogBookPhotoSlot, FuelBillExtractionResult
} from '../../types/index.js';
import {
  getDefaultMorningArrivalTime,
  getDefaultEveningDepartureTime,
  formatTime12Hour,
} from '../../utils/scheduleTimings.js';
import {
  LOG_BOOK_PHOTO_SLOTS,
  getIstDateTimeParts,
  findPreviousLogForVehicle,
  getLogComparableTimestampMs,
  formatTimeDifferenceLabel,
} from '../../utils/logBookReconciliation.js';
import { sanitizeBillExtractedSummary } from '../../utils/billOcrUtils.js';

export const ALL_ERP_SHEET_TABS = [
  'School_Masters',
  'Villages_And_Stops',
  'Vehicles_Master',
  'Vehicle_Assignments',
  'Routes_Master',
  'Members_Transport',
  'Candidate_Resumes',
  'Employees_Staff',
  'Staff_Attendance',
  'Staff_Advances',
  'Staff_Payroll',
  'Holidays_Calendar',
  'Daily_Trips',
  'Trip_Attendance',
  'Daily_Log_Book_24H',
  'Driver_Fuel_Advances',
  'Vehicle_Maintenance',
  'Expense_Heads',
  'Expenses_Fuel_Ledger',
  'Income_Heads',
  'Other_Incomes',
  'Fee_Invoices',
  'Fee_Receipts',
  'Fee_FollowUps',
  'Warning_Letters',
  'Discipline_Records',
  'Chart_Of_Accounts',
  'Journal_Vouchers',
  'System_Users',
] as const;

const LOG_BOOK_PHOTO_SHEET_COLS: { slot: LogBookPhotoSlot; col1: string; col2: string }[] = [
  { slot: 'odometerPhoto', col1: '_PHOTO_ODOMETER_1', col2: '_PHOTO_ODOMETER_2' },
  { slot: 'exteriorFrontPhoto', col1: '_PHOTO_FRONT_1', col2: '_PHOTO_FRONT_2' },
  { slot: 'exteriorLhsPhoto', col1: '_PHOTO_LHS_1', col2: '_PHOTO_LHS_2' },
  { slot: 'exteriorRhsPhoto', col1: '_PHOTO_RHS_1', col2: '_PHOTO_RHS_2' },
  { slot: 'exteriorBackPhoto', col1: '_PHOTO_BACK_1', col2: '_PHOTO_BACK_2' },
  { slot: 'insidePhoto', col1: '_PHOTO_INSIDE_1', col2: '_PHOTO_INSIDE_2' },
];

export interface SheetsConnectionStatus {
  isConfigured: boolean;
  isConnected: boolean;
  sheetId: string;
  spreadsheetTitle?: string;
  clientEmail: string;
  projectId: string;
  mode: string;
  lastSyncAt: string | null;
  cellUsageEstimate: number;
  totalTabs: number;
  provisionedTabs?: string[];
  tabList?: { title: string; headersCount: number; rowCount: number }[];
  lastError: string | null;
  activeWriterQueueLength: number;
  hasHydrated?: boolean;
}

const DATA_DIR = process.env.VERCEL ? '/tmp/.data' : path.resolve(process.cwd(), '.data');
const DB_SNAPSHOT_FILE = path.join(DATA_DIR, 'erp_database.json');
const RUNTIME_CREDS_FILE = path.join(DATA_DIR, 'google_credentials.json');

function stripLargeBase64ForSheetCell(obj: any, forceStripKeys: string[] = []): string {
  const forceSet = new Set(forceStripKeys);
  try {
    const json = JSON.stringify(obj, (key, value) => {
      if (key && forceSet.has(key) && typeof value === 'string' && value.length > 0) {
        return '[ATTACHMENT_STORED]';
      }
      if (typeof value === 'string' && value.length > 40000) {
        return '[ATTACHMENT_STORED]';
      }
      return value;
    });
    if (json && json.length <= 46500) return json;

    // Second pass: strip data URLs > 1200 chars and truncate huge free-text strings
    const compactJson = JSON.stringify(obj, (key, value) => {
      if (key && forceSet.has(key) && typeof value === 'string' && value.length > 0) {
        return '[ATTACHMENT_STORED]';
      }
      if (typeof value === 'string' && value.startsWith('data:') && value.length > 1200) {
        return '[ATTACHMENT_STORED]';
      }
      if (typeof value === 'string' && value.length > 3500) {
        return value.slice(0, 3500);
      }
      return value;
    });
    if (compactJson && compactJson.length <= 47500) return compactJson;

    // Emergency pass: never return '{}' — preserve all core scalar fields so no row is ever lost
    const minimalObj: Record<string, any> = {};
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        if (forceSet.has(k) || k === 'documents' || k === 'specialHistory') continue;
        if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
          minimalObj[k] = v;
        } else if (typeof v === 'string') {
          minimalObj[k] = v.startsWith('data:') && v.length > 400 ? '[ATTACHMENT_STORED]' : v.slice(0, 600);
        } else if (Array.isArray(v) && v.length <= 20) {
          minimalObj[k] = v;
        }
      }
    }
    const fallbackJson = JSON.stringify(minimalObj);
    return fallbackJson && fallbackJson.length <= 48500 ? fallbackJson : JSON.stringify({ id: obj?.id || '' });
  } catch {
    return JSON.stringify({ id: obj?.id || '' });
  }
}

function serializeBoundedJsonArray(items: any[], maxChars = 45000): string {
  if (!Array.isArray(items) || items.length === 0) return '[]';
  let sliceCount = items.length;
  while (sliceCount > 0) {
    const candidate = stripLargeBase64ForSheetCell(items.slice(0, sliceCount));
    if (candidate.length <= maxChars && candidate.startsWith('[')) {
      return candidate;
    }
    sliceCount = Math.floor(sliceCount * 0.8);
  }
  return '[]';
}

export class SheetsDatabaseManager {
  private config: SchoolConfig = { ...initialSchoolConfig };
  private campusesMaster: CampusMaster[] = [...initialCampusesMaster];
  private memberTypesMaster: MemberTypeMaster[] = [...initialMemberTypesMaster];
  private classesMaster: string[] = [...initialClassesMaster];
  private sectionsMaster: string[] = [...initialSectionsMaster];
  private tripsMaster: TripMaster[] = [...initialTripsMaster];
  private designationsMaster: DesignationMaster[] = [...initialDesignationsMaster];
  private systemUsers: SystemUser[] = [...initialSystemUsers];

  private villages: Village[] = [...initialVillages];
  private vehicles: Vehicle[] = [...initialVehicles];
  private vehicleAssignments: VehicleAssignmentRecord[] = [...initialVehicleAssignments];
  private routes: Route[] = [...initialRoutes];
  private scheduledServices: ScheduledService[] = [...initialScheduledServices];
  private resumes: CandidateResume[] = [...initialResumes];
  private students: StudentMember[] = [...initialStudents];
  private employees: Employee[] = [...initialEmployees];
  private staffAttendance: StaffAttendanceRecord[] = [];
  private staffAdvances: StaffAdvanceRecord[] = [];
  private staffPayrolls: StaffPayrollRecord[] = [];
  private holidays: HolidayRecord[] = [];

  private trips: DailyTrip[] = [...initialDailyTrips];
  private attendance: TripAttendanceRecord[] = [...initialTripAttendanceRecords];
  private odometerLogs: OdometerLog[] = [...initialOdometerLogs];
  private expenseHeads: ExpenseHead[] = [...initialExpenseHeads];
  private expenses: ExpenseRecord[] = [...initialExpenses];
  private incomeHeads: IncomeHead[] = [...initialIncomeHeads];
  private incomes: IncomeRecord[] = [...initialIncomeRecords];
  private fuelAdvances: FuelAdvanceAndPurchase[] = [...initialFuelAdvances];
  private maintenance: MaintenanceRequest[] = [...initialMaintenanceRequests];
  private invoices: FeeInvoice[] = [...initialInvoices];
  private receipts: FeeReceipt[] = [...initialReceipts];
  private followUps: FollowUpRecord[] = [...initialFollowUps];
  private warningLetters: WarningLetter[] = [...initialWarningLetters];
  private disciplineRecords: DisciplineRecord[] = [...initialDisciplineRecords];
  private accounts: AccountHead[] = [...initialAccountHeads];
  private vouchers: JournalVoucher[] = [...initialJournalVouchers];
  private memberRequests: MemberLifecycleRequest[] = [];
  private absenteeCalls: AbsenteeCallRecord[] = [];
  private complaints: MemberComplaintRecord[] = [];

  private writeQueue: Promise<any> = Promise.resolve();
  private isGoogleConfigured = false;
  private sheetsClient: any = null;
  private sheetId = '';
  private spreadsheetTitle = 'Google Spreadsheet';
  private provisionedTabsList: string[] = [...ALL_ERP_SHEET_TABS];
  private clientEmail = '';
  private projectId = '';
  private lastSyncAt: string | null = null;
  private lastError: string | null = null;
  private queueCount = 0;
  private initPromise: Promise<void> = Promise.resolve();
  private lastHydratedAt = 0;
  private lastFinanceHydratedAt = 0;
  private lastFollowUpsHydratedAt = 0;
  private lastReceiptsHydratedAt = 0;
  private lastWarningLettersHydratedAt = 0;
  private lastLocalWriteAt = 0;
  private hasHydratedFromSheets = false;
  private hydratingPromise: Promise<void> | null = null;
  private financeHydratingPromise: Promise<void> | null = null;
  private followUpsHydratingPromise: Promise<void> | null = null;
  private receiptsHydratingPromise: Promise<void> | null = null;
  private warningLettersHydratingPromise: Promise<void> | null = null;
  private lastStatusCheckedAt = 0;
  private lastConnectedState = false;
  private lastMaintenanceRunAt = 0;
  private pendingRemoteSync = false;
  private pendingRemoteOnlyTabs: Set<string> | null = new Set<string>();
  private isFlushingRemoteSync = false;
  private directRemoteFlushCount = 0;
  private remoteSyncTimer: any = null;
  private explicitlyDeletedIds = new Set<string>();
  private recentlyRevertedStudentIds = new Set<string>();
  private deletionAuditLog: Array<{
    id: string;
    entityType: 'Expense' | 'Receipt' | 'Income' | 'Voucher';
    referenceNo?: string;
    campus?: string;
    amount?: number;
    summary?: string;
    reason: string;
    deletedBy: string;
    deletedAt: string;
  }> = [];

  constructor() {
    this.initGoogleServiceAccount();
    this.loadLocalSnapshot();
    if (this.isGoogleConfigured) {
      this.initPromise = this.autoBootstrapGoogleSheets().catch((err) => {
        this.lastError = err.message;
        console.error('Google Sheets Auto-Bootstrap Error:', err.message);
      });
    }
  }

  public get isConfigured(): boolean {
    return this.isGoogleConfigured;
  }

  public hasHydrated(): boolean {
    return !this.isGoogleConfigured || this.hasHydratedFromSheets;
  }

  public async ensureInitialized(forceFresh = false, lightweightIfHydrated = false): Promise<void> {
    const isColdStartHydration = this.isGoogleConfigured && !this.hasHydratedFromSheets;
    const work = (async () => {
      try {
        await this.initPromise;
        await this.writeQueue;
        if (this.isGoogleConfigured) {
          if (lightweightIfHydrated && this.hasHydratedFromSheets) {
            return;
          }
          const hasActiveLocalSync =
            this.pendingRemoteSync ||
            this.isFlushingRemoteSync ||
            this.directRemoteFlushCount > 0 ||
            this.queueCount > 0 ||
            (this.lastLocalWriteAt > 0 && Date.now() - this.lastLocalWriteAt < 1200);
          if (!this.hasHydratedFromSheets) {
            await this.hydrateFromGoogleSheets(true);
          } else if (forceFresh && !hasActiveLocalSync && Date.now() - this.lastHydratedAt > 800) {
            await this.hydrateFromGoogleSheets(true);
          } else if (process.env.VERCEL && !hasActiveLocalSync && Date.now() - this.lastHydratedAt > 4000) {
            await this.hydrateFromGoogleSheets(true);
          } else if (this.lastHydratedAt === 0) {
            await this.hydrateFromGoogleSheets(false);
          }
        }
      } catch {
        // Non-fatal: continue with in-memory / snapshot state
      }
    })();

    // Give initial cold-start Google Sheets hydration up to 25s, and explicit fresh refreshes up to 15s
    const maxWaitMs = isColdStartHydration ? 25000 : forceFresh ? 15000 : 8000;
    await Promise.race([
      work,
      new Promise<void>((resolve) => setTimeout(resolve, maxWaitMs)),
    ]);
  }

  private loadLocalSnapshot() {
    try {
      if (fs.existsSync(DB_SNAPSHOT_FILE)) {
        const raw = fs.readFileSync(DB_SNAPSHOT_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (parsed.config) this.config = parsed.config;
          if (Array.isArray(parsed.campusesMaster)) this.campusesMaster = parsed.campusesMaster;
          if (Array.isArray(parsed.memberTypesMaster)) this.memberTypesMaster = parsed.memberTypesMaster;
          if (Array.isArray(parsed.classesMaster)) this.classesMaster = parsed.classesMaster;
          if (Array.isArray(parsed.sectionsMaster)) this.sectionsMaster = parsed.sectionsMaster;
          if (Array.isArray(parsed.tripsMaster)) this.tripsMaster = parsed.tripsMaster;
          if (Array.isArray(parsed.designationsMaster)) this.designationsMaster = parsed.designationsMaster;
          if (Array.isArray(parsed.systemUsers) && parsed.systemUsers.length > 0) {
            this.systemUsers = parsed.systemUsers.map((u: SystemUser) =>
              u.id === 'usr-principal' || String(u.username || '').trim().toLowerCase() === 'principal'
                ? { ...u, role: 'Principal', campus: 'All Campuses' }
                : u
            );
          } else {
            this.systemUsers = [...initialSystemUsers];
          }
          if (Array.isArray(parsed.villages)) this.villages = parsed.villages;
          if (Array.isArray(parsed.vehicles)) this.vehicles = parsed.vehicles;
          if (Array.isArray(parsed.vehicleAssignments)) this.vehicleAssignments = parsed.vehicleAssignments;
          if (Array.isArray(parsed.routes)) this.routes = parsed.routes;
          if (Array.isArray(parsed.scheduledServices)) this.scheduledServices = parsed.scheduledServices;
          if (Array.isArray(parsed.resumes)) this.resumes = parsed.resumes;
          if (Array.isArray(parsed.students)) this.students = parsed.students;
          if (Array.isArray(parsed.employees)) this.employees = parsed.employees;
          if (Array.isArray(parsed.staffAttendance)) this.staffAttendance = parsed.staffAttendance;
          if (Array.isArray(parsed.staffAdvances)) this.staffAdvances = parsed.staffAdvances;
          if (Array.isArray(parsed.staffPayrolls)) this.staffPayrolls = parsed.staffPayrolls;
          if (Array.isArray(parsed.holidays)) this.holidays = parsed.holidays;
          if (Array.isArray(parsed.trips)) this.trips = parsed.trips;
          if (Array.isArray(parsed.attendance)) this.attendance = parsed.attendance;
          if (Array.isArray(parsed.odometerLogs)) this.odometerLogs = parsed.odometerLogs;
          if (Array.isArray(parsed.expenseHeads)) this.expenseHeads = parsed.expenseHeads;
          if (Array.isArray(parsed.expenses)) {
            this.expenses = this.sortExpensesNewestFirst(parsed.expenses);
          }
          if (Array.isArray(parsed.incomeHeads)) this.incomeHeads = parsed.incomeHeads;
          if (Array.isArray(parsed.incomes)) this.incomes = parsed.incomes;
          if (Array.isArray(parsed.fuelAdvances)) this.fuelAdvances = parsed.fuelAdvances;
          if (Array.isArray(parsed.maintenance)) this.maintenance = parsed.maintenance;
          if (Array.isArray(parsed.invoices)) this.invoices = parsed.invoices;
          if (Array.isArray(parsed.receipts)) this.receipts = parsed.receipts;
          if (Array.isArray(parsed.followUps)) this.followUps = parsed.followUps;
          if (Array.isArray(parsed.warningLetters)) this.warningLetters = parsed.warningLetters;
          if (Array.isArray(parsed.disciplineRecords)) this.disciplineRecords = parsed.disciplineRecords;
          if (Array.isArray(parsed.accounts)) this.accounts = parsed.accounts;
          if (Array.isArray(parsed.vouchers)) this.vouchers = parsed.vouchers;
          if (Array.isArray(parsed.memberRequests)) this.memberRequests = parsed.memberRequests;
          if (Array.isArray(parsed.absenteeCalls)) this.absenteeCalls = parsed.absenteeCalls;
          if (Array.isArray(parsed.complaints)) this.complaints = parsed.complaints;
          if (Array.isArray(parsed.explicitlyDeletedIds)) {
            this.explicitlyDeletedIds = new Set(
              parsed.explicitlyDeletedIds
                .map((x: any) => String(x || '').trim())
                .filter(
                  (x: string) =>
                    Boolean(x) &&
                    !/^WL-\d{4}-/i.test(x) &&
                    !/^(?:JV-)?(?:EXP|INC)-\d{4}-\d+$/i.test(x) &&
                    !/^REC-(?!2611-0001$)\d{4}-\d+$/i.test(x)
                )
            );
          }
          if (Array.isArray(parsed.deletionAuditLog)) {
            this.deletionAuditLog = parsed.deletionAuditLog;
          }
          if (!this.isGoogleConfigured) {
            this.ensureSeededRouteMembers();
          }
        }
      } else if (!this.isGoogleConfigured) {
        this.ensureSeededRouteMembers();
      }
    } catch (err) {
      console.error('Failed to load local snapshot:', err);
    }
  }

  private saveLocalSnapshot() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const payload = {
        config: this.config,
        campusesMaster: this.campusesMaster,
        memberTypesMaster: this.memberTypesMaster,
        classesMaster: this.classesMaster,
        sectionsMaster: this.sectionsMaster,
        tripsMaster: this.tripsMaster,
        designationsMaster: this.designationsMaster,
        systemUsers: this.systemUsers,
        villages: this.villages,
        vehicles: this.vehicles,
        vehicleAssignments: this.vehicleAssignments,
        routes: this.routes,
        scheduledServices: this.scheduledServices,
        resumes: this.resumes,
        students: this.students,
        employees: this.employees,
        staffAttendance: this.staffAttendance,
        staffAdvances: this.staffAdvances,
        staffPayrolls: this.staffPayrolls,
        holidays: this.holidays,
        trips: this.trips,
        attendance: this.attendance,
        odometerLogs: this.odometerLogs,
        expenseHeads: this.expenseHeads,
        expenses: this.expenses,
        incomeHeads: this.incomeHeads,
        incomes: this.incomes,
        fuelAdvances: this.fuelAdvances,
        maintenance: this.maintenance,
        invoices: this.invoices,
        receipts: this.receipts,
        followUps: this.followUps,
        warningLetters: this.warningLetters,
        disciplineRecords: this.disciplineRecords,
        accounts: this.accounts,
        vouchers: this.vouchers,
        memberRequests: this.memberRequests,
        absenteeCalls: this.absenteeCalls,
        complaints: this.complaints,
        explicitlyDeletedIds: Array.from(this.explicitlyDeletedIds).slice(-1000),
        deletionAuditLog: this.deletionAuditLog.slice(-400),
      };
      fs.writeFileSync(DB_SNAPSHOT_FILE, JSON.stringify(payload), 'utf-8');
    } catch (err) {
      console.error('Failed to save local snapshot:', err);
    }
  }

  private rebuildScheduledServices() {
    this.scheduledServices = this.routes
      .filter((r) => r.active !== false)
      .map((r) => {
        const veh = this.vehicles.find((v) => v.id === r.vehicleId || v.registrationNumber === r.vehicleNumber);
        const assignedStudents = this.students.filter(
          (s) => (s.routeId === r.id || s.routeCode === r.code) && s.transportStatus !== 'Left'
        ).length;
        const defaultArr = getDefaultMorningArrivalTime(r.tripNumber);
        const defaultDep = getDefaultEveningDepartureTime(r.tripNumber);
        return {
          id: `svc-${r.id}`,
          vehicleNumber: r.vehicleNumber,
          tripNumber: r.tripNumber,
          shiftName: `Trip ${r.tripNumber} — ${r.name || r.code}`,
          routeId: r.id,
          routeName: `${r.code}${r.name ? ` (${r.name})` : ''}`,
          driverName: veh?.assignedDriverName || 'Unassigned Driver',
          helperName: veh?.assignedHelperName || '—',
          direction: 'Morning & Afternoon',
          campus: r.campus,
          assignedCount: assignedStudents,
          capacity: veh?.capacity || 40,
          arrivalTime: r.arrivalTime || defaultArr,
          departureTime: r.departureTime || defaultDep,
        };
      });
  }

  private initGoogleServiceAccount(customCreds?: {
    sheetId?: string;
    clientEmail?: string;
    projectId?: string;
    privateKey?: string;
  }) {
    let savedCreds: any = null;
    if (!customCreds && !process.env.GOOGLE_PRIVATE_KEY) {
      try {
        if (fs.existsSync(RUNTIME_CREDS_FILE)) {
          savedCreds = JSON.parse(fs.readFileSync(RUNTIME_CREDS_FILE, 'utf-8'));
        }
      } catch {
        savedCreds = null;
      }
    }

    this.sheetId = (
      customCreds?.sheetId ||
      savedCreds?.sheetId ||
      process.env.GOOGLE_SHEET_ID ||
      '1euDnyIIcKOF9epIFzwxMN2JKxUOYrduZs28ENtgZqQE'
    ).trim();
    this.clientEmail = (
      customCreds?.clientEmail ||
      savedCreds?.clientEmail ||
      process.env.GOOGLE_CLIENT_EMAIL ||
      'tmsnev@tmsnev.iam.gserviceaccount.com'
    ).trim();
    this.projectId = (
      customCreds?.projectId ||
      savedCreds?.projectId ||
      process.env.GOOGLE_PROJECT_ID ||
      'tmsnev'
    ).trim();
    let privateKey = (
      customCreds?.privateKey ||
      savedCreds?.privateKey ||
      process.env.GOOGLE_PRIVATE_KEY ||
      ''
    ).trim();

    // Support pasting full service account JSON into GOOGLE_PRIVATE_KEY
    if (privateKey.startsWith('{')) {
      try {
        const parsedJson = JSON.parse(privateKey);
        if (parsedJson.private_key) privateKey = String(parsedJson.private_key).trim();
        if (parsedJson.client_email) this.clientEmail = String(parsedJson.client_email).trim();
        if (parsedJson.project_id) this.projectId = String(parsedJson.project_id).trim();
      } catch {
        // Not a JSON object, treat as PEM string
      }
    }

    if (this.sheetId && this.clientEmail && privateKey) {
      try {
        if (
          (privateKey.startsWith('"') && privateKey.endsWith('"')) ||
          (privateKey.startsWith("'") && privateKey.endsWith("'"))
        ) {
          privateKey = privateKey.slice(1, -1);
        }
        privateKey = privateKey.replace(/\\n/g, '\n');

        const auth = new google.auth.JWT({
          email: this.clientEmail,
          key: privateKey,
          scopes: ['https://www.googleapis.com/auth/spreadsheets'],
        });

        this.sheetsClient = google.sheets({ version: 'v4', auth });
        this.isGoogleConfigured = true;
        this.lastError = null;
      } catch (err: any) {
        this.lastError = `Google Auth Init Error: ${err.message}`;
        this.isGoogleConfigured = false;
      }
    } else {
      this.isGoogleConfigured = false;
      this.lastError =
        'GOOGLE_PRIVATE_KEY environment variable is not set on this server. Add GOOGLE_PRIVATE_KEY in Vercel Environment Variables or configure it in Google Sheets Sync.';
    }
  }

  public async configureCredentialsAtRuntime(creds: {
    sheetId?: string;
    clientEmail?: string;
    projectId?: string;
    privateKey: string;
  }) {
    this.initGoogleServiceAccount(creds);
    if (!this.isGoogleConfigured) {
      throw new Error(this.lastError || 'Invalid Google Service Account credentials');
    }
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      fs.writeFileSync(
        RUNTIME_CREDS_FILE,
        JSON.stringify({
          sheetId: this.sheetId,
          clientEmail: this.clientEmail,
          projectId: this.projectId,
          privateKey: creds.privateKey,
        }),
        'utf-8'
      );
    } catch {
      // ignore fs error
    }
    await this.autoBootstrapGoogleSheets();
    return this.getStatus();
  }

  private parseRowsFromSheet<T>(rows: any[][] | undefined | null, dedupeById = true): T[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map((h: any) => String(h || '').trim());
    const jsonColIdx = headers.indexOf('_JSON');
    const results: T[] = [];
    const seenIds = new Set<string>();
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const nonEmptyCells = row.some((c: any) => String(c ?? '').trim() !== '');
      if (!nonEmptyCells) continue;
      const rawJson = jsonColIdx >= 0 ? row[jsonColIdx] : row[row.length - 1];
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(rawJson);
          if (parsed && typeof parsed === 'object') {
            const keys = Object.keys(parsed);
            if (keys.length === 0 || (keys.length === 1 && keys[0] === 'id' && !parsed.id)) {
              continue;
            }
            if (dedupeById && parsed.id) {
              if (seenIds.has(String(parsed.id))) continue;
              seenIds.add(String(parsed.id));
            }
            results.push(parsed as T);
          }
        } catch {
          // Ignore malformed JSON cell
        }
      }
    }
    return results;
  }

  private parseWarningLettersFromSheet(
    rows: any[][] | undefined | null,
    prevAttachmentMap?: Map<string, string>
  ): WarningLetter[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map((h: any) => String(h || '').trim());
    const jsonColIdx = headers.indexOf('_JSON') >= 0 ? headers.indexOf('_JSON') : 10;
    const att1Idx = headers.indexOf('_ATT_1') >= 0 ? headers.indexOf('_ATT_1') : 11;
    const results: WarningLetter[] = [];
    const seenIds = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const colId = String(row[0] || '').trim();
      const colLetterNo = String(row[1] || '').trim();
      const colIssueDate = String(row[2] || '').trim();
      const colAdm = String(row[3] || '').trim();
      const colName = String(row[4] || '').trim();
      if (!colId && !colLetterNo && !colName) continue;

      let parsedObj: Partial<WarningLetter> | null = null;
      const rawJson = row[jsonColIdx];
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          const p = JSON.parse(rawJson);
          if (p && typeof p === 'object' && (p.id || p.letterNo || p.studentId)) {
            parsedObj = p;
          }
        } catch {
          parsedObj = null;
        }
      }

      const id = String(parsedObj?.id || colId || `wl-row-${i}`).trim();
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const letterNo = String(parsedObj?.letterNo || colLetterNo || `WL-2026-${String(i).padStart(3, '0')}`).trim();
      const chunkedAttachment = [
        row[att1Idx],
        row[att1Idx + 1],
        row[att1Idx + 2],
        row[att1Idx + 3],
        row[att1Idx + 4],
      ]
        .map(c => (typeof c === 'string' ? c : ''))
        .join('');

      let acknowledgementSlip = parsedObj?.acknowledgementSlip;
      if (chunkedAttachment && chunkedAttachment.startsWith('data:')) {
        acknowledgementSlip = chunkedAttachment;
      } else if (acknowledgementSlip === '[ATTACHMENT_STORED]' && prevAttachmentMap) {
        acknowledgementSlip =
          prevAttachmentMap.get(id) || prevAttachmentMap.get(letterNo) || undefined;
      } else if (acknowledgementSlip === '[ATTACHMENT_STORED]') {
        acknowledgementSlip = undefined;
      }

      const matchedStu =
        (parsedObj?.studentId ? this.students.find(s => s.id === parsedObj!.studentId) : undefined) ||
        (colAdm
          ? this.students.find(
              s => String(s.admissionNo || '').trim().toLowerCase() === colAdm.toLowerCase()
            )
          : undefined);

      const overdueAmount = Number(parsedObj?.overdueAmount ?? row[6] ?? 0) || 0;
      const issueDate = String(parsedObj?.issueDate || parsedObj?.date || colIssueDate || '2026-11-17').trim();
      const deadlineDate = String(parsedObj?.deadlineDate || row[7] || '2026-11-30').trim();

      const rawWarningLevel = String(parsedObj?.warningLevel || row[8] || 'Letter 1: Reminder Notice');
      const inferredStage: WarningLetter['letterStage'] =
        parsedObj?.letterStage === 'letter_1' ||
        parsedObj?.letterStage === 'letter_2' ||
        parsedObj?.letterStage === 'letter_3'
          ? parsedObj.letterStage
          : rawWarningLevel.includes('3') || rawWarningLevel.toLowerCase().includes('stopped')
          ? 'letter_3'
          : rawWarningLevel.toLowerCase().includes('stoppage')
          ? 'letter_2'
          : 'letter_1';
      const inferredLang: WarningLetter['letterLanguage'] =
        parsedObj?.letterLanguage === 'hi' ? 'hi' : 'en';

      results.push({
        ...(parsedObj as any),
        id,
        letterNo,
        date: String(parsedObj?.date || issueDate),
        issueDate,
        studentId: String(parsedObj?.studentId || matchedStu?.id || '').trim(),
        admissionNo: String(parsedObj?.admissionNo || colAdm || matchedStu?.admissionNo || '').trim(),
        studentName: String(parsedObj?.studentName || colName || matchedStu?.name || 'Member').trim(),
        campus: parsedObj?.campus || matchedStu?.campus,
        parentName: String(parsedObj?.parentName || row[5] || matchedStu?.fatherName || '').trim(),
        fatherName: String(parsedObj?.fatherName || parsedObj?.parentName || row[5] || matchedStu?.fatherName || '').trim(),
        overdueAmount,
        deadlineDate,
        proposedSuspensionDate: String(parsedObj?.proposedSuspensionDate || deadlineDate),
        effectiveStopDate: parsedObj?.effectiveStopDate ? String(parsedObj.effectiveStopDate) : undefined,
        letterStage: inferredStage,
        letterLanguage: inferredLang,
        warningLevel: rawWarningLevel as WarningLetter['warningLevel'],
        sentVia: (parsedObj?.sentVia || 'Printed Slip') as WarningLetter['sentVia'],
        issuedBy: String(parsedObj?.issuedBy || row[9] || 'Admin').trim(),
        acknowledgementSlip,
      });
    }
    return results;
  }

  private parseInvoicesFromSheet(rows: any[][] | undefined | null): FeeInvoice[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map((h: any) => String(h || '').trim());
    const jsonColIdx = headers.indexOf('_JSON') >= 0 ? headers.indexOf('_JSON') : 12;
    const results: FeeInvoice[] = [];
    const seenIds = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const colId = String(row[0] || '').trim();
      const colInvNo = String(row[1] || '').trim();
      const colMonth = String(row[2] || '').trim();
      const colAdm = String(row[3] || '').trim();
      const colName = String(row[4] || '').trim();
      if (!colId && !colInvNo && !colName) continue;

      let parsedObj: Partial<FeeInvoice> | null = null;
      const rawJson = row[jsonColIdx];
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          const p = JSON.parse(rawJson);
          if (p && typeof p === 'object' && (p.id || p.invoiceNo || p.studentId || p.month)) {
            parsedObj = p;
          }
        } catch {
          parsedObj = null;
        }
      }

      const matchedStu =
        (parsedObj?.studentId ? this.students.find(s => s.id === parsedObj!.studentId) : undefined) ||
        (colAdm
          ? this.students.find(
              s => String(s.admissionNo || '').trim().toLowerCase() === colAdm.toLowerCase()
            )
          : undefined) ||
        (colName
          ? this.students.find(
              s => String(s.name || '').trim().toLowerCase() === colName.toLowerCase()
            )
          : undefined);

      const id = String(parsedObj?.id || colId || `inv-row-${i}`).trim();
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const baseFee = Number(parsedObj?.baseFee ?? row[5] ?? 0) || 0;
      const concession = Number(parsedObj?.concession ?? row[6] ?? 0) || 0;
      const netAmount = Number(parsedObj?.netAmount ?? row[7] ?? Math.max(0, baseFee - concession)) || 0;
      const paidAmount = Number(parsedObj?.paidAmount ?? row[8] ?? 0) || 0;
      const balanceDue =
        parsedObj?.balanceDue !== undefined
          ? Number(parsedObj.balanceDue) || 0
          : row[9] !== undefined && String(row[9]).trim() !== ''
          ? Number(row[9]) || 0
          : Math.max(0, netAmount - paidAmount);
      const rawStatus = String(parsedObj?.status || row[10] || '').trim();
      const status: FeeInvoice['status'] =
        rawStatus === 'Paid' || rawStatus === 'Partially Paid' || rawStatus === 'Unpaid' || rawStatus === 'Suspended_Exempt'
          ? rawStatus
          : balanceDue <= 0
          ? 'Paid'
          : paidAmount > 0
          ? 'Partially Paid'
          : 'Unpaid';
      const month = String(parsedObj?.month || colMonth || '2026-11').trim();
      const studentId = String(parsedObj?.studentId || matchedStu?.id || '').trim();

      results.push({
        ...(parsedObj as any),
        id,
        invoiceNo: String(parsedObj?.invoiceNo || colInvNo || `INV-${i.toString().padStart(4, '0')}`).trim(),
        studentId,
        admissionNo: String(parsedObj?.admissionNo || colAdm || matchedStu?.admissionNo || '').trim(),
        studentName: String(parsedObj?.studentName || colName || matchedStu?.name || 'Member').trim(),
        campus: parsedObj?.campus || matchedStu?.campus,
        month,
        baseFee,
        concession,
        netAmount,
        paidAmount,
        balanceDue,
        status,
        dueDate: String(parsedObj?.dueDate || row[11] || `${month.slice(0, 7)}-10`).trim(),
        idempotencyKey: String(
          parsedObj?.idempotencyKey ||
            (month.toLowerCase().includes('previous dues')
              ? `PREV-DUES-${studentId || id}`
              : `BILL-${month}-${studentId || id}`)
        ).trim(),
      });
    }
    return results;
  }

  private parseReceiptsFromSheet(
    rows: any[][] | undefined | null,
    prevAttachmentMap?: Map<string, string>
  ): FeeReceipt[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map((h: any) => String(h || '').trim());
    const jsonColIdx = headers.indexOf('_JSON') >= 0 ? headers.indexOf('_JSON') : 14;
    const attStartIdx = headers.indexOf('_ATT_1') >= 0 ? headers.indexOf('_ATT_1') : 15;
    const results: FeeReceipt[] = [];
    const seenIds = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const colId = String(row[0] || '').trim();
      const colReceiptNo = String(row[1] || '').trim();
      const colDate = String(row[2] || '').trim();
      const colAdm = String(row[3] || '').trim();
      const colName = String(row[4] || '').trim();
      if (!colId && !colReceiptNo && !colName) continue;

      let parsedObj: Partial<FeeReceipt> | null = null;
      const rawJson = row[jsonColIdx];
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          const p = JSON.parse(rawJson);
          if (p && typeof p === 'object' && (p.id || p.receiptNo || p.studentId || p.amount !== undefined)) {
            parsedObj = p;
          }
        } catch {
          parsedObj = null;
        }
      }

      const matchedStu =
        (parsedObj?.studentId ? this.students.find(s => s.id === parsedObj!.studentId) : undefined) ||
        (colAdm
          ? this.students.find(
              s => String(s.admissionNo || '').trim().toLowerCase() === colAdm.toLowerCase()
            )
          : undefined) ||
        (colName
          ? this.students.find(
              s => String(s.name || '').trim().toLowerCase() === colName.toLowerCase()
            )
          : undefined);

      const id = String(parsedObj?.id || colId || `rec-row-${i}`).trim();
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const receiptNo = String(
        parsedObj?.receiptNo || colReceiptNo || `REC-2611-${i.toString().padStart(4, '0')}`
      ).trim();
      const amount = Number(parsedObj?.amount ?? row[5] ?? 0) || 0;
      const discountAmount = Number(parsedObj?.discountAmount ?? row[6] ?? 0) || 0;
      const lateFine = Number(parsedObj?.lateFine ?? parsedObj?.lateFineAmount ?? row[7] ?? 0) || 0;
      const balanceDueBefore = Number(parsedObj?.balanceDueBefore ?? row[8] ?? 0) || 0;
      const balanceDueAfter = Number(parsedObj?.balanceDueAfter ?? row[9] ?? 0) || 0;
      const rawMode = String(parsedObj?.paymentMode || row[10] || 'Cash').trim();
      const paymentMode: FeeReceipt['paymentMode'] =
        rawMode === 'UPI' || rawMode === 'Bank' || rawMode === 'Cash' ? rawMode : 'Cash';
      const referenceNo = String(parsedObj?.referenceNo ?? row[11] ?? '').trim();
      const receivedBy = String(parsedObj?.receivedBy || row[12] || 'Transport Staff').trim();
      const remarks = String(parsedObj?.remarks ?? row[13] ?? '').trim();

      let upiScreenshot = parsedObj?.upiScreenshot;
      if (row.length > attStartIdx) {
        const joinedChunks = row
          .slice(attStartIdx, attStartIdx + 5)
          .map((c: any) => String(c || ''))
          .join('');
        if (joinedChunks.startsWith('data:')) {
          upiScreenshot = joinedChunks;
        }
      }
      if ((!upiScreenshot || upiScreenshot === '[ATTACHMENT_STORED]') && prevAttachmentMap) {
        const preserved = prevAttachmentMap.get(id) || prevAttachmentMap.get(receiptNo);
        if (preserved) {
          upiScreenshot = preserved;
        }
      }

      results.push({
        ...(parsedObj as any),
        id,
        receiptNo,
        date: String(parsedObj?.date || colDate || '2026-11-02').trim(),
        studentId: String(parsedObj?.studentId || matchedStu?.id || '').trim(),
        admissionNo: String(parsedObj?.admissionNo || colAdm || matchedStu?.admissionNo || '').trim(),
        studentName: String(parsedObj?.studentName || colName || matchedStu?.name || 'Member').trim(),
        campus: parsedObj?.campus || matchedStu?.campus,
        amount,
        discountAmount,
        lateFine,
        lateFineAmount: lateFine,
        balanceDueBefore,
        balanceDueAfter,
        advanceLiabilityAmount: Number(parsedObj?.advanceLiabilityAmount ?? 0) || 0,
        feeBreakupDescription: String(
          parsedObj?.feeBreakupDescription || remarks || 'Transport Fee'
        ).trim(),
        paymentMode,
        referenceNo,
        upiScreenshot,
        receivedBy,
        remarks,
      });
    }
    return results;
  }

  private parseExpenseHeadsFromSheet(rows: any[][] | undefined | null): ExpenseHead[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map((h: any) => String(h || '').trim());
    const jsonColIdx = headers.indexOf('_JSON') >= 0 ? headers.indexOf('_JSON') : 5;
    const results: ExpenseHead[] = [];
    const seenIds = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const colId = String(row[0] || '').trim();
      const colName = String(row[1] || '').trim();
      if (!colId && !colName) continue;

      let parsedObj: Partial<ExpenseHead> | null = null;
      const rawJson = row[jsonColIdx];
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          const p = JSON.parse(rawJson);
          if (p && typeof p === 'object' && (p.id || p.name)) {
            parsedObj = p;
          }
        } catch {
          parsedObj = null;
        }
      }

      const id = String(parsedObj?.id || colId || `eh-row-${i}`).trim();
      const name = String(parsedObj?.name || colName || '').trim();
      if (!name || seenIds.has(id) || this.explicitlyDeletedIds.has(id)) continue;
      seenIds.add(id);

      const reqAppRaw = String(row[3] ?? '').trim().toLowerCase();
      const requiresApproval =
        parsedObj?.requiresApproval !== undefined
          ? !!parsedObj.requiresApproval
          : reqAppRaw === 'yes' || reqAppRaw === 'true' || reqAppRaw === '1';

      results.push({
        ...(parsedObj as any),
        id,
        name,
        category: String(parsedObj?.category || row[2] || 'Direct Expense').trim(),
        requiresApproval,
        createdAt: String(parsedObj?.createdAt || row[4] || '2026-04-01').trim(),
      });
    }
    return results;
  }

  private parseExpensesFromSheet(
    rows: any[][] | undefined | null,
    prevAttachmentMap?: Map<string, string>
  ): ExpenseRecord[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map((h: any) => String(h || '').trim());
    const jsonColIdx = headers.indexOf('_JSON') >= 0 ? headers.indexOf('_JSON') : 12;
    const attStartIdx = headers.indexOf('_ATT_1') >= 0 ? headers.indexOf('_ATT_1') : jsonColIdx + 1;
    const results: ExpenseRecord[] = [];
    const seenIds = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const colId = String(row[0] || '').trim();
      const colExpNo = String(row[1] || '').trim();
      const colVendor = String(row[5] || '').trim();
      if (!colId && !colExpNo && !colVendor) continue;

      let parsedObj: Partial<ExpenseRecord> | null = null;
      const rawJson = row[jsonColIdx];
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          const p = JSON.parse(rawJson);
          if (p && typeof p === 'object' && (p.id || p.expenseNo || p.amount !== undefined)) {
            parsedObj = p;
          }
        } catch {
          parsedObj = null;
        }
      }

      const id = String(parsedObj?.id || colId || `exp-row-${i}`).trim();
      if (!id || seenIds.has(id) || this.explicitlyDeletedIds.has(id)) continue;
      const expenseNo = String(
        parsedObj?.expenseNo || colExpNo || `EXP-2611-${i.toString().padStart(3, '0')}`
      ).trim();
      // Only filter by expenseNo for legacy positional row IDs; never drop a live record whose persistent ID was never deleted
      if (/^exp-row-/i.test(id) && this.explicitlyDeletedIds.has(expenseNo)) continue;
      seenIds.add(id);

      const rawMode = String(parsedObj?.paymentMode || row[7] || 'Cash').trim();
      const paymentMode: ExpenseRecord['paymentMode'] =
        rawMode === 'UPI' || rawMode === 'Bank' || rawMode === 'Cash' ? rawMode : 'Cash';
      const rawStatus = String(parsedObj?.approvalStatus || row[9] || 'Approved').trim();
      const approvalStatus: ExpenseRecord['approvalStatus'] =
        rawStatus === 'Pending Approval' || rawStatus === 'Rejected' || rawStatus === 'Approved'
          ? rawStatus
          : 'Approved';

      let billPhoto = parsedObj?.billPhoto;
      if (row.length > attStartIdx) {
        const joinedChunks = row
          .slice(attStartIdx, attStartIdx + 5)
          .map((c: any) => String(c || ''))
          .join('');
        if (joinedChunks.startsWith('data:')) {
          billPhoto = joinedChunks;
        }
      }
      if ((!billPhoto || billPhoto === '[ATTACHMENT_STORED]') && prevAttachmentMap) {
        const preserved = prevAttachmentMap.get(id) || prevAttachmentMap.get(expenseNo);
        if (preserved) {
          billPhoto = preserved;
        }
      }

      const cleanBillSummary = sanitizeBillExtractedSummary(parsedObj?.billExtractedSummary);

      results.push({
        ...(parsedObj as any),
        billExtractedSummary: cleanBillSummary,
        billScannedAt:
          parsedObj?.billExtractedSummary && !cleanBillSummary
            ? undefined
            : parsedObj?.billScannedAt,
        id,
        expenseNo,
        date: String(parsedObj?.date || row[2] || '2026-11-01').trim(),
        category: String(parsedObj?.category || row[3] || 'General Operations').trim(),
        vehicleNumber: String(parsedObj?.vehicleNumber || row[4] || 'General').trim(),
        vendorName: String(parsedObj?.vendorName || colVendor || 'Direct Vendor').trim(),
        billNumber: String(parsedObj?.billNumber ?? row[6] ?? '').trim(),
        paymentMode,
        amount: Number(parsedObj?.amount ?? row[8] ?? 0) || 0,
        approvalStatus,
        approvedBy: String(parsedObj?.approvedBy ?? row[10] ?? '').trim() || undefined,
        narration: String(parsedObj?.narration ?? row[11] ?? '').trim(),
        recordedBy: String(parsedObj?.recordedBy || 'Transport Staff').trim(),
        billPhoto,
      });
    }
    return results;
  }

  private buildOdometerPhotoMap(
    logs: OdometerLog[]
  ): Map<string, Partial<Record<LogBookPhotoSlot, string>>> {
    const map = new Map<string, Partial<Record<LogBookPhotoSlot, string>>>();
    for (const log of logs) {
      if (!log?.id) continue;
      const slotData: Partial<Record<LogBookPhotoSlot, string>> = {};
      let hasAny = false;
      for (const slot of LOG_BOOK_PHOTO_SLOTS) {
        const val = log[slot.key];
        if (typeof val === 'string' && val.startsWith('data:')) {
          slotData[slot.key] = val;
          hasAny = true;
        }
      }
      if (hasAny) {
        map.set(log.id, slotData);
      }
    }
    return map;
  }

  private parseOdometerLogsFromSheet(
    rows: any[][] | undefined | null,
    prevPhotoMap?: Map<string, Partial<Record<LogBookPhotoSlot, string>>>
  ): OdometerLog[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map((h: any) => String(h || '').trim());
    const jsonColIdx = headers.indexOf('_JSON') >= 0 ? headers.indexOf('_JSON') : 12;
    const photoColIndices = LOG_BOOK_PHOTO_SHEET_COLS.map((cfg) => ({
      slot: cfg.slot,
      idx1: headers.indexOf(cfg.col1),
      idx2: headers.indexOf(cfg.col2),
    }));

    const results: OdometerLog[] = [];
    const seenIds = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const colId = String(row[0] || '').trim();
      const colDate = String(row[1] || '').trim();
      const colVeh = String(row[2] || '').trim();
      if (!colId && !colDate && !colVeh) continue;

      let parsedObj: Partial<OdometerLog> | null = null;
      const rawJson = row[jsonColIdx];
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          const p = JSON.parse(rawJson);
          if (p && typeof p === 'object') {
            parsedObj = p;
          }
        } catch {
          parsedObj = null;
        }
      }

      const id = String(parsedObj?.id || colId || `odo-row-${i}`).trim();
      if (!id || seenIds.has(id) || this.explicitlyDeletedIds.has(id)) continue;
      seenIds.add(id);

      const merged: OdometerLog = {
        ...(parsedObj as any),
        id,
        date: String(parsedObj?.date || colDate || '').trim(),
        vehicleNumber: String(parsedObj?.vehicleNumber || colVeh || '').trim(),
        driverName: String(parsedObj?.driverName || row[3] || '').trim(),
        startOdometer: Number(parsedObj?.startOdometer ?? row[4] ?? 0) || 0,
        endOdometer: Number(parsedObj?.endOdometer ?? row[5] ?? 0) || 0,
        tripKm: Number(parsedObj?.tripKm ?? row[6] ?? 0) || 0,
        fuelLitresAdded: Number(parsedObj?.fuelLitresAdded ?? row[7] ?? 0) || 0,
        fuelCost: Number(parsedObj?.fuelCost ?? row[8] ?? 0) || 0,
        neatnessChecked:
          parsedObj?.neatnessChecked !== undefined
            ? Boolean(parsedObj.neatnessChecked)
            : String(row[9] || '').trim().toLowerCase() === 'yes',
        defectsReported: String(parsedObj?.defectsReported ?? row[10] ?? '').trim() || undefined,
        recordedBy: String(parsedObj?.recordedBy || row[11] || 'Transport Staff').trim(),
      };

      const cachedPhotos = prevPhotoMap?.get(id);
      for (const pCol of photoColIndices) {
        let stitched = '';
        if (pCol.idx1 >= 0 && row.length > pCol.idx1) {
          stitched += String(row[pCol.idx1] || '');
        }
        if (pCol.idx2 >= 0 && row.length > pCol.idx2) {
          stitched += String(row[pCol.idx2] || '');
        }
        if (stitched.startsWith('data:')) {
          merged[pCol.slot] = stitched;
        } else {
          const currVal = merged[pCol.slot];
          if ((!currVal || currVal === '[ATTACHMENT_STORED]') && cachedPhotos?.[pCol.slot]) {
            merged[pCol.slot] = cachedPhotos[pCol.slot];
          }
        }
      }

      results.push(merged);
    }

    return results;
  }

  private mergeOdometerLogsSafely(
    primaryList: OdometerLog[],
    secondaryList: OdometerLog[]
  ): OdometerLog[] {
    const secondaryById = new Map<string, OdometerLog>();
    for (const item of secondaryList) {
      if (item?.id) secondaryById.set(String(item.id).trim(), item);
    }
    const mergedPrimary = primaryList.map((item) => {
      const other = secondaryById.get(String(item.id || '').trim());
      if (!other) return item;
      let cloned: OdometerLog | null = null;
      for (const slot of LOG_BOOK_PHOTO_SLOTS) {
        const currVal = item[slot.key];
        const otherVal = other[slot.key];
        if (
          (!currVal || currVal === '[ATTACHMENT_STORED]') &&
          typeof otherVal === 'string' &&
          otherVal.startsWith('data:')
        ) {
          if (!cloned) cloned = { ...item };
          cloned[slot.key] = otherVal;
        }
      }
      return cloned || item;
    });
    return this.unionPermanentRecords(mergedPrimary, secondaryList);
  }

  private parseAttendanceFromSheet(rows: any[][] | undefined | null): TripAttendanceRecord[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const headers = rows[0].map((h: any) => String(h || '').trim());
    const jsonColIdx = headers.indexOf('_JSON') >= 0 ? headers.indexOf('_JSON') : 10;
    const results: TripAttendanceRecord[] = [];
    const seenIds = new Set<string>();

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length === 0) continue;
      const colId = String(row[0] || '').trim();
      const colDate = String(row[1] || '').trim();
      const colTripId = String(row[2] || '').trim();
      const colAdm = String(row[3] || '').trim();
      const colName = String(row[4] || '').trim();
      if (!colId && !colTripId && !colName) continue;

      let parsedObj: Partial<TripAttendanceRecord> | null = null;
      const rawJson = row[jsonColIdx];
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          const p = JSON.parse(rawJson);
          if (p && typeof p === 'object' && (p.id || p.tripId || p.studentId)) {
            parsedObj = p;
          }
        } catch {
          parsedObj = null;
        }
      }

      const id = String(parsedObj?.id || colId || `att-row-${i}`).trim();
      if (seenIds.has(id)) continue;
      seenIds.add(id);

      const tripId = String(parsedObj?.tripId || colTripId || '').trim();
      let inferredStuId = String(parsedObj?.studentId || '').trim();
      if (!inferredStuId && tripId && id.startsWith(`att-${tripId}-`)) {
        inferredStuId = id.slice(`att-${tripId}-`.length);
      }
      const matchedStu =
        (inferredStuId ? this.students.find(s => s.id === inferredStuId) : undefined) ||
        (colAdm
          ? this.students.find(
              s => String(s.admissionNo || '').trim().toLowerCase() === colAdm.toLowerCase()
            )
          : undefined);

      results.push({
        ...(parsedObj as any),
        id,
        tripId,
        date: String(parsedObj?.date || colDate || '').trim(),
        studentId: inferredStuId || matchedStu?.id || '',
        admissionNo: String(parsedObj?.admissionNo || colAdm || matchedStu?.admissionNo || '').trim(),
        studentName: String(parsedObj?.studentName || colName || matchedStu?.name || 'Member').trim(),
        classSection: String(parsedObj?.classSection || row[5] || '').trim(),
        stopName: String(parsedObj?.stopName || row[6] || '').trim(),
        transportStatus: (parsedObj?.transportStatus || matchedStu?.transportStatus || 'Active') as any,
        driverStatus: (parsedObj?.driverStatus || row[7] || 'Pending') as any,
        assistantStatus: (parsedObj?.assistantStatus || row[8] || 'Pending') as any,
        reconciliationStatus: (parsedObj?.reconciliationStatus || row[9] || 'Assistant_Pending') as any,
      });
    }
    return results;
  }

  private unionPermanentRecords<T extends { id: string }>(
    primaryList: T[],
    secondaryList: T[],
    extraUniqueKey?: (item: T) => string | undefined
  ): T[] {
    const out: T[] = [];
    const seenIds = new Set<string>();
    const seenExtra = new Set<string>();

    const pushItem = (item: T) => {
      if (!item || !item.id) return;
      const cleanId = String(item.id).trim();
      if (!cleanId || this.explicitlyDeletedIds.has(cleanId)) return;
      const extra = extraUniqueKey ? String(extraUniqueKey(item) || '').trim() : '';
      if (/-row-/i.test(cleanId) && extra && this.explicitlyDeletedIds.has(extra)) return;
      if (seenIds.has(cleanId)) return;
      if (extra && seenExtra.has(extra)) return;
      seenIds.add(cleanId);
      if (extra) seenExtra.add(extra);
      out.push(item);
    };

    for (const item of primaryList) pushItem(item);
    for (const item of secondaryList) pushItem(item);
    return out;
  }

  private mergeReceiptsSafely(
    primaryList: FeeReceipt[],
    secondaryList: FeeReceipt[],
    prependNewSecondary = false
  ): FeeReceipt[] {
    const out: FeeReceipt[] = [];
    const seenIds = new Set<string>();
    const seenFingerprints = new Set<string>();
    const usedReceiptNos = new Set<string>();

    const makeFingerprint = (r: FeeReceipt) =>
      `${String(r.receiptNo || '').trim()}|${String(r.studentId || '').trim()}|${String(r.date || '').trim()}|${Number(r.amount) || 0}`;

    const pushReceipt = (item: FeeReceipt, reassignOnNoCollision: boolean, unshiftItem = false) => {
      if (!item || !item.id) return;
      const cleanId = String(item.id).trim();
      const cleanNo = String(item.receiptNo || '').trim();
      if (!cleanId || this.explicitlyDeletedIds.has(cleanId)) return;
      if (/^rec-row-/i.test(cleanId) && cleanNo && this.explicitlyDeletedIds.has(cleanNo)) return;
      if (seenIds.has(cleanId)) {
        // Preserve real local data: attachment if primary only had placeholder
        if (
          typeof item.upiScreenshot === 'string' &&
          item.upiScreenshot.startsWith('data:')
        ) {
          const existing = out.find(r => String(r.id).trim() === cleanId);
          if (existing && (!existing.upiScreenshot || existing.upiScreenshot === '[ATTACHMENT_STORED]')) {
            existing.upiScreenshot = item.upiScreenshot;
          }
        }
        return;
      }
      const fp = makeFingerprint(item);
      if (cleanNo && seenFingerprints.has(fp)) return;

      let finalItem = item;
      if (cleanNo && usedReceiptNos.has(cleanNo)) {
        if (reassignOnNoCollision) {
          const ymPrefix = cleanNo.slice(0, 9).startsWith('REC-')
            ? cleanNo.slice(0, 9)
            : `REC-${String(item.date || new Date().toISOString().split('T')[0]).slice(2, 7).replace('-', '')}-`;
          let seq = 1;
          for (const existingNo of usedReceiptNos) {
            if (existingNo.startsWith(ymPrefix)) {
              const parsed = parseInt(existingNo.slice(ymPrefix.length), 10);
              if (!isNaN(parsed) && parsed >= seq) seq = parsed + 1;
            }
          }
          let candidate = `${ymPrefix}${seq.toString().padStart(4, '0')}`;
          while (usedReceiptNos.has(candidate) || this.explicitlyDeletedIds.has(candidate)) {
            seq++;
            candidate = `${ymPrefix}${seq.toString().padStart(4, '0')}`;
          }
          finalItem = { ...item, receiptNo: candidate };
        }
      }

      seenIds.add(cleanId);
      seenFingerprints.add(makeFingerprint(finalItem));
      if (finalItem.receiptNo) usedReceiptNos.add(String(finalItem.receiptNo).trim());
      if (unshiftItem) {
        const itemDate = String(finalItem.date || '');
        const idx = out.findIndex(r => String(r.date || '') <= itemDate);
        if (idx >= 0) {
          out.splice(idx, 0, finalItem);
        } else {
          out.push(finalItem);
        }
      } else {
        out.push(finalItem);
      }
    };

    for (const item of primaryList) pushReceipt(item, false, false);
    for (const item of secondaryList) pushReceipt(item, true, prependNewSecondary);
    return out;
  }

  private extractExpenseNumericOrder(item: Partial<ExpenseRecord>): number {
    const idMatch = String(item?.id || '').match(/(\d{10,14})/);
    if (idMatch) return Number(idMatch[1]) || 0;
    const noMatch = String(item?.expenseNo || '').match(/EXP-(\d{4})-(\d+)/i);
    if (noMatch) {
      return Number(noMatch[1]) * 100000 + Number(noMatch[2]);
    }
    return 0;
  }

  private sortExpensesNewestFirst(list: ExpenseRecord[]): ExpenseRecord[] {
    return [...list].sort((a, b) => {
      const dateA = String(a?.date || '').trim().slice(0, 10);
      const dateB = String(b?.date || '').trim().slice(0, 10);
      if (dateA !== dateB) return dateB.localeCompare(dateA);

      const orderDiff =
        this.extractExpenseNumericOrder(b) - this.extractExpenseNumericOrder(a);
      if (orderDiff !== 0) return orderDiff;

      return String(b?.expenseNo || '').localeCompare(String(a?.expenseNo || ''));
    });
  }

  private mergeExpensesSafely(
    primaryList: ExpenseRecord[],
    secondaryList: ExpenseRecord[]
  ): ExpenseRecord[] {
    const out: ExpenseRecord[] = [];
    const seenIds = new Set<string>();
    const usedExpenseNos = new Set<string>();

    const pushExpense = (item: ExpenseRecord, reassignOnNoCollision: boolean) => {
      if (!item || !item.id) return;
      const cleanId = String(item.id).trim();
      const cleanNo = String(item.expenseNo || '').trim();
      if (!cleanId || this.explicitlyDeletedIds.has(cleanId)) return;
      if (/^exp-row-/i.test(cleanId) && cleanNo && this.explicitlyDeletedIds.has(cleanNo)) return;

      if (seenIds.has(cleanId)) {
        if (typeof item.billPhoto === 'string' && item.billPhoto.startsWith('data:')) {
          const existing = out.find(e => String(e.id).trim() === cleanId);
          if (existing && (!existing.billPhoto || existing.billPhoto === '[ATTACHMENT_STORED]')) {
            existing.billPhoto = item.billPhoto;
          }
        }
        return;
      }

      let finalItem = item;
      const needsReassign =
        cleanNo &&
        ((usedExpenseNos.has(cleanNo) && reassignOnNoCollision) ||
          this.explicitlyDeletedIds.has(cleanNo));
      if (needsReassign) {
        const ymPrefix = cleanNo.slice(0, 9).startsWith('EXP-')
          ? cleanNo.slice(0, 9)
          : `EXP-${String(item.date || getIstDateTimeParts().dateStr).slice(2, 7).replace('-', '')}-`;
        let seq = 1;
        for (const existingNo of usedExpenseNos) {
          if (existingNo.startsWith(ymPrefix)) {
            const parsed = parseInt(existingNo.slice(ymPrefix.length), 10);
            if (!isNaN(parsed) && parsed >= seq) seq = parsed + 1;
          }
        }
        let candidate = `${ymPrefix}${seq.toString().padStart(3, '0')}`;
        while (
          usedExpenseNos.has(candidate) ||
          this.explicitlyDeletedIds.has(candidate) ||
          this.explicitlyDeletedIds.has(`JV-${candidate}`)
        ) {
          seq++;
          candidate = `${ymPrefix}${seq.toString().padStart(3, '0')}`;
        }
        finalItem = { ...item, expenseNo: candidate };
      }

      seenIds.add(cleanId);
      if (finalItem.expenseNo) usedExpenseNos.add(String(finalItem.expenseNo).trim());
      out.push(finalItem);
    };

    for (const item of primaryList) pushExpense(item, false);
    for (const item of secondaryList) pushExpense(item, true);
    return this.sortExpensesNewestFirst(out);
  }

  private sortIncomesNewestFirst(list: IncomeRecord[]): IncomeRecord[] {
    return [...list].sort((a, b) => {
      const dateA = String(a?.date || '').trim().slice(0, 10);
      const dateB = String(b?.date || '').trim().slice(0, 10);
      if (dateA !== dateB) return dateB.localeCompare(dateA);

      const numA = parseInt(String(a?.incomeNo || '').replace(/\D+/g, ''), 10) || 0;
      const numB = parseInt(String(b?.incomeNo || '').replace(/\D+/g, ''), 10) || 0;
      if (numA !== numB) return numB - numA;

      return String(b?.id || '').localeCompare(String(a?.id || ''));
    });
  }

  private mergeIncomeHeadsSafely(
    primaryList: IncomeHead[],
    secondaryList: IncomeHead[]
  ): IncomeHead[] {
    const out: IncomeHead[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();

    const pushHead = (item: IncomeHead) => {
      if (!item || !item.id || !item.name) return;
      const cleanId = String(item.id).trim();
      const cleanNameKey = String(item.name).trim().toLowerCase();
      if (!cleanId || !cleanNameKey || this.explicitlyDeletedIds.has(cleanId)) return;
      if (seenIds.has(cleanId) || seenNames.has(cleanNameKey)) return;
      seenIds.add(cleanId);
      seenNames.add(cleanNameKey);
      out.push(item);
    };

    for (const item of primaryList) pushHead(item);
    for (const item of secondaryList) pushHead(item);
    return out;
  }

  private mergeIncomesSafely(
    primaryList: IncomeRecord[],
    secondaryList: IncomeRecord[]
  ): IncomeRecord[] {
    const out: IncomeRecord[] = [];
    const seenIds = new Set<string>();
    const usedIncomeNos = new Set<string>();

    const pushIncome = (item: IncomeRecord, reassignOnNoCollision: boolean) => {
      if (!item || !item.id) return;
      const cleanId = String(item.id).trim();
      const cleanNo = String(item.incomeNo || '').trim();
      if (!cleanId || this.explicitlyDeletedIds.has(cleanId)) return;
      if (/^inc-row-/i.test(cleanId) && cleanNo && this.explicitlyDeletedIds.has(cleanNo)) return;

      if (seenIds.has(cleanId)) return;

      let finalItem = item;
      if (cleanNo && usedIncomeNos.has(cleanNo) && reassignOnNoCollision) {
        const ymPrefix = cleanNo.slice(0, 9).startsWith('INC-')
          ? cleanNo.slice(0, 9)
          : `INC-${String(item.date || getIstDateTimeParts().dateStr).slice(2, 7).replace('-', '')}-`;
        let seq = 1;
        for (const existingNo of usedIncomeNos) {
          if (existingNo.startsWith(ymPrefix)) {
            const parsed = parseInt(existingNo.slice(ymPrefix.length), 10);
            if (!isNaN(parsed) && parsed >= seq) seq = parsed + 1;
          }
        }
        let candidate = `${ymPrefix}${seq.toString().padStart(3, '0')}`;
        while (usedIncomeNos.has(candidate) || this.explicitlyDeletedIds.has(candidate)) {
          seq++;
          candidate = `${ymPrefix}${seq.toString().padStart(3, '0')}`;
        }
        finalItem = { ...item, incomeNo: candidate };
      }

      seenIds.add(cleanId);
      if (finalItem.incomeNo) usedIncomeNos.add(String(finalItem.incomeNo).trim());
      out.push(finalItem);
    };

    for (const item of primaryList) pushIncome(item, false);
    for (const item of secondaryList) pushIncome(item, true);
    return this.sortIncomesNewestFirst(out);
  }

  private parseSystemUsersFromSheet(rows: any[][] | undefined | null): SystemUser[] {
    if (!Array.isArray(rows) || rows.length < 2) return [];
    const users: SystemUser[] = [];
    const seenIds = new Set<string>();
    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!Array.isArray(row) || row.length < 3) continue;
      const rawJson = row[10];
      let base: Partial<SystemUser> = {};
      if (typeof rawJson === 'string' && rawJson.trim().startsWith('{')) {
        try {
          base = JSON.parse(rawJson);
        } catch {
          base = {};
        }
      }
      const id = String(row[0] || base.id || `usr-${i}`).trim();
      const username = String(row[1] || base.username || '').trim();
      const password = String(row[2] || base.password || '').trim();
      if (!username || !password || seenIds.has(id)) continue;
      seenIds.add(id);
      const isPrincipalAccount =
        id === 'usr-principal' || username.toLowerCase() === 'principal';
      const roleRaw = String(row[4] || base.role || 'Transport Assistant').trim();
      const role: UserRole = isPrincipalAccount
        ? 'Principal'
        : roleRaw === 'Admin' ||
          roleRaw === 'Principal' ||
          roleRaw === 'Transport Coordinator' ||
          roleRaw === 'Transport Assistant' ||
          roleRaw === 'Attendance Incharge'
        ? roleRaw
        : 'Transport Assistant';
      users.push({
        id,
        username,
        password,
        fullName: String(row[3] || base.fullName || username).trim(),
        role,
        campus:
          role === 'Principal'
            ? 'All Campuses'
            : String(row[5] || base.campus || 'All Campuses').trim(),
        mobile: String(row[6] || base.mobile || '').trim(),
        status: String(row[7] || base.status || 'Active').trim() === 'Inactive' ? 'Inactive' : 'Active',
        lastLoginAt: row[8] && row[8] !== 'Never' ? String(row[8]) : base.lastLoginAt,
        createdAt: String(row[9] || base.createdAt || new Date().toISOString().split('T')[0]),
      });
    }
    return users;
  }

  public async hydrateFromGoogleSheets(force = false): Promise<void> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) {
      this.loadLocalSnapshot();
      return;
    }
    if (!force && this.hasHydratedFromSheets && this.lastHydratedAt > 0 && Date.now() - this.lastHydratedAt < 2500) {
      return;
    }
    if (this.hydratingPromise) {
      return this.hydratingPromise;
    }

    this.hydratingPromise = (async () => {
      let lastErr: any = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (attempt > 0) {
            await new Promise(r => setTimeout(r, attempt * 450));
          }
          const batchRes = await this.sheetsClient.spreadsheets.values.batchGet({
            spreadsheetId: this.sheetId,
            ranges: ALL_ERP_SHEET_TABS.map(tab => `${tab}!A1:Z`),
          });

          const valueRanges: any[] = batchRes.data?.valueRanges || [];
          const tabMap = new Map<string, any[][]>();
          ALL_ERP_SHEET_TABS.forEach((tab, idx) => {
            tabMap.set(tab, valueRanges[idx]?.values || []);
          });

          // 1. Hydrate School_Masters
          let strippedLegacyDeletedSeqTokens = false;
          const schoolMastersRows = tabMap.get('School_Masters');
          if (schoolMastersRows && schoolMastersRows.length >= 2 && schoolMastersRows[1]?.length > 0) {
            const row2 = schoolMastersRows[1];
            const rawMastersJson = row2[8];
            let parsedJsonOk = false;
            if (typeof rawMastersJson === 'string' && rawMastersJson.trim().startsWith('{')) {
              try {
                const parsedMasters = JSON.parse(rawMastersJson);
                if (parsedMasters.config) this.config = { ...this.config, ...parsedMasters.config };
                if (Array.isArray(parsedMasters.campusesMaster)) this.campusesMaster = parsedMasters.campusesMaster;
                if (Array.isArray(parsedMasters.memberTypesMaster)) this.memberTypesMaster = parsedMasters.memberTypesMaster;
                if (Array.isArray(parsedMasters.classesMaster)) this.classesMaster = parsedMasters.classesMaster;
                if (Array.isArray(parsedMasters.sectionsMaster)) this.sectionsMaster = parsedMasters.sectionsMaster;
                if (Array.isArray(parsedMasters.tripsMaster)) this.tripsMaster = parsedMasters.tripsMaster;
                if (Array.isArray(parsedMasters.designationsMaster)) this.designationsMaster = parsedMasters.designationsMaster;
                if (Array.isArray(parsedMasters.memberRequests)) this.memberRequests = parsedMasters.memberRequests;
                if (Array.isArray(parsedMasters.absenteeCalls)) this.absenteeCalls = parsedMasters.absenteeCalls;
                if (Array.isArray(parsedMasters.complaints)) this.complaints = parsedMasters.complaints;
                parsedJsonOk = true;
              } catch {
                // fallback to columns
              }
            }
            // Also check dedicated overflow-safe rows in School_Masters
            const absenteeCallsRow = schoolMastersRows.find(
              r => Array.isArray(r) && String(r[0] || '').trim() === 'AbsenteeCalls_JSON'
            );
            if (absenteeCallsRow && typeof absenteeCallsRow[1] === 'string' && absenteeCallsRow[1].trim().startsWith('[')) {
              try {
                const parsedCalls = JSON.parse(absenteeCallsRow[1]);
                if (Array.isArray(parsedCalls)) this.absenteeCalls = parsedCalls;
              } catch {
                // ignore malformed JSON
              }
            }
            const complaintsRow = schoolMastersRows.find(
              r => Array.isArray(r) && String(r[0] || '').trim() === 'Complaints_JSON'
            );
            if (complaintsRow && typeof complaintsRow[1] === 'string' && complaintsRow[1].trim().startsWith('[')) {
              try {
                const parsedComplaints = JSON.parse(complaintsRow[1]);
                if (Array.isArray(parsedComplaints)) this.complaints = parsedComplaints;
              } catch {
                // ignore malformed JSON
              }
            }
            const memberReqsRow = schoolMastersRows.find(
              r => Array.isArray(r) && String(r[0] || '').trim() === 'MemberRequests_JSON'
            );
            if (memberReqsRow && typeof memberReqsRow[1] === 'string' && memberReqsRow[1].trim().startsWith('[')) {
              try {
                const parsedReqs = JSON.parse(memberReqsRow[1]);
                if (Array.isArray(parsedReqs)) this.memberRequests = parsedReqs;
              } catch {
                // ignore malformed JSON
              }
            }
            const deletedIdsRow = schoolMastersRows.find(
              r => Array.isArray(r) && String(r[0] || '').trim() === 'DeletedIds_JSON'
            );
            if (deletedIdsRow && typeof deletedIdsRow[1] === 'string' && deletedIdsRow[1].trim().startsWith('[')) {
              try {
                const parsedDel = JSON.parse(deletedIdsRow[1]);
                if (Array.isArray(parsedDel)) {
                  for (const dId of parsedDel) {
                    const clean = String(dId || '').trim();
                    if (
                      /^(?:JV-)?(?:EXP|INC)-\d{4}-\d+$/i.test(clean) ||
                      /^REC-(?!2611-0001$)\d{4}-\d+$/i.test(clean)
                    ) {
                      strippedLegacyDeletedSeqTokens = true;
                      continue;
                    }
                    if (clean && !/^WL-\d{4}-/i.test(clean)) {
                      this.explicitlyDeletedIds.add(clean);
                    }
                  }
                }
              } catch {
                // ignore malformed JSON
              }
            }
            const deletionAuditRow = schoolMastersRows.find(
              r => Array.isArray(r) && String(r[0] || '').trim() === 'DeletionAudit_JSON'
            );
            if (deletionAuditRow && typeof deletionAuditRow[1] === 'string' && deletionAuditRow[1].trim().startsWith('[')) {
              try {
                const parsedAudit = JSON.parse(deletionAuditRow[1]);
                if (Array.isArray(parsedAudit)) {
                  const byKey = new Map<string, any>();
                  for (const item of [...this.deletionAuditLog, ...parsedAudit]) {
                    if (item && item.id) byKey.set(`${item.entityType}:${item.id}:${item.deletedAt || ''}`, item);
                  }
                  this.deletionAuditLog = Array.from(byKey.values()).slice(-400);
                }
              } catch {
                // ignore malformed JSON
              }
            }
            if (!parsedJsonOk) {
              const classesRow = schoolMastersRows.find(r => Array.isArray(r) && String(r[0] || '').trim() === 'Classes');
              if (classesRow && classesRow.length > 1) {
                this.classesMaster = classesRow.slice(1).map(c => String(c || '').trim()).filter(Boolean);
              }
              const sectionsRow = schoolMastersRows.find(r => Array.isArray(r) && String(r[0] || '').trim() === 'Sections');
              if (sectionsRow && sectionsRow.length > 1) {
                this.sectionsMaster = sectionsRow.slice(1).map(s => String(s || '').trim()).filter(Boolean);
              }
            }
            // Always ensure direct column edits in School_Masters row 2 (like School Name in A2) take effect, ignoring formula errors (#ERROR!)
            if (row2[0] && !String(row2[0]).startsWith('#')) this.config.schoolName = String(row2[0]).trim();
            if (row2[1] !== undefined && !String(row2[1]).startsWith('#')) this.config.tagline = String(row2[1]).trim();
            if (row2[2] !== undefined && !String(row2[2]).startsWith('#')) this.config.address = String(row2[2]).trim();
            if (row2[3] !== undefined && !String(row2[3]).startsWith('#')) this.config.phone = String(row2[3]).trim();
            if (row2[4] !== undefined && !String(row2[4]).startsWith('#')) this.config.email = String(row2[4]).trim();
            if (row2[5] && !String(row2[5]).startsWith('#')) this.config.currentAcademicSession = String(row2[5]).trim();
            if (row2[6] && !String(row2[6]).startsWith('#')) this.config.currentFinancialYear = String(row2[6]).trim();
            if (row2[7] && !String(row2[7]).startsWith('#')) this.config.timezone = String(row2[7]).trim();
            this.config.campuses = [...this.campusesMaster];
          }

      // 2. Hydrate entity tabs (respecting empty tabs when headers exist so deletions persist)
      if ((tabMap.get('Villages_And_Stops') || []).length >= 1) {
        this.villages = this.parseRowsFromSheet<Village>(tabMap.get('Villages_And_Stops'), true);
        this.sortVillagesAlphabetically();
      }
      if ((tabMap.get('Vehicles_Master') || []).length >= 1) {
        this.vehicles = this.parseRowsFromSheet<Vehicle>(tabMap.get('Vehicles_Master'), true).filter(
          v => !this.explicitlyDeletedIds.has(v.id)
        );
      }
      if ((tabMap.get('Vehicle_Assignments') || []).length >= 1) {
        this.vehicleAssignments = this.parseRowsFromSheet<VehicleAssignmentRecord>(tabMap.get('Vehicle_Assignments'), true);
      }
      if ((tabMap.get('Routes_Master') || []).length >= 1) {
        this.routes = this.parseRowsFromSheet<Route>(tabMap.get('Routes_Master'), true).filter(
          r => !this.explicitlyDeletedIds.has(r.id)
        );
      }
      if ((tabMap.get('Members_Transport') || []).length >= 1) {
        this.students = this.parseRowsFromSheet<StudentMember>(tabMap.get('Members_Transport'), true);
      }
      if ((tabMap.get('Candidate_Resumes') || []).length >= 1) {
        this.resumes = this.parseRowsFromSheet<CandidateResume>(tabMap.get('Candidate_Resumes'), true);
      }
      if ((tabMap.get('Employees_Staff') || []).length >= 1) {
        this.employees = this.parseRowsFromSheet<Employee>(tabMap.get('Employees_Staff'), true);
      }
      const keepRecentLocalLedgers =
        this.pendingRemoteSync ||
        this.isFlushingRemoteSync ||
        this.directRemoteFlushCount > 0 ||
        (this.lastLocalWriteAt > 0 && Date.now() - this.lastLocalWriteAt < 15000);

      if ((tabMap.get('Staff_Attendance') || []).length >= 1) {
        const remote = this.parseRowsFromSheet<StaffAttendanceRecord>(tabMap.get('Staff_Attendance'), true);
        this.staffAttendance = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.staffAttendance, remote)
          : remote;
      }
      if ((tabMap.get('Staff_Advances') || []).length >= 1) {
        const remote = this.parseRowsFromSheet<StaffAdvanceRecord>(tabMap.get('Staff_Advances'), true);
        this.staffAdvances = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.staffAdvances, remote)
          : remote;
      }
      if ((tabMap.get('Staff_Payroll') || []).length >= 1) {
        const remote = this.parseRowsFromSheet<StaffPayrollRecord>(tabMap.get('Staff_Payroll'), true);
        this.staffPayrolls = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.staffPayrolls, remote)
          : remote;
      }
      if ((tabMap.get('Holidays_Calendar') || []).length >= 1) {
        this.holidays = this.parseRowsFromSheet<HolidayRecord>(tabMap.get('Holidays_Calendar'), true);
      }
      if ((tabMap.get('Daily_Trips') || []).length >= 1) {
        const remote = this.parseRowsFromSheet<DailyTrip>(tabMap.get('Daily_Trips'), true);
        this.trips = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.trips, remote)
          : remote;
      }
      if ((tabMap.get('Trip_Attendance') || []).length >= 1) {
        const remote = this.parseAttendanceFromSheet(tabMap.get('Trip_Attendance'));
        this.attendance = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.attendance, remote)
          : remote;
      }
      if ((tabMap.get('Daily_Log_Book_24H') || []).length >= 1) {
        const prevPhotoMap = this.buildOdometerPhotoMap(this.odometerLogs);
        const remote = this.parseOdometerLogsFromSheet(
          tabMap.get('Daily_Log_Book_24H'),
          prevPhotoMap
        );
        this.odometerLogs = keepRecentLocalLedgers
          ? this.mergeOdometerLogsSafely(this.odometerLogs, remote)
          : remote;
      }
      if ((tabMap.get('Driver_Fuel_Advances') || []).length >= 1) {
        this.fuelAdvances = this.parseRowsFromSheet<FuelAdvanceAndPurchase>(tabMap.get('Driver_Fuel_Advances'), true);
      }
      if ((tabMap.get('Vehicle_Maintenance') || []).length >= 1) {
        this.maintenance = this.parseRowsFromSheet<MaintenanceRequest>(tabMap.get('Vehicle_Maintenance'), true);
      }
      if ((tabMap.get('Expense_Heads') || []).length >= 1) {
        const parsedHeads = this.parseExpenseHeadsFromSheet(tabMap.get('Expense_Heads'));
        if (parsedHeads.length > 0 || (tabMap.get('Expense_Heads') || []).length === 1) {
          this.expenseHeads = parsedHeads;
        }
      }
      if ((tabMap.get('Expenses_Fuel_Ledger') || []).length >= 1) {
        const prevExpAttMap = new Map<string, string>();
        for (const oldExp of this.expenses) {
          if (
            oldExp.billPhoto &&
            oldExp.billPhoto !== '[ATTACHMENT_STORED]' &&
            oldExp.billPhoto.startsWith('data:')
          ) {
            prevExpAttMap.set(oldExp.id, oldExp.billPhoto);
            if (oldExp.expenseNo) prevExpAttMap.set(oldExp.expenseNo, oldExp.billPhoto);
          }
        }
        const remote = this.parseExpensesFromSheet(tabMap.get('Expenses_Fuel_Ledger'), prevExpAttMap);
        this.expenses = keepRecentLocalLedgers
          ? this.mergeExpensesSafely(this.expenses, remote)
          : this.sortExpensesNewestFirst(remote.filter(e => !this.explicitlyDeletedIds.has(e.id)));
      }
      if ((tabMap.get('Income_Heads') || []).length >= 1) {
        const remoteHeads = this.parseRowsFromSheet<IncomeHead>(tabMap.get('Income_Heads'), true);
        this.incomeHeads = keepRecentLocalLedgers
          ? this.mergeIncomeHeadsSafely(this.incomeHeads, remoteHeads)
          : remoteHeads.filter(h => !this.explicitlyDeletedIds.has(String(h.id || '').trim()));
      }
      if ((tabMap.get('Other_Incomes') || []).length >= 1) {
        const remote = this.parseRowsFromSheet<IncomeRecord>(tabMap.get('Other_Incomes'), true);
        this.incomes = keepRecentLocalLedgers
          ? this.mergeIncomesSafely(this.incomes, remote)
          : this.sortIncomesNewestFirst(
              remote.filter(
                i =>
                  !this.explicitlyDeletedIds.has(String(i.id || '').trim()) &&
                  (!/^inc-row-/i.test(String(i.id || '')) || !i.incomeNo || !this.explicitlyDeletedIds.has(String(i.incomeNo).trim()))
              )
            );
      }
      if ((tabMap.get('Fee_Invoices') || []).length >= 1) {
        const remoteInvoices = this.parseInvoicesFromSheet(tabMap.get('Fee_Invoices'));
        this.invoices = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.invoices, remoteInvoices, inv => inv.idempotencyKey)
          : remoteInvoices.filter(inv => !this.explicitlyDeletedIds.has(inv.id));
      }
      if ((tabMap.get('Fee_Receipts') || []).length >= 1) {
        const rawReceiptRows = tabMap.get('Fee_Receipts') || [];
        const prevAttachmentMap = new Map<string, string>();
        for (const oldRec of this.receipts) {
          if (
            oldRec.upiScreenshot &&
            oldRec.upiScreenshot !== '[ATTACHMENT_STORED]' &&
            oldRec.upiScreenshot.startsWith('data:')
          ) {
            prevAttachmentMap.set(oldRec.id, oldRec.upiScreenshot);
            if (oldRec.receiptNo) prevAttachmentMap.set(oldRec.receiptNo, oldRec.upiScreenshot);
          }
        }
        const parsedReceipts = this.parseReceiptsFromSheet(rawReceiptRows, prevAttachmentMap);
        this.receipts = keepRecentLocalLedgers
          ? this.mergeReceiptsSafely(parsedReceipts, this.receipts, true)
          : parsedReceipts.filter(
              r =>
                !this.explicitlyDeletedIds.has(r.id) &&
                (!/^rec-row-/i.test(String(r.id || '')) || !this.explicitlyDeletedIds.has(r.receiptNo))
            );
      }
      if ((tabMap.get('Fee_FollowUps') || []).length >= 1) {
        const remote = this.parseRowsFromSheet<FollowUpRecord>(tabMap.get('Fee_FollowUps'), true);
        this.followUps = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.followUps, remote)
          : remote.filter(f => !this.explicitlyDeletedIds.has(f.id));
      }
      if ((tabMap.get('Warning_Letters') || []).length >= 1) {
        const prevWlAttMap = new Map<string, string>();
        for (const oldWl of this.warningLetters) {
          if (
            oldWl.acknowledgementSlip &&
            oldWl.acknowledgementSlip !== '[ATTACHMENT_STORED]' &&
            oldWl.acknowledgementSlip.startsWith('data:')
          ) {
            prevWlAttMap.set(oldWl.id, oldWl.acknowledgementSlip);
            if (oldWl.letterNo) prevWlAttMap.set(oldWl.letterNo, oldWl.acknowledgementSlip);
          }
        }
        const remote = this.parseWarningLettersFromSheet(tabMap.get('Warning_Letters'), prevWlAttMap);
        this.warningLetters = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.warningLetters, remote)
          : remote.filter(wl => !this.explicitlyDeletedIds.has(wl.id));
      }
      if ((tabMap.get('Discipline_Records') || []).length >= 1) {
        const remote = this.parseRowsFromSheet<DisciplineRecord>(tabMap.get('Discipline_Records'), true);
        this.disciplineRecords = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.disciplineRecords, remote)
          : remote.filter(d => !this.explicitlyDeletedIds.has(d.id));
      }
      if ((tabMap.get('Chart_Of_Accounts') || []).length >= 1) {
        const acc = this.parseRowsFromSheet<AccountHead>(tabMap.get('Chart_Of_Accounts'), true);
        if (acc.length > 0) this.accounts = acc;
      }
      if ((tabMap.get('Journal_Vouchers') || []).length >= 1) {
        const remote = this.parseRowsFromSheet<JournalVoucher>(tabMap.get('Journal_Vouchers'), true);
        this.vouchers = keepRecentLocalLedgers
          ? this.unionPermanentRecords(this.vouchers, remote, v => v.voucherNo)
          : remote.filter(
              v =>
                !this.explicitlyDeletedIds.has(v.id) &&
                (!/^vch-row-/i.test(String(v.id || '')) || !this.explicitlyDeletedIds.has(v.voucherNo))
            );
      }

      const users = this.parseSystemUsersFromSheet(tabMap.get('System_Users'));
      if (users.length > 0) {
        this.systemUsers = users;
      }

          this.hasHydratedFromSheets = true;
          this.lastConnectedState = true;
          const seededNew = this.ensureSeededRouteMembers();
          this.rebuildScheduledServices();
          this.recalculateAllLedgerBalances();
          this.saveLocalSnapshot();
          this.lastHydratedAt = Date.now();
          this.lastError = null;
          if (seededNew) {
            // Fire-and-forget targeted sync so GET /api/bootstrap never blocks on writing 29 tabs
            this.flushToGoogleSheetsRemote([
              'School_Masters',
              'System_Users',
              'Vehicles_Master',
              'Vehicle_Assignments',
              'Routes_Master',
              'Daily_Trips',
              'Daily_Log_Book_24H',
              'Driver_Fuel_Advances',
              'Vehicle_Maintenance',
              'Expense_Heads',
              'Expenses_Fuel_Ledger',
              'Journal_Vouchers',
              'Warning_Letters',
              'Fee_Receipts',
              'Fee_Invoices',
              'Members_Transport',
              'Chart_Of_Accounts',
            ]).catch(() => {});
          } else if (strippedLegacyDeletedSeqTokens) {
            this.flushToGoogleSheetsRemote(['School_Masters']).catch(() => {});
          }
          return;
        } catch (err: any) {
          lastErr = err;
        }
      }
      if (lastErr) {
        this.lastError = lastErr.message;
        console.error('Google Sheets Hydrate Error:', lastErr.message);
      }
    })().finally(() => {
      this.hydratingPromise = null;
    });

    return this.hydratingPromise;
  }

  public async hydrateFinanceTabsFromGoogleSheets(
    force = false,
    includePhotos = false
  ): Promise<void> {
    await this.initPromise;
    await this.writeQueue;
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) {
      return;
    }
    const isColdFinance = !this.hasHydratedFromSheets && this.lastFinanceHydratedAt === 0;
    const hasActiveLocalSync =
      this.pendingRemoteSync ||
      this.isFlushingRemoteSync ||
      this.directRemoteFlushCount > 0 ||
      this.queueCount > 0 ||
      (!force && this.lastLocalWriteAt > 0 && Date.now() - this.lastLocalWriteAt < 1200);
    if (hasActiveLocalSync && !isColdFinance) return;

    const latestAt = Math.max(this.lastHydratedAt, this.lastFinanceHydratedAt);
    const minInterval = force ? 0 : 3000;
    if (!isColdFinance && minInterval > 0 && latestAt > 0 && Date.now() - latestAt < minInterval && !includePhotos) {
      return;
    }
    if (this.financeHydratingPromise) {
      return this.financeHydratingPromise;
    }

    const FINANCE_TAB_RANGES: { tab: string; range: string }[] = [
      { tab: 'School_Masters', range: 'School_Masters!A1:Z' },
      { tab: 'Vehicles_Master', range: 'Vehicles_Master!A1:Z' },
      {
        tab: 'Daily_Log_Book_24H',
        range: includePhotos ? 'Daily_Log_Book_24H!A1:Y' : 'Daily_Log_Book_24H!A1:M',
      },
      { tab: 'Expense_Heads', range: 'Expense_Heads!A1:Z' },
      {
        tab: 'Expenses_Fuel_Ledger',
        range: includePhotos ? 'Expenses_Fuel_Ledger!A1:R' : 'Expenses_Fuel_Ledger!A1:M',
      },
      { tab: 'Income_Heads', range: 'Income_Heads!A1:Z' },
      { tab: 'Other_Incomes', range: 'Other_Incomes!A1:Z' },
      {
        tab: 'Fee_Receipts',
        range: includePhotos ? 'Fee_Receipts!A1:T' : 'Fee_Receipts!A1:O',
      },
      { tab: 'Chart_Of_Accounts', range: 'Chart_Of_Accounts!A1:Z' },
      { tab: 'Journal_Vouchers', range: 'Journal_Vouchers!A1:Z' },
    ];

    this.financeHydratingPromise = (async () => {
      try {
        const batchRes = await this.sheetsClient.spreadsheets.values.batchGet({
          spreadsheetId: this.sheetId,
          ranges: FINANCE_TAB_RANGES.map(t => t.range),
        });
        const valueRanges: any[] = batchRes.data?.valueRanges || [];
        const tabMap = new Map<string, any[][]>();
        FINANCE_TAB_RANGES.forEach((t, idx) => {
          tabMap.set(t.tab, valueRanges[idx]?.values || []);
        });

        const schoolMastersRows = tabMap.get('School_Masters');
        if (schoolMastersRows && schoolMastersRows.length >= 2) {
          const cfgRow = schoolMastersRows.find(
            r => Array.isArray(r) && String(r[0] || '').trim() === 'Config_JSON'
          );
          if (cfgRow && typeof cfgRow[1] === 'string' && cfgRow[1].trim().startsWith('{')) {
            try {
              const parsedCfg = JSON.parse(cfgRow[1]);
              if (parsedCfg && typeof parsedCfg === 'object') {
                this.config = { ...this.config, ...parsedCfg };
              }
            } catch {
              // ignore malformed JSON
            }
          }
          const deletedIdsRow = schoolMastersRows.find(
            r => Array.isArray(r) && String(r[0] || '').trim() === 'DeletedIds_JSON'
          );
          if (deletedIdsRow && typeof deletedIdsRow[1] === 'string' && deletedIdsRow[1].trim().startsWith('[')) {
            try {
              const parsedDel = JSON.parse(deletedIdsRow[1]);
              if (Array.isArray(parsedDel)) {
                parsedDel.forEach((id: any) => {
                  const s = String(id || '').trim();
                  if (s && !/^(EXP|INC|REC)-\d{4}-\d+$/i.test(s) && !/^JV-(EXP|INC|REC)-\d{4}-\d+$/i.test(s)) {
                    this.explicitlyDeletedIds.add(s);
                  }
                });
              }
            } catch {
              // ignore malformed JSON
            }
          }
          const delAuditRow = schoolMastersRows.find(
            r => Array.isArray(r) && String(r[0] || '').trim() === 'DeletionAudit_JSON'
          );
          if (delAuditRow && typeof delAuditRow[1] === 'string' && delAuditRow[1].trim().startsWith('[')) {
            try {
              const parsedAudit = JSON.parse(delAuditRow[1]);
              if (Array.isArray(parsedAudit)) {
                const seen = new Set(this.deletionAuditLog.map(a => `${a.id}|${a.deletedAt}`));
                for (const entry of parsedAudit) {
                  const key = `${entry?.id}|${entry?.deletedAt}`;
                  if (entry?.id && !seen.has(key)) {
                    seen.add(key);
                    this.deletionAuditLog.push(entry);
                  }
                }
              }
            } catch {
              // ignore malformed JSON
            }
          }
        }

        const keepRecentLocalLedgers =
          this.pendingRemoteSync ||
          this.isFlushingRemoteSync ||
          this.directRemoteFlushCount > 0 ||
          (this.lastLocalWriteAt > 0 && Date.now() - this.lastLocalWriteAt < 10000);

        if ((tabMap.get('Vehicles_Master') || []).length >= 1) {
          this.vehicles = this.parseRowsFromSheet<Vehicle>(tabMap.get('Vehicles_Master'), true).filter(
            v => !this.explicitlyDeletedIds.has(v.id)
          );
        }
        if ((tabMap.get('Daily_Log_Book_24H') || []).length >= 1) {
          const prevPhotoMap = this.buildOdometerPhotoMap(this.odometerLogs);
          const remote = this.parseOdometerLogsFromSheet(tabMap.get('Daily_Log_Book_24H'), prevPhotoMap);
          this.odometerLogs = keepRecentLocalLedgers
            ? this.mergeOdometerLogsSafely(this.odometerLogs, remote)
            : remote;
        }
        if ((tabMap.get('Expense_Heads') || []).length >= 1) {
          const parsedHeads = this.parseExpenseHeadsFromSheet(tabMap.get('Expense_Heads'));
          if (parsedHeads.length > 0 || (tabMap.get('Expense_Heads') || []).length === 1) {
            this.expenseHeads = parsedHeads;
          }
        }
        if ((tabMap.get('Expenses_Fuel_Ledger') || []).length >= 1) {
          const prevExpAttMap = new Map<string, string>();
          for (const oldExp of this.expenses) {
            if (oldExp.billPhoto && oldExp.billPhoto !== '[ATTACHMENT_STORED]' && oldExp.billPhoto.startsWith('data:')) {
              prevExpAttMap.set(oldExp.id, oldExp.billPhoto);
              if (oldExp.expenseNo) prevExpAttMap.set(oldExp.expenseNo, oldExp.billPhoto);
            }
          }
          const remote = this.parseExpensesFromSheet(tabMap.get('Expenses_Fuel_Ledger'), prevExpAttMap);
          this.expenses = keepRecentLocalLedgers
            ? this.mergeExpensesSafely(this.expenses, remote)
            : this.sortExpensesNewestFirst(remote.filter(e => !this.explicitlyDeletedIds.has(e.id)));
        }
        if ((tabMap.get('Income_Heads') || []).length >= 1) {
          const remoteHeads = this.parseRowsFromSheet<IncomeHead>(tabMap.get('Income_Heads'), true);
          this.incomeHeads = keepRecentLocalLedgers
            ? this.mergeIncomeHeadsSafely(this.incomeHeads, remoteHeads)
            : remoteHeads.filter(h => !this.explicitlyDeletedIds.has(String(h.id || '').trim()));
        }
        if ((tabMap.get('Other_Incomes') || []).length >= 1) {
          const remote = this.parseRowsFromSheet<IncomeRecord>(tabMap.get('Other_Incomes'), true);
          this.incomes = keepRecentLocalLedgers
            ? this.mergeIncomesSafely(this.incomes, remote)
            : this.sortIncomesNewestFirst(
                remote.filter(
                  i =>
                    !this.explicitlyDeletedIds.has(String(i.id || '').trim()) &&
                    (!/^inc-row-/i.test(String(i.id || '')) || !i.incomeNo || !this.explicitlyDeletedIds.has(String(i.incomeNo).trim()))
                )
              );
        }
        if ((tabMap.get('Fee_Receipts') || []).length >= 1) {
          const prevAttachmentMap = new Map<string, string>();
          for (const oldRec of this.receipts) {
            if (oldRec.upiScreenshot && oldRec.upiScreenshot !== '[ATTACHMENT_STORED]' && oldRec.upiScreenshot.startsWith('data:')) {
              prevAttachmentMap.set(oldRec.id, oldRec.upiScreenshot);
              if (oldRec.receiptNo) prevAttachmentMap.set(oldRec.receiptNo, oldRec.upiScreenshot);
            }
          }
          const parsedReceipts = this.parseReceiptsFromSheet(tabMap.get('Fee_Receipts') || [], prevAttachmentMap);
          this.receipts = keepRecentLocalLedgers
            ? this.mergeReceiptsSafely(parsedReceipts, this.receipts, true)
            : parsedReceipts.filter(
                r =>
                  !this.explicitlyDeletedIds.has(r.id) &&
                  (!/^rec-row-/i.test(String(r.id || '')) || !this.explicitlyDeletedIds.has(r.receiptNo))
              );
        }
        if ((tabMap.get('Chart_Of_Accounts') || []).length >= 1) {
          const acc = this.parseRowsFromSheet<AccountHead>(tabMap.get('Chart_Of_Accounts'), true);
          if (acc.length > 0) this.accounts = acc;
        }
        if ((tabMap.get('Journal_Vouchers') || []).length >= 1) {
          const remote = this.parseRowsFromSheet<JournalVoucher>(tabMap.get('Journal_Vouchers'), true);
          this.vouchers = keepRecentLocalLedgers
            ? this.unionPermanentRecords(this.vouchers, remote, v => v.voucherNo)
            : remote.filter(
                v =>
                  !this.explicitlyDeletedIds.has(v.id) &&
                  (!/^vch-row-/i.test(String(v.id || '')) || !this.explicitlyDeletedIds.has(v.voucherNo))
              );
        }

        this.recalculateAllLedgerBalances();
        this.lastFinanceHydratedAt = Date.now();
        this.lastConnectedState = true;
        this.lastError = null;
        this.saveLocalSnapshot();
      } catch (err: any) {
        this.lastError = err?.message || String(err);
      }
    })().finally(() => {
      this.financeHydratingPromise = null;
    });

    return this.financeHydratingPromise;
  }

  public async hydrateSingleAttachmentTab(
    tab: 'Expenses_Fuel_Ledger' | 'Fee_Receipts' | 'Daily_Log_Book_24H' | 'Warning_Letters'
  ): Promise<void> {
    await this.initPromise;
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return;
    try {
      const range =
        tab === 'Expenses_Fuel_Ledger'
          ? 'Expenses_Fuel_Ledger!A1:R'
          : tab === 'Fee_Receipts'
          ? 'Fee_Receipts!A1:T'
          : tab === 'Warning_Letters'
          ? 'Warning_Letters!A1:T'
          : 'Daily_Log_Book_24H!A1:Y';
      const res = await this.sheetsClient.spreadsheets.values.get({
        spreadsheetId: this.sheetId,
        range,
      });
      const rows = res.data?.values || [];
      if (rows.length < 2) return;
      if (tab === 'Expenses_Fuel_Ledger') {
        const prevMap = new Map<string, string>();
        for (const e of this.expenses) {
          if (e.billPhoto && e.billPhoto.startsWith('data:')) {
            prevMap.set(e.id, e.billPhoto);
            if (e.expenseNo) prevMap.set(e.expenseNo, e.billPhoto);
          }
        }
        const remote = this.parseExpensesFromSheet(rows, prevMap);
        this.expenses = this.mergeExpensesSafely(this.expenses, remote);
      } else if (tab === 'Fee_Receipts') {
        const prevMap = new Map<string, string>();
        for (const r of this.receipts) {
          if (r.upiScreenshot && r.upiScreenshot.startsWith('data:')) {
            prevMap.set(r.id, r.upiScreenshot);
            if (r.receiptNo) prevMap.set(r.receiptNo, r.upiScreenshot);
          }
        }
        const remote = this.parseReceiptsFromSheet(rows, prevMap);
        this.receipts = this.mergeReceiptsSafely(remote, this.receipts, true);
      } else if (tab === 'Warning_Letters') {
        const prevMap = new Map<string, string>();
        for (const wl of this.warningLetters) {
          if (wl.acknowledgementSlip && wl.acknowledgementSlip.startsWith('data:')) {
            prevMap.set(wl.id, wl.acknowledgementSlip);
            if (wl.letterNo) prevMap.set(wl.letterNo, wl.acknowledgementSlip);
          }
        }
        const remote = this.parseWarningLettersFromSheet(rows, prevMap);
        this.warningLetters = this.unionPermanentRecords(this.warningLetters, remote);
      } else if (tab === 'Daily_Log_Book_24H') {
        const prevPhotoMap = this.buildOdometerPhotoMap(this.odometerLogs);
        const remote = this.parseOdometerLogsFromSheet(rows, prevPhotoMap);
        this.odometerLogs = this.mergeOdometerLogsSafely(this.odometerLogs, remote);
      }
      this.saveLocalSnapshot();
    } catch {
      // non-fatal
    }
  }

  public async hydrateReceiptsContextFromGoogleSheets(force = false): Promise<void> {
    await this.initPromise;
    await this.writeQueue;
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return;
    const isCold = !this.hasHydratedFromSheets && this.lastReceiptsHydratedAt === 0;
    const hasActiveLocalSync =
      this.pendingRemoteSync ||
      this.isFlushingRemoteSync ||
      this.directRemoteFlushCount > 0 ||
      this.queueCount > 0 ||
      (this.lastLocalWriteAt > 0 && Date.now() - this.lastLocalWriteAt < 1200);
    if (hasActiveLocalSync && !isCold) return;

    const latestAt = Math.max(this.lastHydratedAt, this.lastReceiptsHydratedAt);
    const minInterval = force ? 800 : 3000;
    if (!isCold && latestAt > 0 && Date.now() - latestAt < minInterval) return;
    if (this.receiptsHydratingPromise) return this.receiptsHydratingPromise;

    const RANGES = [
      { tab: 'School_Masters', range: 'School_Masters!A1:Z' },
      { tab: 'Members_Transport', range: 'Members_Transport!A1:Z' },
      { tab: 'Fee_Invoices', range: 'Fee_Invoices!A1:Z' },
      { tab: 'Fee_Receipts', range: 'Fee_Receipts!A1:O' },
      { tab: 'Chart_Of_Accounts', range: 'Chart_Of_Accounts!A1:Z' },
    ];

    this.receiptsHydratingPromise = (async () => {
      try {
        const batchRes = await this.sheetsClient.spreadsheets.values.batchGet({
          spreadsheetId: this.sheetId,
          ranges: RANGES.map(t => t.range),
        });
        const valueRanges: any[] = batchRes.data?.valueRanges || [];
        const tabMap = new Map<string, any[][]>();
        RANGES.forEach((t, idx) => tabMap.set(t.tab, valueRanges[idx]?.values || []));

        const schoolMastersRows = tabMap.get('School_Masters');
        if (schoolMastersRows && schoolMastersRows.length >= 2) {
          const cfgRow = schoolMastersRows.find(
            r => Array.isArray(r) && String(r[0] || '').trim() === 'Config_JSON'
          );
          if (cfgRow && typeof cfgRow[1] === 'string' && cfgRow[1].trim().startsWith('{')) {
            try {
              const parsedCfg = JSON.parse(cfgRow[1]);
              if (parsedCfg && typeof parsedCfg === 'object') {
                this.config = { ...this.config, ...parsedCfg };
              }
            } catch {
              // ignore malformed JSON
            }
          }
          const deletedIdsRow = schoolMastersRows.find(
            r => Array.isArray(r) && String(r[0] || '').trim() === 'DeletedIds_JSON'
          );
          if (deletedIdsRow && typeof deletedIdsRow[1] === 'string' && deletedIdsRow[1].trim().startsWith('[')) {
            try {
              const parsedDel = JSON.parse(deletedIdsRow[1]);
              if (Array.isArray(parsedDel)) {
                parsedDel.forEach((id: any) => {
                  const s = String(id || '').trim();
                  if (s && !/^(EXP|INC|REC)-\d{4}-\d+$/i.test(s) && !/^JV-(EXP|INC|REC)-\d{4}-\d+$/i.test(s)) {
                    this.explicitlyDeletedIds.add(s);
                  }
                });
              }
            } catch {
              // ignore
            }
          }
        }

        const keepRecentLocal =
          this.lastLocalWriteAt > 0 && Date.now() - this.lastLocalWriteAt < 10000;

        if ((tabMap.get('Members_Transport') || []).length >= 1) {
          this.students = this.parseRowsFromSheet<StudentMember>(tabMap.get('Members_Transport'), true);
        }
        if ((tabMap.get('Fee_Invoices') || []).length >= 1) {
          const remoteInvoices = this.parseInvoicesFromSheet(tabMap.get('Fee_Invoices'));
          this.invoices = keepRecentLocal
            ? this.unionPermanentRecords(this.invoices, remoteInvoices, inv => inv.idempotencyKey)
            : remoteInvoices.filter(inv => !this.explicitlyDeletedIds.has(inv.id));
        }
        if ((tabMap.get('Fee_Receipts') || []).length >= 1) {
          const prevAttachmentMap = new Map<string, string>();
          for (const oldRec of this.receipts) {
            if (oldRec.upiScreenshot && oldRec.upiScreenshot.startsWith('data:')) {
              prevAttachmentMap.set(oldRec.id, oldRec.upiScreenshot);
              if (oldRec.receiptNo) prevAttachmentMap.set(oldRec.receiptNo, oldRec.upiScreenshot);
            }
          }
          const parsedReceipts = this.parseReceiptsFromSheet(tabMap.get('Fee_Receipts') || [], prevAttachmentMap);
          this.receipts = keepRecentLocal
            ? this.mergeReceiptsSafely(parsedReceipts, this.receipts, true)
            : parsedReceipts.filter(
                r =>
                  !this.explicitlyDeletedIds.has(r.id) &&
                  (!/^rec-row-/i.test(String(r.id || '')) || !this.explicitlyDeletedIds.has(r.receiptNo))
              );
        }
        if ((tabMap.get('Chart_Of_Accounts') || []).length >= 1) {
          const acc = this.parseRowsFromSheet<AccountHead>(tabMap.get('Chart_Of_Accounts'), true);
          if (acc.length > 0) this.accounts = acc;
        }
        this.lastReceiptsHydratedAt = Date.now();
        this.saveLocalSnapshot();
      } catch {
        // non-fatal: keep in-memory state
      }
    })().finally(() => {
      this.receiptsHydratingPromise = null;
    });

    return this.receiptsHydratingPromise;
  }

  public async hydrateWarningLettersFromGoogleSheets(force = false): Promise<void> {
    await this.initPromise;
    await this.writeQueue;
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return;
    const isCold = !this.hasHydratedFromSheets && this.lastWarningLettersHydratedAt === 0;
    const latestAt = Math.max(this.lastHydratedAt, this.lastWarningLettersHydratedAt);
    const minInterval = force ? 800 : 3000;
    if (!isCold && latestAt > 0 && Date.now() - latestAt < minInterval) return;
    if (this.warningLettersHydratingPromise) return this.warningLettersHydratingPromise;

    const RANGES = [
      { tab: 'Members_Transport', range: 'Members_Transport!A1:Z' },
      { tab: 'Warning_Letters', range: 'Warning_Letters!A1:O' },
    ];

    this.warningLettersHydratingPromise = (async () => {
      try {
        const batchRes = await this.sheetsClient.spreadsheets.values.batchGet({
          spreadsheetId: this.sheetId,
          ranges: RANGES.map(t => t.range),
        });
        const valueRanges: any[] = batchRes.data?.valueRanges || [];
        const tabMap = new Map<string, any[][]>();
        RANGES.forEach((t, idx) => tabMap.set(t.tab, valueRanges[idx]?.values || []));

        if ((tabMap.get('Members_Transport') || []).length >= 1) {
          this.students = this.parseRowsFromSheet<StudentMember>(tabMap.get('Members_Transport'), true);
        }
        if ((tabMap.get('Warning_Letters') || []).length >= 1) {
          const prevWlAttMap = new Map<string, string>();
          for (const oldWl of this.warningLetters) {
            if (oldWl.acknowledgementSlip && oldWl.acknowledgementSlip.startsWith('data:')) {
              prevWlAttMap.set(oldWl.id, oldWl.acknowledgementSlip);
              if (oldWl.letterNo) prevWlAttMap.set(oldWl.letterNo, oldWl.acknowledgementSlip);
            }
          }
          const remote = this.parseWarningLettersFromSheet(tabMap.get('Warning_Letters'), prevWlAttMap);
          const keepRecentLocal =
            this.lastLocalWriteAt > 0 && Date.now() - this.lastLocalWriteAt < 10000;
          this.warningLetters = keepRecentLocal
            ? this.unionPermanentRecords(this.warningLetters, remote)
            : remote.filter(wl => !this.explicitlyDeletedIds.has(wl.id));
        }
        this.lastWarningLettersHydratedAt = Date.now();
        this.saveLocalSnapshot();
      } catch {
        // non-fatal: keep in-memory state
      }
    })().finally(() => {
      this.warningLettersHydratingPromise = null;
    });

    return this.warningLettersHydratingPromise;
  }

  public async hydrateFollowUpsFromGoogleSheets(force = false): Promise<void> {
    await this.initPromise;
    await this.writeQueue;
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return;
    const isCold = !this.hasHydratedFromSheets && this.lastFollowUpsHydratedAt === 0;
    const latestAt = Math.max(this.lastHydratedAt, this.lastFollowUpsHydratedAt);
    const minInterval = force ? 800 : 3000;
    if (!isCold && latestAt > 0 && Date.now() - latestAt < minInterval) return;
    if (this.followUpsHydratingPromise) return this.followUpsHydratingPromise;

    this.followUpsHydratingPromise = (async () => {
      try {
        const res = await this.sheetsClient.spreadsheets.values.get({
          spreadsheetId: this.sheetId,
          range: 'Fee_FollowUps!A1:L',
        });
        const rows = res.data?.values || [];
        if (rows.length >= 1) {
          const remote = this.parseRowsFromSheet<FollowUpRecord>(rows, true).filter(
            f => !this.explicitlyDeletedIds.has(f.id)
          );
          const keepRecentLocal =
            this.lastLocalWriteAt > 0 && Date.now() - this.lastLocalWriteAt < 10000;
          this.followUps = keepRecentLocal
            ? this.unionPermanentRecords(this.followUps, remote)
            : remote;
        }
        this.lastFollowUpsHydratedAt = Date.now();
        this.saveLocalSnapshot();
      } catch {
        // non-fatal: keep in-memory state
      }
    })().finally(() => {
      this.followUpsHydratingPromise = null;
    });

    return this.followUpsHydratingPromise;
  }

  public getFinanceLiveSnapshot() {
    return {
      expenses: this.getLiteExpenses(),
      expenseHeads: [...this.getExpenseHeads()],
      incomeHeads: [...this.getIncomeHeads()],
      incomes: [...this.getIncomes()],
      receipts: this.getReceipts().map(r => this.toLiteReceipt(r)),
      vouchers: [...this.getVouchers()],
      accounts: [...this.getAccounts()],
      odometerLogs: this.getLiteOdometerLogs(),
      vehicles: [...this.getVehicles()],
      syncedAt: new Date().toISOString(),
    };
  }

  private async autoBootstrapGoogleSheets() {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return;

    try {
      // Fast path: hydrate directly in 1 round-trip without calling spreadsheets.get() first
      await this.hydrateFromGoogleSheets(true);
      if (this.hasHydratedFromSheets) {
        this.provisionedTabsList = [...ALL_ERP_SHEET_TABS];
        this.lastSyncAt = new Date().toISOString();
        return;
      }

      const spreadsheet = await this.sheetsClient.spreadsheets.get({
        spreadsheetId: this.sheetId,
      });

      if (spreadsheet.data?.properties?.title) {
        this.spreadsheetTitle = spreadsheet.data.properties.title;
      }

      const existingSheets = spreadsheet.data.sheets || [];
      const existingTabs: string[] = existingSheets.map((s: any) => s.properties?.title).filter(Boolean);

      const addSheetRequests = ALL_ERP_SHEET_TABS
        .filter(tab => !existingTabs.includes(tab))
        .map(tab => ({
          addSheet: {
            properties: {
              title: tab,
              gridProperties: {
                frozenRowCount: 1,
              },
            },
          },
        }));

      if (addSheetRequests.length > 0) {
        await this.sheetsClient.spreadsheets.batchUpdate({
          spreadsheetId: this.sheetId,
          requestBody: { requests: addSheetRequests },
        });
      }

      await this.hydrateFromGoogleSheets(true);
      this.provisionedTabsList = [...ALL_ERP_SHEET_TABS];
      this.lastSyncAt = new Date().toISOString();

      if (addSheetRequests.length > 0) {
        this.flushToGoogleSheetsRemote().catch(() => {});
      }
    } catch (err: any) {
      this.lastError = err.message;
      console.error('Google Sheets Auto-Bootstrap Error:', err.message);
    }
  }

  private enqueueWrite<T>(
    task: () => Promise<T>,
    options?: { skipStaleFullHydrate?: boolean }
  ): Promise<T> {
    this.queueCount++;
    const execution = this.writeQueue.then(async () => {
      try {
        await this.initPromise;
        const activelySyncingLocally = this.pendingRemoteSync || this.isFlushingRemoteSync;
        const canSkipFullHydrate =
          Boolean(options?.skipStaleFullHydrate) &&
          this.hasHydratedFromSheets &&
          this.lastHydratedAt > 0 &&
          Date.now() - this.lastHydratedAt < 300000;
        if (
          this.isGoogleConfigured &&
          (!this.hasHydratedFromSheets ||
            (!canSkipFullHydrate && !activelySyncingLocally && Date.now() - this.lastHydratedAt > 15000))
        ) {
          await this.hydrateFromGoogleSheets(true);
        }
        if (this.isGoogleConfigured && !this.hasHydratedFromSheets) {
          throw new Error('Google Sheets live database is still synchronizing. Please retry in a few seconds.');
        }
        const res = await task();
        const now = Date.now();
        this.lastHydratedAt = now;
        this.lastLocalWriteAt = now;
        return res;
      } finally {
        this.queueCount = Math.max(0, this.queueCount - 1);
      }
    });

    this.writeQueue = execution.catch(() => {});
    return execution;
  }

  public getCachedStatus(): SheetsConnectionStatus {
    const totalRecords =
      this.students.length +
      this.employees.length +
      this.vehicles.length +
      this.routes.length +
      this.villages.length +
      this.odometerLogs.length +
      this.expenses.length +
      this.invoices.length +
      this.receipts.length +
      this.vouchers.length;

    const tabList = [
      { title: 'School_Masters', headersCount: 2, rowCount: 15 },
      { title: 'Villages_And_Stops', headersCount: 8, rowCount: this.villages.length },
      { title: 'Vehicles_Master', headersCount: 13, rowCount: this.vehicles.length },
      { title: 'Vehicle_Assignments', headersCount: 10, rowCount: this.vehicleAssignments.length },
      { title: 'Routes_Master', headersCount: 12, rowCount: this.routes.length },
      { title: 'Members_Transport', headersCount: 15, rowCount: this.students.length },
      { title: 'Candidate_Resumes', headersCount: 10, rowCount: this.resumes.length },
      { title: 'Employees_Staff', headersCount: 12, rowCount: this.employees.length },
      { title: 'Staff_Attendance', headersCount: 9, rowCount: this.staffAttendance.length },
      { title: 'Staff_Advances', headersCount: 12, rowCount: this.staffAdvances.length },
      { title: 'Staff_Payroll', headersCount: 17, rowCount: this.staffPayrolls.length },
      { title: 'Holidays_Calendar', headersCount: 6, rowCount: this.holidays.length },
      { title: 'Daily_Trips', headersCount: 14, rowCount: this.trips.length },
      { title: 'Trip_Attendance', headersCount: 12, rowCount: this.attendance.length },
      { title: 'Daily_Log_Book_24H', headersCount: 9, rowCount: this.odometerLogs.length },
      { title: 'Driver_Fuel_Advances', headersCount: 10, rowCount: this.fuelAdvances.length },
      { title: 'Vehicle_Maintenance', headersCount: 9, rowCount: this.maintenance.length },
      { title: 'Expense_Heads', headersCount: 6, rowCount: this.expenseHeads.length },
      { title: 'Expenses_Fuel_Ledger', headersCount: 12, rowCount: this.expenses.length },
      { title: 'Income_Heads', headersCount: 5, rowCount: this.incomeHeads.length },
      { title: 'Other_Incomes', headersCount: 9, rowCount: this.incomes.length },
      { title: 'Fee_Invoices', headersCount: 12, rowCount: this.invoices.length },
      { title: 'Fee_Receipts', headersCount: 13, rowCount: this.receipts.length },
      { title: 'Fee_FollowUps', headersCount: 9, rowCount: this.followUps.length },
      { title: 'Warning_Letters', headersCount: 11, rowCount: this.warningLetters.length },
      { title: 'Discipline_Records', headersCount: 11, rowCount: this.disciplineRecords.length },
      { title: 'Chart_Of_Accounts', headersCount: 6, rowCount: this.accounts.length },
      { title: 'Journal_Vouchers', headersCount: 10, rowCount: this.vouchers.length },
      { title: 'System_Users', headersCount: 9, rowCount: this.systemUsers.length },
    ];

    const isConnected = this.isGoogleConfigured && (this.lastConnectedState || this.hasHydratedFromSheets);
    return {
      isConfigured: this.isGoogleConfigured,
      isConnected,
      sheetId: this.sheetId || 'Not Set',
      spreadsheetTitle: this.spreadsheetTitle,
      clientEmail: this.clientEmail || 'Not Configured',
      projectId: this.projectId || 'Google Cloud',
      mode: isConnected ? 'Google Sheets Live' : 'Connecting to Google Sheets...',
      lastSyncAt: this.lastSyncAt,
      cellUsageEstimate: Math.max(280, totalRecords * 12 + 280),
      totalTabs: ALL_ERP_SHEET_TABS.length,
      provisionedTabs: this.provisionedTabsList,
      tabList,
      lastError: this.lastError,
      activeWriterQueueLength: this.queueCount,
      hasHydrated: !this.isGoogleConfigured || this.hasHydratedFromSheets,
    };
  }

  public getExpenseAttachmentRaw(idOrNo: string): string | undefined {
    const clean = String(idOrNo || '').trim();
    const exp = this.expenses.find(e => e.id === clean || e.expenseNo === clean);
    return exp?.billPhoto;
  }

  public getExpenseByIdOrNo(idOrNo: string): ExpenseRecord | undefined {
    const clean = String(idOrNo || '').trim();
    return this.expenses.find(e => e.id === clean || e.expenseNo === clean);
  }

  public getReceiptAttachmentRaw(idOrNo: string): string | undefined {
    const clean = String(idOrNo || '').trim();
    const rec = this.receipts.find(r => r.id === clean || r.receiptNo === clean);
    return rec?.upiScreenshot;
  }

  public getWarningLetterAttachmentRaw(idOrNo: string): string | undefined {
    const clean = String(idOrNo || '').trim();
    const wl = this.warningLetters.find(w => w.id === clean || w.letterNo === clean);
    return wl?.acknowledgementSlip;
  }

  public getOdometerPhotoRaw(logId: string, slot: LogBookPhotoSlot): string | undefined {
    const clean = String(logId || '').trim();
    const log = this.odometerLogs.find(o => o.id === clean);
    if (!log) return undefined;
    const val = log[slot];
    return typeof val === 'string' && val.startsWith('data:') ? val : undefined;
  }

  private toLiteReceipt(r: FeeReceipt): FeeReceipt {
    if (typeof r.upiScreenshot === 'string' && r.upiScreenshot.startsWith('data:')) {
      const isPdf = r.upiScreenshot.startsWith('data:application/pdf');
      return {
        ...r,
        upiScreenshot: `/api/attachments/receipt/${encodeURIComponent(r.id)}?v=${r.upiScreenshot.length}${isPdf ? '&type=pdf' : ''}`,
      };
    }
    if (r.upiScreenshot === '[ATTACHMENT_STORED]') {
      return {
        ...r,
        upiScreenshot: `/api/attachments/receipt/${encodeURIComponent(r.id)}?v=stored`,
      };
    }
    return r;
  }

  private toLiteExpense(e: ExpenseRecord): ExpenseRecord {
    if (typeof e.billPhoto === 'string' && e.billPhoto.startsWith('data:')) {
      const isPdf = e.billPhoto.startsWith('data:application/pdf');
      return {
        ...e,
        billPhoto: `/api/attachments/expense/${encodeURIComponent(e.id)}?v=${e.billPhoto.length}${isPdf ? '&type=pdf' : ''}`,
      };
    }
    if (e.billPhoto === '[ATTACHMENT_STORED]') {
      return {
        ...e,
        billPhoto: `/api/attachments/expense/${encodeURIComponent(e.id)}?v=stored`,
      };
    }
    return e;
  }

  private toLiteOdometerLog(o: OdometerLog): OdometerLog {
    let cloned: OdometerLog | null = null;
    for (const slot of LOG_BOOK_PHOTO_SLOTS) {
      const val = o[slot.key];
      if (typeof val === 'string' && (val.startsWith('data:') || val === '[ATTACHMENT_STORED]')) {
        if (!cloned) cloned = { ...o };
        const ver = val.startsWith('data:') ? val.length : '1';
        cloned[slot.key] = `/api/attachments/logbook/${encodeURIComponent(o.id)}/${slot.key}?v=${ver}`;
      }
    }
    return cloned || o;
  }

  public getBootstrapSnapshot(options?: { includeAttendance?: boolean; recentAttendanceDays?: number }) {
    if (Date.now() - this.lastMaintenanceRunAt > 60000) {
      this.lastMaintenanceRunAt = Date.now();
      if (this.purgeOctober2026AppliedFeesAndSyncBalances()) {
        this.saveLocalSnapshot();
      }
      this.runAutoFirstOfMonthBillingIfDue();
    }
    const students = this.getStudents();
    const trips = this.getTrips();
    const vehicles = this.getVehicles();
    const invoices = this.getInvoices();
    const receipts = this.getReceipts();
    const accounts = this.getAccounts();
    const expenses = this.getExpenses();

    // Serve base64 receipt & expense bill attachments via lightweight URLs so /api/bootstrap and mutation envelopes
    // stay well below serverless payload limits even as thousands of bills & screenshots accumulate permanently.
    const liteReceipts = receipts.map(r => this.toLiteReceipt(r));
    const liteExpenses = expenses.map(e => this.toLiteExpense(e));

    const liteWarningLetters = this.getWarningLetters().map(w => {
      if (typeof w.acknowledgementSlip === 'string' && w.acknowledgementSlip.startsWith('data:')) {
        const isPdf = w.acknowledgementSlip.startsWith('data:application/pdf');
        return {
          ...w,
          acknowledgementSlip: `/api/attachments/warning-letter/${encodeURIComponent(w.id)}?v=${w.acknowledgementSlip.length}${isPdf ? '&type=pdf' : ''}`,
        };
      }
      return w;
    });

    const liteOdometerLogs = this.getOdometerLogs().map(o => this.toLiteOdometerLog(o));

    const includeAttendance = options?.includeAttendance !== false;
    const recentDays =
      includeAttendance && options?.recentAttendanceDays && options.recentAttendanceDays > 0
        ? options.recentAttendanceDays
        : 0;

    return {
      ...(includeAttendance
        ? {
            attendance:
              recentDays > 0 ? this.getRecentAttendance(recentDays) : this.getAllAttendance(),
            ...(recentDays > 0 ? { attendanceIsPartial: true } : {}),
          }
        : {}),
      masters: {
        config: this.getSchoolConfig(),
        campuses: [...this.getCampuses()],
        memberTypes: [...this.getMemberTypes()],
        classes: [...this.getClasses()],
        sections: [...this.getSections()],
        trips: [...this.getTripsMaster()],
        designations: [...this.getDesignationsMaster()],
        villages: [...this.getVillages()],
        vehicles: [...vehicles],
        routes: [...this.getRoutes()],
        users: [...this.getUsers()],
      },
      status: this.getCachedStatus(),
      students: [...students],
      employees: [...this.getEmployees()],
      resumes: [...this.getResumes()],
      trips: [...trips],
      services: [...this.getScheduledServices()],
      invoices: [...invoices],
      receipts: liteReceipts,
      warningLetters: liteWarningLetters,
      expenses: liteExpenses,
      expenseHeads: [...this.getExpenseHeads()],
      incomeHeads: [...this.getIncomeHeads()],
      incomes: [...this.getIncomes()],
      odometerLogs: liteOdometerLogs,
      fuelAdvances: [...this.getFuelAdvances()],
      maintenance: [...this.getMaintenanceRequests()],
      accounts: [...accounts],
      vouchers: [...this.getVouchers()],
      reportsSummary: {
        metrics: {
          totalStudents: students.length,
          activeStudents: students.filter(s => s.transportStatus === 'Active').length,
          suspendedStudents: students.filter(s => s.transportStatus === 'Suspended').length,
          needsSetupStudents: students.filter(s => s.transportStatus === 'Needs Setup').length,
          totalBilled: invoices.reduce((s, i) => s + i.netAmount, 0),
          totalCollected: receipts.reduce((s, r) => s + r.amount, 0),
          totalOutstanding: students.reduce((s, st) => s + st.balanceDue, 0),
          totalVehicles: vehicles.length,
          availableVehicles: vehicles.filter(v => v.availability === 'Available').length,
          totalTripsToday: trips.length,
          tripsArrived: trips.filter(t => t.status === 'Arrived').length,
          tripsPending: trips.filter(t => t.status === 'Ready' || t.status === 'Planned').length,
          mismatchesCount: trips.reduce((s, t) => s + t.mismatchCount, 0),
          totalFuelSpend: expenses.filter(e => e.approvalStatus !== 'Pending Approval' && e.approvalStatus !== 'Rejected' && e.category.includes('Fuel')).reduce((s, e) => s + e.amount, 0),
          totalRepairsSpend: expenses.filter(e => e.approvalStatus !== 'Pending Approval' && e.approvalStatus !== 'Rejected' && e.category.includes('Repairs')).reduce((s, e) => s + e.amount, 0),
          totalExpensesAll: expenses.filter(e => e.approvalStatus !== 'Pending Approval' && e.approvalStatus !== 'Rejected').reduce((s, e) => s + e.amount, 0),
          unsettledAdvances: 0,
        },
        accountsOverview: accounts,
      },
      followUps: [...this.getFollowUps()],
      disciplineRecords: [...this.getDisciplineRecords()],
      vehicleAssignments: [...this.getVehicleAssignments()],
      staffAttendance: [...this.getStaffAttendance()],
      staffAdvances: [...this.getStaffAdvances()],
      staffPayrolls: [...this.getStaffPayrolls()],
      holidays: [...this.getHolidays()],
      memberRequests: [...this.getMemberRequests()],
      absenteeCalls: [...this.getAbsenteeCalls()],
      complaints: [...this.getComplaints()],
    };
  }

  public async getStatus(): Promise<SheetsConnectionStatus> {
    if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
      if (this.lastStatusCheckedAt > 0 && Date.now() - this.lastStatusCheckedAt < 25000 && this.lastConnectedState) {
        return this.getCachedStatus();
      }
      try {
        const meta = await this.sheetsClient.spreadsheets.get({
          spreadsheetId: this.sheetId,
          fields: 'spreadsheetId,properties.title,sheets.properties.title',
        });
        this.lastConnectedState = true;
        this.lastStatusCheckedAt = Date.now();
        if (meta.data?.properties?.title) {
          this.spreadsheetTitle = meta.data.properties.title;
        }
        const sheetTitles = (meta.data?.sheets || [])
          .map((s: any) => s.properties?.title)
          .filter(Boolean);
        if (sheetTitles.length > 0) {
          this.provisionedTabsList = sheetTitles;
        }
        this.lastError = null;
      } catch (err: any) {
        this.lastError = err.message;
        this.lastConnectedState = false;
      }
    }
    return this.getCachedStatus();
  }

  public async provisionSpreadsheetTabs(): Promise<{ success: boolean; message: string }> {
    return this.enqueueWrite(async () => {
      if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) {
        return {
          success: false,
          message: 'Google Sheets Service Account credentials not configured in environment secrets.',
        };
      }

      try {
        const spreadsheet = await this.sheetsClient.spreadsheets.get({
          spreadsheetId: this.sheetId,
        });

        if (spreadsheet.data?.properties?.title) {
          this.spreadsheetTitle = spreadsheet.data.properties.title;
        }

        const existingSheets = spreadsheet.data.sheets || [];
        const existingTabs: string[] = existingSheets.map((s: any) => s.properties?.title);

        const addSheetRequests = ALL_ERP_SHEET_TABS
          .filter(tab => !existingTabs.includes(tab))
          .map(tab => ({
            addSheet: {
              properties: {
                title: tab,
                gridProperties: {
                  frozenRowCount: 1,
                },
              },
            },
          }));

        if (addSheetRequests.length > 0) {
          await this.sheetsClient.spreadsheets.batchUpdate({
            spreadsheetId: this.sheetId,
            requestBody: { requests: addSheetRequests },
          });
        }

        // Remove default empty 'Sheet1' tab if our ERP tabs now exist
        const sheet1Obj = existingSheets.find((s: any) => s.properties?.title === 'Sheet1');
        if (sheet1Obj && sheet1Obj.properties?.sheetId !== undefined) {
          try {
            await this.sheetsClient.spreadsheets.batchUpdate({
              spreadsheetId: this.sheetId,
              requestBody: {
                requests: [
                  {
                    deleteSheet: {
                      sheetId: sheet1Obj.properties.sheetId,
                    },
                  },
                ],
              },
            });
          } catch {
            // Ignore if Sheet1 was already removed or cannot be removed
          }
        }

        this.provisionedTabsList = [...ALL_ERP_SHEET_TABS];
        await this.internalSyncToGoogleSheets();
        return {
          success: true,
          message: `All ${ALL_ERP_SHEET_TABS.length} tabs have been created and synchronized in Google Spreadsheet "${this.spreadsheetTitle}".`,
        };
      } catch (err: any) {
        this.lastError = err.message;
        throw new Error(`Failed to provision Google Sheets tabs: ${err.message}`);
      }
    });
  }

  private async internalSyncToGoogleSheets(
    waitForRemote = false,
    onlyTabs?: string[],
    includeHeavyArchivalTabs = false
  ): Promise<{ success: boolean; message: string }> {
    this.rebuildScheduledServices();
    this.saveLocalSnapshot();
    const now = Date.now();
    this.lastLocalWriteAt = now;
    this.lastHydratedAt = now;

    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) {
      return { success: false, message: 'Google Sheets credentials are not configured.' };
    }

    if (!waitForRemote && !process.env.VERCEL) {
      this.scheduleBackgroundGoogleSheetsFlush(onlyTabs);
      return {
        success: true,
        message: `Saved locally and queued background sync to Google Spreadsheet "${this.spreadsheetTitle}".`,
      };
    }

    // On Vercel (stateless serverless), ALWAYS wait for real Google Sheets confirmation and throw on failure
    // so the UI NEVER shows "Saved" unless Google Sheets actually persisted the data.
    return this.flushToGoogleSheetsRemote(onlyTabs, includeHeavyArchivalTabs);
  }

  private formatOdometerSheetRow(o: OdometerLog, includePhotos = true): any[] {
    const baseRow: any[] = [
      o.id,
      o.date,
      o.vehicleNumber,
      o.driverName,
      o.startOdometer,
      o.endOdometer,
      o.tripKm,
      o.fuelLitresAdded || 0,
      o.fuelCost || 0,
      o.neatnessChecked ? 'Yes' : 'No',
      o.defectsReported || '',
      o.recordedBy,
      stripLargeBase64ForSheetCell(
        o,
        LOG_BOOK_PHOTO_SLOTS.map(s => s.key)
      ),
    ];
    if (!includePhotos) {
      return baseRow;
    }
    return [
      ...baseRow,
      ...LOG_BOOK_PHOTO_SHEET_COLS.flatMap((cfg) => {
        const rawVal = o[cfg.slot];
        const rawAtt =
          typeof rawVal === 'string' && rawVal.startsWith('data:') ? rawVal : '';
        if (!rawAtt || rawAtt.length > 88000) return ['', ''];
        return [rawAtt.slice(0, 44000), rawAtt.slice(44000, 88000)];
      }),
    ];
  }

  private formatExpenseSheetRow(e: ExpenseRecord, includePhotos = true): any[] {
    const rawAtt =
      typeof e.billPhoto === 'string' && e.billPhoto.startsWith('data:')
        ? e.billPhoto
        : '';
    const isPlaceholderAtt = e.billPhoto === '[ATTACHMENT_STORED]';
    const needsChunks = rawAtt.length > 20000 && rawAtt.length <= 220000;
    const stripPhotoField =
      needsChunks || (!includePhotos && (isPlaceholderAtt || rawAtt.length > 20000));
    const baseRow: any[] = [
      e.id,
      e.expenseNo,
      e.date,
      e.category,
      e.vehicleNumber || 'General',
      e.vendorName,
      e.billNumber || '',
      e.paymentMode,
      e.amount,
      e.approvalStatus || 'Approved',
      e.approvedBy || '',
      e.narration,
      stripLargeBase64ForSheetCell(e, stripPhotoField ? ['billPhoto'] : []),
    ];
    if (!includePhotos) {
      return baseRow;
    }
    return [
      ...baseRow,
      needsChunks ? rawAtt.slice(0, 44000) : '',
      needsChunks ? rawAtt.slice(44000, 88000) : '',
      needsChunks ? rawAtt.slice(88000, 132000) : '',
      needsChunks ? rawAtt.slice(132000, 176000) : '',
      needsChunks ? rawAtt.slice(176000, 220000) : '',
    ];
  }

  private formatVoucherSheetRow(v: JournalVoucher): any[] {
    return [
      v.id,
      v.voucherNo,
      v.date,
      v.voucherType,
      v.totalDebit,
      v.totalCredit,
      v.status,
      v.createdBy,
      v.narration,
      stripLargeBase64ForSheetCell(v),
    ];
  }

  private formatFollowUpSheetRow(f: FollowUpRecord): any[] {
    return [
      f.id,
      f.date || f.callDate || '',
      f.admissionNo || '',
      f.studentName || f.memberName || '',
      f.contactPerson || f.contactedPerson || f.personTalkedTo || '',
      f.phone || '',
      f.overdueAmount ?? 0,
      f.promiseDate || f.promisedPayDate || f.promisedDate || '',
      f.outcome || f.callOutcome || f.status || '',
      f.notes || f.remarks || f.responseReceived || '',
      f.officerName || f.recordedBy || '',
      stripLargeBase64ForSheetCell(f),
    ];
  }

  private formatReceiptSheetRow(rec: FeeReceipt, includePhoto = true): any[] {
    const rawAtt =
      typeof rec.upiScreenshot === 'string' && rec.upiScreenshot.startsWith('data:')
        ? rec.upiScreenshot
        : '';
    const isPlaceholderAtt = rec.upiScreenshot === '[ATTACHMENT_STORED]';
    const needsChunks = rawAtt.length > 20000 && rawAtt.length <= 220000;
    const stripAtt = needsChunks || (!includePhoto && (isPlaceholderAtt || rawAtt.length > 20000));
    const baseRow: any[] = [
      rec.id,
      rec.receiptNo,
      rec.date,
      rec.admissionNo,
      rec.studentName,
      rec.amount,
      rec.discountAmount || 0,
      rec.lateFine || 0,
      rec.balanceDueBefore ?? 0,
      rec.balanceDueAfter ?? 0,
      rec.paymentMode,
      rec.referenceNo || '',
      rec.receivedBy,
      rec.remarks || '',
      stripLargeBase64ForSheetCell(rec, stripAtt ? ['upiScreenshot'] : []),
    ];
    if (!includePhoto) return baseRow;
    return [
      ...baseRow,
      needsChunks ? rawAtt.slice(0, 44000) : '',
      needsChunks ? rawAtt.slice(44000, 88000) : '',
      needsChunks ? rawAtt.slice(88000, 132000) : '',
      needsChunks ? rawAtt.slice(132000, 176000) : '',
      needsChunks ? rawAtt.slice(176000, 220000) : '',
    ];
  }

  private formatWarningLetterSheetRow(wl: WarningLetter, includePhoto = true): any[] {
    const rawAtt =
      typeof wl.acknowledgementSlip === 'string' && wl.acknowledgementSlip.startsWith('data:')
        ? wl.acknowledgementSlip
        : '';
    const isPlaceholderAtt = wl.acknowledgementSlip === '[ATTACHMENT_STORED]';
    const needsChunks = rawAtt.length > 20000 && rawAtt.length <= 220000;
    const stripAtt =
      needsChunks || (!includePhoto && (isPlaceholderAtt || rawAtt.length > 20000));
    const baseRow: any[] = [
      wl.id,
      wl.letterNo,
      wl.issueDate || wl.date,
      wl.admissionNo,
      wl.studentName,
      wl.parentName || wl.fatherName || '',
      wl.overdueAmount,
      wl.deadlineDate,
      wl.warningLevel,
      wl.issuedBy,
      stripLargeBase64ForSheetCell(wl, stripAtt ? ['acknowledgementSlip'] : []),
    ];
    if (!includePhoto) return baseRow;
    return [
      ...baseRow,
      needsChunks ? rawAtt.slice(0, 44000) : '',
      needsChunks ? rawAtt.slice(44000, 88000) : '',
      needsChunks ? rawAtt.slice(88000, 132000) : '',
      needsChunks ? rawAtt.slice(132000, 176000) : '',
      needsChunks ? rawAtt.slice(176000, 220000) : '',
    ];
  }

  private formatTripSheetRow(t: DailyTrip): any[] {
    return [
      t.id,
      t.date,
      t.campus,
      t.routeName,
      t.vehicleNumber,
      t.driverName,
      t.helperName || '',
      t.tripNumber,
      t.status,
      t.rosterCount || 0,
      t.presentCount || 0,
      t.absentCount || 0,
      t.inTime || '',
      t.inStrength ?? '',
      t.outTime || '',
      t.outStrength ?? '',
      t.verifiedBy || '',
      t.notes || '',
      stripLargeBase64ForSheetCell(t),
    ];
  }

  private formatAttendanceSheetRow(a: TripAttendanceRecord): any[] {
    return [
      a.id,
      a.date,
      a.tripId,
      a.admissionNo,
      a.studentName,
      a.classSection,
      a.stopName,
      a.driverStatus,
      a.assistantStatus,
      a.reconciliationStatus,
      stripLargeBase64ForSheetCell(a),
    ];
  }

  private markFastWriteLocalState() {
    this.rebuildScheduledServices();
    this.saveLocalSnapshot();
    const now = Date.now();
    this.lastLocalWriteAt = now;
    this.lastHydratedAt = now;
    this.lastFinanceHydratedAt = now;
  }

  private markFastWriteRemoteSuccess() {
    const now = Date.now();
    this.lastSyncAt = new Date(now).toISOString();
    this.lastConnectedState = true;
    this.lastError = null;
    this.lastLocalWriteAt = now;
    this.lastHydratedAt = now;
    this.lastFinanceHydratedAt = now;
  }

  private sanitizeSheetRowCells(rowValues: any[]): any[] {
    const MAX_CELL_CHARS = 49000;
    return rowValues.map((val) => {
      if (typeof val === 'string' && val.length > MAX_CELL_CHARS) {
        return val.slice(0, MAX_CELL_CHARS);
      }
      return val;
    });
  }

  private async findNextEmptyColARow(tabName: string): Promise<number> {
    const resp = await this.sheetsClient.spreadsheets.values.get({
      spreadsheetId: this.sheetId,
      range: `${tabName}!A:A`,
    });
    const colARows: any[][] = resp.data.values || [];
    let lastNonEmpty = 1; // Row 1 is always headers
    for (let i = 1; i < colARows.length; i++) {
      if (String(colARows[i]?.[0] || '').trim() !== '') {
        lastNonEmpty = i + 1;
      }
    }
    return lastNonEmpty + 1;
  }

  private async verifyWrittenRowId(
    tabName: string,
    rowNum: number,
    expectedId: string
  ): Promise<boolean> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId || rowNum < 2) {
      return false;
    }
    try {
      const resp = await this.sheetsClient.spreadsheets.values.get({
        spreadsheetId: this.sheetId,
        range: `${tabName}!A${rowNum}:B${rowNum}`,
      });
      const row = resp.data.values?.[0] || [];
      return String(row[0] || '').trim() === String(expectedId || '').trim();
    } catch {
      return false;
    }
  }

  private async appendRowToSheet(
    tabName: string,
    endCol: string,
    rowValues: any[]
  ): Promise<number> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return 0;
    const safeRow = this.sanitizeSheetRowCells(rowValues);
    let lastErr: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) await new Promise(r => setTimeout(r, attempt * 450));
        // Anchor append to Column A (A1:A1) so Google Sheets never shifts the row to columns N:R/S:Z
        const resp = await this.sheetsClient.spreadsheets.values.append({
          spreadsheetId: this.sheetId,
          range: `${tabName}!A1:A1`,
          valueInputOption: 'RAW',
          insertDataOption: 'INSERT_ROWS',
          requestBody: {
            values: [safeRow],
          },
        });
        const updatedRange = String(resp.data?.updates?.updatedRange || '');
        const colAMatch = updatedRange.match(/!A(\d+)(?::[A-Z]+(\d+))?$/i);
        if (colAMatch) {
          return Number(colAMatch[1]);
        }
        // Defensive recovery: if Google Sheets table-detection shifted the row away from Column A,
        // clear the misplaced range and write explicitly at A{nextRow}:{endCol}{nextRow}.
        if (updatedRange) {
          try {
            await this.sheetsClient.spreadsheets.values.clear({
              spreadsheetId: this.sheetId,
              range: updatedRange,
            });
          } catch {
            // Best-effort cleanup of misplaced range
          }
        }
        const nextRow = await this.findNextEmptyColARow(tabName);
        await this.sheetsClient.spreadsheets.values.update({
          spreadsheetId: this.sheetId,
          range: `${tabName}!A${nextRow}:${endCol}${nextRow}`,
          valueInputOption: 'RAW',
          requestBody: {
            values: [safeRow],
          },
        });
        return nextRow;
      } catch (err: any) {
        lastErr = err;
      }
    }
    throw lastErr;
  }

  private async findRowNumbersInSheet(
    tabName: string,
    matchColAIds: string[],
    matchColBRefs?: string[]
  ): Promise<number[]> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return [];
    const idSet = new Set(matchColAIds.map(s => String(s || '').trim()).filter(Boolean));
    const refSet = new Set((matchColBRefs || []).map(s => String(s || '').trim()).filter(Boolean));
    if (idSet.size === 0 && refSet.size === 0) return [];
    const resp = await this.sheetsClient.spreadsheets.values.get({
      spreadsheetId: this.sheetId,
      range: `${tabName}!A:B`,
    });
    const rows: any[][] = resp.data.values || [];
    const matched: number[] = [];
    for (let i = 1; i < rows.length; i++) {
      const colA = String(rows[i]?.[0] || '').trim();
      const colB = String(rows[i]?.[1] || '').trim();
      if ((colA && idSet.has(colA)) || (colB && refSet.has(colB))) {
        matched.push(i + 1); // 1-indexed sheet row
      }
    }
    return matched;
  }

  private async upsertRowInSheet(
    tabName: string,
    id: string,
    endCol: string,
    rowValues: any[],
    secondaryColB?: string
  ): Promise<number> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return 0;
    const safeRow = this.sanitizeSheetRowCells(rowValues);
    const rows = await this.findRowNumbersInSheet(
      tabName,
      [id],
      secondaryColB ? [secondaryColB] : undefined
    );
    if (rows.length === 0) {
      return this.appendRowToSheet(tabName, endCol, safeRow);
    }
    const targetRow = rows[0];
    let lastErr: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) await new Promise(r => setTimeout(r, attempt * 450));
        await this.sheetsClient.spreadsheets.values.update({
          spreadsheetId: this.sheetId,
          range: `${tabName}!A${targetRow}:${endCol}${targetRow}`,
          valueInputOption: 'RAW',
          requestBody: {
            values: [safeRow],
          },
        });
        return targetRow;
      } catch (err: any) {
        lastErr = err;
      }
    }
    throw lastErr;
  }

  private async clearRowsInSheetByIds(
    tabName: string,
    endCol: string,
    ids: string[],
    secondaryColBRefs?: string[]
  ): Promise<void> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return;
    const rows = await this.findRowNumbersInSheet(tabName, ids, secondaryColBRefs);
    if (rows.length === 0) return;
    const ranges = rows.map(r => `${tabName}!A${r}:${endCol}${r}`);
    await this.sheetsClient.spreadsheets.values.batchClear({
      spreadsheetId: this.sheetId,
      requestBody: { ranges },
    });
  }

  private async appendMultipleRowsToSheet(
    tabName: string,
    endCol: string,
    rowValuesList: any[][]
  ): Promise<void> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId || rowValuesList.length === 0) return;
    const safeRows = rowValuesList.map(r => this.sanitizeSheetRowCells(r));
    let lastErr: any = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (attempt > 0) await new Promise(r => setTimeout(r, attempt * 450));
        const resp = await this.sheetsClient.spreadsheets.values.append({
          spreadsheetId: this.sheetId,
          range: `${tabName}!A1:A1`,
          valueInputOption: 'RAW',
          insertDataOption: 'INSERT_ROWS',
          requestBody: {
            values: safeRows,
          },
        });
        const updatedRange = String(resp.data?.updates?.updatedRange || '');
        if (/!A(\d+)/i.test(updatedRange)) {
          return;
        }
        if (updatedRange) {
          try {
            await this.sheetsClient.spreadsheets.values.clear({
              spreadsheetId: this.sheetId,
              range: updatedRange,
            });
          } catch {
            // Best-effort cleanup
          }
        }
        const nextRow = await this.findNextEmptyColARow(tabName);
        await this.sheetsClient.spreadsheets.values.update({
          spreadsheetId: this.sheetId,
          range: `${tabName}!A${nextRow}:${endCol}${nextRow + safeRows.length - 1}`,
          valueInputOption: 'RAW',
          requestBody: {
            values: safeRows,
          },
        });
        return;
      } catch (err: any) {
        lastErr = err;
      }
    }
    throw lastErr;
  }

  private async upsertMultipleRowsInSheet(
    tabName: string,
    endCol: string,
    items: Array<{ id: string; values: any[] }>
  ): Promise<void> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId || items.length === 0) return;
    const resp = await this.sheetsClient.spreadsheets.values.get({
      spreadsheetId: this.sheetId,
      range: `${tabName}!A:A`,
    });
    const colARows: any[][] = resp.data.values || [];
    const idToRow = new Map<string, number>();
    for (let i = 1; i < colARows.length; i++) {
      const id = String(colARows[i]?.[0] || '').trim();
      if (id && !idToRow.has(id)) {
        idToRow.set(id, i + 1);
      }
    }

    const updateRanges: { range: string; values: any[][] }[] = [];
    const appendRows: any[][] = [];
    for (const item of items) {
      const cleanId = String(item.id || '').trim();
      const rowNum = idToRow.get(cleanId);
      if (rowNum) {
        updateRanges.push({
          range: `${tabName}!A${rowNum}:${endCol}${rowNum}`,
          values: [item.values],
        });
      } else {
        appendRows.push(item.values);
      }
    }

    const ops: Promise<any>[] = [];
    if (updateRanges.length > 0) {
      ops.push(
        (async () => {
          let lastErr: any = null;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              if (attempt > 0) await new Promise(r => setTimeout(r, attempt * 450));
              await this.sheetsClient.spreadsheets.values.batchUpdate({
                spreadsheetId: this.sheetId,
                requestBody: {
                  valueInputOption: 'RAW',
                  data: updateRanges,
                },
              });
              return;
            } catch (err: any) {
              lastErr = err;
            }
          }
          throw lastErr;
        })()
      );
    }
    if (appendRows.length > 0) {
      ops.push(this.appendMultipleRowsToSheet(tabName, endCol, appendRows));
    }
    await Promise.all(ops);
  }

  private async updateSchoolMastersAuditRows(): Promise<void> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return;
    const deletedJson = JSON.stringify(Array.from(this.explicitlyDeletedIds).slice(-600));
    const auditJson = serializeBoundedJsonArray(this.deletionAuditLog);
    await Promise.all([
      this.upsertRowInSheet('School_Masters', 'DeletedIds_JSON', 'B', ['DeletedIds_JSON', deletedJson]),
      this.upsertRowInSheet('School_Masters', 'DeletionAudit_JSON', 'B', ['DeletionAudit_JSON', auditJson]),
    ]);
  }

  private async syncTabsWithBoundedTimeout(onlyTabs: string[]): Promise<void> {
    await this.internalSyncToGoogleSheets(true, onlyTabs);
  }

  private scheduleBackgroundGoogleSheetsFlush(onlyTabs?: string[]) {
    if (!this.pendingRemoteSync) {
      this.pendingRemoteOnlyTabs = onlyTabs && onlyTabs.length > 0 ? new Set(onlyTabs) : null;
    } else if (!onlyTabs || onlyTabs.length === 0) {
      this.pendingRemoteOnlyTabs = null;
    } else if (this.pendingRemoteOnlyTabs !== null) {
      onlyTabs.forEach(t => this.pendingRemoteOnlyTabs!.add(t));
    }
    this.pendingRemoteSync = true;
    if (this.remoteSyncTimer) {
      clearTimeout(this.remoteSyncTimer);
    }
    this.remoteSyncTimer = setTimeout(() => {
      this.remoteSyncTimer = null;
      this.runBackgroundGoogleSheetsFlush().catch((err) => {
        console.error('Background Google Sheets Sync Error:', err?.message || err);
      });
    }, 350);
  }

  private async runBackgroundGoogleSheetsFlush() {
    if (this.isFlushingRemoteSync) return;
    this.isFlushingRemoteSync = true;
    try {
      while (this.pendingRemoteSync) {
        this.pendingRemoteSync = false;
        const tabsToFlush =
          this.pendingRemoteOnlyTabs && this.pendingRemoteOnlyTabs.size > 0
            ? Array.from(this.pendingRemoteOnlyTabs)
            : undefined;
        this.pendingRemoteOnlyTabs = new Set<string>();
        await this.flushToGoogleSheetsRemote(tabsToFlush);
      }
    } finally {
      this.isFlushingRemoteSync = false;
    }
  }

  private static readonly HEAVY_ARCHIVAL_TABS = new Set([
    'Daily_Log_Book_24H',
    'Trip_Attendance',
    'Expenses_Fuel_Ledger',
    'Fee_Receipts',
    'Warning_Letters',
  ]);

  private async mergeRemotePermanentTabsBeforeFlush(
    onlyTabs?: string[],
    includeHeavyArchivalTabs = false
  ): Promise<void> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) return;
    const permanentTabs = [
      'Fee_Receipts',
      'Fee_Invoices',
      'Trip_Attendance',
      'Daily_Trips',
      'Daily_Log_Book_24H',
      'Expenses_Fuel_Ledger',
      'Income_Heads',
      'Other_Incomes',
      'Journal_Vouchers',
      'Staff_Attendance',
      'Fee_FollowUps',
      'Warning_Letters',
    ];
    const tabsToCheck =
      onlyTabs && onlyTabs.length > 0
        ? permanentTabs.filter(t => onlyTabs.includes(t))
        : includeHeavyArchivalTabs
        ? permanentTabs
        : permanentTabs.filter(t => !SheetsDatabaseManager.HEAVY_ARCHIVAL_TABS.has(t));
    if (tabsToCheck.length === 0) return;

    try {
      const batchRes = await this.sheetsClient.spreadsheets.values.batchGet({
        spreadsheetId: this.sheetId,
        ranges: tabsToCheck.map(t => `${t}!A1:Z`),
      });
      const valueRanges: any[] = batchRes.data?.valueRanges || [];
      const remoteMap = new Map<string, any[][]>();
      tabsToCheck.forEach((t, i) => {
        remoteMap.set(t, valueRanges[i]?.values || []);
      });

      let feesMerged = false;

      if (remoteMap.has('Fee_Receipts')) {
        const prevAttachmentMap = new Map<string, string>();
        for (const r of this.receipts) {
          if (r.upiScreenshot && r.upiScreenshot.startsWith('data:')) {
            prevAttachmentMap.set(r.id, r.upiScreenshot);
            if (r.receiptNo) prevAttachmentMap.set(r.receiptNo, r.upiScreenshot);
          }
        }
        const remoteReceipts = this.parseReceiptsFromSheet(remoteMap.get('Fee_Receipts'), prevAttachmentMap);
        const beforeCount = this.receipts.length;
        const localById = new Map(this.receipts.map(r => [String(r.id || '').trim(), r]));
        const remoteWithLocalEdits = remoteReceipts.map(rr => {
          const localMatch = localById.get(String(rr.id || '').trim());
          return localMatch
            ? { ...rr, ...localMatch, receiptNo: rr.receiptNo || localMatch.receiptNo }
            : rr;
        });
        this.receipts = this.mergeReceiptsSafely(remoteWithLocalEdits, this.receipts, true);
        if (this.receipts.length !== beforeCount) {
          feesMerged = true;
        }
      }

      if (remoteMap.has('Fee_Invoices')) {
        const remoteInvoices = this.parseInvoicesFromSheet(remoteMap.get('Fee_Invoices'));
        // Never downgrade an invoice that was already marked Paid remotely unless Admin just reverted that student
        for (const rInv of remoteInvoices) {
          if (this.explicitlyDeletedIds.has(rInv.id)) continue;
          const localInv = this.invoices.find(
            l =>
              l.id === rInv.id ||
              (Boolean(l.idempotencyKey) && l.idempotencyKey === rInv.idempotencyKey)
          );
          if (
            localInv &&
            !this.recentlyRevertedStudentIds.has(localInv.studentId) &&
            (Number(rInv.paidAmount) || 0) > (Number(localInv.paidAmount) || 0)
          ) {
            localInv.paidAmount = Number(rInv.paidAmount) || 0;
            localInv.balanceDue = Math.max(0, (Number(localInv.netAmount) || 0) - localInv.paidAmount);
            localInv.status =
              localInv.balanceDue <= 0
                ? 'Paid'
                : localInv.paidAmount > 0
                ? 'Partially Paid'
                : 'Unpaid';
            feesMerged = true;
          }
        }
        const beforeInvCount = this.invoices.length;
        this.invoices = this.unionPermanentRecords(this.invoices, remoteInvoices, i => i.idempotencyKey);
        if (this.invoices.length !== beforeInvCount) {
          feesMerged = true;
        }
      }

      if (remoteMap.has('Trip_Attendance')) {
        const remoteAtt = this.parseAttendanceFromSheet(remoteMap.get('Trip_Attendance'));
        this.attendance = this.unionPermanentRecords(this.attendance, remoteAtt);
      }
      if (remoteMap.has('Daily_Trips')) {
        const remoteTrips = this.parseRowsFromSheet<DailyTrip>(remoteMap.get('Daily_Trips'), true);
        this.trips = this.unionPermanentRecords(this.trips, remoteTrips);
      }
      if (remoteMap.has('Daily_Log_Book_24H')) {
        const prevPhotoMap = this.buildOdometerPhotoMap(this.odometerLogs);
        const remoteLogs = this.parseOdometerLogsFromSheet(
          remoteMap.get('Daily_Log_Book_24H'),
          prevPhotoMap
        );
        this.odometerLogs = this.mergeOdometerLogsSafely(this.odometerLogs, remoteLogs);
      }
      if (remoteMap.has('Expenses_Fuel_Ledger')) {
        const prevExpAttMap = new Map<string, string>();
        for (const e of this.expenses) {
          if (e.billPhoto && e.billPhoto.startsWith('data:')) {
            prevExpAttMap.set(e.id, e.billPhoto);
            if (e.expenseNo) prevExpAttMap.set(e.expenseNo, e.billPhoto);
          }
        }
        const remoteExp = this.parseExpensesFromSheet(remoteMap.get('Expenses_Fuel_Ledger'), prevExpAttMap);
        this.expenses = this.mergeExpensesSafely(this.expenses, remoteExp);
      }
      if (remoteMap.has('Income_Heads')) {
        const remoteHeads = this.parseRowsFromSheet<IncomeHead>(remoteMap.get('Income_Heads'), true);
        this.incomeHeads = this.mergeIncomeHeadsSafely(this.incomeHeads, remoteHeads);
      }
      if (remoteMap.has('Other_Incomes')) {
        const remoteInc = this.parseRowsFromSheet<IncomeRecord>(remoteMap.get('Other_Incomes'), true);
        this.incomes = this.mergeIncomesSafely(this.incomes, remoteInc);
      }
      if (remoteMap.has('Journal_Vouchers')) {
        const remoteVch = this.parseRowsFromSheet<JournalVoucher>(remoteMap.get('Journal_Vouchers'), true);
        this.vouchers = this.unionPermanentRecords(this.vouchers, remoteVch, v => v.voucherNo);
      }
      if (remoteMap.has('Staff_Attendance')) {
        const remoteSa = this.parseRowsFromSheet<StaffAttendanceRecord>(remoteMap.get('Staff_Attendance'), true);
        this.staffAttendance = this.unionPermanentRecords(this.staffAttendance, remoteSa);
      }
      if (remoteMap.has('Fee_FollowUps')) {
        const remoteFu = this.parseRowsFromSheet<FollowUpRecord>(remoteMap.get('Fee_FollowUps'), true);
        this.followUps = this.unionPermanentRecords(this.followUps, remoteFu);
      }
      if (remoteMap.has('Warning_Letters')) {
        const prevWlAttMap = new Map<string, string>();
        for (const w of this.warningLetters) {
          if (w.acknowledgementSlip && w.acknowledgementSlip.startsWith('data:')) {
            prevWlAttMap.set(w.id, w.acknowledgementSlip);
            if (w.letterNo) prevWlAttMap.set(w.letterNo, w.acknowledgementSlip);
          }
        }
        const remoteWl = this.parseWarningLettersFromSheet(remoteMap.get('Warning_Letters'), prevWlAttMap);
        this.warningLetters = this.unionPermanentRecords(this.warningLetters, remoteWl);
      }

      if (feesMerged) {
        this.purgeOctober2026AppliedFeesAndSyncBalances();
        this.saveLocalSnapshot();
      }
    } catch (preReadErr: any) {
      // Never blindly overwrite heavy archival tabs if pre-read failed — could erase concurrent rows from other devices
      if (tabsToCheck.some(t => SheetsDatabaseManager.HEAVY_ARCHIVAL_TABS.has(t))) {
        throw preReadErr;
      }
    }
  }

  private async flushToGoogleSheetsRemote(
    onlyTabs?: string[],
    includeHeavyArchivalTabs = false
  ): Promise<{ success: boolean; message: string }> {
    if (!this.isGoogleConfigured || !this.sheetsClient || !this.sheetId) {
      return { success: false, message: 'Google Sheets credentials are not configured.' };
    }

    this.directRemoteFlushCount++;
    try {
      const FINANCE_HYDRATED_TABS = new Set([
        'Vehicles_Master',
        'Daily_Log_Book_24H',
        'Expense_Heads',
        'Expenses_Fuel_Ledger',
        'Income_Heads',
        'Other_Incomes',
        'Fee_Receipts',
        'Chart_Of_Accounts',
        'Journal_Vouchers',
      ]);
      const RECEIPTS_HYDRATED_TABS = new Set([
        'Members_Transport',
        'Fee_Invoices',
        'Fee_Receipts',
        'Chart_Of_Accounts',
        'School_Masters',
      ]);
      const WARNING_LETTERS_HYDRATED_TABS = new Set([
        'Warning_Letters',
        'Members_Transport',
        'School_Masters',
      ]);
      const coveredByFinanceHydration =
        this.lastFinanceHydratedAt > 0 &&
        Array.isArray(onlyTabs) &&
        onlyTabs.length > 0 &&
        onlyTabs.every(t => FINANCE_HYDRATED_TABS.has(t));
      const coveredByReceiptsHydration =
        this.lastReceiptsHydratedAt > 0 &&
        Array.isArray(onlyTabs) &&
        onlyTabs.length > 0 &&
        onlyTabs.every(t => RECEIPTS_HYDRATED_TABS.has(t));
      const coveredByWarningLettersHydration =
        this.lastWarningLettersHydratedAt > 0 &&
        Array.isArray(onlyTabs) &&
        onlyTabs.length > 0 &&
        onlyTabs.every(t => WARNING_LETTERS_HYDRATED_TABS.has(t));

      // Never allow an unhydrated container to overwrite Google Sheets with local/seed data
      if (
        !this.hasHydratedFromSheets &&
        !coveredByFinanceHydration &&
        !coveredByReceiptsHydration &&
        !coveredByWarningLettersHydration
      ) {
        await this.hydrateFromGoogleSheets(true);
      }

      // Union any remote permanent ledger rows written by other devices/containers before overwriting tabs
      await this.mergeRemotePermanentTabsBeforeFlush(onlyTabs, includeHeavyArchivalTabs);
      const dataPayload = [
        {
          range: 'School_Masters!A1',
          values: [
            ['School Name', 'Tagline', 'Address', 'Phone', 'Email', 'Academic Session', 'Financial Year', 'Timezone', '_JSON'],
            [
              this.config.schoolName,
              this.config.tagline,
              this.config.address || '',
              this.config.phone,
              this.config.email,
              this.config.currentAcademicSession || '2026-2027',
              this.config.currentFinancialYear || '2026-2027',
              this.config.timezone || 'Asia/Kolkata',
              stripLargeBase64ForSheetCell({
                config: { ...this.config, schoolLogoUrl: undefined },
                campusesMaster: this.campusesMaster,
                memberTypesMaster: this.memberTypesMaster,
                classesMaster: this.classesMaster,
                sectionsMaster: this.sectionsMaster,
                tripsMaster: this.tripsMaster,
                designationsMaster: this.designationsMaster,
              }),
            ],
            [],
            ['Master Category', 'Configured Values'],
            ['Campuses', ...this.campusesMaster.map(c => `${c.name} (${c.code})`)],
            ['Member Types', ...this.memberTypesMaster.map(m => m.name)],
            ['Classes', ...this.classesMaster],
            ['Sections', ...this.sectionsMaster],
            ['Trips', ...this.tripsMaster.map(t => `Trip ${t.tripNumber}: ${t.description}`)],
            ['Designations', ...this.designationsMaster.map(d => d.name)],
            ['AbsenteeCalls_JSON', serializeBoundedJsonArray(this.absenteeCalls)],
            ['Complaints_JSON', serializeBoundedJsonArray(this.complaints)],
            [
              'MemberRequests_JSON',
              serializeBoundedJsonArray(
                this.memberRequests.map(r => ({
                  ...r,
                  memberPayload: r.memberPayload ? { ...r.memberPayload, profilePhoto: '' } : undefined,
                }))
              ),
            ],
            ['DeletedIds_JSON', JSON.stringify(Array.from(this.explicitlyDeletedIds).slice(-600))],
            ['DeletionAudit_JSON', serializeBoundedJsonArray(this.deletionAuditLog)],
          ],
        },
        {
          range: 'Villages_And_Stops!A1',
          values: [
            ['Village ID', 'Village Name', 'Distance (Km)', 'Stop ID', 'Stop Name', 'Monthly Fee (INR)', '_JSON'],
            ...this.villages.flatMap(v =>
              v.stops.length > 0
                ? v.stops.map(s => [v.id, v.name, v.distanceKm, s.id, s.name, s.fee, stripLargeBase64ForSheetCell(v)])
                : [[v.id, v.name, v.distanceKm, '', 'Main Stop', v.monthlyRate || 700, stripLargeBase64ForSheetCell(v)]]
            ),
          ],
        },
        {
          range: 'Vehicles_Master!A1',
          values: [
            [
              'Vehicle ID', 'Reg Number', 'Type', 'Capacity', 'Ownership', 'Owner Name', 'Owner Mobile',
              'Owner PAN', 'Owner Aadhaar', 'Monthly Rent (INR)', 'Condition', 'Fuel Type',
              'Reg Validity', 'Tax Upto', 'Fitness Upto', 'Insurance Upto', 'PUC Upto', 'Permit Upto',
              'Current Odometer (Km)', 'Target Mileage (Km/L)', 'Assigned Driver', 'Assigned Helper', 'KYC Uploaded', '_JSON'
            ],
            ...this.vehicles.map(v => [
              v.id,
              v.registrationNumber,
              v.type,
              v.capacity,
              v.ownership,
              v.ownerName || 'Institute Fleet',
              v.ownerMobile || '',
              v.ownerPanNo || '',
              v.ownerAadhaarNo || '',
              v.monthlyRentAmount || 0,
              v.condition,
              v.fuelType,
              v.registrationValidity,
              v.taxPaidUpto,
              v.fitnessUpto,
              v.insuranceUpto,
              v.pollutionUpto,
              v.permitUpto || '',
              v.currentOdometer,
              v.expectedMileageKmPerL || v.baselineMileageKmPerLitre || 7,
              v.assignedDriverName || '',
              v.assignedHelperName || '',
              v.ownership === 'Rented'
                ? `Agreement: ${v.rentAgreementDoc?.name || 'Yes'} | Aadhaar: ${v.ownerAadhaarDoc?.name || 'Yes'} | PAN: ${v.ownerPanDoc?.name || 'Yes'}`
                : 'School Owned',
              stripLargeBase64ForSheetCell(v),
            ]),
          ],
        },
        {
          range: 'Vehicle_Assignments!A1',
          values: [
            ['Assignment ID', 'Vehicle Reg', 'Driver Name', 'Helper Name', 'From Date', 'To Date', 'Status', 'Assigned By', 'Remarks', '_JSON'],
            ...this.vehicleAssignments.map(va => [
              va.id,
              va.vehicleNumber,
              va.driverName,
              va.helperName || '',
              va.fromDate || va.startDate || '',
              va.toDate || va.endDate || 'Present',
              va.status,
              va.assignedBy || 'Admin',
              va.remarks || '',
              stripLargeBase64ForSheetCell(va),
            ]),
          ],
        },
        {
          range: 'Routes_Master!A1',
          values: [
            ['Route ID', 'Route Code (Nomenclature)', 'Campus', 'Vehicle Reg', 'Trip Number', 'Assigned Villages', 'Active', '_JSON'],
            ...this.routes.map(r => [
              r.id,
              r.code,
              r.campus,
              r.vehicleNumber,
              r.tripNumber,
              r.villageNames.join(', '),
              r.active ? 'Yes' : 'No',
              stripLargeBase64ForSheetCell(r),
            ]),
          ],
        },
        {
          range: 'Members_Transport!A1',
          values: [
            [
              'Member ID', 'Admission / Staff ID', 'Full Name', 'Member Type', 'Class', 'Section',
              'Gender', 'Campus', 'Guardian Name', 'Mobile', 'Village', 'Pickup & Drop Stop',
              'Route Code', 'Monthly Fee (INR)', 'Concession (INR)', 'Balance Due (INR)', 'Status', 'Joining Date', '_JSON'
            ],
            ...this.students.map(s => [
              s.id,
              s.admissionNo,
              s.name,
              s.memberType || 'Student',
              s.class,
              s.section,
              s.gender,
              s.campus,
              s.fatherName,
              s.mobile,
              s.villageName,
              s.pickupDropStopName,
              s.routeCode,
              s.monthlyFee,
              s.concessionAmount || 0,
              s.balanceDue,
              s.transportStatus,
              s.joiningDate || '',
              stripLargeBase64ForSheetCell(s),
            ]),
          ],
        },
        {
          range: 'Candidate_Resumes!A1',
          values: [
            [
              'Resume ID', 'Candidate Code', 'Name', 'Age', 'Gender', 'Mobile', 'Address',
              'Role Applied', 'Is Driver', 'DL Number', 'DL Validity', 'Min Expected Salary (INR)',
              'Experience', 'Police Record', 'Status', 'Applied Date', '_JSON'
            ],
            ...this.resumes.map(r => [
              r.id,
              r.candidateCode,
              r.name,
              r.age,
              r.gender,
              r.mobile,
              r.address,
              r.appliedDesignation,
              r.isDriver ? 'Yes' : 'No',
              r.drivingLicenseNo || 'N/A',
              r.drivingLicenseValidity || 'N/A',
              r.minExpectedSalary,
              r.experience,
              r.policeRecord,
              r.status,
              r.appliedDate,
              stripLargeBase64ForSheetCell(r),
            ]),
          ],
        },
        {
          range: 'Employees_Staff!A1',
          values: [
            [
              'Employee ID', 'Employee Code', 'Name', 'Designation', 'Campus', 'Is Driver',
              'DL Number', 'DL Validity', 'Age', 'Gender', 'Mobile', 'Address',
              'Monthly Base Salary (INR)', 'Status', 'Joining Date', '_JSON'
            ],
            ...this.employees.map(e => [
              e.id,
              e.employeeCode,
              e.name,
              e.designation,
              e.campus || 'Sr',
              e.isDriver ? 'Yes' : 'No',
              e.drivingLicenseNo || 'N/A',
              e.drivingLicenseValidity || 'N/A',
              e.age,
              e.gender,
              e.mobile,
              e.address,
              e.monthlyBaseSalary || 0,
              e.status,
              e.joiningDate,
              stripLargeBase64ForSheetCell(e),
            ]),
          ],
        },
        {
          range: 'Staff_Attendance!A1',
          values: [
            ['Record ID', 'Date', 'Employee ID', 'Employee Code', 'Employee Name', 'Campus', 'Status (P/A/L/H)', 'Marked By', 'Remarks', '_JSON'],
            ...this.staffAttendance.map(sa => [
              sa.id,
              sa.date,
              sa.employeeId,
              sa.employeeCode,
              sa.employeeName,
              sa.campus,
              sa.status,
              sa.markedBy,
              sa.remarks || '',
              stripLargeBase64ForSheetCell(sa),
            ]),
          ],
        },
        {
          range: 'Staff_Advances!A1',
          values: [
            ['Advance ID', 'Date', 'Employee Code', 'Employee Name', 'Amount Given (INR)', 'Adjusted Amount (INR)', 'Balance Pending (INR)', 'Payment Mode', 'Reason', 'Status', 'Recorded By', '_JSON'],
            ...this.staffAdvances.map(adv => [
              adv.id,
              adv.date,
              adv.employeeCode,
              adv.employeeName,
              adv.amount,
              adv.adjustedAmount,
              adv.balanceAmount,
              adv.paymentMode,
              adv.reason,
              adv.status,
              adv.recordedBy,
              stripLargeBase64ForSheetCell(adv),
            ]),
          ],
        },
        {
          range: 'Staff_Payroll!A1',
          values: [
            [
              'Payroll ID', 'Month', 'Employee Code', 'Employee Name', 'Designation', 'Base Salary (INR)',
              'Present (P)', 'Holidays (H)', 'Leaves (L)', 'Absent (A)', 'Gross Earned (INR)',
              'Advance Deducted (INR)', 'Net Payable (INR)', 'Payment Mode', 'Payment Date', 'Status', '_JSON'
            ],
            ...this.staffPayrolls.map(pr => [
              pr.id,
              pr.month,
              pr.employeeCode,
              pr.employeeName,
              pr.designation,
              pr.monthlyBaseSalary,
              pr.presentDays,
              pr.holidayDays,
              pr.leaveDays,
              pr.absentDays,
              pr.grossEarnedSalary,
              pr.advanceDeducted,
              pr.netPayableSalary,
              pr.paymentMode || '',
              pr.paymentDate || '',
              pr.status,
              stripLargeBase64ForSheetCell(pr),
            ]),
          ],
        },
        {
          range: 'Holidays_Calendar!A1',
          values: [
            ['Holiday ID', 'Date', 'Occasion', 'Campus', 'Declared By', '_JSON'],
            ...this.holidays.map(h => [
              h.id,
              h.date,
              h.occasion,
              h.campus || 'all',
              h.declaredBy,
              stripLargeBase64ForSheetCell(h),
            ]),
          ],
        },
        {
          range: 'Daily_Trips!A1',
          values: [
            [
              'Trip ID', 'Date', 'Campus', 'Route Code', 'Vehicle Reg', 'Driver Name', 'Helper Name',
              'Trip Number', 'Status', 'Roster Count', 'Present Count', 'Absent Count',
              'In Time', 'In Strength', 'Out Time', 'Out Strength', 'Verified By', 'Notes', '_JSON'
            ],
            ...this.trips.map(t => this.formatTripSheetRow(t)),
          ],
        },
        {
          range: 'Trip_Attendance!A1',
          values: [
            ['Attendance ID', 'Date', 'Trip ID', 'Admission No', 'Member Name', 'Class & Sec', 'Stop Name', 'Driver Status', 'Assistant Status', 'Reconciliation Status', '_JSON'],
            ...this.attendance.map(a => this.formatAttendanceSheetRow(a)),
          ],
        },
        {
          range: 'Daily_Log_Book_24H!A1',
          values: [
            [
              'Log ID', 'Date (24H)', 'Vehicle Reg', 'Driver Name', 'Start Odometer (Km)',
              'End Odometer (Km)', 'Daily Run (Km)', 'Fuel Added (L)', 'Fuel Cost (INR)',
              'Neatness Checked', 'Remarks / Linked Expense', 'Recorded By', '_JSON',
              ...LOG_BOOK_PHOTO_SHEET_COLS.flatMap(c => [c.col1, c.col2]),
            ],
            ...this.odometerLogs.map(o => this.formatOdometerSheetRow(o, true)),
          ],
        },
        {
          range: 'Driver_Fuel_Advances!A1',
          values: [
            ['Advance ID', 'Date', 'Vehicle Reg', 'Driver Name', 'Advance Given (INR)', 'Litres Purchased', 'Rate/L', 'Actual Bill (INR)', 'Cash Returned (INR)', 'Unsettled Balance (INR)', 'Station / Vendor', 'Status', '_JSON'],
            ...this.fuelAdvances.map(fa => [
              fa.id,
              fa.date,
              fa.vehicleNumber,
              fa.driverName,
              fa.advanceAmount,
              fa.litresPurchased || 0,
              fa.ratePerLitre || 0,
              fa.actualBillAmount || 0,
              fa.cashReturned || 0,
              fa.unsettledAdvance || 0,
              fa.vendorName || '',
              fa.status,
              stripLargeBase64ForSheetCell(fa),
            ]),
          ],
        },
        {
          range: 'Vehicle_Maintenance!A1',
          values: [
            ['Work Order ID', 'Work Order No', 'Date', 'Vehicle Reg', 'Issue Description', 'Severity', 'Workshop / Vendor', 'Estimated Cost (INR)', 'Actual Cost (INR)', 'Status', 'Requested By', 'Approved By', '_JSON'],
            ...this.maintenance.map(m => [
              m.id,
              m.workOrderNo || m.id,
              m.date,
              m.vehicleNumber,
              m.issueDescription,
              m.severity,
              m.vendorName,
              m.estimatedCost,
              m.actualCost || 0,
              m.status,
              m.requestedBy,
              m.approvedBy || '',
              stripLargeBase64ForSheetCell(m),
            ]),
          ],
        },
        {
          range: 'Expense_Heads!A1',
          values: [
            ['Head ID', 'Expense Head Name', 'Category', 'Requires Admin Approval', 'Created At', '_JSON'],
            ...this.expenseHeads.map(eh => [
              eh.id,
              eh.name,
              eh.category || 'Direct Expense',
              eh.requiresApproval ? 'Yes' : 'No',
              eh.createdAt || '',
              stripLargeBase64ForSheetCell(eh),
            ]),
          ],
        },
        {
          range: 'Expenses_Fuel_Ledger!A1',
          values: [
            [
              'Expense ID', 'Expense No', 'Date', 'Expense Head / Category', 'Vehicle Reg',
              'Vendor / Party', 'Bill / Invoice No', 'Payment Mode', 'Amount (INR)',
              'Approval Status', 'Approved By', 'Narration', '_JSON',
              '_ATT_1', '_ATT_2', '_ATT_3', '_ATT_4', '_ATT_5'
            ],
            ...this.expenses.map(e => this.formatExpenseSheetRow(e, true)),
          ],
        },
        {
          range: 'Income_Heads!A1',
          values: [
            ['Head ID', 'Income Head Name', 'Category', 'Created At', '_JSON'],
            ...this.incomeHeads.map(ih => [
              ih.id,
              ih.name,
              ih.category || 'Indirect Income',
              ih.createdAt || '',
              stripLargeBase64ForSheetCell(ih),
            ]),
          ],
        },
        {
          range: 'Other_Incomes!A1',
          values: [
            ['Income ID', 'Income No', 'Date', 'Income Head', 'Received From / Party', 'Payment Mode', 'Ref / Invoice No', 'Amount (INR)', 'Narration', 'Recorded By', '_JSON'],
            ...this.incomes.map(inc => [
              inc.id,
              inc.incomeNo,
              inc.date,
              inc.incomeHeadName,
              inc.receivedFrom || inc.name || '',
              inc.paymentMode,
              inc.invoiceNumber || inc.referenceNo || '',
              inc.amount,
              inc.narration || inc.description || '',
              inc.recordedBy,
              stripLargeBase64ForSheetCell(inc),
            ]),
          ],
        },
        {
          range: 'Fee_Invoices!A1',
          values: [
            ['Invoice ID', 'Invoice No', 'Billing Month', 'Admission No', 'Member Name', 'Base Fee (INR)', 'Concession (INR)', 'Net Billed (INR)', 'Paid Amount (INR)', 'Balance Due (INR)', 'Status', 'Due Date', '_JSON'],
            ...this.invoices.map(inv => [
              inv.id,
              inv.invoiceNo,
              inv.month,
              inv.admissionNo,
              inv.studentName,
              inv.baseFee,
              inv.concession,
              inv.netAmount,
              inv.paidAmount,
              inv.balanceDue,
              inv.status,
              inv.dueDate,
              stripLargeBase64ForSheetCell(inv),
            ]),
          ],
        },
        {
          range: 'Fee_Receipts!A1',
          values: [
            [
              'Receipt ID', 'Receipt No', 'Date', 'Admission No', 'Member Name',
              'Amount Paid (INR)', 'Discount (INR)', 'Late Fine (INR)', 'Balance Before (INR)',
              'Balance After (INR)', 'Payment Mode', 'Reference / UTR', 'Received By',
              'Remarks', '_JSON', '_ATT_1', '_ATT_2', '_ATT_3', '_ATT_4', '_ATT_5'
            ],
            ...this.receipts.map(rec => this.formatReceiptSheetRow(rec, true)),
          ],
        },
        {
          range: 'Fee_FollowUps!A1',
          values: [
            ['FollowUp ID', 'Call Date', 'Admission No', 'Member Name', 'Contact Person', 'Phone', 'Overdue Amount (INR)', 'Promised Date', 'Outcome', 'Notes / Response', 'Recorded By', '_JSON'],
            ...this.followUps.map(f => this.formatFollowUpSheetRow(f)),
          ],
        },
        {
          range: 'Warning_Letters!A1',
          values: [
            [
              'Letter ID', 'Letter No', 'Issue Date', 'Admission No', 'Member Name',
              'Guardian Name', 'Overdue Amount (INR)', 'Deadline Date', 'Warning Level',
              'Issued By', '_JSON', '_ATT_1', '_ATT_2', '_ATT_3', '_ATT_4', '_ATT_5'
            ],
            ...this.warningLetters.map(wl => this.formatWarningLetterSheetRow(wl, true)),
          ],
        },
        {
          range: 'Discipline_Records!A1',
          values: [
            ['Record ID', 'Date', 'Admission No', 'Member Name', 'Class & Sec', 'Route Code', 'Vehicle Reg', 'Mischief / Concern', 'Action Taken', 'Reported By', '_JSON'],
            ...this.disciplineRecords.map(d => [
              d.id,
              d.date,
              d.admissionNo,
              d.studentName || d.memberName || '',
              d.classSection || `${d.className || ''}-${d.section || ''}`,
              d.routeCode || d.routeName || '',
              d.vehicleNumber || '',
              d.concern,
              d.actionTaken,
              d.reportedBy,
              stripLargeBase64ForSheetCell(d),
            ]),
          ],
        },
        {
          range: 'Chart_Of_Accounts!A1',
          values: [
            ['Account ID', 'Account Code', 'Account Head Name', 'Account Class', 'Current Balance (INR)', '_JSON'],
            ...this.accounts.map(a => [
              a.id,
              a.code,
              a.name,
              a.accountClass,
              a.balance,
              stripLargeBase64ForSheetCell(a),
            ]),
          ],
        },
        {
          range: 'Journal_Vouchers!A1',
          values: [
            ['Voucher ID', 'Voucher No', 'Date', 'Voucher Type', 'Total Debit (INR)', 'Total Credit (INR)', 'Status', 'Created By', 'Narration', '_JSON'],
            ...this.vouchers.map(v => this.formatVoucherSheetRow(v)),
          ],
        },
        {
          range: 'System_Users!A1',
          values: [
            ['User ID', 'Username', 'Password', 'Full Name', 'Role', 'Campus', 'Mobile', 'Status', 'Last Login', 'Created At', '_JSON'],
            ...this.systemUsers.map(u => [
              u.id,
              u.username,
              u.password,
              u.fullName,
              u.role,
              u.campus || 'All Campuses',
              u.mobile || '',
              u.status,
              u.lastLoginAt || 'Never',
              u.createdAt,
              stripLargeBase64ForSheetCell(u),
            ]),
          ],
        },
      ];

      const targetPayload =
        onlyTabs && onlyTabs.length > 0
          ? dataPayload.filter(entry => onlyTabs.includes(entry.range.split('!')[0]))
          : includeHeavyArchivalTabs
          ? dataPayload
          : dataPayload.filter(
              entry => !SheetsDatabaseManager.HEAVY_ARCHIVAL_TABS.has(entry.range.split('!')[0])
            );

      // 1. Append 3 blank buffer rows to each tab's values so:
      //    a) Single/multi-row deletions are immediately overwritten with empty cells in batchUpdate
      //    b) Every tab's grid maxRows is guaranteed to be >= writtenRows + 3, preventing
      //       "Range exceeds grid limits" when batchClear clears A{writtenRows + 1}:Z
      const paddedPayload = targetPayload.map(entry => {
        const rows = Array.isArray(entry.values) ? entry.values : [];
        const colCount = Array.isArray(rows[0]) ? Math.max(rows[0].length, 1) : 10;
        const blankRow = new Array(colCount).fill('');
        return {
          range: entry.range,
          values: [...rows, blankRow, blankRow, blankRow],
        };
      });

      const trailingClearRanges = targetPayload.map(entry => {
        const tabName = entry.range.split('!')[0];
        const writtenRows = Array.isArray(entry.values) ? entry.values.length : 1;
        return `${tabName}!A${writtenRows + 1}:Z`;
      });

      // Split large photo-heavy tabs (Expenses_Fuel_Ledger, Daily_Log_Book_24H, Fee_Receipts, Trip_Attendance)
      // into <= 2.2 MB row-range chunks so Google Sheets API never rejects a batchUpdate with 500 Internal Error.
      const MAX_BATCH_CHARS = 2_200_000;
      const chunkedRanges: { range: string; values: any[][]; approxChars: number }[] = [];
      for (const entry of paddedPayload) {
        const tabName = entry.range.split('!')[0];
        const rows = Array.isArray(entry.values) ? entry.values : [];
        let startRow = 1;
        let currentRows: any[][] = [];
        let currentChars = 0;

        for (let rIdx = 0; rIdx < rows.length; rIdx++) {
          const row = rows[rIdx];
          let rowChars = 64;
          if (Array.isArray(row)) {
            for (let c = 0; c < row.length; c++) {
              const cell = row[c];
              if (typeof cell === 'string') rowChars += cell.length + 4;
              else rowChars += 12;
            }
          }
          if (currentRows.length > 0 && currentChars + rowChars > MAX_BATCH_CHARS) {
            chunkedRanges.push({
              range: `${tabName}!A${startRow}`,
              values: currentRows,
              approxChars: currentChars,
            });
            startRow = rIdx + 1;
            currentRows = [row];
            currentChars = rowChars;
          } else {
            currentRows.push(row);
            currentChars += rowChars;
          }
        }
        if (currentRows.length > 0) {
          chunkedRanges.push({
            range: `${tabName}!A${startRow}`,
            values: currentRows,
            approxChars: currentChars,
          });
        }
      }

      const batches: { range: string; values: any[][] }[][] = [];
      let activeBatch: { range: string; values: any[][] }[] = [];
      let activeBatchChars = 0;
      for (const ch of chunkedRanges) {
        if (activeBatch.length > 0 && activeBatchChars + ch.approxChars > MAX_BATCH_CHARS) {
          batches.push(activeBatch);
          activeBatch = [{ range: ch.range, values: ch.values }];
          activeBatchChars = ch.approxChars;
        } else {
          activeBatch.push({ range: ch.range, values: ch.values });
          activeBatchChars += ch.approxChars;
        }
      }
      if (activeBatch.length > 0) {
        batches.push(activeBatch);
      }

      const flushSingleBatch = async (batchData: { range: string; values: any[][] }[]) => {
        let batchErr: any = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            if (attempt > 0) {
              await new Promise(r => setTimeout(r, attempt * 600));
            }
            await this.sheetsClient.spreadsheets.values.batchUpdate({
              spreadsheetId: this.sheetId,
              requestBody: {
                valueInputOption: 'RAW',
                data: batchData,
              },
            });
            batchErr = null;
            return;
          } catch (e: any) {
            batchErr = e;
          }
        }
        if (batchErr) throw batchErr;
      };

      // Run up to 2 small (<2.2 MB) batches concurrently for speed and 100% Google Sheets reliability
      const CONCURRENCY = 2;
      for (let i = 0; i < batches.length; i += CONCURRENCY) {
        await Promise.all(batches.slice(i, i + CONCURRENCY).map(b => flushSingleBatch(b)));
      }

      // 2. Best-effort clear of any further trailing rows below each tab's current row count
      try {
        await this.sheetsClient.spreadsheets.values.batchClear({
          spreadsheetId: this.sheetId,
          requestBody: {
            ranges: trailingClearRanges,
          },
        });
      } catch {
        // Ignore grid limit or range warnings on trailing clear since batchUpdate with blank buffer rows already succeeded
      }

      this.recentlyRevertedStudentIds.clear();
      this.lastSyncAt = new Date().toISOString();
      this.lastConnectedState = true;
      this.lastError = null;
      return {
        success: true,
        message: `Synchronized all ${ALL_ERP_SHEET_TABS.length} tabs to Google Spreadsheet "${this.spreadsheetTitle}".`,
      };
    } catch (err: any) {
      this.lastError = err.message;
      throw new Error(`Google Sheets Sync Error: ${err.message}`);
    } finally {
      this.directRemoteFlushCount = Math.max(0, this.directRemoteFlushCount - 1);
    }
  }

  public async syncToGoogleSheets(onlyTabs?: string[]): Promise<{ success: boolean; message: string }> {
    const cleanTabs = Array.isArray(onlyTabs) && onlyTabs.length > 0 ? onlyTabs : undefined;
    return this.enqueueWrite(() => this.internalSyncToGoogleSheets(true, cleanTabs, !cleanTabs));
  }

  // --- Masters: Config & Branding ---
  public getSchoolConfig() { return this.config; }
  public async updateSchoolConfig(newConfig: Partial<SchoolConfig>) {
    return this.enqueueWrite(async () => {
      const updatedSession =
        newConfig.currentAcademicSession ||
        newConfig.academicYear ||
        this.config.currentAcademicSession ||
        '2026-2027';
      this.config = {
        ...this.config,
        ...newConfig,
        currentAcademicSession: updatedSession,
        academicYear: updatedSession,
      };
      await this.internalSyncToGoogleSheets(true, ['School_Masters']);
      return this.config;
    });
  }

  // --- Masters: Campuses ---
  public getCampuses() { return this.campusesMaster; }
  public async addCampus(data: Partial<CampusMaster>) {
    return this.enqueueWrite(async () => {
      const name = data.name?.trim();
      const code = data.code?.trim();
      if (!name || !code) {
        throw new Error('Campus Name and Short Code (e.g. Sr or Jr) are required.');
      }
      if (this.campusesMaster.some(c => c.code.toLowerCase() === code.toLowerCase() || c.name.toLowerCase() === name.toLowerCase())) {
        throw new Error(`Campus with name "${name}" or code "${code}" already exists.`);
      }
      const newCampus: CampusMaster = {
        id: `cmp-${Date.now()}`,
        name,
        code,
        address: data.address?.trim() || '',
      };
      this.campusesMaster.push(newCampus);
      this.config.campuses = [...this.campusesMaster];
      await this.internalSyncToGoogleSheets();
      return this.campusesMaster;
    });
  }
  public async updateCampus(id: string, data: Partial<CampusMaster>) {
    return this.enqueueWrite(async () => {
      const idx = this.campusesMaster.findIndex(c => c.id === id || c.code === id);
      if (idx < 0) throw new Error('Campus not found.');
      const oldCampus = this.campusesMaster[idx];
      const name = (data.name ?? oldCampus.name).trim();
      const code = (data.code ?? oldCampus.code).trim();
      const address = (data.address ?? oldCampus.address ?? '').trim();
      if (!name || !code) {
        throw new Error('Campus Name and Short Code are required.');
      }
      const duplicate = this.campusesMaster.find(
        (c, i) => i !== idx && (c.code.toLowerCase() === code.toLowerCase() || c.name.toLowerCase() === name.toLowerCase())
      );
      if (duplicate) {
        throw new Error(`Another campus with name "${name}" or code "${code}" already exists.`);
      }

      // Cascade code updates to linked students, routes, employees, and trips
      if (oldCampus.code !== code) {
        this.students.forEach(s => {
          if (s.campus === oldCampus.code) s.campus = code;
        });
        this.routes.forEach(r => {
          if (r.campus === oldCampus.code) r.campus = code;
          if (r.campusCode === oldCampus.code) r.campusCode = code;
        });
        this.employees.forEach(e => {
          if (e.campus === oldCampus.code) e.campus = code;
        });
        this.trips.forEach(t => {
          if (t.campus === oldCampus.code) t.campus = code;
        });
      }

      this.campusesMaster[idx] = { ...oldCampus, name, code, address };
      this.config.campuses = [...this.campusesMaster];
      await this.internalSyncToGoogleSheets();
      return this.campusesMaster;
    });
  }
  public async removeCampus(id: string) {
    return this.enqueueWrite(async () => {
      const campus = this.campusesMaster.find(c => c.id === id || c.code === id);
      if (!campus) return this.campusesMaster;

      const linkedRoutes = this.routes.filter(
        r => r.campus === campus.id || r.campus === campus.code || r.campusCode === campus.code || r.campus === campus.name
      );
      const linkedMembers = this.students.filter(
        s => s.campus === campus.id || s.campus === campus.code || s.campus === campus.name
      );
      const linkedTrips = this.trips.filter(
        t => t.campus === campus.id || t.campus === campus.code || t.campus === campus.name
      );

      if (linkedRoutes.length > 0 || linkedMembers.length > 0 || linkedTrips.length > 0) {
        const deps: string[] = [];
        if (linkedRoutes.length > 0) deps.push(`${linkedRoutes.length} route(s)`);
        if (linkedMembers.length > 0) deps.push(`${linkedMembers.length} member(s)`);
        if (linkedTrips.length > 0) deps.push(`${linkedTrips.length} daily trip(s)`);
        throw new Error(
          `Cannot delete Campus "${campus.name} (${campus.code})" because it is linked to ${deps.join(' and ')}. Please clear all its dependencies first.`
        );
      }

      this.campusesMaster = this.campusesMaster.filter(c => c.id !== campus.id);
      this.config.campuses = [...this.campusesMaster];
      await this.internalSyncToGoogleSheets();
      return this.campusesMaster;
    });
  }

  // --- Masters: Member Types ---
  public getMemberTypes() { return this.memberTypesMaster; }
  public async addMemberType(name: string) {
    return this.enqueueWrite(async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('Member Type name is required.');
      if (this.memberTypesMaster.some(mt => mt.name.toLowerCase() === trimmed.toLowerCase())) {
        throw new Error(`Member Type "${trimmed}" already exists.`);
      }
      this.memberTypesMaster.push({
        id: `mt-${Date.now()}`,
        name: trimmed,
      });
      await this.internalSyncToGoogleSheets();
      return this.memberTypesMaster;
    });
  }
  public async updateMemberType(id: string, name: string) {
    return this.enqueueWrite(async () => {
      const trimmed = name.trim();
      if (!trimmed) throw new Error('Member Type name is required.');
      const idx = this.memberTypesMaster.findIndex(m => m.id === id || m.name === id);
      if (idx < 0) throw new Error('Member Type not found.');
      const oldName = this.memberTypesMaster[idx].name;
      if (this.memberTypesMaster.some((m, i) => i !== idx && m.name.toLowerCase() === trimmed.toLowerCase())) {
        throw new Error(`Member Type "${trimmed}" already exists.`);
      }
      this.memberTypesMaster[idx] = { ...this.memberTypesMaster[idx], name: trimmed };
      this.students.forEach(s => {
        if (s.memberType === oldName) s.memberType = trimmed as any;
      });
      await this.internalSyncToGoogleSheets();
      return this.memberTypesMaster;
    });
  }
  public async removeMemberType(id: string) {
    return this.enqueueWrite(async () => {
      const mt = this.memberTypesMaster.find(m => m.id === id || m.name === id);
      if (!mt) return this.memberTypesMaster;

      const linkedMembers = this.students.filter(s => s.memberType === mt.name);
      if (linkedMembers.length > 0) {
        throw new Error(
          `Cannot delete Member Type "${mt.name}" because ${linkedMembers.length} member(s) are assigned this type. Please clear all its dependencies first.`
        );
      }

      this.memberTypesMaster = this.memberTypesMaster.filter(m => m.id !== mt.id);
      await this.internalSyncToGoogleSheets();
      return this.memberTypesMaster;
    });
  }

  // --- Masters: Classes & Sections ---
  public getClasses() { return this.classesMaster; }
  public async addClass(className: string) {
    return this.enqueueWrite(async () => {
      const trimmed = (className || '').trim();
      if (!trimmed) throw new Error('Class name cannot be empty.');
      if (!this.classesMaster.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
        this.classesMaster.push(trimmed);
        await this.internalSyncToGoogleSheets();
      }
      return [...this.classesMaster];
    });
  }
  public async updateClass(oldName: string, newName: string) {
    return this.enqueueWrite(async () => {
      const trimmed = (newName || '').trim();
      if (!trimmed) throw new Error('Class name cannot be empty.');
      const idx = this.classesMaster.findIndex(c => c === oldName);
      if (idx < 0) throw new Error(`Class "${oldName}" not found.`);
      if (this.classesMaster.some((c, i) => i !== idx && c.toLowerCase() === trimmed.toLowerCase())) {
        throw new Error(`Class "${trimmed}" already exists.`);
      }
      this.classesMaster[idx] = trimmed;
      this.students.forEach(s => {
        if (s.class === oldName) s.class = trimmed;
      });
      await this.internalSyncToGoogleSheets();
      return [...this.classesMaster];
    });
  }
  public async removeClass(className: string) {
    return this.enqueueWrite(async () => {
      const linkedMembers = this.students.filter(s => s.class === className);
      if (linkedMembers.length > 0) {
        throw new Error(
          `Cannot delete Class "${className}" because ${linkedMembers.length} member(s) are enrolled in this class. Please clear all its dependencies first.`
        );
      }
      this.classesMaster = this.classesMaster.filter(c => c !== className);
      await this.internalSyncToGoogleSheets();
      return [...this.classesMaster];
    });
  }

  public getSections() { return this.sectionsMaster; }
  public async addSection(sectionName: string) {
    return this.enqueueWrite(async () => {
      const trimmed = (sectionName || '').trim();
      if (!trimmed) throw new Error('Section name cannot be empty.');
      if (!this.sectionsMaster.some(s => s.toLowerCase() === trimmed.toLowerCase())) {
        this.sectionsMaster.push(trimmed);
        await this.internalSyncToGoogleSheets();
      }
      return [...this.sectionsMaster];
    });
  }
  public async updateSection(oldName: string, newName: string) {
    return this.enqueueWrite(async () => {
      const trimmed = (newName || '').trim();
      if (!trimmed) throw new Error('Section name cannot be empty.');
      const idx = this.sectionsMaster.findIndex(s => s === oldName);
      if (idx < 0) throw new Error(`Section "${oldName}" not found.`);
      if (this.sectionsMaster.some((s, i) => i !== idx && s.toLowerCase() === trimmed.toLowerCase())) {
        throw new Error(`Section "${trimmed}" already exists.`);
      }
      this.sectionsMaster[idx] = trimmed;
      this.students.forEach(s => {
        if (s.section === oldName) s.section = trimmed;
      });
      await this.internalSyncToGoogleSheets();
      return [...this.sectionsMaster];
    });
  }
  public async removeSection(sectionName: string) {
    return this.enqueueWrite(async () => {
      const linkedMembers = this.students.filter(s => s.section === sectionName);
      if (linkedMembers.length > 0) {
        throw new Error(
          `Cannot delete Section "${sectionName}" because ${linkedMembers.length} member(s) are enrolled in this section. Please clear all its dependencies first.`
        );
      }
      this.sectionsMaster = this.sectionsMaster.filter(s => s !== sectionName);
      await this.internalSyncToGoogleSheets();
      return [...this.sectionsMaster];
    });
  }

  // --- Masters: Trips Master ---
  public getTripsMaster() { return this.tripsMaster; }
  public async addTripMaster(trip: Partial<TripMaster>) {
    return this.enqueueWrite(async () => {
      const num = Number(trip.tripNumber) || (this.tripsMaster.length + 1);
      const existing = this.tripsMaster.find(t => t.tripNumber === num);
      if (existing) {
        existing.description = trip.description || existing.description;
      } else {
        this.tripsMaster.push({
          id: `trp-${Date.now()}`,
          tripNumber: num,
          description: trip.description || `Trip ${num}`,
        });
      }
      this.tripsMaster.sort((a, b) => a.tripNumber - b.tripNumber);
      await this.internalSyncToGoogleSheets();
      return [...this.tripsMaster];
    });
  }
  public async updateTripMaster(id: string, data: Partial<TripMaster>) {
    return this.enqueueWrite(async () => {
      const idx = this.tripsMaster.findIndex(t => t.id === id);
      if (idx < 0) throw new Error('Trip not found.');
      const oldTrip = this.tripsMaster[idx];
      const newNum = data.tripNumber !== undefined ? Number(data.tripNumber) : oldTrip.tripNumber;
      const newDesc = (data.description ?? oldTrip.description).trim();
      if (!newNum || newNum < 1) throw new Error('Valid Trip Number is required.');
      const duplicate = this.tripsMaster.find((t, i) => i !== idx && t.tripNumber === newNum);
      if (duplicate) throw new Error(`Trip ${newNum} already exists.`);
      this.tripsMaster[idx] = { ...oldTrip, tripNumber: newNum, description: newDesc || `Trip ${newNum}` };
      this.tripsMaster.sort((a, b) => a.tripNumber - b.tripNumber);
      await this.internalSyncToGoogleSheets();
      return [...this.tripsMaster];
    });
  }
  public async removeTripMaster(id: string) {
    return this.enqueueWrite(async () => {
      const tripObj = this.tripsMaster.find(t => t.id === id);
      if (tripObj) {
        const linkedRoutes = this.routes.filter(r => r.tripNumber === tripObj.tripNumber);
        if (linkedRoutes.length > 0) {
          throw new Error(
            `Cannot delete Trip ${tripObj.tripNumber} because ${linkedRoutes.length} route(s) are linked to this trip number. Please clear all its dependencies first.`
          );
        }
      }
      this.tripsMaster = this.tripsMaster.filter(t => t.id !== id);
      await this.internalSyncToGoogleSheets();
      return [...this.tripsMaster];
    });
  }

  // --- Masters: Designations & Permissions ---
  public getDesignationsMaster() { return this.designationsMaster; }
  public async saveDesignation(des: Partial<DesignationMaster>) {
    return this.enqueueWrite(async () => {
      if (des.id) {
        const idx = this.designationsMaster.findIndex(d => d.id === des.id);
        if (idx >= 0) {
          this.designationsMaster[idx] = { ...this.designationsMaster[idx], ...des } as DesignationMaster;
          await this.internalSyncToGoogleSheets();
          return this.designationsMaster[idx];
        }
      }
      const newDes: DesignationMaster = {
        id: `des-${Date.now()}`,
        name: des.name || 'New Designation',
        isDriver: !!des.isDriver,
        description: des.description || '',
        permissions: des.permissions || {
          manageMasters: false,
          manageMembers: true,
          manageEmployees: false,
          manageLogBook: true,
          manageExpenses: false,
          manageFees: false,
          manageAttendance: true,
          viewAccounts: false,
          postVouchers: false,
          viewReports: false,
        },
      };
      this.designationsMaster.push(newDes);
      await this.internalSyncToGoogleSheets();
      return newDes;
    });
  }

  // --- System Users & Authentication ---
  public getUsers(): SystemUser[] {
    return this.systemUsers;
  }

  public async authenticateUser(username: string, password: string): Promise<SystemUser> {
    const cleanUser = (username || '').trim().toLowerCase();
    const cleanPass = (password || '').trim();
    if (!cleanUser || !cleanPass) {
      throw new Error('Please enter both username and password.');
    }
    let found = this.systemUsers.find(
      u => u.username.toLowerCase() === cleanUser && u.password === cleanPass
    );
    if (!found && !this.hasHydratedFromSheets) {
      await this.ensureInitialized(false);
      found = this.systemUsers.find(
        u => u.username.toLowerCase() === cleanUser && u.password === cleanPass
      );
    }
    if (!found) {
      throw new Error('Invalid username or password. Please check your credentials and try again.');
    }
    if (found.status !== 'Active') {
      throw new Error(`Account "${found.username}" is currently disabled. Please contact the Administrator.`);
    }
    if (found.id === 'usr-principal' || found.username.trim().toLowerCase() === 'principal') {
      found.role = 'Principal';
      found.campus = 'All Campuses';
    }
    found.lastLoginAt = new Date().toISOString().replace('T', ' ').slice(0, 19);
    this.saveLocalSnapshot();
    // Sync only System_Users in the background so login is instant and never blocked by sheet sync
    this.flushToGoogleSheetsRemote(['System_Users']).catch(() => {});
    return found;
  }

  public async saveUser(data: Partial<SystemUser>): Promise<SystemUser> {
    return this.enqueueWrite(async () => {
      const username = (data.username || '').trim();
      const fullName = (data.fullName || '').trim();
      const password = (data.password || '').trim();
      const role: UserRole =
        data.role === 'Admin' ||
        data.role === 'Principal' ||
        data.role === 'Transport Coordinator' ||
        data.role === 'Transport Assistant' ||
        data.role === 'Attendance Incharge'
          ? data.role
          : 'Transport Assistant';

      if (!username) throw new Error('Username is required.');
      if (!fullName) throw new Error('Full Name is required.');
      if (!password || password.length < 4) {
        throw new Error('Password must be at least 4 characters long.');
      }

      const duplicate = this.systemUsers.find(
        u => u.username.toLowerCase() === username.toLowerCase() && u.id !== data.id
      );
      if (duplicate) {
        throw new Error(`Username "${username}" is already taken by ${duplicate.fullName}.`);
      }

      if (data.id) {
        const idx = this.systemUsers.findIndex(u => u.id === data.id);
        if (idx >= 0) {
          this.systemUsers[idx] = {
            ...this.systemUsers[idx],
            username,
            fullName,
            password,
            role,
            campus: data.campus || this.systemUsers[idx].campus || 'All Campuses',
            mobile: data.mobile ?? this.systemUsers[idx].mobile ?? '',
            email: data.email ?? this.systemUsers[idx].email ?? '',
            status: data.status || this.systemUsers[idx].status || 'Active',
          };
          await this.internalSyncToGoogleSheets(true, ['System_Users']);
          return this.systemUsers[idx];
        }
      }

      const newUser: SystemUser = {
        id: `usr-${Date.now()}`,
        username,
        password,
        fullName,
        role,
        campus: data.campus || 'All Campuses',
        mobile: data.mobile || '',
        email: data.email || '',
        status: data.status || 'Active',
        createdAt: new Date().toISOString().split('T')[0],
      };
      this.systemUsers.push(newUser);
      await this.internalSyncToGoogleSheets(true, ['System_Users']);
      return newUser;
    });
  }

  public async deleteUser(id: string): Promise<{ success: boolean }> {
    return this.enqueueWrite(async () => {
      const target = this.systemUsers.find(u => u.id === id);
      if (!target) return { success: true };

      if (target.role === 'Admin') {
        const activeAdmins = this.systemUsers.filter(u => u.role === 'Admin' && u.status === 'Active');
        if (activeAdmins.length <= 1) {
          throw new Error('Cannot delete the last active Admin account.');
        }
      }

      this.explicitlyDeletedIds.add(id);
      this.systemUsers = this.systemUsers.filter(u => u.id !== id);
      await this.internalSyncToGoogleSheets(true, ['System_Users']);
      return { success: true };
    });
  }

  public async removeDesignation(id: string) {
    return this.enqueueWrite(async () => {
      const des = this.designationsMaster.find(d => d.id === id);
      if (des) {
        const linkedEmps = this.employees.filter(e => e.designationId === id || e.designation === des.name);
        if (linkedEmps.length > 0) {
          throw new Error(
            `Cannot delete Designation "${des.name}" because ${linkedEmps.length} employee(s) hold this designation. Please clear all its dependencies first.`
          );
        }
      }
      this.designationsMaster = this.designationsMaster.filter(d => d.id !== id);
      await this.internalSyncToGoogleSheets();
      return this.designationsMaster;
    });
  }

  // --- Masters: Villages & Transport Stops ---
  private sortVillagesAlphabetically() {
    for (const v of this.villages) {
      if (Array.isArray(v.stops)) {
        v.stops.sort((a, b) =>
          String(a.name || '').trim().localeCompare(String(b.name || '').trim(), undefined, {
            sensitivity: 'base',
            numeric: true,
          })
        );
      }
    }
    this.villages.sort((a, b) =>
      String(a.name || '').trim().localeCompare(String(b.name || '').trim(), undefined, {
        sensitivity: 'base',
        numeric: true,
      })
    );
  }

  public getVillages() {
    this.sortVillagesAlphabetically();
    return this.villages;
  }

  public async saveVillage(
    villageData: Partial<Village> & {
      stops?: Partial<TransportStop>[];
      effectiveFromDate?: string;
      acknowledged?: boolean;
    }
  ): Promise<Village> {
    return this.enqueueWrite(async () => {
      if (!villageData.name || !villageData.name.trim()) {
        throw new Error('Village Name is mandatory.');
      }
      if (!villageData.distanceKm || Number(villageData.distanceKm) <= 0) {
        throw new Error('Village Distance (km) is mandatory and must be greater than 0.');
      }
      const rawStops = (villageData.stops || []).filter(s => s && s.name && s.name.trim());
      if (rawStops.length === 0) {
        throw new Error('At least one Pickup/Drop Stop with a valid name and monthly fee is mandatory to save a Village.');
      }
      for (const s of rawStops) {
        if (s.fee === undefined || s.fee === null || isNaN(Number(s.fee)) || Number(s.fee) < 0) {
          throw new Error(`Monthly Transport Fee is mandatory and must be ₹0 or greater for stop "${s.name}".`);
        }
      }

      const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      const currentMonthIst = todayIst.slice(0, 7);

      const stops: TransportStop[] = rawStops
        .map((s, idx) => ({
          id: s.id || `stp-${Date.now()}-${idx}`,
          name: s.name!.trim(),
          fee: Math.max(0, Number(s.fee) || 0),
          distanceKm: Number(s.distanceKm) || Number(villageData.distanceKm) || 5,
          distanceRoute: s.distanceRoute || `School - ${s.name!.trim()}`,
          selectedMonths: s.selectedMonths,
          totalSessionFee: s.totalSessionFee,
          effectiveFromDate: s.effectiveFromDate,
          effectiveFromMonth: s.effectiveFromMonth,
          landmark: s.landmark || '',
        }))
        .sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
        );

      if (villageData.id) {
        const idx = this.villages.findIndex(v => v.id === villageData.id);
        if (idx >= 0) {
          const existingVillage = this.villages[idx];
          // Check if any stop was removed that has linked members
          const newStopIds = new Set(stops.map(s => s.id));
          const newStopNames = new Set(stops.map(s => s.name));
          for (const oldStop of existingVillage.stops) {
            if (!newStopIds.has(oldStop.id) && !newStopNames.has(oldStop.name)) {
              const linkedMembers = this.students.filter(
                m => m.pickupDropStopId === oldStop.id || (m.villageId === existingVillage.id && m.pickupDropStopName === oldStop.name)
              );
              if (linkedMembers.length > 0) {
                throw new Error(
                  `Cannot remove stop "${oldStop.name}" because ${linkedMembers.length} member(s) use it as their Pickup & Drop point. Please clear all its dependencies first.`
                );
              }
            }
          }

          // Detect if any existing stop's monthly fee was changed
          let feeChangedOnExistingStop = false;
          for (const st of stops) {
            const matchedOldStop = existingVillage.stops.find(
              os => os.id === st.id || os.name.trim().toLowerCase() === st.name.trim().toLowerCase()
            );
            if (matchedOldStop) {
              const oldFee = Number(matchedOldStop.fee ?? existingVillage.monthlyRate ?? 0);
              const newFee = Number(st.fee ?? 0);
              if (oldFee !== newFee) {
                feeChangedOnExistingStop = true;
              }
            }
          }

          let effectiveDateToApply = (villageData.effectiveFromDate || '').trim();
          let effectiveMonthToApply = effectiveDateToApply ? effectiveDateToApply.slice(0, 7) : currentMonthIst;

          if (feeChangedOnExistingStop) {
            if (!effectiveDateToApply || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDateToApply)) {
              throw new Error('Effective Date is required when changing a Village or Stop Monthly Fee.');
            }
            if (effectiveDateToApply < todayIst) {
              throw new Error(
                `Effective Date (${effectiveDateToApply}) is from the past, which will affect previous entries. Fee change from a past effective date is not permitted.`
              );
            }
            if (villageData.acknowledged === false) {
              throw new Error('Please acknowledge the new monthly fee and effective month before saving.');
            }
          }

          const vilMonths =
            existingVillage.selectedMonths && existingVillage.selectedMonths.length > 0
              ? existingVillage.selectedMonths
              : this.config.attachedSessionMonths || (['nov', 'dec', 'jan', 'feb', 'mar'] as SessionMonthCode[]);

          for (const st of stops) {
            const matchedOldStop = existingVillage.stops.find(
              os => os.id === st.id || os.name.trim().toLowerCase() === st.name.trim().toLowerCase()
            );
            st.selectedMonths =
              st.selectedMonths && st.selectedMonths.length > 0
                ? st.selectedMonths
                : matchedOldStop?.selectedMonths && matchedOldStop.selectedMonths.length > 0
                ? matchedOldStop.selectedMonths
                : [...vilMonths];
            st.distanceRoute = st.distanceRoute || matchedOldStop?.distanceRoute || `School - ${st.name}`;
            st.totalSessionFee = st.fee * st.selectedMonths.length;
            if (feeChangedOnExistingStop && effectiveDateToApply) {
              st.effectiveFromDate = effectiveDateToApply;
              st.effectiveFromMonth = effectiveMonthToApply;
            } else if (matchedOldStop) {
              st.effectiveFromDate = st.effectiveFromDate || matchedOldStop.effectiveFromDate;
              st.effectiveFromMonth = st.effectiveFromMonth || matchedOldStop.effectiveFromMonth;
            }
          }

          const primaryRate = stops[0]?.fee ?? existingVillage.monthlyRate ?? 0;

          const updatedVillage: Village = {
            ...existingVillage,
            name: villageData.name?.trim() || existingVillage.name,
            distanceKm: Number(villageData.distanceKm) || existingVillage.distanceKm,
            distanceRoute: existingVillage.distanceRoute || `School - ${villageData.name?.trim() || existingVillage.name}`,
            selectedMonths: [...vilMonths],
            monthlyRate: primaryRate,
            totalSessionFee: primaryRate * vilMonths.length,
            effectiveFromDate:
              feeChangedOnExistingStop && effectiveDateToApply
                ? effectiveDateToApply
                : existingVillage.effectiveFromDate,
            effectiveFromMonth:
              feeChangedOnExistingStop && effectiveDateToApply
                ? effectiveMonthToApply
                : existingVillage.effectiveFromMonth,
            stops,
          };
          this.villages[idx] = updatedVillage;

          // Cascade updated village name, stop fee, stop name, and route attachment to all members attached to this village/stops
          const newVillageName = updatedVillage.name;
          const matchingRouteForVillage = this.findBestRouteForVillageOrStop(
            updatedVillage.id,
            newVillageName
          );
          for (const member of this.students) {
            const isLinkedToVillage =
              member.villageId === existingVillage.id ||
              (!!member.villageName &&
                member.villageName.trim().toLowerCase() === existingVillage.name.trim().toLowerCase());
            if (isLinkedToVillage) {
              member.villageId = updatedVillage.id;
              member.villageName = newVillageName;
              const hasExistingValidRoute =
                Boolean(member.routeId && this.routes.some(r => r.id === member.routeId)) ||
                Boolean(
                  member.routeCode &&
                    member.routeCode !== 'Unassigned' &&
                    this.routes.some(
                      r => r.code.trim().toLowerCase() === member.routeCode.trim().toLowerCase()
                    )
                );
              if (!hasExistingValidRoute) {
                const bestRoute =
                  this.findBestRouteForVillageOrStop(
                    updatedVillage.id,
                    newVillageName,
                    member.pickupDropStopId,
                    member.pickupDropStopName,
                    member.campus
                  ) || matchingRouteForVillage;
                if (bestRoute) {
                  member.routeId = bestRoute.id;
                  member.routeCode = bestRoute.code;
                }
              }
            }
          }
          for (const st of stops) {
            for (const member of this.students) {
              const matchesStopOrSingleStopVillage =
                member.pickupDropStopId === st.id ||
                (member.villageId === updatedVillage.id &&
                  (member.pickupDropStopName?.trim().toLowerCase() === st.name.trim().toLowerCase() ||
                    stops.length === 1));
              if (matchesStopOrSingleStopVillage && member.transportStatus !== 'Left') {
                const nextFee = st.fee !== undefined && st.fee !== null ? Math.max(0, Number(st.fee) || 0) : member.monthlyFee;
                member.monthlyFee = nextFee;
                member.pickupDropStopId = st.id;
                member.pickupDropStopName = st.name;
                if (nextFee === 0) {
                  this.invoices = this.invoices.filter(
                    inv =>
                      !(
                        inv.studentId === member.id &&
                        !String(inv.idempotencyKey || '').startsWith('PREV-DUES-') &&
                        !String(inv.month || '').toLowerCase().includes('previous dues') &&
                        (Number(inv.paidAmount) || 0) === 0
                      )
                  );
                } else {
                  const targetEffMonth = st.effectiveFromMonth || updatedVillage.effectiveFromMonth || currentMonthIst;
                  for (const inv of this.invoices) {
                    if (inv.studentId !== member.id) continue;
                    const key = String(inv.idempotencyKey || '');
                    const mStr = String(inv.month || '').trim();
                    if (key.startsWith('PREV-DUES-') || mStr.toLowerCase().includes('previous dues')) continue;
                    if (/^\d{4}-\d{2}$/.test(mStr) && mStr < targetEffMonth) continue;
                    const conc = Math.min(nextFee, Math.max(0, Number(member.concessionAmount) || Number(inv.concession) || 0));
                    const net = Math.max(0, nextFee - conc);
                    const paid = Math.max(0, Number(inv.paidAmount) || 0);
                    inv.baseFee = nextFee;
                    inv.concession = conc;
                    inv.netAmount = net;
                    inv.balanceDue = Math.max(0, net - paid);
                    inv.status = inv.balanceDue <= 0 ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Unpaid';
                  }
                }
                member.balanceDue = this.invoices
                  .filter(inv => inv.studentId === member.id && inv.status !== 'Paid')
                  .reduce((sum, inv) => sum + (Number(inv.balanceDue) || 0), 0);
              }
            }
          }

          // Also update villageNames and stop fees on any route that references this village
          for (const rt of this.routes) {
            if (rt.villageIds.includes(updatedVillage.id)) {
              rt.villageNames = rt.villageIds
                .map(id => this.villages.find(v => v.id === id)?.name)
                .filter(Boolean) as string[];
            }
            for (const rStop of rt.stops || []) {
              const matchedStop = stops.find(
                s => s.id === rStop.id || s.id === rStop.stopId || s.name.trim().toLowerCase() === rStop.name.trim().toLowerCase()
              );
              if (matchedStop) {
                rStop.fee = matchedStop.fee;
                rStop.name = matchedStop.name;
              }
            }
          }

          this.purgeOctober2026AppliedFeesAndSyncBalances();
          this.sortVillagesAlphabetically();
          await this.internalSyncToGoogleSheets();
          return updatedVillage;
        }
      }

      const defaultMonths =
        this.config.attachedSessionMonths && this.config.attachedSessionMonths.length > 0
          ? [...this.config.attachedSessionMonths]
          : (['nov', 'dec', 'jan', 'feb', 'mar'] as SessionMonthCode[]);
      const newPrimaryRate = stops[0]?.fee ?? 0;

      const newVillage: Village = {
        id: `vil-${Date.now()}`,
        name: villageData.name?.trim() || 'New Village',
        distanceKm: Number(villageData.distanceKm) || 5,
        distanceRoute: `School - ${villageData.name?.trim() || 'New Village'}`,
        selectedMonths: defaultMonths,
        monthlyRate: newPrimaryRate,
        totalSessionFee: newPrimaryRate * defaultMonths.length,
        effectiveFromDate: villageData.effectiveFromDate || todayIst,
        effectiveFromMonth: (villageData.effectiveFromDate || todayIst).slice(0, 7),
        stops: stops.map(s => ({
          ...s,
          selectedMonths: defaultMonths,
          totalSessionFee: s.fee * defaultMonths.length,
          effectiveFromDate: s.effectiveFromDate || villageData.effectiveFromDate || todayIst,
          effectiveFromMonth: (s.effectiveFromDate || villageData.effectiveFromDate || todayIst).slice(0, 7),
        })),
      };

      this.villages.push(newVillage);
      this.sortVillagesAlphabetically();
      await this.internalSyncToGoogleSheets();
      return newVillage;
    });
  }

  public async deleteVillage(id: string) {
    return this.enqueueWrite(async () => {
      const vil = this.villages.find(v => v.id === id);
      if (vil) {
        const linkedRoutes = this.routes.filter(
          r => r.villageIds.includes(id) || r.villageNames.includes(vil.name)
        );
        const linkedMembers = this.students.filter(
          s => s.villageId === id || s.villageName === vil.name
        );
        if (linkedRoutes.length > 0 || linkedMembers.length > 0) {
          const deps: string[] = [];
          if (linkedRoutes.length > 0) deps.push(`${linkedRoutes.length} route(s)`);
          if (linkedMembers.length > 0) deps.push(`${linkedMembers.length} member(s)`);
          throw new Error(
            `Cannot delete Village "${vil.name}" because it is linked to ${deps.join(' and ')}. Please clear all its dependencies first.`
          );
        }
      }
      this.villages = this.villages.filter(v => v.id !== id);
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }

  // --- Masters: Vehicles ---
  public getVehicles() { return this.vehicles; }
  public async saveVehicle(vehicleData: Partial<Vehicle>): Promise<Vehicle> {
    return this.enqueueWrite(async () => {
      const reg = vehicleData.registrationNumber?.trim().toUpperCase();
      if (!reg) {
        throw new Error('Vehicle Registration Number is mandatory.');
      }
      if (!vehicleData.capacity || Number(vehicleData.capacity) <= 0) {
        throw new Error('Seating Capacity is mandatory and must be greater than 0.');
      }
      if (vehicleData.ownership === 'Rented') {
        if (!vehicleData.ownerName?.trim() || !vehicleData.ownerMobile?.trim() || !Number(vehicleData.monthlyRentAmount)) {
          throw new Error('For Rented vehicles, Owner Name, Owner Mobile, and Monthly Rent Amount are mandatory.');
        }
      }

      const mileageThreshold =
        Number(vehicleData.expectedMileageKmPerL) ||
        Number(vehicleData.baselineMileageKmPerLitre) ||
        7;

      if (vehicleData.id) {
        const idx = this.vehicles.findIndex(v => v.id === vehicleData.id);
        if (idx >= 0) {
          const prevReg = String(this.vehicles[idx].registrationNumber || '').trim().toUpperCase();
          this.vehicles[idx] = {
            ...this.vehicles[idx],
            ...vehicleData,
            registrationNumber: reg,
            currentOdometer: Number(vehicleData.currentOdometer) || this.vehicles[idx].currentOdometer || 0,
            expectedMileageKmPerL: mileageThreshold,
            baselineMileageKmPerLitre: mileageThreshold,
          } as Vehicle;

          // Cascade vehicle registration rename to linked Routes, Members, Daily Trips, Expenses, Log Book, Fuel Advances, Maintenance, Assignments & Vouchers
          if (prevReg !== reg) {
            const vehId = vehicleData.id;
            const normUpper = (s?: string) => String(s || '').trim().toUpperCase();
            const matchesRenamedVehicle = (recVehId?: string, recVehNum?: string) =>
              recVehId ? recVehId === vehId : Boolean(prevReg && normUpper(recVehNum) === prevReg);

            const digitsOnly = reg.replace(/\D/g, '');
            const newLast4 = digitsOnly.length >= 4
              ? digitsOnly.slice(-4)
              : reg.slice(-4).replace(/\s/g, '');

            for (const rt of this.routes) {
              if (matchesRenamedVehicle(rt.vehicleId, rt.vehicleNumber)) {
                const oldCode = rt.code;
                const cmpCode = rt.campusCode || rt.campus || 'Sr';
                const newCode = `${cmpCode}/${newLast4}/${rt.tripNumber}`;
                rt.vehicleId = vehId;
                rt.vehicleNumber = reg;
                rt.vehicleLast4 = newLast4;
                rt.code = newCode;

                for (const st of this.students) {
                  if (st.routeId === rt.id || (oldCode && st.routeCode === oldCode)) {
                    st.routeId = rt.id;
                    st.routeCode = newCode;
                  }
                }
                for (const trp of this.trips) {
                  if (trp.routeId === rt.id || (!trp.routeId && oldCode && trp.routeName === oldCode)) {
                    trp.routeId = rt.id;
                    trp.routeName = newCode;
                    trp.vehicleNumber = reg;
                    trp.vehicleId = vehId;
                    trp.shiftName = `Trip ${rt.tripNumber} — ${rt.name || newCode}`;
                  }
                }
              }
            }

            for (const trp of this.trips) {
              if (matchesRenamedVehicle(trp.vehicleId, trp.vehicleNumber)) {
                trp.vehicleId = vehId;
                trp.vehicleNumber = reg;
              }
            }

            const updatedExpenseVoucherNos = new Set<string>();
            const updatedExpenseVoucherIds = new Set<string>();
            for (const exp of this.expenses) {
              if (exp.vehicleNumber !== 'General' && matchesRenamedVehicle(exp.vehicleId, exp.vehicleNumber)) {
                exp.vehicleId = vehId;
                exp.vehicleNumber = reg;
                if (exp.expenseNo) updatedExpenseVoucherNos.add(`JV-${exp.expenseNo}`);
                if (exp.voucherId) updatedExpenseVoucherIds.add(exp.voucherId);
              }
            }

            for (const vch of this.vouchers) {
              const isLinkedToRenamedExp =
                updatedExpenseVoucherIds.has(vch.id) || updatedExpenseVoucherNos.has(vch.voucherNo);
              if (Array.isArray(vch.lines)) {
                for (const line of vch.lines) {
                  if (isLinkedToRenamedExp && line.debit > 0) {
                    line.costCenter = reg;
                  } else if (prevReg && normUpper(line.costCenter) === prevReg) {
                    line.costCenter = reg;
                  }
                }
              }
            }

            for (const log of this.odometerLogs) {
              if (matchesRenamedVehicle(log.vehicleId, log.vehicleNumber)) {
                log.vehicleId = vehId;
                log.vehicleNumber = reg;
              }
            }

            for (const fa of this.fuelAdvances) {
              if (matchesRenamedVehicle(fa.vehicleId, fa.vehicleNumber)) {
                fa.vehicleId = vehId;
                fa.vehicleNumber = reg;
              }
            }

            for (const m of this.maintenance) {
              if (matchesRenamedVehicle(m.vehicleId, m.vehicleNumber)) {
                m.vehicleId = vehId;
                m.vehicleNumber = reg;
              }
            }

            for (const va of this.vehicleAssignments) {
              if (matchesRenamedVehicle(va.vehicleId, va.vehicleNumber)) {
                va.vehicleId = vehId;
                va.vehicleNumber = reg;
              }
            }
          }

          this.rebuildScheduledServices();
          await this.internalSyncToGoogleSheets();
          return this.vehicles[idx];
        }
      }

      const newVehicle: Vehicle = {
        id: `veh-${Date.now()}`,
        registrationNumber: reg,
        type: vehicleData.type || 'Bus',
        capacity: Number(vehicleData.capacity) || 40,
        ownership: vehicleData.ownership || 'School-Owned',
        ownerName: vehicleData.ownerName || 'School',
        condition: vehicleData.condition || 'Good',
        registrationValidity: vehicleData.registrationValidity || '2030-12-31',
        taxPaidUpto: vehicleData.taxPaidUpto || '2027-03-31',
        fitnessUpto: vehicleData.fitnessUpto || '2027-05-30',
        insuranceUpto: vehicleData.insuranceUpto || '2027-08-15',
        pollutionUpto: vehicleData.pollutionUpto || '2026-12-31',
        permitUpto: vehicleData.permitUpto || '2028-10-20',
        fuelType: vehicleData.fuelType || 'Diesel',
        currentOdometer: Number(vehicleData.currentOdometer) || 0,
        expectedMileageKmPerL: mileageThreshold,
        baselineMileageKmPerLitre: mileageThreshold,
        availability: vehicleData.availability || 'Available',
        assignedDriverId: vehicleData.assignedDriverId,
        assignedDriverName: vehicleData.assignedDriverName,
      };

      this.vehicles.push(newVehicle);
      await this.internalSyncToGoogleSheets();
      return newVehicle;
    });
  }

  public async deleteVehicle(id: string) {
    return this.enqueueWrite(async () => {
      const veh = this.vehicles.find(v => v.id === id);
      if (veh) {
        const linkedRoutes = this.routes.filter(
          r => r.vehicleId === id || r.vehicleNumber === veh.registrationNumber
        );
        const linkedLogs = this.odometerLogs.filter(
          o => o.vehicleId === id || o.vehicleNumber === veh.registrationNumber
        );
        const linkedFuel = this.fuelAdvances.filter(
          f => f.vehicleId === id || f.vehicleNumber === veh.registrationNumber
        );
        const linkedMaint = this.maintenance.filter(
          m => m.vehicleId === id || m.vehicleNumber === veh.registrationNumber
        );
        const linkedExp = this.expenses.filter(
          e => e.vehicleNumber === veh.registrationNumber
        );

        const deps: string[] = [];
        if (linkedRoutes.length > 0) deps.push(`${linkedRoutes.length} route(s)`);
        if (linkedLogs.length > 0) deps.push(`${linkedLogs.length} logbook record(s)`);
        if (linkedFuel.length > 0) deps.push(`${linkedFuel.length} fuel advance(s)`);
        if (linkedMaint.length > 0) deps.push(`${linkedMaint.length} maintenance record(s)`);
        if (linkedExp.length > 0) deps.push(`${linkedExp.length} expense record(s)`);

        if (deps.length > 0) {
          throw new Error(
            `Cannot delete Vehicle "${veh.registrationNumber}" because it is linked to ${deps.join(', ')}. Please clear all its dependencies first.`
          );
        }
      }
      this.explicitlyDeletedIds.add(id);
      this.vehicles = this.vehicles.filter(v => v.id !== id);
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }

  // --- Masters: Vehicle, Driver & Helper Assignment with Date History ---
  public getVehicleAssignments() {
    return this.vehicleAssignments;
  }

  public async assignVehicleDriverHelper(payload: {
    vehicleId: string;
    driverId: string;
    helperId?: string;
    fromDate: string;
    toDate?: string;
    remarks?: string;
    assignedBy?: string;
  }): Promise<VehicleAssignmentRecord> {
    return this.enqueueWrite(async () => {
      const vehicle = this.vehicles.find(v => v.id === payload.vehicleId);
      if (!vehicle) throw new Error('Vehicle not found.');
      const driver = this.employees.find(e => e.id === payload.driverId);
      if (!driver) throw new Error('Driver not found in Employees.');
      const helper = payload.helperId ? this.employees.find(e => e.id === payload.helperId) : undefined;

      const effectiveFrom = payload.fromDate || new Date().toISOString().split('T')[0];

      // Close any existing active assignment for this vehicle with toDate = effectiveFrom
      for (const rec of this.vehicleAssignments) {
        if (rec.vehicleId === vehicle.id && rec.status === 'Active') {
          rec.status = 'Historical';
          if (!rec.toDate) {
            rec.toDate = effectiveFrom;
            rec.endDate = effectiveFrom;
          }
        }
      }

      // Update current vehicle master fields
      vehicle.assignedDriverId = driver.id;
      vehicle.assignedDriverName = driver.name;
      vehicle.assignedHelperId = helper?.id;
      vehicle.assignedHelperName = helper?.name;

      // Also update scheduled services for this vehicle
      for (const svc of this.scheduledServices) {
        if (svc.vehicleNumber === vehicle.registrationNumber) {
          svc.driverName = driver.name;
          if (helper) svc.helperName = helper.name;
        }
      }

      const newAssignment: VehicleAssignmentRecord = {
        id: `va-${Date.now()}`,
        vehicleId: vehicle.id,
        vehicleNumber: vehicle.registrationNumber,
        driverId: driver.id,
        driverName: driver.name,
        helperId: helper?.id,
        helperName: helper?.name,
        fromDate: effectiveFrom,
        startDate: effectiveFrom,
        toDate: payload.toDate || undefined,
        endDate: payload.toDate || undefined,
        status: payload.toDate ? 'Historical' : 'Active',
        assignedBy: payload.assignedBy || 'Admin',
        remarks: payload.remarks || 'Driver & Helper linked via Masters',
      };

      this.vehicleAssignments.unshift(newAssignment);
      await this.internalSyncToGoogleSheets();
      return newAssignment;
    });
  }

  // --- Masters: Routes (Nomenclature Rule: Campus/VehicleLast4/Trip e.g. Sr/7175/1) ---
  private doesRouteCoverStudentStopOrVillage(
    route: Route,
    villageId?: string,
    villageName?: string,
    stopId?: string,
    stopName?: string
  ): { matchesStopExplicitly: boolean; matchesVillageFallback: boolean } {
    const cleanVilName = (villageName || '').trim().toLowerCase();
    const cleanStopName = (stopName || '').trim().toLowerCase();

    const routeStopIds = new Set(route.stopIds || []);
    const routeStopNames = new Set((route.stopNames || []).map(sn => String(sn || '').trim().toLowerCase()));
    const hasExplicitStops = routeStopIds.size > 0 || routeStopNames.size > 0;

    // 1. Check explicit stop match
    if (stopId && routeStopIds.has(stopId)) {
      return { matchesStopExplicitly: true, matchesVillageFallback: false };
    }
    if (cleanStopName && routeStopNames.has(cleanStopName)) {
      return { matchesStopExplicitly: true, matchesVillageFallback: false };
    }

    // 2. Check village match
    const matchedVillages = this.villages.filter(v => {
      if (villageId && v.id === villageId) return true;
      if (cleanVilName && v.name.trim().toLowerCase() === cleanVilName) return true;
      if (stopId && (v.stops || []).some(s => s.id === stopId)) return true;
      if (cleanStopName && (v.stops || []).some(s => s.name.trim().toLowerCase() === cleanStopName)) return true;
      return false;
    });

    const matchedVillageIds = new Set(matchedVillages.map(v => v.id));
    const matchedVillageNames = new Set(matchedVillages.map(v => v.name.trim().toLowerCase()));
    if (cleanVilName) matchedVillageNames.add(cleanVilName);

    const coversVillage =
      (route.villageIds || []).some(id => matchedVillageIds.has(id)) ||
      (route.villageNames || []).some(vn => matchedVillageNames.has(String(vn || '').trim().toLowerCase()));

    if (!coversVillage) {
      return { matchesStopExplicitly: false, matchesVillageFallback: false };
    }

    // If the student has a specific stop AND the route has explicit stops configured for this village,
    // do not match via village fallback if the student's stop was excluded from this route.
    if ((stopId || cleanStopName) && hasExplicitStops) {
      const villageStops = matchedVillages.flatMap(v => v.stops || []);
      const routeHasSpecificStopsInThisVillage = villageStops.some(
        st => routeStopIds.has(st.id) || routeStopNames.has(st.name.trim().toLowerCase())
      );
      if (routeHasSpecificStopsInThisVillage) {
        return { matchesStopExplicitly: false, matchesVillageFallback: false };
      }
    }

    return { matchesStopExplicitly: false, matchesVillageFallback: true };
  }

  private findBestRouteForVillageOrStop(
    villageId?: string,
    villageName?: string,
    stopId?: string,
    stopName?: string,
    campus?: string,
    excludeRouteId?: string
  ): Route | undefined {
    const activeRoutes = this.routes.filter(r => {
      if (excludeRouteId && r.id === excludeRouteId) return false;
      if (r.active === false) return false;
      return true;
    });

    const pickByCampus = (list: Route[]): Route | undefined => {
      if (list.length === 0) return undefined;
      if (campus && campus.trim()) {
        const cleanCampus = campus.trim().toLowerCase();
        const campusMatch = list.find(
          r =>
            String(r.campus || '').trim().toLowerCase() === cleanCampus ||
            String(r.campusCode || '').trim().toLowerCase() === cleanCampus
        );
        if (campusMatch) return campusMatch;
      }
      return list[0];
    };

    // Priority 1: Routes that explicitly include this stop
    const explicitStopRoutes = activeRoutes.filter(
      r => this.doesRouteCoverStudentStopOrVillage(r, villageId, villageName, stopId, stopName).matchesStopExplicitly
    );
    if (explicitStopRoutes.length > 0) {
      return pickByCampus(explicitStopRoutes);
    }

    // Priority 2: Routes that cover the village without excluding this stop
    const fallbackVillageRoutes = activeRoutes.filter(
      r => this.doesRouteCoverStudentStopOrVillage(r, villageId, villageName, stopId, stopName).matchesVillageFallback
    );
    return pickByCampus(fallbackVillageRoutes);
  }

  public getRoutes() { return this.routes; }
  public async saveRoute(routeData: {
    id?: string;
    campus: CampusId;
    vehicleId: string;
    tripNumber: number;
    villageIds: string[];
    stopIds?: string[];
    stopNames?: string[];
    confirmedMemberIds?: string[];
    active?: boolean;
  }): Promise<Route> {
    return this.enqueueWrite(async () => {
      if (!routeData.campus || !String(routeData.campus).trim()) {
        throw new Error('Campus selection is mandatory to save a Route.');
      }
      const vehicle = this.vehicles.find(v => v.id === routeData.vehicleId);
      if (!vehicle) throw new Error('Vehicle not found. Please add/select a valid vehicle from Vehicle Master first.');
      if (!Array.isArray(routeData.villageIds) || routeData.villageIds.length === 0) {
        throw new Error('At least one Village and Stop from Village Master must be selected to save a Route.');
      }

      // Extract last 4 digits of vehicle
      const digitsOnly = vehicle.registrationNumber.replace(/\D/g, '');
      const vehicleLast4 = digitsOnly.length >= 4 
        ? digitsOnly.slice(-4) 
        : vehicle.registrationNumber.slice(-4).replace(/\s/g, '');

      // Look up Campus from Campus Master
      const matchedCampus = this.campusesMaster.find(
        c => c.id === routeData.campus || c.code === routeData.campus || c.name === routeData.campus
      );
      const campusCode = matchedCampus ? matchedCampus.code : (routeData.campus || 'Cmp');
      const tripNum = Number(routeData.tripNumber) || 1;

      // Nomenclature formula: Campus/VehicleLast4/Trip (e.g. "Sr/7175/1")
      const routeCode = `${campusCode}/${vehicleLast4}/${tripNum}`;

      // Resolve selected stops and villages (sorted A–Z)
      const requestedStopIdSet = Array.isArray(routeData.stopIds) ? new Set(routeData.stopIds) : null;
      const requestedStopNameSet = Array.isArray(routeData.stopNames)
        ? new Set(routeData.stopNames.map(s => String(s || '').trim().toLowerCase()))
        : null;

      // Include any village whose ID was passed OR that owns one of the selected stopIds
      const candidateVillages = this.villages
        .filter(v => {
          if (routeData.villageIds.includes(v.id)) return true;
          if (requestedStopIdSet && (v.stops || []).some(st => requestedStopIdSet.has(st.id))) return true;
          return false;
        })
        .sort((a, b) =>
          a.name.trim().localeCompare(b.name.trim(), undefined, { sensitivity: 'base', numeric: true })
        );

      const selectedStops: TransportStop[] = [];
      const effectiveVillages: Village[] = [];

      for (const vil of candidateVillages) {
        const vilStops = [...(vil.stops || [])].sort((a, b) =>
          String(a.name || '').trim().localeCompare(String(b.name || '').trim(), undefined, {
            sensitivity: 'base',
            numeric: true,
          })
        );
        if (vilStops.length === 0) {
          effectiveVillages.push(vil);
          continue;
        }
        if (requestedStopIdSet || requestedStopNameSet) {
          const matchingInVil = vilStops.filter(
            st =>
              (requestedStopIdSet && requestedStopIdSet.has(st.id)) ||
              (requestedStopNameSet && requestedStopNameSet.has(st.name.trim().toLowerCase()))
          );
          if (matchingInVil.length > 0) {
            effectiveVillages.push(vil);
            matchingInVil.forEach(st => selectedStops.push({ ...st, villageName: vil.name }));
          } else if (!requestedStopIdSet || requestedStopIdSet.size === 0) {
            effectiveVillages.push(vil);
            vilStops.forEach(st => selectedStops.push({ ...st, villageName: vil.name }));
          }
        } else {
          effectiveVillages.push(vil);
          vilStops.forEach(st => selectedStops.push({ ...st, villageName: vil.name }));
        }
      }

      const finalVillages = effectiveVillages.length > 0 ? effectiveVillages : candidateVillages;
      const sortedVillageIds = finalVillages.length > 0 ? finalVillages.map(v => v.id) : routeData.villageIds;
      const villageNames = finalVillages.map(v => v.name);
      const stopIds = selectedStops.map(s => s.id);
      const stopNames = selectedStops.map(s => s.name);

      let savedRoute: Route;
      let previousRouteCode = '';

      if (routeData.id) {
        const idx = this.routes.findIndex(r => r.id === routeData.id);
        if (idx >= 0) {
          previousRouteCode = this.routes[idx].code;
          this.routes[idx] = {
            ...this.routes[idx],
            code: routeCode,
            campus: matchedCampus ? matchedCampus.code : routeData.campus,
            campusCode,
            vehicleId: vehicle.id,
            vehicleNumber: vehicle.registrationNumber,
            vehicleLast4,
            tripNumber: tripNum,
            villageIds: sortedVillageIds,
            villageNames,
            stopIds,
            stopNames,
            stops: selectedStops,
            active: routeData.active !== undefined ? routeData.active : true,
          };
          savedRoute = this.routes[idx];
        } else {
          savedRoute = {
            id: routeData.id,
            code: routeCode,
            campus: matchedCampus ? matchedCampus.code : routeData.campus,
            campusCode,
            vehicleId: vehicle.id,
            vehicleNumber: vehicle.registrationNumber,
            vehicleLast4,
            tripNumber: tripNum,
            villageIds: sortedVillageIds,
            villageNames,
            stopIds,
            stopNames,
            stops: selectedStops,
            active: routeData.active !== undefined ? routeData.active : true,
          };
          this.routes.push(savedRoute);
        }
      } else {
        savedRoute = {
          id: `rot-${Date.now()}`,
          code: routeCode,
          campus: matchedCampus ? matchedCampus.code : routeData.campus,
          campusCode,
          vehicleId: vehicle.id,
          vehicleNumber: vehicle.registrationNumber,
          vehicleLast4,
          tripNumber: tripNum,
          villageIds: sortedVillageIds,
          villageNames,
          stopIds,
          stopNames,
          stops: selectedStops,
          active: routeData.active !== undefined ? routeData.active : true,
        };
        this.routes.push(savedRoute);
      }

      // Cascade Route Assignment to Students/Members based on Covered Stops & Villages
      const confirmedSet = Array.isArray(routeData.confirmedMemberIds)
        ? new Set(routeData.confirmedMemberIds)
        : null;

      for (const student of this.students) {
        const wasOnThisRoute =
          student.routeId === savedRoute.id ||
          (!!previousRouteCode && student.routeCode === previousRouteCode);

        if (student.transportStatus === 'Left') {
          if (wasOnThisRoute) {
            student.routeId = savedRoute.id;
            student.routeCode = savedRoute.code;
          }
          continue;
        }

        const coverage = this.doesRouteCoverStudentStopOrVillage(
          savedRoute,
          student.villageId,
          student.villageName,
          student.pickupDropStopId,
          student.pickupDropStopName
        );
        const belongsToCoveredVillageOrStop =
          coverage.matchesStopExplicitly || coverage.matchesVillageFallback;

        if (belongsToCoveredVillageOrStop) {
          if (confirmedSet ? confirmedSet.has(student.id) : true) {
            student.routeId = savedRoute.id;
            student.routeCode = savedRoute.code;
          } else if (wasOnThisRoute) {
            // Existing member of this route was explicitly deselected; reassign to another covering route if available
            const fallbackRoute = this.findBestRouteForVillageOrStop(
              student.villageId,
              student.villageName,
              student.pickupDropStopId,
              student.pickupDropStopName,
              student.campus,
              savedRoute.id
            );
            if (fallbackRoute) {
              student.routeId = fallbackRoute.id;
              student.routeCode = fallbackRoute.code;
            } else {
              student.routeId = '';
              student.routeCode = 'Unassigned';
            }
          }
          // Note: If student was NOT on this route and was deselected (!confirmedSet.has(student.id)),
          // we intentionally leave student.routeId and student.routeCode unchanged so they remain in their already assigned route.
        } else if (wasOnThisRoute) {
          // Student's stop or village was removed from this route; attach to another covering route if available, else Unassigned
          const fallbackRoute = this.findBestRouteForVillageOrStop(
            student.villageId,
            student.villageName,
            student.pickupDropStopId,
            student.pickupDropStopName,
            student.campus,
            savedRoute.id
          );
          if (fallbackRoute) {
            student.routeId = fallbackRoute.id;
            student.routeCode = fallbackRoute.code;
          } else {
            student.routeId = '';
            student.routeCode = 'Unassigned';
          }
        }
      }

      // Sync today's and future Daily Trips if route code or vehicle changed
      const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
      for (const trp of this.trips) {
        if (trp.routeId === savedRoute.id && trp.date >= todayIst) {
          trp.routeName = savedRoute.code;
          trp.vehicleNumber = savedRoute.vehicleNumber;
          trp.vehicleId = savedRoute.vehicleId;
        }
      }

      this.rebuildScheduledServices();
      await this.internalSyncToGoogleSheets();
      return savedRoute;
    });
  }

  public async deleteRoute(id: string) {
    return this.enqueueWrite(async () => {
      const rt = this.routes.find(r => r.id === id);
      if (rt) {
        const linkedActiveMembers = this.students.filter(
          s => (s.routeId === id || s.routeCode === rt.code) && s.transportStatus !== 'Left'
        );
        if (linkedActiveMembers.length > 0) {
          throw new Error(
            `Cannot delete Route "${rt.code}" because it still has ${linkedActiveMembers.length} active/suspended member(s). Please shift those members to another route first.`
          );
        }
      }
      this.explicitlyDeletedIds.add(id);
      this.routes = this.routes.filter(r => r.id !== id);
      this.rebuildScheduledServices();
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }

  // --- Scheduled Services (Routes & Trips Demo Mechanism) ---
  public getScheduledServices(): ScheduledService[] {
    return this.scheduledServices;
  }

  public async updateRouteTimings(
    routeIdOrCode: string,
    payload: { departureTime?: string; arrivalTime?: string }
  ): Promise<Route> {
    return this.enqueueWrite(async () => {
      const cleanId = routeIdOrCode.replace(/^svc-/, '');
      const route = this.routes.find(
        r => r.id === cleanId || r.id === routeIdOrCode || r.code === routeIdOrCode
      );
      if (!route) {
        throw new Error('Route not found for updating schedule timings.');
      }
      if (payload.arrivalTime !== undefined) {
        const cleanedArr = payload.arrivalTime.trim();
        route.arrivalTime = cleanedArr ? formatTime12Hour(cleanedArr) : '';
      }
      if (payload.departureTime !== undefined) {
        const cleanedDep = payload.departureTime.trim();
        route.departureTime = cleanedDep ? formatTime12Hour(cleanedDep) : '';
      }
      const todayIst = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0];
      for (const trp of this.trips) {
        if ((trp.routeId === route.id || trp.routeName === route.code) && trp.date >= todayIst) {
          if (route.arrivalTime) trp.plannedStartTime = route.arrivalTime;
          if (route.departureTime) trp.plannedEndTime = route.departureTime;
        }
      }
      this.rebuildScheduledServices();
      await this.internalSyncToGoogleSheets();
      return route;
    });
  }

  // --- Candidate Resumes (Entry Point for Employees) ---
  public getResumes(): CandidateResume[] {
    return this.resumes;
  }

  public async saveResume(data: Partial<CandidateResume>): Promise<CandidateResume> {
    return this.enqueueWrite(async () => {
      if (!data.name?.trim()) throw new Error('Candidate Name is mandatory.');
      if (!data.age || Number(data.age) <= 0) throw new Error('Age is mandatory.');
      if (!data.gender) throw new Error('Sex / Gender is mandatory.');
      if (!data.mobile?.trim()) throw new Error('Phone number is mandatory.');
      if (!data.address?.trim()) throw new Error('Address is mandatory.');

      const isDriver = !!data.isDriver || (data.appliedDesignation?.toLowerCase().includes('driver') ?? false);
      if (isDriver && !data.drivingLicenseNo?.trim()) {
        throw new Error('Driving License Number (DL No.) is mandatory for Driver candidates.');
      }

      if (data.id) {
        const idx = this.resumes.findIndex(r => r.id === data.id);
        if (idx >= 0) {
          this.resumes[idx] = {
            ...this.resumes[idx],
            ...data,
            age: Number(data.age),
            minExpectedSalary: Number(data.minExpectedSalary) || 0,
            isDriver,
          } as CandidateResume;
          await this.internalSyncToGoogleSheets();
          return this.resumes[idx];
        }
      }

      const newResume: CandidateResume = {
        id: `res-${Date.now()}`,
        candidateCode: data.candidateCode || `CAN-${(this.resumes.length + 1).toString().padStart(3, '0')}`,
        name: data.name.trim(),
        age: Number(data.age),
        gender: data.gender,
        mobile: data.mobile.trim(),
        address: data.address.trim(),
        fatherName: data.fatherName || '',
        educationQualification: data.educationQualification || '',
        appliedDesignation: data.appliedDesignation || (isDriver ? 'Driver' : 'Helper / Conductor'),
        isDriver,
        drivingLicenseNo: isDriver ? data.drivingLicenseNo?.trim() : undefined,
        drivingLicenseValidity: isDriver ? data.drivingLicenseValidity : undefined,
        drivingLicenseType: isDriver ? (data.drivingLicenseType || 'Heavy Passenger Vehicle (HMV)') : undefined,
        minExpectedSalary: Number(data.minExpectedSalary) || 0,
        experience: data.experience || '',
        policeRecord: data.policeRecord || 'None',
        description: data.description || '',
        status: data.status || 'Resume received',
        documents: data.documents || [],
        appliedDate: data.appliedDate || new Date().toISOString().split('T')[0],
      };

      this.resumes.unshift(newResume);
      await this.internalSyncToGoogleSheets();
      return newResume;
    });
  }

  public async deleteResume(id: string) {
    return this.enqueueWrite(async () => {
      const res = this.resumes.find(r => r.id === id);
      if (res && res.hiredEmployeeId) {
        const linkedEmp = this.employees.find(e => e.id === res.hiredEmployeeId);
        if (linkedEmp) {
          throw new Error(`Cannot delete Resume "${res.name}" because they are already onboarded as Employee (${linkedEmp.employeeCode}).`);
        }
      }
      this.resumes = this.resumes.filter(r => r.id !== id);
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }

  public async hireResumeAsEmployee(resumeId: string, salaryOverride?: number, designationIdOverride?: string): Promise<Employee> {
    return this.enqueueWrite(async () => {
      const resume = this.resumes.find(r => r.id === resumeId);
      if (!resume) throw new Error('Candidate resume not found.');
      if (resume.status !== 'Eligible') {
        throw new Error('Only candidates marked as "Eligible" can be onboarded into Employees.');
      }
      if (resume.hiredEmployeeId) {
        const existing = this.employees.find(e => e.id === resume.hiredEmployeeId);
        if (existing) throw new Error(`Candidate "${resume.name}" is already onboarded as ${existing.employeeCode}.`);
      }

      const matchedDes = this.designationsMaster.find(
        d => d.id === designationIdOverride || d.name.toLowerCase() === resume.appliedDesignation.toLowerCase()
      ) || this.designationsMaster[0];

      const isDriver = resume.isDriver || (matchedDes?.isDriver ?? false);
      const newEmp: Employee = {
        id: `emp-${Date.now()}`,
        employeeCode: `EMP-${(this.employees.length + 1).toString().padStart(3, '0')}`,
        resumeId: resume.id,
        name: resume.name,
        designationId: matchedDes?.id || 'des-driver',
        designation: matchedDes?.name || resume.appliedDesignation,
        isDriver,
        drivingLicenseNo: resume.drivingLicenseNo,
        drivingLicenseValidity: resume.drivingLicenseValidity,
        drivingLicenseType: resume.drivingLicenseType,
        age: resume.age,
        gender: resume.gender,
        mobile: resume.mobile,
        address: resume.address,
        fatherName: resume.fatherName || '',
        educationQualification: resume.educationQualification || '10th Standard',
        experience: resume.experience,
        policeRecord: resume.policeRecord,
        description: resume.description,
        status: 'Active',
        monthlyBaseSalary: Number(salaryOverride) || resume.minExpectedSalary || 12000,
        documents: [...(resume.documents || [])],
        joiningDate: new Date().toISOString().split('T')[0],
      };

      this.employees.push(newEmp);
      resume.hiredEmployeeId = newEmp.id;
      await this.internalSyncToGoogleSheets();
      return newEmp;
    });
  }

  // --- Employees & Drivers ---
  public getEmployees() { return this.employees; }
  public async saveEmployee(emp: Partial<Employee>): Promise<Employee> {
    return this.enqueueWrite(async () => {
      if (!emp.name || !emp.name.trim()) {
        throw new Error('Employee Name is mandatory.');
      }
      if (!emp.designation || !emp.designation.trim()) {
        throw new Error('Designation is mandatory.');
      }
      if (!emp.mobile || !emp.mobile.trim()) {
        throw new Error('Employee Mobile Number is mandatory.');
      }
      if (!emp.address || !emp.address.trim()) {
        throw new Error('Employee Address is mandatory.');
      }
      if (!emp.monthlyBaseSalary || Number(emp.monthlyBaseSalary) <= 0) {
        throw new Error('Monthly Base Salary is mandatory and must be greater than 0.');
      }
      const isDriver = emp.isDriver || (emp.designation?.toLowerCase().includes('driver') ?? false);
      if (isDriver && !emp.drivingLicenseNo?.trim()) {
        throw new Error('Driving License Number is mandatory for employees with Driver designation.');
      }

      if (emp.id) {
        const idx = this.employees.findIndex(e => e.id === emp.id);
        if (idx >= 0) {
          this.employees[idx] = {
            ...this.employees[idx],
            ...emp,
            isDriver,
          } as Employee;
          await this.internalSyncToGoogleSheets();
          return this.employees[idx];
        }
      }

      const newEmp: Employee = {
        id: `emp-${Date.now()}`,
        employeeCode: emp.employeeCode || `EMP-${(this.employees.length + 1).toString().padStart(3, '0')}`,
        resumeId: emp.resumeId,
        name: emp.name || 'New Staff',
        designationId: emp.designationId || 'des-driver',
        designation: emp.designation || (isDriver ? 'Driver' : 'Staff'),
        isDriver,
        drivingLicenseNo: emp.drivingLicenseNo,
        drivingLicenseValidity: emp.drivingLicenseValidity,
        drivingLicenseType: emp.drivingLicenseType || (isDriver ? 'Heavy Passenger Vehicle (HMV)' : undefined),
        age: Number(emp.age) || 30,
        gender: emp.gender || 'M',
        mobile: emp.mobile || '',
        address: emp.address || '',
        fatherName: emp.fatherName || '',
        educationQualification: emp.educationQualification || '10th Standard',
        experience: emp.experience,
        policeRecord: emp.policeRecord,
        description: emp.description,
        status: emp.status || 'Active',
        monthlyBaseSalary: Number(emp.monthlyBaseSalary) || 12000,
        documents: emp.documents || [],
        resumeAttachment: emp.resumeAttachment,
        joiningDate: emp.joiningDate || new Date().toISOString().split('T')[0],
      };

      this.employees.push(newEmp);
      await this.internalSyncToGoogleSheets();
      return newEmp;
    });
  }

  public async deleteEmployee(id: string) {
    return this.enqueueWrite(async () => {
      const emp = this.employees.find(e => e.id === id);
      if (emp) {
        const linkedVehicles = this.vehicles.filter(
          v => v.assignedDriverId === id || v.assignedDriverName === emp.name
        );
        const linkedLogs = this.odometerLogs.filter(o => o.driverName === emp.name);
        const linkedAdvances = this.fuelAdvances.filter(f => f.driverName === emp.name);
        const deps: string[] = [];
        if (linkedVehicles.length > 0) deps.push(`${linkedVehicles.length} vehicle(s)`);
        if (linkedLogs.length > 0) deps.push(`${linkedLogs.length} logbook entry/entries`);
        if (linkedAdvances.length > 0) deps.push(`${linkedAdvances.length} fuel advance(s)`);
        if (deps.length > 0) {
          throw new Error(
            `Cannot delete Employee "${emp.name}" because they are linked to ${deps.join(', ')}. Please clear all dependencies first.`
          );
        }
        // Clear hiredEmployeeId link on resume if deleted
        const linkedResume = this.resumes.find(r => r.hiredEmployeeId === id);
        if (linkedResume) linkedResume.hiredEmployeeId = undefined;
      }
      this.employees = this.employees.filter(e => e.id !== id);
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }

  // --- Members (Students & Staff) ---
  public getStudents(filters?: { campus?: string; status?: string; query?: string }) {
    let result = [...this.students];
    if (filters?.campus && filters.campus !== 'all') {
      result = result.filter(s => s.campus === filters.campus);
    }
    if (filters?.status && filters.status !== 'all') {
      result = result.filter(s => s.transportStatus === filters.status);
    }
    if (filters?.query) {
      const q = filters.query.toLowerCase();
      result = result.filter(s => 
        s.name.toLowerCase().includes(q) ||
        s.admissionNo.toLowerCase().includes(q) ||
        s.routeCode.toLowerCase().includes(q) ||
        s.villageName.toLowerCase().includes(q) ||
        s.pickupDropStopName.toLowerCase().includes(q)
      );
    }
    return result;
  }

  public monthStrToSessionCode(monthStr: string): SessionMonthCode | null {
    const clean = String(monthStr || '').trim().toLowerCase();
    const mapByNum: Record<string, SessionMonthCode> = {
      '04': 'apr',
      '05': 'may',
      '06': 'jun',
      '07': 'jul',
      '08': 'aug',
      '09': 'sep',
      '10': 'oct',
      '11': 'nov',
      '12': 'dec',
      '01': 'jan',
      '02': 'feb',
      '03': 'mar',
    };
    if (/^\d{4}-\d{2}$/.test(clean)) {
      const mm = clean.split('-')[1];
      return mapByNum[mm] || null;
    }
    const validCodes: SessionMonthCode[] = [
      'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar',
    ];
    for (const code of validCodes) {
      if (clean === code || clean.startsWith(code)) return code;
    }
    return null;
  }

  public isMonthAttachedForStudent(student: StudentMember, targetYearMonth: string): boolean {
    // Effective adoption starts November 2026 ('2026-11'); never auto-apply October 2026 or earlier months
    const effectiveStart = this.config.effectiveBillingStartMonth || '2026-11';
    if (/^\d{4}-\d{2}$/.test(targetYearMonth) && targetYearMonth < effectiveStart) {
      return false;
    }
    const code = this.monthStrToSessionCode(targetYearMonth);
    if (!code) return false;

    const vil = this.villages.find(
      v => v.id === student.villageId || v.name.trim().toLowerCase() === (student.villageName || '').trim().toLowerCase()
    );
    const stp = vil?.stops.find(
      s => s.id === student.pickupDropStopId || s.name.trim().toLowerCase() === (student.pickupDropStopName || '').trim().toLowerCase()
    );

    const stopMonths = stp?.selectedMonths && stp.selectedMonths.length > 0 ? stp.selectedMonths : undefined;
    const vilMonths = vil?.selectedMonths && vil.selectedMonths.length > 0 ? vil.selectedMonths : undefined;
    const sessionMonths =
      this.config.attachedSessionMonths && this.config.attachedSessionMonths.length > 0
        ? this.config.attachedSessionMonths
        : (['nov', 'dec', 'jan', 'feb', 'mar'] as SessionMonthCode[]);

    const activeMonths = stopMonths || vilMonths || sessionMonths;
    return activeMonths.includes(code);
  }

  private ensureAutoFeeForMember(student: StudentMember, targetMonth?: string) {
    // Auto-calculate monthly fee for both Active and Suspended members (exclude only 'Left' or 'Needs Setup')
    if (student.transportStatus !== 'Active' && student.transportStatus !== 'Suspended') {
      return;
    }
    const baseFee = Number(student.monthlyFee) || 0;
    if (baseFee <= 0) return;

    const currentMonth = targetMonth || new Date().toISOString().slice(0, 7);
    // Only apply monthly fee if this month is >= effectiveBillingStartMonth ('2026-11') and is attached in Fees Setup
    if (!this.isMonthAttachedForStudent(student, currentMonth)) {
      return;
    }

    const hasInvoiceForCurrentMonth = this.invoices.some(
      i =>
        i.studentId === student.id &&
        (i.month.toLowerCase() === currentMonth.toLowerCase() || i.idempotencyKey === `BILL-${currentMonth}-${student.id}`)
    );

    if (!hasInvoiceForCurrentMonth) {
      const concession = Number(student.concessionAmount) || 0;
      const net = Math.max(0, baseFee - concession);
      const key = `BILL-${currentMonth}-${student.id}`;
      const inv: FeeInvoice = {
        id: `inv-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        invoiceNo: `INV-${currentMonth.replace(/\s+/g, '').replace('-', '')}-${(this.invoices.length + 1).toString().padStart(4, '0')}`,
        studentId: student.id,
        admissionNo: student.admissionNo,
        studentName: student.name,
        month: currentMonth,
        baseFee,
        concession,
        netAmount: net,
        paidAmount: 0,
        balanceDue: net,
        status: 'Unpaid',
        dueDate: `${currentMonth}-10`,
        idempotencyKey: key,
      };
      this.invoices.unshift(inv);
      student.balanceDue = (Number(student.balanceDue) || 0) + net;
    }
  }

  public runAutoFirstOfMonthBillingIfDue(): boolean {
    const now = new Date();
    const yearMonth = now.toISOString().slice(0, 7); // e.g. '2026-11' on 01.11.2026
    const effectiveStart = this.config.effectiveBillingStartMonth || '2026-11';
    if (yearMonth < effectiveStart) {
      return false;
    }
    let anyCreated = false;
    for (const student of this.students) {
      if (student.transportStatus !== 'Active' && student.transportStatus !== 'Suspended') continue;
      if (!this.isMonthAttachedForStudent(student, yearMonth)) continue;
      const beforeCount = this.invoices.length;
      this.ensureAutoFeeForMember(student, yearMonth);
      if (this.invoices.length > beforeCount) {
        anyCreated = true;
      }
    }
    if (anyCreated) {
      this.config.lastAutoBilledMonth = yearMonth;
      this.saveLocalSnapshot();
    }
    return anyCreated;
  }

  public purgeOctober2026AppliedFeesAndSyncBalances(): boolean {
    let changed = false;
    // Initialize default session months attachment (Nov 2026 - Mar 2027) if not yet configured
    if (!this.config.effectiveBillingStartMonth) {
      this.config.effectiveBillingStartMonth = '2026-11';
      changed = true;
    }
    if (!this.config.attachedSessionMonths || this.config.attachedSessionMonths.length === 0) {
      this.config.attachedSessionMonths = ['nov', 'dec', 'jan', 'feb', 'mar'];
      changed = true;
    }

    const normName = (raw?: string) =>
      String(raw || '')
        .trim()
        .toLowerCase()
        .replace(/\s*\(\s*/g, ' (')
        .replace(/\s*\)\s*/g, ')')
        .replace(/\s+/g, ' ')
        .replace(/\bmubarakpur\b/g, 'mubarakhpur');

    // 1. Ensure every village and stop has default distanceRoute, selectedMonths, monthlyRate, and totalSessionFee synced
    for (const vil of this.villages) {
      if (!vil.distanceRoute) {
        vil.distanceRoute = `School - ${vil.name}`;
        changed = true;
      }
      if (!vil.selectedMonths || vil.selectedMonths.length === 0) {
        vil.selectedMonths = [...this.config.attachedSessionMonths];
        changed = true;
      }
      const isOldSchool = normName(vil.name) === 'old school';
      const vilRate = isOldSchool
        ? 0
        : vil.stops?.[0]?.fee !== undefined && vil.stops?.[0]?.fee !== null
        ? Math.max(0, Number(vil.stops[0].fee) || 0)
        : Math.max(0, Number(vil.monthlyRate) || 0);
      if (vil.monthlyRate !== vilRate) {
        vil.monthlyRate = vilRate;
        changed = true;
      }
      const expectedVilTotal = vilRate * vil.selectedMonths.length;
      if (vil.totalSessionFee !== expectedVilTotal) {
        vil.totalSessionFee = expectedVilTotal;
        changed = true;
      }
      for (const st of vil.stops || []) {
        if (!st.distanceRoute) {
          st.distanceRoute = `School - ${st.name}`;
          changed = true;
        }
        if (!st.selectedMonths || st.selectedMonths.length === 0) {
          st.selectedMonths = [...vil.selectedMonths];
          changed = true;
        }
        const stopFee = isOldSchool ? 0 : Math.max(0, Number(st.fee) || 0);
        if (st.fee !== stopFee) {
          st.fee = stopFee;
          changed = true;
        }
        const expectedStopTotal = stopFee * st.selectedMonths.length;
        if (st.totalSessionFee !== expectedStopTotal) {
          st.totalSessionFee = expectedStopTotal;
          changed = true;
        }
      }
    }

    // 2. Sync cached stop fees in Routes Master so route stops reflect current Village/Stop fee structure
    for (const rt of this.routes) {
      for (const rStop of rt.stops || []) {
        const matchedVil = this.villages.find(
          v =>
            v.stops?.some(
              s =>
                s.id === rStop.id ||
                s.id === rStop.stopId ||
                normName(s.name) === normName(rStop.name)
            ) ||
            normName(v.name) === normName(rStop.name) ||
            normName(v.name) === normName((rStop as any).villageName)
        );
        if (matchedVil) {
          const matchedStop =
            matchedVil.stops?.find(
              s =>
                s.id === rStop.id ||
                s.id === rStop.stopId ||
                normName(s.name) === normName(rStop.name)
            ) || matchedVil.stops?.[0];
          const targetRouteStopFee =
            matchedStop !== undefined
              ? Math.max(0, Number(matchedStop.fee) || 0)
              : Math.max(0, Number(matchedVil.monthlyRate) || 0);
          if (Number(rStop.fee) !== targetRouteStopFee) {
            rStop.fee = targetRouteStopFee;
            changed = true;
          }
        }
      }
    }

    // 3 & 4. Sync every student's monthlyFee and reconcile unpaid/upcoming monthly invoices with Village/Stop Fee Structure (never auto-deleting any existing invoice or receipt)
    for (const st of this.students) {
      const matchedVil =
        this.villages.find(v => st.villageId && v.id === st.villageId) ||
        this.villages.find(v => normName(v.name) === normName(st.villageName)) ||
        this.villages.find(v => normName(v.name) === normName(st.pickupDropStopName)) ||
        this.villages.find(v =>
          v.stops?.some(
            s =>
              (st.pickupDropStopId && s.id === st.pickupDropStopId) ||
              normName(s.name) === normName(st.pickupDropStopName) ||
              normName(s.name) === normName(st.villageName)
          )
        );

      const matchedStop =
        matchedVil?.stops?.find(
          s =>
            (st.pickupDropStopId && s.id === st.pickupDropStopId) ||
            normName(s.name) === normName(st.pickupDropStopName)
        ) || matchedVil?.stops?.[0];

      if (matchedVil && st.transportStatus !== 'Left') {
        if (!st.villageId) {
          st.villageId = matchedVil.id;
          changed = true;
        }
        if (matchedStop && !st.pickupDropStopId) {
          st.pickupDropStopId = matchedStop.id;
          changed = true;
        }
        const isOldSchool =
          normName(matchedVil.name) === 'old school' ||
          normName(st.villageName) === 'old school' ||
          normName(st.pickupDropStopName) === 'old school';
        const expectedFee = isOldSchool
          ? 0
          : matchedStop && matchedStop.fee !== undefined && matchedStop.fee !== null
          ? Math.max(0, Number(matchedStop.fee) || 0)
          : matchedVil.monthlyRate !== undefined && matchedVil.monthlyRate !== null
          ? Math.max(0, Number(matchedVil.monthlyRate) || 0)
          : Math.max(0, Number(st.monthlyFee) || 0);

        if (Number(st.monthlyFee) !== expectedFee) {
          st.monthlyFee = expectedFee;
          changed = true;
        }

        const effectiveMonth =
          matchedStop?.effectiveFromMonth || matchedVil.effectiveFromMonth || '2026-11';

        if (expectedFee > 0) {
          for (const inv of this.invoices) {
            if (inv.studentId !== st.id) continue;
            // Never alter already Paid invoices retroactively
            if (inv.status === 'Paid' && (Number(inv.paidAmount) || 0) > 0) continue;
            const key = String(inv.idempotencyKey || '').trim();
            const mStr = String(inv.month || '').trim();
            if (key.startsWith('PREV-DUES-') || mStr.toLowerCase().includes('previous dues')) {
              continue;
            }
            if (/^\d{4}-\d{2}$/.test(mStr) && mStr < effectiveMonth) {
              continue;
            }
            const conc = Math.min(
              expectedFee,
              Math.max(0, Number(st.concessionAmount) || Number(inv.concession) || 0)
            );
            const expectedNet = Math.max(0, expectedFee - conc);
            const paid = Math.max(0, Number(inv.paidAmount) || 0);
            const expectedBal = Math.max(0, expectedNet - paid);
            const expectedStatus =
              expectedBal <= 0 ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Unpaid';

            if (
              Number(inv.baseFee) !== expectedFee ||
              Number(inv.concession) !== conc ||
              Number(inv.netAmount) !== expectedNet ||
              Number(inv.balanceDue) !== expectedBal ||
              inv.status !== expectedStatus
            ) {
              inv.baseFee = expectedFee;
              inv.concession = conc;
              inv.netAmount = expectedNet;
              inv.balanceDue = expectedBal;
              inv.status = expectedStatus;
              changed = true;
            }
          }
        }
      }

      if ((Number(st.previousDues) || 0) > 0) {
        this.syncPreviousDuesInvoiceForStudent(st, st.previousDues, st.previousDuesRemarks);
      }
    }

    // 4b. Never auto-delete or renumber existing receipts; only assign a receiptNo if a record is missing one completely
    const existingReceiptNos = new Set<string>(
      this.receipts.map(r => String(r.receiptNo || '').trim()).filter(Boolean)
    );
    let maxExistingSeq = 0;
    for (const rNo of existingReceiptNos) {
      const m = /^REC-\d{4}-(\d+)$/.exec(rNo);
      if (m) {
        const n = parseInt(m[1], 10);
        if (!isNaN(n) && n > maxExistingSeq) maxExistingSeq = n;
      }
    }
    for (const r of this.receipts) {
      if (!r.receiptNo || !String(r.receiptNo).trim()) {
        maxExistingSeq++;
        const ymPrefix = `REC-${String(r.date || '2026-11').slice(2, 7).replace('-', '')}-`;
        r.receiptNo = `${ymPrefix}${maxExistingSeq.toString().padStart(4, '0')}`;
        existingReceiptNos.add(r.receiptNo);
        changed = true;
      }
    }

    // 4b-2. Backfill campus, studentId, and normalized admissionNo on all receipts & invoices using strict ID/admissionNo lookup
    const normAdmHelper = (adm?: string | null) =>
      String(adm || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '')
        .replace(/^(nev|nrv)[-/\s]*/, '');

    for (const rec of this.receipts) {
      const recAdmNorm = normAdmHelper(rec.admissionNo);
      const matchedStu =
        (rec.studentId ? this.students.find(s => s.id === rec.studentId) : undefined) ||
        (recAdmNorm
          ? this.students.find(s => normAdmHelper(s.admissionNo) === recAdmNorm)
          : undefined);

      if (matchedStu) {
        if (rec.studentId !== matchedStu.id) {
          rec.studentId = matchedStu.id;
          changed = true;
        }
        if (matchedStu.admissionNo && rec.admissionNo !== matchedStu.admissionNo) {
          rec.admissionNo = matchedStu.admissionNo;
          changed = true;
        }
      }

      const recByLower = String(rec.receivedBy || '').toLowerCase();
      const expectedRecCampus: 'Sr' | 'Jr' = matchedStu
        ? (matchedStu.campus === 'Jr' || matchedStu.campus === 'Sr'
            ? matchedStu.campus
            : (this.inferCampusFromClass(matchedStu.class, 'Sr') === 'Jr' ? 'Jr' : 'Sr'))
        : recByLower.includes('jr') || recByLower.includes('junior')
        ? 'Jr'
        : recByLower.includes('sr') || recByLower.includes('senior')
        ? 'Sr'
        : rec.campus === 'Jr'
        ? 'Jr'
        : 'Sr';

      if (rec.campus !== expectedRecCampus) {
        rec.campus = expectedRecCampus;
        changed = true;
      }
    }

    for (const inv of this.invoices) {
      const invAdmNorm = normAdmHelper(inv.admissionNo);
      const matchedStu =
        (inv.studentId ? this.students.find(s => s.id === inv.studentId) : undefined) ||
        (invAdmNorm
          ? this.students.find(s => normAdmHelper(s.admissionNo) === invAdmNorm)
          : undefined);
      if (matchedStu) {
        if (inv.studentId !== matchedStu.id) {
          inv.studentId = matchedStu.id;
          changed = true;
        }
        if (matchedStu.admissionNo && inv.admissionNo !== matchedStu.admissionNo) {
          inv.admissionNo = matchedStu.admissionNo;
          changed = true;
        }
        const expectedInvCampus: 'Sr' | 'Jr' =
          matchedStu.campus === 'Jr' || matchedStu.campus === 'Sr'
            ? matchedStu.campus
            : (this.inferCampusFromClass(matchedStu.class, 'Sr') === 'Jr' ? 'Jr' : 'Sr');
        if (inv.campus !== expectedInvCampus) {
          inv.campus = expectedInvCampus;
          changed = true;
        }
      }
    }

    // 4c. Non-destructively reconcile each student's receipts against their invoices (never resetting already Paid invoices when receipts are absent)
    for (const st of this.students) {
      const stAdmNorm = normAdmHelper(st.admissionNo);
      const studentInvoices = this.invoices.filter(inv => inv.studentId === st.id);
      const studentReceiptsChron = this.receipts
        .filter(
          r =>
            r.studentId === st.id ||
            (Boolean(stAdmNorm) && normAdmHelper(r.admissionNo) === stAdmNorm)
        )
        .slice()
        .sort((a, b) => {
          const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
          if (dateCmp !== 0) return dateCmp;
          return String(a.id || '').localeCompare(String(b.id || ''));
        });

      const existingPaidOnInvoices = studentInvoices.reduce(
        (sum, inv) => sum + Math.max(0, Number(inv.paidAmount) || 0),
        0
      );
      const totalReceiptCredit = studentReceiptsChron.reduce((sum, r) => {
        const netPaid = Math.max(0, Number(r.amount) || 0);
        const fine = Math.max(0, Number(r.lateFine ?? r.lateFineAmount) || 0);
        const disc = Math.max(0, Number(r.discountAmount) || 0);
        return sum + Math.max(0, netPaid - fine) + disc;
      }, 0);

      if (
        studentInvoices.length > 0 &&
        studentReceiptsChron.length > 0 &&
        totalReceiptCredit >= existingPaidOnInvoices
      ) {
        // Safe to replay receipts onto student's invoices
        for (const inv of studentInvoices) {
          const key = String(inv.idempotencyKey || '').trim();
          const mStr = String(inv.month || '').trim();
          const isPrevDues =
            key.startsWith('PREV-DUES-') || mStr.toLowerCase().includes('previous dues');
          const base = Math.max(0, Number(inv.baseFee) || 0);
          const stdConc = isPrevDues
            ? 0
            : Math.min(base, Math.max(0, Number(st.concessionAmount) || 0));
          const expectedNet = Math.max(0, base - stdConc);
          if (inv.concession !== stdConc || inv.netAmount !== expectedNet) {
            changed = true;
          }
          inv.concession = stdConc;
          inv.netAmount = expectedNet;
          inv.paidAmount = 0;
          inv.balanceDue = inv.netAmount;
          inv.status = inv.balanceDue <= 0 ? 'Paid' : 'Unpaid';
        }

        for (const rec of studentReceiptsChron) {
          const currentStudentDue = studentInvoices
            .filter(i => i.status !== 'Paid')
            .reduce((sum, i) => sum + (Number(i.balanceDue) || 0), 0);
          if (rec.balanceDueBefore !== currentStudentDue) {
            rec.balanceDueBefore = currentStudentDue;
            changed = true;
          }

          const recDiscount = Math.max(0, Number(rec.discountAmount) || 0);
          const recLateFine = Math.max(0, Number(rec.lateFine ?? rec.lateFineAmount) || 0);
          const recNetPaid = Math.max(0, Number(rec.amount) || 0);
          let recFeeRemaining = Math.max(0, recNetPaid - recLateFine);

          const desc = String(rec.feeBreakupDescription || '').toLowerCase();
          const orderedInvoices = [...studentInvoices].sort((a, b) => {
            const aMentioned = desc.includes(String(a.month || '').toLowerCase()) ? 0 : 1;
            const bMentioned = desc.includes(String(b.month || '').toLowerCase()) ? 0 : 1;
            return aMentioned - bMentioned;
          });

          let discountLeft = recDiscount;
          for (const inv of orderedInvoices) {
            if (inv.balanceDue <= 0) continue;
            if (discountLeft > 0) {
              const applyDisc = Math.min(discountLeft, inv.balanceDue);
              inv.concession += applyDisc;
              inv.netAmount = Math.max(0, inv.baseFee - inv.concession);
              inv.balanceDue = Math.max(0, inv.netAmount - inv.paidAmount);
              discountLeft -= applyDisc;
            }
            if (recFeeRemaining > 0 && inv.balanceDue > 0) {
              const pay = Math.min(recFeeRemaining, inv.balanceDue);
              inv.paidAmount += pay;
              inv.balanceDue = Math.max(0, inv.balanceDue - pay);
              recFeeRemaining -= pay;
            }
            inv.status =
              inv.balanceDue <= 0
                ? 'Paid'
                : inv.paidAmount > 0
                ? 'Partially Paid'
                : 'Unpaid';
          }

          const afterStudentDue = studentInvoices
            .filter(i => i.status !== 'Paid')
            .reduce((sum, i) => sum + (Number(i.balanceDue) || 0), 0);
          if (rec.balanceDueAfter !== afterStudentDue) {
            rec.balanceDueAfter = afterStudentDue;
            changed = true;
          }
          const expectedAdv = Math.max(0, recFeeRemaining);
          if (Number(rec.advanceLiabilityAmount || 0) !== expectedAdv) {
            rec.advanceLiabilityAmount = expectedAdv;
            changed = true;
          }
        }
      }

      const recalculatedDue = studentInvoices
        .filter(inv => inv.status !== 'Paid')
        .reduce((sum, inv) => sum + (Number(inv.balanceDue) || 0), 0);
      if (Number(st.balanceDue) !== recalculatedDue) {
        st.balanceDue = recalculatedDue;
        changed = true;
      }
    }

    // 5. Keep all Chart of Accounts balances (Cash, Bank, Receivables, Income, and Expense Heads) deterministically aligned
    if (this.recalculateAllLedgerBalances()) {
      changed = true;
    }

    // Clear any stale inTime / outTime on trips whose status is still Ready or Planned
    for (const tr of this.trips) {
      if (tr.status === 'Ready' || tr.status === 'Planned') {
        if (tr.inTime || tr.outTime) {
          tr.inTime = undefined;
          tr.outTime = undefined;
          tr.inStrength = undefined;
          tr.outStrength = undefined;
          changed = true;
        }
      }
    }

    return changed;
  }

  public inferCampusFromClass(className: string, fallback = 'Sr'): string {
    const c = String(className || '').trim().toUpperCase();
    if (!c) return fallback;
    if (
      c.includes('PLAY') ||
      c.includes('NURSERY') ||
      c.includes('LKG') ||
      c.includes('UKG') ||
      c.includes('PREP')
    ) {
      return 'Jr';
    }
    const tokens = c
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim()
      .split(/\s+/);
    for (const tok of tokens) {
      if (
        tok === 'I' ||
        tok === 'II' ||
        tok === 'III' ||
        tok === 'IV' ||
        tok === '1' ||
        tok === '2' ||
        tok === '3' ||
        tok === '4'
      ) {
        return 'Jr';
      }
      if (
        tok === 'V' ||
        tok === 'VI' ||
        tok === 'VII' ||
        tok === 'VIII' ||
        tok === 'IX' ||
        tok === 'X' ||
        tok === 'XI' ||
        tok === 'XII' ||
        tok === '5' ||
        tok === '6' ||
        tok === '7' ||
        tok === '8' ||
        tok === '9' ||
        tok === '10' ||
        tok === '11' ||
        tok === '12'
      ) {
        return 'Sr';
      }
    }
    return fallback;
  }

  public ensureSeededRouteMembers(): boolean {
    const normalizeCode = (c: string) => c.replace(/[\s/]+/g, '').toLowerCase();
    const normalizeVillage = (v: string) =>
      v.replace(/[()]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

    const findMatchingVillage = (rawName: string): Village | undefined => {
      const target = normalizeVillage(rawName);
      const targetCompact = rawName.replace(/[\s()]+/g, '').toLowerCase();
      if (!target) return undefined;
      return (
        this.villages.find(v => normalizeVillage(v.name) === target) ||
        this.villages.find(v => v.name.replace(/[\s()]+/g, '').toLowerCase() === targetCompact) ||
        this.villages.find(v => normalizeVillage(v.name).startsWith(target)) ||
        this.villages.find(v => {
          const vn = normalizeVillage(v.name);
          if (target === 'mubarakpur' && vn.includes('mubarak')) return true;
          if (target === 'sarut' && vn === 'saraut') return true;
          if (target.includes('trenwa') && vn.includes('tarenwa')) return true;
          if (target.includes('madhopur') && vn.includes('madhopur')) return true;
          if (
            (target.includes('banpura ke tola') || target.includes('pandey tola')) &&
            vn.includes('pandey tola')
          ) {
            return true;
          }
          return false;
        })
      );
    };

    const srWb1Route = this.routes.find(
      r => normalizeCode(r.code) === 'srwb1' || r.id === 'rot-1793104201627'
    );
    const sr71751Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'sr71751' ||
        r.id === 'rot-1793104335828' ||
        r.id === 'rot-1793104679480'
    );
    const srMarco1Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'sroplo1' ||
        normalizeCode(r.code).includes('marco') ||
        (r.vehicleNumber && r.vehicleNumber.toLowerCase().includes('marco') && r.tripNumber === 1) ||
        r.id === 'rot-1793104522784'
    );
    const sr06261Route = this.routes.find(
      r => normalizeCode(r.code) === 'sr06261' || r.id === 'rot-1793104600020'
    );
    const sr71782Route = this.routes.find(
      r => normalizeCode(r.code) === 'sr71782' || r.id === 'rot-1793104626097'
    );
    const sr37941Route = this.routes.find(
      r => normalizeCode(r.code) === 'sr37941' || r.id === 'rot-1793104681947'
    );
    const sr71752Route = this.routes.find(
      r => normalizeCode(r.code) === 'sr71752' || r.id === 'rot-1793104791279'
    );
    const srXylo1Route = this.routes.find(
      r => normalizeCode(r.code) === 'srxylo1' || r.id === 'rot-1793104832357'
    );
    const jr87071Route = this.routes.find(
      r => normalizeCode(r.code) === 'jr87071' || r.id === 'rot-1793009826681'
    );
    const jrWb2Route = this.routes.find(
      r => normalizeCode(r.code) === 'jrwb2' || r.id === 'rot-1793010310199'
    );
    const jr06262Route = this.routes.find(
      r => normalizeCode(r.code) === 'jr06262' || r.id === 'rot-1793010433329'
    );
    const jrInod1Route = this.routes.find(
      r => normalizeCode(r.code) === 'jrinod1' || r.id === 'rot-1793117488462'
    );
    const jrInod2Route = this.routes.find(
      r => normalizeCode(r.code) === 'jrinod2' || r.id === 'rot-1793117542005'
    );
    const shouldBootstrapInitialSeed =
      this.students.length === 0 && (!this.isGoogleConfigured || this.hasHydratedFromSheets);

    if (!this.tripsMaster.some(t => Number(t.tripNumber) === 3)) {
      this.tripsMaster.push({
        id: 'trp-3',
        tripNumber: 3,
        description: 'Trip 3 — Third Shift',
      });
    }

    let jr37942Route = this.routes.find(
      r => normalizeCode(r.code) === 'jr37942' || r.id === 'rot-jr37942'
    );
    if (shouldBootstrapInitialSeed && !jr37942Route) {
      const veh3794 = this.vehicles.find(
        v => v.id === 'veh-1793009414958' || v.registrationNumber === '3794'
      );
      const targetVilNames = ['Baliya Kothi', 'Devpura', 'Devpura Mathiya', 'Jamanpura', 'Tesuwar Mathiya'];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jr37942Route = {
        id: 'rot-jr37942',
        code: 'Jr/3794/2',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: veh3794?.id || 'veh-1793009414958',
        vehicleNumber: veh3794?.registrationNumber || '3794',
        vehicleLast4: '3794',
        tripNumber: 2,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jr37942Route);
    }
    let jr37931Route = this.routes.find(
      r => normalizeCode(r.code) === 'jr37931' || r.id === 'rot-jr37931'
    );
    if (shouldBootstrapInitialSeed && !jr37931Route) {
      const veh3793 = this.vehicles.find(
        v => v.id === 'veh-1793009457043' || v.registrationNumber === '3793'
      );
      const targetVilNames = ['Bangare Ke Bari', 'Bhar Ke Mathiya', 'Chainpur', 'Chiraiya Mathiya', 'Khajuwan'];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jr37931Route = {
        id: 'rot-jr37931',
        code: 'Jr/3793/1',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: veh3793?.id || 'veh-1793009457043',
        vehicleNumber: veh3793?.registrationNumber || '3793',
        vehicleLast4: '3793',
        tripNumber: 1,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jr37931Route);
    }

    let jr37932Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'jr37932' ||
        r.id === 'rot-jr37932'
    );
    if (shouldBootstrapInitialSeed && !jr37932Route) {
      const veh3793 = this.vehicles.find(v =>
        v.registrationNumber.includes('3793')
      );
      const targetVilNames = ['Chainpur'];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jr37932Route = {
        id: 'rot-jr37932',
        code: 'Jr/3793/2',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: veh3793?.id || 'veh-1793009457043',
        vehicleNumber: veh3793?.registrationNumber || '3793',
        vehicleLast4: '3793',
        tripNumber: 2,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jr37932Route);
    }

    let jrXimo1Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'jrximo1' ||
        r.id === 'rot-1793120194793' ||
        r.id === 'rot-jrximo1'
    );
    if (shouldBootstrapInitialSeed && !jrXimo1Route) {
      const vehMaximo = this.vehicles.find(
        v =>
          v.id === 'veh-1793009480244' ||
          v.registrationNumber.toUpperCase().includes('MAXIMO') ||
          v.registrationNumber.toUpperCase().includes('XIMO')
      );
      const targetVilNames = ['Baghauna', 'Nonya Patti', 'Suwahi'];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jrXimo1Route = {
        id: 'rot-1793120194793',
        code: 'Jr/XIMO/1',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: vehMaximo?.id || 'veh-1793009480244',
        vehicleNumber: vehMaximo?.registrationNumber || 'MAXIMO',
        vehicleLast4: 'XIMO',
        tripNumber: 1,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jrXimo1Route);
    }

    let jrXimo2Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'jrximo2' ||
        r.id === 'rot-jrximo2'
    );
    if (shouldBootstrapInitialSeed && !jrXimo2Route) {
      const vehMaximo = this.vehicles.find(
        v =>
          v.id === 'veh-1793009480244' ||
          v.registrationNumber.toUpperCase().includes('MAXIMO') ||
          v.registrationNumber.toUpperCase().includes('XIMO')
      );
      const targetVilNames = ['Bawandih', 'Baliya Kothi'];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jrXimo2Route = {
        id: 'rot-jrximo2',
        code: 'Jr/XIMO/2',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: vehMaximo?.id || 'veh-1793009480244',
        vehicleNumber: vehMaximo?.registrationNumber || 'MAXIMO',
        vehicleLast4: 'XIMO',
        tripNumber: 2,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jrXimo2Route);
    }

    let jrXylo2Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'jrxylo2' ||
        r.id === 'rot-jrxylo2'
    );
    if (shouldBootstrapInitialSeed && !jrXylo2Route) {
      const vehXylo = this.vehicles.find(
        v =>
          v.id === 'veh-1793009497184' ||
          v.registrationNumber.toUpperCase().includes('XYLO')
      );
      const targetVilNames = [
        'Chainpur',
        'Ghurghat',
        'Ghurghat Mathiya',
        'Morwan',
        'Mubarakhpur',
      ];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jrXylo2Route = {
        id: 'rot-jrxylo2',
        code: 'Jr/XYLO/2',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: vehXylo?.id || 'veh-1793009497184',
        vehicleNumber: vehXylo?.registrationNumber || 'XYLO',
        vehicleLast4: 'XYLO',
        tripNumber: 2,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jrXylo2Route);
    }

    let jr71753Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'jr71753' ||
        r.id === 'rot-jr71753'
    );
    if (shouldBootstrapInitialSeed && !jr71753Route) {
      const veh7175 = this.vehicles.find(
        v =>
          v.id === 'veh-1793009507193' ||
          v.registrationNumber.includes('7175')
      );
      const targetVilNames = ['Birti'];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jr71753Route = {
        id: 'rot-jr71753',
        code: 'Jr/7175/3',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: veh7175?.id || 'veh-1793009507193',
        vehicleNumber: veh7175?.registrationNumber || '7175',
        vehicleLast4: '7175',
        tripNumber: 3,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jr71753Route);
    }

    let jr71783Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'jr71783' ||
        r.id === 'rot-jr71783'
    );
    if (shouldBootstrapInitialSeed && !jr71783Route) {
      const veh7178 = this.vehicles.find(
        v =>
          v.id === 'veh-1793009518747' ||
          v.registrationNumber.includes('7178')
      );
      const targetVilNames = [
        'Banpura -Banpura ke Tola- Birti Pandey Tola',
        'Birti',
        'Mehdar',
        'Teliyadih',
      ];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jr71783Route = {
        id: 'rot-jr71783',
        code: 'Jr/7178/3',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: veh7178?.id || 'veh-1793009518747',
        vehicleNumber: veh7178?.registrationNumber || '7178',
        vehicleLast4: '7178',
        tripNumber: 3,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jr71783Route);
    }

    let jrOplo2Route = this.routes.find(
      r =>
        normalizeCode(r.code) === 'jroplo2' ||
        r.id === 'rot-jroplo2'
    );
    if (shouldBootstrapInitialSeed && !jrOplo2Route) {
      const vehMarco = this.vehicles.find(
        v =>
          v.id === 'veh-1793009533994' ||
          v.registrationNumber.toUpperCase().includes('MARCO') ||
          v.registrationNumber.toUpperCase().includes('OPLO')
      );
      const targetVilNames = [
        'Chainpur',
        'Mubarakhpur',
        'Nagai',
        'Pipra (Ramgarh)',
        'Ramgarh',
      ];
      const matchedVils = targetVilNames
        .map(vn => findMatchingVillage(vn))
        .filter((v): v is Village => Boolean(v));
      const stopsList = matchedVils.flatMap(v =>
        (v.stops || []).map(st => ({ ...st, villageName: v.name }))
      );
      jrOplo2Route = {
        id: 'rot-jroplo2',
        code: 'Jr/OPLO/2',
        campus: 'Jr',
        campusCode: 'Jr',
        vehicleId: vehMarco?.id || 'veh-1793009533994',
        vehicleNumber: vehMarco?.registrationNumber || 'MARCOPLO',
        vehicleLast4: 'OPLO',
        tripNumber: 2,
        villageIds: matchedVils.map(v => v.id),
        villageNames: matchedVils.map(v => v.name),
        stopIds: stopsList.map(s => s.id),
        stopNames: stopsList.map(s => s.name),
        stops: stopsList,
        active: true,
      };
      this.routes.push(jrOplo2Route);
    }

    const routeSeedBatches: Array<{
      seedPrefix: string;
      routeObj: Route | undefined;
      fallbackRouteId: string;
      fallbackRouteCode: string;
      members: Array<{
        admissionNo: string;
        name: string;
        className: string;
        section?: string;
        gender: 'M' | 'F';
        fatherName: string;
        villageMatch: string;
        mobile: string;
        emergencyContact?: string;
      }>;
    }> = [
      {
        seedPrefix: 'stu-srwb1',
        routeObj: srWb1Route,
        fallbackRouteId: 'rot-1793104201627',
        fallbackRouteCode: 'Sr/WB/1',
        members: [
          {
            admissionNo: 'NEV1205/25',
            name: 'Anushka Kumari',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'Birendra Sah',
            villageMatch: 'Husena Bangra',
            mobile: '8084211428',
          },
          {
            admissionNo: 'NEV1247/26',
            name: 'Diksha Singh',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'DEEPAK SINGH',
            villageMatch: 'Husena Bangra',
            mobile: '9199625386',
          },
          {
            admissionNo: 'NEV1250/26',
            name: 'KHUSHBU KUMARI',
            className: 'Class IX',
            gender: 'F',
            fatherName: 'DHARMENDRA KU THAKUR',
            villageMatch: 'Husena Bangra',
            mobile: '9060266648',
          },
          {
            admissionNo: 'NEV1220/25',
            name: 'Mahi Singh',
            className: 'Class IX',
            gender: 'F',
            fatherName: 'Mukesh Kumar Singh',
            villageMatch: 'Husena Bangra',
            mobile: '9973282909',
          },
          {
            admissionNo: 'NEV1248/26',
            name: 'RIYA SINGH',
            className: 'Class IX',
            gender: 'F',
            fatherName: 'PAPPU SINGH',
            villageMatch: 'Husena Bangra',
            mobile: '8809464308',
          },
          {
            admissionNo: 'NEV167/18',
            name: 'Aradhya Kumari',
            className: 'Class VIII',
            gender: 'F',
            fatherName: 'Akhilesh kumar',
            villageMatch: 'Ubdhi',
            mobile: '9097419086',
          },
          {
            admissionNo: 'NEV1222/25',
            name: 'Wahid Hussain',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Mr. Asalm Mansuri',
            villageMatch: 'Ubdhi',
            mobile: '8809363119',
          },
          {
            admissionNo: 'NEV1223/25',
            name: 'Sahid Hussain',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Aslam Mansuri',
            villageMatch: 'Ubdhi',
            mobile: '8809363119',
          },
          {
            admissionNo: 'NEV1038/24',
            name: 'Amit Kr. Yadav',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Jitendra Yadav',
            villageMatch: 'Sonbarsa',
            mobile: '7763030140',
          },
          {
            admissionNo: 'NEV1039/24',
            name: 'Ashish Kumar Yadav',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Jitendra Yadav',
            villageMatch: 'Sonbarsa',
            mobile: '7763030717',
          },
          {
            admissionNo: 'NEV237/18',
            name: 'Shaurya Parashar',
            className: 'Class IX',
            gender: 'M',
            fatherName: 'Raghvendra Narain Singh',
            villageMatch: 'Kisunbari',
            mobile: '',
          },
          {
            admissionNo: 'NEV1132/24',
            name: 'Adarsh Kumar',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Arvind Prshad',
            villageMatch: 'Rampur',
            mobile: '9470207502',
          },
        ],
      },
      {
        seedPrefix: 'stu-sr71751',
        routeObj: sr71751Route,
        fallbackRouteId: 'rot-1793104335828',
        fallbackRouteCode: 'Sr/7175/1',
        members: [
          {
            admissionNo: 'NEV310/18',
            name: 'Anshu Kumar',
            className: 'Class X',
            gender: 'M',
            fatherName: 'Shrawan Ram',
            villageMatch: 'Gora Dhusahan',
            mobile: '7739473389',
          },
          {
            admissionNo: 'NEV1140/24',
            name: 'Divyank Raj',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Mr. Chandan Kr.Singh',
            villageMatch: 'Baghauna',
            mobile: '8102619522',
          },
          {
            admissionNo: '',
            name: 'Pragati Shriwashtava',
            className: 'Class IV',
            gender: 'F',
            fatherName: 'Kumari Priyanka',
            villageMatch: 'Gyaspur',
            mobile: '6299105846',
          },
          {
            admissionNo: 'NEV240/18',
            name: 'Shiksha Shriwastwa',
            className: 'Class VIII',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Gyaspur',
            mobile: '9939570091',
          },
          {
            admissionNo: 'NEV1433/26',
            name: 'Wajid Raja',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Ramji Raja',
            villageMatch: 'Gyaspur',
            mobile: '9065611397',
          },
          {
            admissionNo: 'NEV1171/25',
            name: 'Piyush Kumar Yadav',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Kanhaiya Kumar Yadav',
            villageMatch: 'Siswan',
            mobile: '7763023080',
          },
          {
            admissionNo: 'NEV944/23',
            name: 'Rohit Kumar Singh',
            className: 'Class IX',
            gender: 'M',
            fatherName: 'Vinod Kumar Singh',
            villageMatch: 'Siswan',
            mobile: '',
          },
          {
            admissionNo: 'NEV1179/25',
            name: 'Harshit Yadav',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Mr.Satya Deo Yadav',
            villageMatch: 'Bhagar',
            mobile: '9661309538',
          },
          {
            admissionNo: 'NEV837/22',
            name: 'Riddhi Krishna',
            className: 'Class V',
            gender: 'F',
            fatherName: 'Ranjeet Kumar Singh',
            villageMatch: 'Saraut',
            mobile: '9955655310',
          },
          {
            admissionNo: 'NEV943/23',
            name: 'Rishikesh Kumar',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Dinesh Singh',
            villageMatch: 'Saraut',
            mobile: '8292226838',
          },
          {
            admissionNo: 'NEV1050/24',
            name: 'Sahil Kumar Prasad',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Vivek Prasad',
            villageMatch: 'Saraut',
            mobile: '7970330140',
          },
          {
            admissionNo: 'NEV1504/26',
            name: 'Siddharth Kumar',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Ganesh Sah',
            villageMatch: 'Tarenwa Madhopur',
            mobile: '9162330595',
          },
          {
            admissionNo: 'NEV1505/26',
            name: 'Amritanshu Panday',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Jitendra Panday',
            villageMatch: 'Tarenwa Madhopur',
            mobile: '9006808209',
            emergencyContact: '9631987437',
          },
        ],
      },
      {
        seedPrefix: 'stu-srmarco1',
        routeObj: srMarco1Route,
        fallbackRouteId: 'rot-1793104522784',
        fallbackRouteCode: 'Sr/OPLO/1',
        members: [
          {
            admissionNo: 'NEV043/18',
            name: 'Amrit Raj',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Anshu Singh',
            villageMatch: 'Teghra',
            mobile: '7739656773',
          },
          {
            admissionNo: 'NEV042/18',
            name: 'Anuraj Kumar Singh',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Lalan Singh',
            villageMatch: 'Teghra',
            mobile: '7079047503',
          },
          {
            admissionNo: 'NEV044/18',
            name: 'Arpit Kumar Singh',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Ashutosh Kumar Singh',
            villageMatch: 'Teghra',
            mobile: '7739656773',
          },
          {
            admissionNo: 'NEV887/23',
            name: 'Samiksha Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Vimlesh Singh',
            villageMatch: 'Katokhar',
            mobile: '6201003928',
            emergencyContact: '9135333769',
          },
          {
            admissionNo: 'NEV180/18',
            name: 'Abhinav kumar Tiwari',
            className: 'Class IX',
            gender: 'M',
            fatherName: 'Dr.Sanjit Tiwari',
            villageMatch: 'Mohammadpur',
            mobile: '',
          },
          {
            admissionNo: 'NEV897/23',
            name: 'Diksha Kumari',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'Raju Tiwari',
            villageMatch: 'Mohammadpur',
            mobile: '6203163358',
          },
          {
            admissionNo: 'NEV1230/25',
            name: 'Nehal Ansari',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Nur Alam Ansari',
            villageMatch: 'Mohammadpur',
            mobile: '7461925347',
          },
          {
            admissionNo: 'NEV519/18',
            name: 'Adarsh Kumar',
            className: 'Class III',
            gender: 'M',
            fatherName: 'Dilip Kumar',
            villageMatch: 'Mohammadpur',
            mobile: '8002240603',
          },
          {
            admissionNo: 'NEV724/21',
            name: 'Aditi Kumari',
            className: 'Class IV',
            gender: 'F',
            fatherName: 'Dharmesh Prasad',
            villageMatch: 'Mohammadpur',
            mobile: '8789468683',
          },
          {
            admissionNo: 'NEV1328/25',
            name: 'Dhanu Kumar',
            className: 'Class IV',
            gender: 'M',
            fatherName: 'Sankar Shah',
            villageMatch: 'Mohammadpur',
            mobile: '7646011088',
          },
          {
            admissionNo: 'NEV1330/25',
            name: 'Vinayak Kumar Tiwari',
            className: 'Class IV',
            gender: 'M',
            fatherName: 'Dhananjay Tiwari',
            villageMatch: 'Mohammadpur',
            mobile: '7209536913',
          },
          {
            admissionNo: '1377/26',
            name: 'Satyam Singh',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Bittu Singh',
            villageMatch: 'Gyani Chapra',
            mobile: '8114513147',
          },
          {
            admissionNo: '1378/26',
            name: 'Sonali Singh',
            className: 'Nursery',
            section: 'A',
            gender: 'F',
            fatherName: 'Santosh singh',
            villageMatch: 'Gyani Chapra',
            mobile: '8114513147',
          },
          {
            admissionNo: 'NEV401/18',
            name: 'Aarav Gupta',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Mr.Sanjay Kr. Sah',
            villageMatch: 'Pipra Ramgarh',
            mobile: '9576742642',
          },
          {
            admissionNo: 'NEV694/21',
            name: 'Jansi Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Chandra Prakash Ojha',
            villageMatch: 'Pipra Ramgarh',
            mobile: '9631418493',
          },
          {
            admissionNo: 'NEV1108/24',
            name: 'Kishan Pratap Singh',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Vijay Kr. Singh',
            villageMatch: 'Pipra Ramgarh',
            mobile: '9771754766',
          },
          {
            admissionNo: 'NEV680/20',
            name: 'Palak Kumari',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'Pawan Singh',
            villageMatch: 'Pipra Ramgarh',
            mobile: '9871713200',
          },
          {
            admissionNo: 'NEV410/18',
            name: 'Dibyanshu Dubey',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Sunil Dubey',
            villageMatch: 'Ramgarh',
            mobile: '7352894252',
          },
          {
            admissionNo: 'NEV607/18',
            name: 'Pranjal Dubey',
            className: 'Class X',
            gender: 'M',
            fatherName: 'Dhruv Dubey',
            villageMatch: 'Ramgarh',
            mobile: '8002004261',
          },
          {
            admissionNo: 'NEV650/19',
            name: 'Rishabh Ranjit Urf Surya',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Kumar Aprajit',
            villageMatch: 'Ramgarh',
            mobile: '9955759166',
          },
          {
            admissionNo: 'NEV1096/24',
            name: 'Sanskar Kumar',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Raj Kumar Baitha',
            villageMatch: 'Ramgarh',
            mobile: '7542094302',
          },
          {
            admissionNo: 'NEV489/18',
            name: 'Shreya Sharma',
            className: 'Class VIII',
            gender: 'F',
            fatherName: 'Vijay Kishore Sharam',
            villageMatch: 'Ramgarh',
            mobile: '9661637359',
          },
          {
            admissionNo: 'NEV400/18',
            name: 'Tosif Raja',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Mr.Kitabuddin Sah',
            villageMatch: 'Ramgarh',
            mobile: '9102928605',
          },
          {
            admissionNo: 'NEV1508/26',
            name: 'Jeeviaa Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Mr Navin Upadhyay',
            villageMatch: 'Ramgarh',
            mobile: '8228852857',
          },
          {
            admissionNo: 'NEV504/18',
            name: 'Mahi Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Mr.Jitendra Kr. Yadav',
            villageMatch: 'Nagai',
            mobile: '7357969041',
          },
          {
            admissionNo: 'NEV1206/25',
            name: 'Anushka Kumari',
            className: 'Class IX',
            gender: 'F',
            fatherName: 'Santosh Kr.Tiwari',
            villageMatch: 'Mubarakhpur',
            mobile: '',
          },
          {
            admissionNo: 'NEV1026/24',
            name: 'Roshan Kumar Sahani',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Prakash Kumar Sahani',
            villageMatch: 'Mubarakhpur',
            mobile: '7763030760',
          },
          {
            admissionNo: '',
            name: 'Piyush Kumar',
            className: 'Class VI',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Shristi Kri',
            className: 'Class V',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Somya kumari',
            className: 'Class V',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'khushboo kumari',
            className: 'Class V',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Shristi patel',
            className: 'Class IX',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Priya kumari',
            className: 'Class IX',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'kritika kumari',
            className: 'Class V',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Snehi kumari',
            className: 'Class VIII',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Nisha Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'karan Kumar',
            className: 'Class VI',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Raunak Kumar',
            className: 'Class VI',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Old school',
            mobile: '',
          },
        ],
      },
      {
        seedPrefix: 'stu-sr06261',
        routeObj: sr06261Route,
        fallbackRouteId: 'rot-1793104600020',
        fallbackRouteCode: 'Sr/0626/1',
        members: [
          {
            admissionNo: 'NEV1175/25',
            name: 'Anshikha Yadav',
            className: 'Class V',
            gender: 'F',
            fatherName: 'Raju kumar Yadav',
            villageMatch: 'Ansar',
            mobile: '',
          },
          {
            admissionNo: 'NEV898/23',
            name: 'Eklavya Singh',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Randhir Singh',
            villageMatch: 'Ansar',
            mobile: '9931495408',
          },
          {
            admissionNo: 'NEV923/23',
            name: 'Ayansh Singh',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Abhimanyu Singh',
            villageMatch: 'Nanda Mura',
            mobile: '9006564790',
          },
          {
            admissionNo: 'NEV924/23',
            name: 'Abhiraj Singh',
            className: 'Class X',
            gender: 'M',
            fatherName: 'Abhimanyu Singh',
            villageMatch: 'Nanda Mura',
            mobile: '9006564790',
          },
          {
            admissionNo: 'NEV1241/26',
            name: 'Aditya Kumar pandit',
            className: 'Class V',
            gender: 'M',
            fatherName: 'SHAMBHU NATH PANDIT',
            villageMatch: 'Nanda Mura',
            mobile: '',
          },
          {
            admissionNo: 'NEV508/18',
            name: 'Prince Kumar Yadav',
            className: 'Class X',
            gender: 'M',
            fatherName: 'Manoj Yadav',
            villageMatch: 'Nanda Mura',
            mobile: '8709323256',
          },
          {
            admissionNo: 'NEV1265/25',
            name: 'Vijesh Kumar',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Ramesh Yadav',
            villageMatch: 'Nanda Mura',
            mobile: '',
          },
          {
            admissionNo: 'NEV698/21',
            name: 'Sundaram Kuma Singh',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Shailendra Kumar Singh',
            villageMatch: 'Saichani',
            mobile: '9199979663',
          },
          {
            admissionNo: 'NEV842/22',
            name: 'Aryav',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Brij Mohan Kumar Singh',
            villageMatch: 'Maha Nagar',
            mobile: '9771355058',
          },
          {
            admissionNo: 'NEV791/21',
            name: 'Raunak Kumar Singh',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Sanjay Kumar Singh',
            villageMatch: 'Maha Nagar',
            mobile: '7761895707',
          },
          {
            admissionNo: 'NEV840/22',
            name: 'Tanu Kumari',
            className: 'Class VIII',
            gender: 'F',
            fatherName: 'Satyendra Singh',
            villageMatch: 'Maha Nagar',
            mobile: '9973032847',
          },
          {
            admissionNo: 'NEV872/23',
            name: 'Aryan Yadav',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Manoj Yadav',
            villageMatch: 'Bhikhpur',
            mobile: '8207687418',
          },
          {
            admissionNo: 'NEV969/23',
            name: 'Mahi Raj Gupta',
            className: 'Class X',
            gender: 'M',
            fatherName: 'Manoj Kumar',
            villageMatch: 'Chainpur',
            mobile: '7717778251',
          },
        ],
      },
      {
        seedPrefix: 'stu-sr71782',
        routeObj: sr71782Route,
        fallbackRouteId: 'rot-1793104626097',
        fallbackRouteCode: 'Sr/7178/2',
        members: [
          {
            admissionNo: 'NEV577/18',
            name: 'Anushka Kumari',
            className: 'Class X',
            gender: 'F',
            fatherName: 'Amit Kumar Gupta',
            villageMatch: 'Chainpur',
            mobile: '9525854649',
          },
          {
            admissionNo: 'NEV1232/25',
            name: 'Arnav Kumar',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Munna Kumar',
            villageMatch: 'Chainpur',
            mobile: '9006961354',
          },
          {
            admissionNo: 'NEV933/23',
            name: 'Aryan Kr. Soni',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Ramesh kr. Soni',
            villageMatch: 'Chainpur',
            mobile: '8092384910',
          },
          {
            admissionNo: 'NEV1249/26',
            name: 'DIGVIJAY KUMAR',
            className: 'Class V',
            gender: 'M',
            fatherName: 'MUKESH KUMAR PRASAD',
            villageMatch: 'Chainpur',
            mobile: '9122684962',
          },
          {
            admissionNo: 'NEV628/18',
            name: 'Isha Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Dhiraj Kumar',
            villageMatch: 'Chainpur',
            mobile: '7070256062',
          },
          {
            admissionNo: 'NEV1231/25',
            name: 'Kumar Aarav',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Munna Kumar',
            villageMatch: 'Chainpur',
            mobile: '9006961354',
          },
          {
            admissionNo: 'NEV371/18',
            name: 'Navya Kumari',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'Chandan Kumar',
            villageMatch: 'Chainpur',
            mobile: '8969529029',
          },
          {
            admissionNo: 'NEV1211/25',
            name: 'Omraj',
            className: 'Class IX',
            gender: 'M',
            fatherName: 'Sanjay Kumar',
            villageMatch: 'Chainpur',
            mobile: '8092073834',
          },
          {
            admissionNo: 'NEV1034/24',
            name: 'Prachi Kumari',
            className: 'Class VIII',
            gender: 'F',
            fatherName: 'Ranjan Kr.Prasad',
            villageMatch: 'Chainpur',
            mobile: '7739250100',
          },
          {
            admissionNo: 'NEV699/21',
            name: 'Prachi Kumari',
            className: 'Class IX',
            gender: 'F',
            fatherName: 'Sunil Kumar',
            villageMatch: 'Chainpur',
            mobile: '8092073834',
          },
          {
            admissionNo: 'NEV590/18',
            name: 'Ritika Raj',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Shri Ram Prasad',
            villageMatch: 'Chainpur',
            mobile: '9771355066',
          },
          {
            admissionNo: 'NEV579/18',
            name: 'Shaurya Kr Gupta',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Amit Kumar Gupta',
            villageMatch: 'Chainpur',
            mobile: '9525854640',
          },
          {
            admissionNo: 'NEV968/23',
            name: 'Yuvraj Gupta',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Raj Kumar Gupta',
            villageMatch: 'Chainpur',
            mobile: '6202607332',
          },
          {
            admissionNo: 'NEV967/23',
            name: 'Yash Raj Gupta',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Raj Kumar Gupta',
            villageMatch: 'Chainpur',
            mobile: '6202607332',
          },
          {
            admissionNo: 'NEV1035/24',
            name: 'Sameer Kumar',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Satish Kumar',
            villageMatch: 'Chainpur',
            mobile: '',
          },
        ],
      },
      {
        seedPrefix: 'stu-sr37941',
        routeObj: sr37941Route,
        fallbackRouteId: 'rot-1793104681947',
        fallbackRouteCode: 'Sr/3794/1',
        members: [
          {
            admissionNo: 'NEV1242/26',
            name: 'Arpita Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Raju Tiwari',
            villageMatch: 'Tarwa Parsa',
            mobile: '7827364706',
          },
          {
            admissionNo: 'NEV1243/26',
            name: 'Pallavi Kumari',
            className: 'Class VIII',
            gender: 'F',
            fatherName: 'Raju TIwari',
            villageMatch: 'Tarwa Parsa',
            mobile: '7827364706',
          },
          {
            admissionNo: 'NEV547/18',
            name: 'Nishant Kumar Yadav',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Manoj Yadav',
            villageMatch: 'Khajuwan',
            mobile: '9546914434',
          },
          {
            admissionNo: 'NEV436/18',
            name: 'Prashant Kumar Yadav',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Santosh Yadav',
            villageMatch: 'Khajuwan',
            mobile: '8002452700',
          },
          {
            admissionNo: 'NEV435/18',
            name: 'Ragni Kumari',
            className: 'Class IX',
            gender: 'F',
            fatherName: 'Manoj Yadav',
            villageMatch: 'Khajuwan',
            mobile: '9546914434',
          },
          {
            admissionNo: 'NEV548/18',
            name: 'Saloni Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Santosh Kumar Yadav',
            villageMatch: 'Khajuwan',
            mobile: '9546914434',
          },
          {
            admissionNo: 'NEV323/18',
            name: 'Prolly Singh',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'Bhim Kumar Singh',
            villageMatch: 'Tesuwar',
            mobile: '8521503366',
          },
          {
            admissionNo: 'NEV433/18',
            name: 'RAJVEER KUMAR SINGH',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Vinod Singh',
            villageMatch: 'Tesuwar',
            mobile: '7295935949',
          },
          {
            admissionNo: 'NEV814/22',
            name: 'Shivam Kr.Dubey',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Shubash Dubey',
            villageMatch: 'Jamanpura',
            mobile: '7061754590',
          },
          {
            admissionNo: 'NEV603/18',
            name: 'Arohi Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Gorakh Nath Dubey',
            villageMatch: 'Jamanpura',
            mobile: '9546375721',
          },
          {
            admissionNo: 'NEV615/18',
            name: 'Ayushi Kumari',
            className: 'Class V',
            gender: 'F',
            fatherName: 'Munna Kumar Singh',
            villageMatch: 'Jamanpura',
            mobile: '7631795209',
          },
          {
            admissionNo: 'NEV405/18',
            name: 'Anshu Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Mr.Dharmendra Kumar',
            villageMatch: 'Baliya Kothi',
            mobile: '7970467698',
          },
          {
            admissionNo: 'NEV992/24',
            name: 'Manu Kumar Bharti',
            className: 'Class VI',
            gender: 'M',
            fatherName: 'Sailendra Bharti',
            villageMatch: 'Tesuwar',
            mobile: '9974252851',
          },
          {
            admissionNo: 'NEV1507/26',
            name: 'Rishi Kumar Panday',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Prmendra Panday',
            villageMatch: 'Tarwa Parsa',
            mobile: '7070704637',
          },
        ],
      },
      {
        seedPrefix: 'stu-sr71752',
        routeObj: sr71752Route,
        fallbackRouteId: 'rot-1793104791279',
        fallbackRouteCode: 'Sr/7175/2',
        members: [
          {
            admissionNo: 'NEV1501/26',
            name: 'JIGYA KUMARI',
            className: 'Class VIII',
            gender: 'F',
            fatherName: 'DHIRENDRA SINGH',
            villageMatch: 'Jalalpur',
            mobile: '6200069156',
          },
          {
            admissionNo: 'NEV1407/26',
            name: 'Jyesh Singh',
            className: 'Class IV',
            gender: 'M',
            fatherName: 'DHIRENDRA SINGH',
            villageMatch: 'Jalalpur',
            mobile: '6200069156',
          },
          {
            admissionNo: 'NEV1245/26',
            name: 'Khushi Kumari',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'Dinna Nath Ram',
            villageMatch: 'Rajanpura',
            mobile: '8757911385',
          },
          {
            admissionNo: 'NEV1246/26',
            name: 'Nikki Kumari',
            className: 'Class V',
            gender: 'F',
            fatherName: 'Dinna Nath Ram',
            villageMatch: 'Rajanpura',
            mobile: '8757911385',
          },
          {
            admissionNo: 'NEV783/21',
            name: 'Aditi Raj',
            className: 'Class VIII',
            gender: 'F',
            fatherName: 'Ramashankar Yadav',
            villageMatch: 'Kathtal',
            mobile: '9576513949',
          },
          {
            admissionNo: 'NEV1064/24',
            name: 'Ashish Kumar Yadav',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Ravi Kumar Yadav',
            villageMatch: 'Kathtal',
            mobile: '6203489924',
          },
          {
            admissionNo: 'NEV174/18',
            name: 'Adarsh Kumar',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Chandan Kumar',
            villageMatch: 'Chitaulli',
            mobile: '9433289124',
          },
          {
            admissionNo: 'NEV367/18',
            name: 'Ankesh Kr. Yadav',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Guddu Yadav',
            villageMatch: 'Chitaulli',
            mobile: '8809107447',
          },
          {
            admissionNo: 'NEV283/18',
            name: 'Aniket Kumar',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Rabinder Kr. Singh',
            villageMatch: 'Nawada',
            mobile: '7654304680',
          },
        ],
      },
      {
        seedPrefix: 'stu-srxylo1',
        routeObj: srXylo1Route,
        fallbackRouteId: 'rot-1793104832357',
        fallbackRouteCode: 'Sr/XYLO/1',
        members: [
          {
            admissionNo: 'NEV1126/24',
            name: 'Aaradhy Upadhyay',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Pankaj Kumar Upadhyay',
            villageMatch: 'Morwan',
            mobile: '6386332943',
          },
          {
            admissionNo: 'NEV1051/24',
            name: 'Abhinav Kumar',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Rajeshwar Prasad',
            villageMatch: 'Suwahi',
            mobile: '9801050725',
          },
          {
            admissionNo: 'NEV1235/25',
            name: 'Khushi Kumari',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'Late- Jawahar Prasad',
            villageMatch: 'Suwahi',
            mobile: '9523776374',
          },
          {
            admissionNo: 'NEV109/18',
            name: 'Adarsh Kumar Dwivedy',
            className: 'Class VII',
            gender: 'M',
            fatherName: 'Kamlesh Kr.Dwivedi',
            villageMatch: 'Nonya Patti',
            mobile: '8507047771',
          },
          {
            admissionNo: 'NEV664/20',
            name: 'Ashutosh Kumar Dwivedi',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Sri Kamlesh Kumar Dwivedi',
            villageMatch: 'Nonya Patti',
            mobile: '9006468561',
          },
          {
            admissionNo: 'NEV601/18',
            name: 'Somya Singh',
            className: 'Class V',
            gender: 'F',
            fatherName: 'Sanjay Singh',
            villageMatch: 'Tilauta',
            mobile: '7739342361',
          },
          {
            admissionNo: 'NEV1151/25',
            name: 'Rajveer Pandey',
            className: 'Class VIII',
            gender: 'M',
            fatherName: 'Rajan Kr. Pandey',
            villageMatch: 'Chainpur',
            mobile: '7488821452',
          },
          {
            admissionNo: 'NEV1152/25',
            name: 'Prachi Kumari',
            className: 'Class VI',
            gender: 'F',
            fatherName: 'Rajan Kumar Pandey',
            villageMatch: 'Chainpur',
            mobile: '7488821452',
          },
          {
            admissionNo: 'NEV990/24',
            name: 'Anshika Kumari',
            className: 'Class VII',
            gender: 'F',
            fatherName: 'Ishwar dew Yadav',
            villageMatch: 'Chainpur',
            mobile: '9129353540',
          },
          {
            admissionNo: 'NEV1506/26',
            name: 'Krishna Kumar',
            className: 'Class V',
            gender: 'M',
            fatherName: 'Achchelal Sah',
            villageMatch: 'Saraut',
            mobile: '8084421663',
          },
        ],
      },
      {
        seedPrefix: 'stu-jr87071',
        routeObj: jr87071Route,
        fallbackRouteId: 'rot-1793009826681',
        fallbackRouteCode: 'Jr/8707/1',
        members: [
          {
            admissionNo: 'NEV1318/25',
            name: 'Aaruehi Singh',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: 'Dhananjay kumar singh',
            villageMatch: 'Ansar',
            mobile: '8252384201',
          },
          {
            admissionNo: 'NEV1176/25',
            name: 'Anish Kumar Yadav',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Raju Kumar Yadav',
            villageMatch: 'Ansar',
            mobile: '7632871946',
          },
          {
            admissionNo: '1356/26',
            name: 'Pallavi Kumari',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: 'Rakesh kumar sah',
            villageMatch: 'Ansar',
            mobile: '9931591671',
          },
          {
            admissionNo: 'NEV961/23',
            name: 'Shan Kumar Singh',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Sonu Singh',
            villageMatch: 'Ansar',
            mobile: '8160697834',
          },
          {
            admissionNo: 'NEV916/23',
            name: 'Ashish Kumar',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Bhushan Singh',
            villageMatch: 'Nanda Mura',
            mobile: '9974343978',
          },
          {
            admissionNo: 'NEV1256/25',
            name: 'Ayush Kumar',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'Manoj Yadav',
            villageMatch: 'Nanda Mura',
            mobile: '8210761439',
          },
          {
            admissionNo: '1354/26',
            name: 'Deepak kumar',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Vinod kumar',
            villageMatch: 'Nanda Mura',
            mobile: '7632866474',
          },
          {
            admissionNo: '1386/26',
            name: 'Saksham kuswaha',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Vinod Kumar',
            villageMatch: 'Nanda Mura',
            mobile: '9546194449',
          },
          {
            admissionNo: '1349/26',
            name: 'Yuvraj yadav',
            className: 'Playgroup',
            section: 'A',
            gender: 'M',
            fatherName: 'Rajesh yadav',
            villageMatch: 'Nanda Mura',
            mobile: '7250262745',
          },
          {
            admissionNo: 'NEV1418/26',
            name: 'Aarohi kumari',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Pramod Tiwari',
            villageMatch: 'Nanda Mura',
            mobile: '7654821819',
          },
          {
            admissionNo: 'NEV1414/26',
            name: 'Sukesh Kumar',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Sanjay Yadav',
            villageMatch: 'Nanda Mura',
            mobile: '9264144731',
          },
          {
            admissionNo: 'NEV1412/26',
            name: 'Anshika Kumari',
            className: 'LKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Sanjay yadav',
            villageMatch: 'Nanda Mura',
            mobile: '9264144731',
          },
          {
            admissionNo: 'NEV922/23',
            name: 'Anmol Kumar Singh',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Brijesh Kumar Singh',
            villageMatch: 'Saichani',
            mobile: '7461826865',
          },
          {
            admissionNo: 'NEV1080/24',
            name: 'Divya Kumari',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Lakshman Sharma',
            villageMatch: 'Saichani',
            mobile: '8877349566',
          },
          {
            admissionNo: 'NEV1159/25',
            name: 'Pratigya Singh',
            className: 'UKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Rajnish Singh',
            villageMatch: 'Saichani',
            mobile: '9241303321',
          },
          {
            admissionNo: 'NEV1121/24',
            name: 'Adhiraj Kumar Sah',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Dhiraj Kumar Sah',
            villageMatch: 'Maha Nagar',
            mobile: '9031149501',
          },
          {
            admissionNo: 'NEV978/24',
            name: 'Aradhya Yadav',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: 'Mukesh Kumar Yadav',
            villageMatch: 'Maha Nagar',
            mobile: '8340103605',
          },
          {
            admissionNo: 'NRV1413/26',
            name: 'Vindeswar',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'Sanjay Yadav',
            villageMatch: 'Maha Nagar',
            mobile: '9264144731',
          },
          {
            admissionNo: '',
            name: 'Aryan Kumar',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Maha Nagar',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Isra',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Bhikhpur',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Aaraw',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Bhikhpur',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Arman',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Bhikhpur',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Prachi',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Bhikhpur',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Arvi Kumari',
            className: 'UKG',
            section: 'A',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Bhikhpur',
            mobile: '',
          },
        ],
      },
      {
        seedPrefix: 'stu-jrwb2',
        routeObj: jrWb2Route,
        fallbackRouteId: 'rot-1793010310199',
        fallbackRouteCode: 'Jr/WB/2',
        members: [
          {
            admissionNo: 'NEV1314/25',
            name: 'Pari Kumari',
            className: 'LKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Vinod kumar baitha',
            villageMatch: 'Rajanpura',
            mobile: '9771528119',
          },
          {
            admissionNo: 'NEV1313/25',
            name: 'Ayansh Kumar',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Vinod kumar baitha',
            villageMatch: 'Rajanpura',
            mobile: '9771528119',
          },
          {
            admissionNo: 'NEV899/23',
            name: 'Rajshree Kumari',
            className: 'Class II',
            section: 'B',
            gender: 'F',
            fatherName: 'Rituraj Kumar',
            villageMatch: 'Kathtal',
            mobile: '6205465561',
          },
          {
            admissionNo: 'NEV768/21',
            name: 'Ansh Kumar',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Rituraj Kumar',
            villageMatch: 'Kathtal',
            mobile: '6205465561',
          },
          {
            admissionNo: 'NEV1415/26',
            name: 'Abhishek kumar',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Magistar yadav',
            villageMatch: 'Dhum Nagar',
            mobile: '8292562669',
          },
          {
            admissionNo: 'NEV1040/24',
            name: 'Rishabh Kumar Tiwari',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Ranjeet Tiwari',
            villageMatch: 'Madhawapur',
            mobile: '9631140839',
          },
          {
            admissionNo: 'NEV1041/24',
            name: 'Rishika Kumari',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: 'Ranjeet Tiwari',
            villageMatch: 'Madhawapur',
            mobile: '9631140839',
          },
          {
            admissionNo: '1409/26',
            name: 'Advik yadav',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Dharmendra yadav',
            villageMatch: 'Chitaulli',
            mobile: '6201624062',
          },
          {
            admissionNo: 'NEV1114/24',
            name: 'Anmol Kumari',
            className: 'Class IV',
            section: 'A',
            gender: 'F',
            fatherName: 'Ratnesh Yadav',
            villageMatch: 'Chitaulli',
            mobile: '8102825406',
          },
          {
            admissionNo: '1410/26',
            name: 'Arpit yadav',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Dharmendra yadav',
            villageMatch: 'Chitaulli',
            mobile: '6201624062',
          },
          {
            admissionNo: 'NEV1194/25',
            name: 'Aryan Yadav',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Ajay Yadav',
            villageMatch: 'Chitaulli',
            mobile: '7260048969',
          },
          {
            admissionNo: 'NEV1116/24',
            name: 'Satyam Kumar Yadav',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Ratnesh Yadav',
            villageMatch: 'Chitaulli',
            mobile: '8102825406',
          },
          {
            admissionNo: 'NEV907/23',
            name: 'Utkarsh Kumar',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Chandan Kumar',
            villageMatch: 'Chitaulli',
            mobile: '6290403826',
          },
          {
            admissionNo: '1373/26',
            name: 'Anmol Pandey',
            className: 'Nursery',
            section: 'B',
            gender: 'M',
            fatherName: 'Manoj Pandey',
            villageMatch: 'Nawada',
            mobile: '7870717430',
          },
          {
            admissionNo: '1385/26',
            name: 'Divya Kumari',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Bhism Singh',
            villageMatch: 'Nawada',
            mobile: '7870416519',
          },
          {
            admissionNo: '1372/26',
            name: 'Harsh pandey',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Manoj pandey',
            villageMatch: 'Nawada',
            mobile: '7870717430',
          },
          {
            admissionNo: '1375/26',
            name: 'Rajveer Singh',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Ranjan singh',
            villageMatch: 'Nawada',
            mobile: '9262853082',
          },
          {
            admissionNo: '1376/26',
            name: 'Rudarnsh Singh',
            className: 'Playgroup',
            section: 'A',
            gender: 'M',
            fatherName: 'Ranjan Singh',
            villageMatch: 'Nawada',
            mobile: '9262853082',
          },
          {
            admissionNo: '1374/26',
            name: 'Supriya pandey',
            className: 'Nursery',
            section: 'A',
            gender: 'F',
            fatherName: 'Vinod Pandey',
            villageMatch: 'Nawada',
            mobile: '7870717430',
          },
          {
            admissionNo: 'NEV649/19',
            name: 'Yash Kumar',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Ravi Ranjan Dubey',
            villageMatch: 'Nawada',
            mobile: '9801497632',
          },
          {
            admissionNo: 'NEV1461/26',
            name: 'Shreyansh Kumar',
            className: 'Nursery',
            section: 'B',
            gender: 'M',
            fatherName: 'Mr Vishal Patel',
            villageMatch: 'Chitaulli',
            mobile: '7479506459',
          },
          {
            admissionNo: 'NEV1438/26',
            name: 'Ashu Kumar',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Amrendra Singh',
            villageMatch: 'Nawada',
            mobile: '8434330354',
          },
        ],
      },
      {
        seedPrefix: 'stu-jr06262',
        routeObj: jr06262Route,
        fallbackRouteId: 'rot-1793010433329',
        fallbackRouteCode: 'Jr/0626/2',
        members: [
          {
            admissionNo: 'NEV1348/26',
            name: 'Aditya Kumar yadav',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Nikeshwar yadav',
            villageMatch: 'Bakhari',
            mobile: '7250641538',
          },
          {
            admissionNo: 'NEV1347/26',
            name: 'Aryan Yadav',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Nikeshwar Yadav',
            villageMatch: 'Bakhari',
            mobile: '7250641538',
          },
          {
            admissionNo: 'NEV1013/24',
            name: 'Anmol Kumar',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Akhilesh Kumar',
            villageMatch: 'Ubdhi',
            mobile: '6200531501',
          },
          {
            admissionNo: 'NEV1266/25',
            name: 'Aryan kumar',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Sunil kumar yadav',
            villageMatch: 'Ubdhi',
            mobile: '6206721488',
          },
          {
            admissionNo: 'NEV1014/24',
            name: 'Tejaswi Kumar Yadav',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Akhilesh Kumar',
            villageMatch: 'Ubdhi',
            mobile: '6200531501',
          },
          {
            admissionNo: 'NEV1148/25',
            name: 'Meraj Ansari',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Maksudan Ansari',
            villageMatch: 'Ubdhi',
            mobile: '7667847031',
          },
          {
            admissionNo: 'NEV1147/25',
            name: 'Prince Kumar',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Hiralal yadav',
            villageMatch: 'Sonbarsa',
            mobile: '9570638646',
          },
          {
            admissionNo: 'NEV1366/26',
            name: 'Risha Kumari',
            className: 'Nursery',
            section: 'B',
            gender: 'F',
            fatherName: 'Hiralal yadav',
            villageMatch: 'Sonbarsa',
            mobile: '9570638646',
          },
          {
            admissionNo: 'NEV 1332/25',
            name: 'Ankit Kumar',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Rakesh Baitha',
            villageMatch: 'Kisunbari',
            mobile: '9905289794',
          },
          {
            admissionNo: 'NEV1133/24',
            name: 'Anurag Kumar',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Raju Kumar Yadav',
            villageMatch: 'Kisunbari',
            mobile: '7870306765',
          },
          {
            admissionNo: 'NEV1134/24',
            name: 'Radha Kumari',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Raju Kumar Yadav',
            villageMatch: 'Kisunbari',
            mobile: '7870306765',
          },
          {
            admissionNo: 'NEV1342/26',
            name: 'Anushka Kumari',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Pundev yadav',
            villageMatch: 'Kisunbari',
            mobile: '9330480493',
          },
          {
            admissionNo: 'NEV1150/25',
            name: 'Himanshu Kumar Yadav',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Guru yadav',
            villageMatch: 'Kisunbari',
            mobile: '9960579451',
          },
          {
            admissionNo: 'NEV1335/25',
            name: 'Nikhil kumar yadav',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Ramprit yadav',
            villageMatch: 'Kisunbari',
            mobile: '9729839207',
          },
          {
            admissionNo: 'NEV1422/26',
            name: 'Prachi kumari',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Sunil yadav',
            villageMatch: 'Bhikhpur',
            mobile: '8581870777',
          },
          {
            admissionNo: 'NEV1457/26',
            name: 'Ashish Kumar Yadav',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'pramatma Yadav',
            villageMatch: 'Ubdhi',
            mobile: '7079980622',
          },
          {
            admissionNo: '',
            name: 'Suchita Kumari',
            className: 'LKG',
            section: 'B',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Kisunbari',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Ananya Kumari',
            className: 'LKG',
            section: 'B',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Kisunbari',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Rishab Kumar',
            className: 'Nursery',
            section: 'B',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Sonbarsa',
            mobile: '',
          },
        ],
      },
      {
        seedPrefix: 'stu-jrinod1',
        routeObj: jrInod1Route,
        fallbackRouteId: 'rot-1793117488462',
        fallbackRouteCode: 'Jr/INOD/1',
        members: [
          {
            admissionNo: 'NEV1216/25',
            name: 'Aniket Kumar',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Lalji Manjhi',
            villageMatch: 'Saraut',
            mobile: '9631824745',
          },
          {
            admissionNo: 'NEV1213/25',
            name: 'Anmol Kumar',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Vinod Kumar Ram',
            villageMatch: 'Saraut',
            mobile: '7858017081',
          },
          {
            admissionNo: 'NEV1160/25',
            name: 'Atul Kumar',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Vijay Prasad',
            villageMatch: 'Saraut',
            mobile: '8969675160',
          },
          {
            admissionNo: 'NEV1183/25',
            name: 'Avish Pratap Singh',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Vikash Pratap Singh',
            villageMatch: 'Saraut',
            mobile: '8595811824',
          },
          {
            admissionNo: 'NEV1215/25',
            name: 'Khushbu kumari',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Lalji Manjhi',
            villageMatch: 'Saraut',
            mobile: '9631824745',
          },
          {
            admissionNo: 'NEV1214/25',
            name: 'Khushi kumari',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Lalji Manjhi',
            villageMatch: 'Saraut',
            mobile: '9631824745',
          },
          {
            admissionNo: 'NEV1186/25',
            name: 'Prabhansh Kumar',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'Ranjeet Prasad',
            villageMatch: 'Saraut',
            mobile: '8084055790',
          },
          {
            admissionNo: 'NEV1198/25',
            name: 'Riyanshi Singh',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Ranjeet Kumar Singh',
            villageMatch: 'Saraut',
            mobile: '7004043497',
          },
          {
            admissionNo: 'NEV1158/25',
            name: 'Sunny kumar',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Vivek Prasad',
            villageMatch: 'Saraut',
            mobile: '9990115264',
          },
          {
            admissionNo: 'NEV1404/26',
            name: 'Asd',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Saddam Ali',
            villageMatch: 'Bhagar',
            mobile: '8862933821',
          },
          {
            admissionNo: 'NEV1180/25',
            name: 'Kumari Anshika',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Vikash Kumar Yadav',
            villageMatch: 'Bhagar',
            mobile: '9546647117',
          },
          {
            admissionNo: 'NEV1155/25',
            name: 'Sarvjit Kumar',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Sonu kumar',
            villageMatch: 'Bhagar',
            mobile: '7367939299',
          },
          {
            admissionNo: 'NEV1397/26',
            name: 'Aryan Kumar',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Akshay kumar yadav',
            villageMatch: 'Kachnar',
            mobile: '8320126970',
          },
          {
            admissionNo: 'NEV1398/26',
            name: 'Yash yadav',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Akshay kumar yadav',
            villageMatch: 'Kachnar',
            mobile: '8320126970',
          },
          {
            admissionNo: 'NEV1436/26',
            name: 'Chaitanya Trishika',
            className: 'Nursery',
            section: 'A',
            gender: 'F',
            fatherName: 'Arvind Kumar Singh',
            villageMatch: 'Saraut',
            mobile: '7004043497',
          },
          {
            admissionNo: 'NEV1069/24',
            name: 'Supriya Kumari',
            className: 'Class VIII',
            section: 'A',
            gender: 'F',
            fatherName: 'Santosh Kumar Singh',
            villageMatch: 'Kachnar',
            mobile: '7250305766',
          },
          {
            admissionNo: 'NEV1238/25',
            name: 'SURAJ KUMAR YADAV',
            className: 'Class VII',
            section: 'A',
            gender: 'M',
            fatherName: 'HARISHANKAR YADAV',
            villageMatch: 'Kachnar',
            mobile: '',
          },
          {
            admissionNo: 'NEV1068/24',
            name: 'Surbhi Kumari',
            className: 'Class X',
            section: 'A',
            gender: 'F',
            fatherName: 'Santosh Kumar Singh',
            villageMatch: 'Kachnar',
            mobile: '7250305766',
          },
        ],
      },
      {
        seedPrefix: 'stu-jrinod2',
        routeObj: jrInod2Route,
        fallbackRouteId: 'rot-1793117542005',
        fallbackRouteCode: 'Jr/INOD/2',
        members: [
          {
            admissionNo: 'NEV1052/24',
            name: 'Aashi Kumari',
            className: 'Class II',
            section: 'A',
            gender: 'F',
            fatherName: 'Dhananjay Kumar Singh',
            villageMatch: 'Tilauta',
            mobile: '7739342361',
          },
          {
            admissionNo: 'NEV1324/25',
            name: 'Kairo Kumar',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Dhananjay Singh',
            villageMatch: 'Tilauta',
            mobile: '7542072495',
          },
          {
            admissionNo: 'NEV1053/24',
            name: 'Kavya Kumari',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Sanjay Singh',
            villageMatch: 'Tilauta',
            mobile: '7739342361',
          },
          {
            admissionNo: 'NEV1337/26',
            name: 'Prabha Kumari',
            className: 'LKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Pankaj Singh',
            villageMatch: 'Tilauta',
            mobile: '6207576037',
          },
          {
            admissionNo: 'NEV1339/26',
            name: 'Priyadarshan Kumar',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Pawan Singh',
            villageMatch: 'Tilauta',
            mobile: '6207576037',
          },
          {
            admissionNo: 'NEV1338/26',
            name: 'Purshtam Kumar',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Pawan Singh',
            villageMatch: 'Tilauta',
            mobile: '6207576037',
          },
          {
            admissionNo: 'NEV1340/26',
            name: 'Sanchit Kumar',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Subash Kumar',
            villageMatch: 'Tilauta',
            mobile: '8210369770',
          },
          {
            admissionNo: 'NEV1095/24',
            name: 'Sarika Kumari',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Sanjeev Kumar Singh',
            villageMatch: 'Tilauta',
            mobile: '7250921423',
          },
          {
            admissionNo: 'NEV1094/24',
            name: 'Satyam Kumar Singh',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Sanjeev Kumar Singh',
            villageMatch: 'Tilauta',
            mobile: '7250921423',
          },
          {
            admissionNo: 'NEV1384/26',
            name: 'Tejaswi surya',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Ramesh kumar patel',
            villageMatch: 'Tilauta',
            mobile: '7061786138',
          },
          {
            admissionNo: 'NEV1362/26',
            name: 'Ansh Yadav',
            className: 'Nursery',
            section: 'B',
            gender: 'M',
            fatherName: 'Punanjay yadav',
            villageMatch: 'Chandpur',
            mobile: '9006450076',
          },
          {
            admissionNo: 'NEV1361/26',
            name: 'Areyan Yadav',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Punanjay yadav',
            villageMatch: 'Chandpur',
            mobile: '9006450076',
          },
          {
            admissionNo: 'NEV1383/26',
            name: 'Balbeer kumar yadav',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Brajesh Yadav',
            villageMatch: 'Chandpur',
            mobile: '9525477418',
          },
          {
            admissionNo: 'NEV1379/26',
            name: 'Manya Kumari',
            className: 'Nursery',
            section: 'B',
            gender: 'F',
            fatherName: 'Munna Yadav',
            villageMatch: 'Chandpur',
            mobile: '7654624177',
          },
          {
            admissionNo: 'NEV1345/26',
            name: 'Shiva Kumar',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Umesh yadav',
            villageMatch: 'Chandpur',
            mobile: '8178391497',
          },
          {
            admissionNo: 'NEV1346/26',
            name: 'Shivam Kumar',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Umesh Yadav',
            villageMatch: 'Chandpur',
            mobile: '8178391497',
          },
          {
            admissionNo: 'NEV1423/26',
            name: 'Aaliya perveen',
            className: 'Nursery',
            section: 'A',
            gender: 'F',
            fatherName: 'Rijwan Ahmad',
            villageMatch: 'Chandpur',
            mobile: '8969405991',
          },
          {
            admissionNo: 'NEV1424/26',
            name: 'Yusuf Muhammad',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Rijwan Ahmad',
            villageMatch: 'Chandpur',
            mobile: '7762057199',
          },
          {
            admissionNo: 'NEV824/22',
            name: 'Aditya Raj',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Shree Bhagwan Ram',
            villageMatch: 'Siswan',
            mobile: '9798025326',
          },
          {
            admissionNo: 'NEV1296/25',
            name: 'Shubham Kumar',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'ShreeBhagwan Ram',
            villageMatch: 'Siswan',
            mobile: '9661314681',
          },
          {
            admissionNo: 'NEV1355/26',
            name: 'Adarsh Thakur',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Shailesh Thakur',
            villageMatch: 'Siswan',
            mobile: '9102928588',
          },
        ],
      },
      {
        seedPrefix: 'stu-jr37942',
        routeObj: jr37942Route,
        fallbackRouteId: jr37942Route?.id || 'rot-jr37942',
        fallbackRouteCode: 'Jr/3794/2',
        members: [
          {
            admissionNo: 'NEV1184/25',
            name: 'Anshik Kumar',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Mukesh Kumar Ram',
            villageMatch: 'Devpura Mathiya',
            mobile: '9142646364',
          },
          {
            admissionNo: 'NEV1031/24',
            name: 'Anubhav Bharti',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Deepak Kumar Bharti',
            villageMatch: 'Devpura Mathiya',
            mobile: '9939992433',
          },
          {
            admissionNo: 'NEV1004/24',
            name: 'Aryan Kumar',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Mukesh Kumar Ram',
            villageMatch: 'Devpura Mathiya',
            mobile: '9142646364',
          },
          {
            admissionNo: 'NEV1326/25',
            name: 'Glow Kumari',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Pramod Kumar Singh',
            villageMatch: 'Devpura',
            mobile: '9852154172',
          },
          {
            admissionNo: 'NEV993/24',
            name: 'Sagar Kumar Bharti',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Ravindra Bharti',
            villageMatch: 'Tesuwar Mathiya',
            mobile: '6207291949',
          },
          {
            admissionNo: 'NEV1113/24',
            name: 'Iwanka',
            className: 'UKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Chandra Bhushan Singh',
            villageMatch: 'Tesuwar Mathiya',
            mobile: '9507507253',
          },
          {
            admissionNo: 'NEV1137/24',
            name: 'Aarya Kashyap',
            className: 'LKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Bhim Kumar Singh',
            villageMatch: 'Tesuwar Mathiya',
            mobile: '8521503366',
          },
          {
            admissionNo: 'NEV1060/24',
            name: 'Akansha Kumari',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Munna Kumar Singh',
            villageMatch: 'Jamanpura',
            mobile: '6366262163',
          },
          {
            admissionNo: 'NEV1250/25',
            name: 'Anmol Kumar Dubey',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Tuntun Dubey',
            villageMatch: 'Jamanpura',
            mobile: '8092663588',
          },
          {
            admissionNo: 'NEV1123/24',
            name: 'Jitesh Kumar',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Jitendra Kumar',
            villageMatch: 'Baliya Kothi',
            mobile: '9771778884',
          },
          {
            admissionNo: 'NEV851/22',
            name: 'Shruti Kumari',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Dharmendra Kumar',
            villageMatch: 'Baliya Kothi',
            mobile: '7254854519',
          },
          {
            admissionNo: 'NEV1459/26',
            name: 'Priyanshi Kumari',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Devpura',
            mobile: '',
          },
        ],
      },
      {
        seedPrefix: 'stu-jr37931',
        routeObj: jr37931Route,
        fallbackRouteId: jr37931Route?.id || 'rot-jr37931',
        fallbackRouteCode: 'Jr/3793/1',
        members: [
          {
            admissionNo: 'NEV994/24',
            name: 'Ravi Ranjan Kumar',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Umesh Yadav',
            villageMatch: 'Bhar Ke Mathiya',
            mobile: '9546272990',
          },
          {
            admissionNo: 'NEV1170/25',
            name: 'Arohi Kumari',
            className: 'Class II',
            section: 'B',
            gender: 'F',
            fatherName: 'Ramesh Kumar Yadav',
            villageMatch: 'Bhar Ke Mathiya',
            mobile: '9546272990',
          },
          {
            admissionNo: 'NEV1169/25',
            name: 'Arush Kumar',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Ramesh Yadav',
            villageMatch: 'Bhar Ke Mathiya',
            mobile: '9546272990',
          },
          {
            admissionNo: 'NEV1092/24',
            name: 'Ansh Kumar',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Dinesh Yadav',
            villageMatch: 'Khajuwan',
            mobile: '9893398864',
          },
          {
            admissionNo: 'NEV863/22',
            name: 'Om Kumar Bharti',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Arun Kumar Bharti',
            villageMatch: 'Chiraiya Mathiya',
            mobile: '9818982403',
          },
          {
            admissionNo: 'NEV849/22',
            name: 'Amarnath Yadav',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Manoj Yadav',
            villageMatch: 'Bangare Ke Bari',
            mobile: '6353198684',
          },
          {
            admissionNo: 'NEV885/23',
            name: 'Rudra Pratap Singh',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Shailendra Singh',
            villageMatch: 'Bangare Ke Bari',
            mobile: '9563683282',
          },
          {
            admissionNo: 'NEV972/24',
            name: 'Sital Kumari',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Rakesh Kumar',
            villageMatch: 'Bangare Ke Bari',
            mobile: '8757482001',
          },
          {
            admissionNo: 'NEV1421/26',
            name: 'Aman kumar singh',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Brajesh kumar singh',
            villageMatch: 'Bangare Ke Bari',
            mobile: '8235262668',
          },
          {
            admissionNo: 'NEV1447/26',
            name: 'Tejas Kumar',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Bangare Ke Bari',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Nishchay',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Chainpur',
            mobile: '',
          },
        ],
      },
      {
        seedPrefix: 'stu-jr37932',
        routeObj: jr37932Route,
        fallbackRouteId: 'rot-jr37932',
        fallbackRouteCode: 'Jr/3793/2',
        members: [
          {
            admissionNo: '1405/26',
            name: 'Aaira naaz',
            className: 'UKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Zishan Ahmad',
            villageMatch: 'Chainpur',
            mobile: '9122360468',
          },
          {
            admissionNo: 'NEV1058/24',
            name: 'Aarohi Kumari',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Mukesh Kumar Yadav',
            villageMatch: 'Chainpur',
            mobile: '9939723884',
          },
          {
            admissionNo: 'NEV991/24',
            name: 'Ansh Yadav',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Ishwar Dev Yadav',
            villageMatch: 'Chainpur',
            mobile: '9129353540',
          },
          {
            admissionNo: 'NEV576/18',
            name: 'Anshuman Kumar Soni',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Deepak Kumar Soni',
            villageMatch: 'Chainpur',
            mobile: '8083355052',
          },
          {
            admissionNo: 'NEV1083/24',
            name: 'Aradhya Kumari',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Ishwar Chaudhary',
            villageMatch: 'Chainpur',
            mobile: '6200483494',
          },
          {
            admissionNo: 'NEV1303/25',
            name: 'Aradhya Kumari',
            className: 'LKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Chandan kumar',
            villageMatch: 'Chainpur',
            mobile: '9939365738',
          },
          {
            admissionNo: 'NEV871/22',
            name: 'Babu Rajpal Kumar Yadav',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Dinesh Kumar Yadav',
            villageMatch: 'Chainpur',
            mobile: '9661034490',
          },
          {
            admissionNo: '1390/26',
            name: 'Kavya kumari',
            className: 'Playgroup',
            section: 'A',
            gender: 'F',
            fatherName: 'Kunadan kumar',
            villageMatch: 'Chainpur',
            mobile: '9264429534',
          },
          {
            admissionNo: 'NEV861/22',
            name: 'Md. Faruk Raja',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Kitabuddin',
            villageMatch: 'Chainpur',
            mobile: '8515831937',
          },
          {
            admissionNo: 'NEV1139/24',
            name: 'Nityam Kumar',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Abhimanyu Kumar',
            villageMatch: 'Chainpur',
            mobile: '7042029493',
          },
          {
            admissionNo: 'NEV1261/25',
            name: 'Radhika Kumari',
            className: 'LKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Deepak Kumar',
            villageMatch: 'Chainpur',
            mobile: '9199487330',
          },
          {
            admissionNo: '1391/26',
            name: 'Raja Babu',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Ranjit kumar',
            villageMatch: 'Chainpur',
            mobile: '8539012552',
          },
          {
            admissionNo: 'NEV1036/24',
            name: 'Raunak Kumar',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Ranjan Kumar Prasad',
            villageMatch: 'Chainpur',
            mobile: '6200292988',
          },
          {
            admissionNo: '1333/25',
            name: 'Shreyanshi kumari gupta',
            className: 'Nursery',
            section: 'A',
            gender: 'F',
            fatherName: 'Amit Gupta',
            villageMatch: 'Chainpur',
            mobile: '7488840907',
          },
          {
            admissionNo: 'NEV1059/24',
            name: 'Tejswi Yadav',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Mukesh Kumar Yadav',
            villageMatch: 'Chainpur',
            mobile: '9939723884',
          },
          {
            admissionNo: 'NEV1091/24',
            name: 'Yuvraj Yuvraj Gupta',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Jay Prakash Gupta',
            villageMatch: 'Chainpur',
            mobile: '7631507576',
          },
        ],
      },
      {
        seedPrefix: 'stu-jrximo1',
        routeObj: jrXimo1Route,
        fallbackRouteId: 'rot-1793120194793',
        fallbackRouteCode: 'Jr/XIMO/1',
        members: [
          {
            admissionNo: 'NEV999/24',
            name: 'Adarsh Kumar',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Chandan Kumar Singh',
            villageMatch: 'Baghauna',
            mobile: '8809415045',
          },
          {
            admissionNo: 'NEV1000/24',
            name: 'Aditya Kumar',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Chandan Kumar Singh',
            villageMatch: 'Baghauna',
            mobile: '8809415045',
          },
          {
            admissionNo: 'NEV1174/25',
            name: 'Aryan Kumar Singh',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Krishna Singh',
            villageMatch: 'Baghauna',
            mobile: '8789906422',
          },
          {
            admissionNo: 'NEV1141/24',
            name: 'Divyam Raj',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Chandan Kumar Singh',
            villageMatch: 'Baghauna',
            mobile: '8102619522',
          },
          {
            admissionNo: 'NEV998/24',
            name: 'Nishu Kumari',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Chandan Kumar Singh',
            villageMatch: 'Baghauna',
            mobile: '8809415045',
          },
          {
            admissionNo: 'NEV1319/25',
            name: 'Shafiq Ali',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Seyajul Din Ali',
            villageMatch: 'Baghauna',
            mobile: '9940449357',
          },
          {
            admissionNo: 'NEV1460/26',
            name: 'M D Hamza',
            className: 'Nursery',
            section: 'B',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Baghauna',
            mobile: '',
          },
          {
            admissionNo: 'NEV1028/24',
            name: 'Akash Pratap Singh',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Sujit Kumar Singh',
            villageMatch: 'Suwahi',
            mobile: '7091039055',
          },
          {
            admissionNo: 'NEV1302/25',
            name: 'Akriti Kumari Singh',
            className: 'Class II',
            section: 'A',
            gender: 'F',
            fatherName: 'Abhishek Kishor Singh',
            villageMatch: 'Suwahi',
            mobile: '7256092342',
          },
          {
            admissionNo: 'NEV1301/25',
            name: 'Anshika Kumari Singh',
            className: 'UKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Abhishek Kishor Singh',
            villageMatch: 'Suwahi',
            mobile: '7256092342',
          },
          {
            admissionNo: 'NEV734/21',
            name: 'Aryan Kumar',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Kausalendra Tiwari',
            villageMatch: 'Suwahi',
            mobile: '8877703640',
          },
          {
            admissionNo: 'NEV1280/25',
            name: 'Bir Pratap Singh',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Dhananjay Singh',
            villageMatch: 'Suwahi',
            mobile: '7858090100',
          },
          {
            admissionNo: 'NEV918/23',
            name: 'Shaurya',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Nagendra Kumar',
            villageMatch: 'Suwahi',
            mobile: '9973730672',
          },
          {
            admissionNo: 'NEV1254/25',
            name: 'Shivansh Kumar Singh',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Chandan Kumar Singh',
            villageMatch: 'Suwahi',
            mobile: '8228068965',
          },
          {
            admissionNo: 'NEV1191/25',
            name: 'Angad Kumar',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Krishna Kumar Mahto',
            villageMatch: 'Nonya Patti',
            mobile: '8235224548',
          },
          {
            admissionNo: 'NEV1100/24',
            name: 'Raj Lakshmi',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Shyam Nandan Dubey',
            villageMatch: 'Nonya Patti',
            mobile: '6204956103',
          },
          {
            admissionNo: 'NEV771/21',
            name: 'Rudra Kumar Dubey',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Shyam Nandan Dubey',
            villageMatch: 'Nonya Patti',
            mobile: '9708454376',
          },
          {
            admissionNo: 'NEV1427/26',
            name: 'Sneha Kumari',
            className: 'Nursery',
            section: 'A',
            gender: 'F',
            fatherName: 'Sonu Dubey',
            villageMatch: 'Nonya Patti',
            mobile: '7378015105',
          },
          {
            admissionNo: 'NEV1426/26',
            name: 'Aditya Kumar',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Sonu Dubey',
            villageMatch: 'Nonya Patti',
            mobile: '7378015105',
          },
          {
            admissionNo: 'NEV1458/26',
            name: 'Vijay lakshmi',
            className: 'LKG',
            section: 'A',
            gender: 'F',
            fatherName: 'kanhya Sarma',
            villageMatch: 'Nonya Patti',
            mobile: '7369008411',
          },
          {
            admissionNo: 'NEV1462/26',
            name: 'Saneha Sahi',
            className: 'Playgroup',
            section: '',
            gender: 'F',
            fatherName: 'Sandip Sahi',
            villageMatch: 'Nonya Patti',
            mobile: '9031148615',
          },
        ],
      },
      {
        seedPrefix: 'stu-jrximo2',
        routeObj: jrXimo2Route,
        fallbackRouteId: 'rot-jrximo2',
        fallbackRouteCode: 'Jr/XIMO/2',
        members: [
          {
            admissionNo: 'NEV847/22',
            name: 'Abhimanyu Kumar Giri',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Prem Kumar Giri',
            villageMatch: 'Bawandih',
            mobile: '8271229867',
          },
          {
            admissionNo: '1389/26',
            name: 'Adarsh kumar',
            className: 'Nursery',
            section: 'B',
            gender: 'M',
            fatherName: 'Pappu giri',
            villageMatch: 'Bawandih',
            mobile: '6207848908',
          },
          {
            admissionNo: 'NEV1275/25',
            name: 'Aditi Kumari',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: 'Deepak Kumar Giri',
            villageMatch: 'Bawandih',
            mobile: '6201634667',
          },
          {
            admissionNo: 'NEV758/21',
            name: 'Alok Kumar Giri',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Upendra Kumar Giri',
            villageMatch: 'Bawandih',
            mobile: '9955718355',
          },
          {
            admissionNo: 'NEV977/24',
            name: 'Paridhi Kumari',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Raju Giri',
            villageMatch: 'Bawandih',
            mobile: '7632928311',
          },
          {
            admissionNo: 'NEV1131/24',
            name: 'Prince Kumar',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Jitendra Kumar',
            villageMatch: 'Bawandih',
            mobile: '7321991096',
          },
          {
            admissionNo: 'NEV854/22',
            name: 'Raunak Kumar Giri',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Pankaj Giri',
            villageMatch: 'Bawandih',
            mobile: '7041568107',
          },
          {
            admissionNo: 'NEV962/23',
            name: 'Raunak Kumar Giri',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Shyam Narayan Giri',
            villageMatch: 'Bawandih',
            mobile: '9162828606',
          },
          {
            admissionNo: 'NEV888/23',
            name: 'Rishabh Kumar Giri',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Raju Giri',
            villageMatch: 'Bawandih',
            mobile: '7632928311',
          },
          {
            admissionNo: 'NEV886/23',
            name: 'Rudransh Puri',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Keshri Nandan Puri',
            villageMatch: 'Bawandih',
            mobile: '8809966437',
          },
          {
            admissionNo: '1369/26',
            name: 'Shiva Kumar',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Subash kumar',
            villageMatch: 'Bawandih',
            mobile: '8292271046',
          },
          {
            admissionNo: 'NEV1209/25',
            name: 'Shivansh Kumar',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Shashi Bhushan Kumar',
            villageMatch: 'Bawandih',
            mobile: '7759932333',
          },
          {
            admissionNo: 'NEV966/23',
            name: 'Shlok Kumar Giri',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Upendra Kumar Giri',
            villageMatch: 'Bawandih',
            mobile: '9955718355',
          },
          {
            admissionNo: 'NEV1154/25',
            name: 'Supriya Kumari',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Shailendra kumar Giri',
            villageMatch: 'Bawandih',
            mobile: '9097414527',
          },
          {
            admissionNo: 'NEV1451/26',
            name: 'Rishabh Kumar Giri',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Bawandih',
            mobile: '',
          },
          {
            admissionNo: 'NEV1404/26',
            name: 'Shivansh Kumar',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Bawandih',
            mobile: '',
          },
          {
            admissionNo: 'NEV1455/26',
            name: 'Shivansh Giri',
            className: 'Nursery',
            section: 'B',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Bawandih',
            mobile: '',
          },
          {
            admissionNo: 'NEV1294/25',
            name: 'Utkarshh Sharma',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Saturdhan Sharma',
            villageMatch: 'Baliya Kothi',
            mobile: '8335944506',
          },
          {
            admissionNo: 'NEV1295/25',
            name: 'Nishakarsh Sharma',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Saturdhan Sharma',
            villageMatch: 'Baliya Kothi',
            mobile: '8335944506',
          },
        ],
      },
      {
        seedPrefix: 'stu-jrxylo2',
        routeObj: jrXylo2Route,
        fallbackRouteId: 'rot-jrxylo2',
        fallbackRouteCode: 'Jr/XYLO/2',
        members: [
          {
            admissionNo: 'NEV1127/24',
            name: 'Shreeshti Upadhyay',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Pankaj Kumar Upadhyay',
            villageMatch: 'Morwan',
            mobile: '6386332243',
          },
          {
            admissionNo: 'NEV1054/24',
            name: 'Ashmi Dubey',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Pankaj Kumar Dubey',
            villageMatch: 'Ghurghat',
            mobile: '9162845688',
          },
          {
            admissionNo: 'NEV1055/24',
            name: 'Ayansh Dubey',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Pankaj Kumar Dubey',
            villageMatch: 'Ghurghat',
            mobile: '9162845688',
          },
          {
            admissionNo: 'NEV1267/25',
            name: 'Nitya Sharma',
            className: 'Class II',
            section: 'B',
            gender: 'F',
            fatherName: 'Dipak Sharma',
            villageMatch: 'Ghurghat Mathiya',
            mobile: '6204282277',
          },
          {
            admissionNo: 'NEV1271/25',
            name: 'palak kumari',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Surajmal Prasad Gupta',
            villageMatch: 'Ghurghat',
            mobile: '9102045842',
          },
          {
            admissionNo: 'NEV1120/24',
            name: 'Pratik Kumar',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Sunil Prasad',
            villageMatch: 'Ghurghat',
            mobile: '9771049985',
          },
          {
            admissionNo: 'NEV1203/25',
            name: 'Rishiranjan Kumar Thakur',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Shailendra Kumar Thakur',
            villageMatch: 'Ghurghat',
            mobile: '7488951568',
          },
          {
            admissionNo: 'NEV1299/25',
            name: 'Sakshi Kumari',
            className: 'Class II',
            section: 'A',
            gender: 'F',
            fatherName: 'Mukesh kumar',
            villageMatch: 'Ghurghat',
            mobile: '7761836311',
          },
          {
            admissionNo: 'NEV1289/25',
            name: 'Shashank Shekhar',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Pankaj Kumar Dubey',
            villageMatch: 'Ghurghat',
            mobile: '9546605502',
          },
          {
            admissionNo: 'NEV1204/25',
            name: 'Srishtee Kumari',
            className: 'LKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Shailendra kumar thakur',
            villageMatch: 'Ghurghat',
            mobile: '7488951568',
          },
          {
            admissionNo: 'NEV1070/24',
            name: 'Sundaram Kumar Tiwari',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'Balendra Tiwari',
            villageMatch: 'Ghurghat',
            mobile: '9631158714',
          },
          {
            admissionNo: 'NEV1188/25',
            name: 'Roshni Saini',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Arjun Bhagat',
            villageMatch: 'Mubarakhpur',
            mobile: '7880469258',
          },
          {
            admissionNo: '',
            name: 'Ansh',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Chainpur',
            mobile: '',
          },
        ],
      },
      {
        seedPrefix: 'stu-jr71753',
        routeObj: jr71753Route,
        fallbackRouteId: 'rot-jr71753',
        fallbackRouteCode: 'Jr/7175/3',
        members: [
          {
            admissionNo: 'NEV1277/25',
            name: 'Abhirudra Pandey',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Visvash Kumar Pandey',
            villageMatch: 'Birti',
            mobile: '9006922831',
          },
          {
            admissionNo: 'NEV1177/25',
            name: 'Anmol Kumar Yadav',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Dilip Kumar Yadav',
            villageMatch: 'Birti',
            mobile: '7464081569',
          },
          {
            admissionNo: 'NEV1167/25',
            name: 'Ansh Kumar',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Jalendra Yadav',
            villageMatch: 'Birti',
            mobile: '8092073820',
          },
          {
            admissionNo: '1368/26',
            name: 'Anshika Kumari',
            className: 'Nursery',
            section: 'B',
            gender: 'F',
            fatherName: 'Jalendra yadav',
            villageMatch: 'Birti',
            mobile: '8092073820',
          },
          {
            admissionNo: 'NEV1022/24',
            name: 'Daksh Kumar Upadhyay',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Dhananjay Upadhyay',
            villageMatch: 'Birti',
            mobile: '9507615371',
          },
          {
            admissionNo: 'NEV1166/25',
            name: 'Pallavi Kumari',
            className: 'Class II',
            section: 'B',
            gender: 'F',
            fatherName: 'Jalendra Yadav',
            villageMatch: 'Birti',
            mobile: '8092073820',
          },
          {
            admissionNo: 'NEV772/21',
            name: 'Priti Kumari',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Umesh Kumar Mahato',
            villageMatch: 'Birti',
            mobile: '9168062504',
          },
          {
            admissionNo: 'NEV996/24',
            name: 'Radha Kumari',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Rabindra Yadav',
            villageMatch: 'Birti',
            mobile: '7667725930',
          },
          {
            admissionNo: 'NEV1290/25',
            name: 'Radhika Kumari',
            className: 'LKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Dharmendra Baitha',
            villageMatch: 'Birti',
            mobile: '6005141711',
          },
          {
            admissionNo: 'NEV1027/24',
            name: 'Rudransh Pandey',
            className: 'Class I',
            section: 'B',
            gender: 'M',
            fatherName: 'Prakash Pandey',
            villageMatch: 'Birti',
            mobile: '9006922831',
          },
          {
            admissionNo: 'NEV914/23',
            name: 'Sahbaj Ansari',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Saheb Hussain Ansari',
            villageMatch: 'Birti',
            mobile: '7759950416',
          },
          {
            admissionNo: 'NEV773/21',
            name: 'Sibbu Kumari',
            className: 'Class IV',
            section: 'A',
            gender: 'F',
            fatherName: 'Munna Kumar Lal',
            villageMatch: 'Birti',
            mobile: '7319906928',
          },
          {
            admissionNo: 'NEV1189/25',
            name: 'Yash Kumar Mahto',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Rakesh Mahto',
            villageMatch: 'Birti',
            mobile: '9661876036',
          },
        ],
      },
      {
        seedPrefix: 'stu-jr71783',
        routeObj: jr71783Route,
        fallbackRouteId: 'rot-jr71783',
        fallbackRouteCode: 'Jr/7178/3',
        members: [
          {
            admissionNo: 'NEV1297/25',
            name: 'Ananya Kumari',
            className: 'Class IV',
            section: 'A',
            gender: 'F',
            fatherName: 'Kamlesh Tiwari',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '7856913202',
          },
          {
            admissionNo: 'NEV1288/25',
            name: 'Shivay Upadhyay',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Putus Kumar Upadhyay',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '6201221960',
          },
          {
            admissionNo: 'NEV1076/24',
            name: 'Vridhi Upadhyay',
            className: 'UKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Putush Upadhyay',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '8448550997',
          },
          {
            admissionNo: 'NEV820/22',
            name: 'Aryak Kumar Singh',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Pintu Kumar Singh',
            villageMatch: 'Mehdar',
            mobile: '9102130188',
          },
          {
            admissionNo: 'NEV819/22',
            name: 'Ayush Kumar Singh',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Pintu Kumar Singh',
            villageMatch: 'Mehdar',
            mobile: '9102130188',
          },
          {
            admissionNo: 'NEV1156/25',
            name: 'Kavya kumari',
            className: 'LKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Ajay kumar',
            villageMatch: 'Teliyadih',
            mobile: '9718780580',
          },
          {
            admissionNo: 'NEV1311/25',
            name: 'Arohi chaubey',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Dhananjay Chaubey',
            villageMatch: 'Birti',
            mobile: '9102278903',
          },
          {
            admissionNo: 'NEV1360/26',
            name: 'Rani pandey',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Hemant Pandey',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '8409567628',
          },
          {
            admissionNo: '',
            name: 'Ankit Kumar',
            className: '',
            section: '',
            gender: 'M',
            fatherName: 'Manoj Kumar Yadav',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '',
          },
          {
            admissionNo: '',
            name: 'Rinki',
            className: 'Class IV',
            section: '',
            gender: 'F',
            fatherName: 'Manoj Kumar Yadav',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '',
          },
          {
            admissionNo: 'NEV1310/25',
            name: 'Aashi Bhardwaj',
            className: 'Class II',
            section: 'A',
            gender: 'F',
            fatherName: 'Avinash Chandra Upadhyay',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '7004160068',
          },
          {
            admissionNo: 'NEV1309/25',
            name: 'Shreyanss Bhardwaj',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Avinash Chandra Upadhyay',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '7004160068',
          },
          {
            admissionNo: 'NEV1264/25',
            name: 'Abhiraj Kumar',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Ramesh Pandey',
            villageMatch: 'Banpura -Banpura ke Tola- Birti Pandey Tola',
            mobile: '7870849789',
          },
        ],
      },
      {
        seedPrefix: 'stu-jroplo2',
        routeObj: jrOplo2Route,
        fallbackRouteId: 'rot-jroplo2',
        fallbackRouteCode: 'Jr/OPLO/2',
        members: [
          {
            admissionNo: 'NEV810/22',
            name: 'Dewansh Kashyap',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Dinesh Kumar Tiwari',
            villageMatch: 'Mubarakhpur',
            mobile: '6200870688',
          },
          {
            admissionNo: 'NEV1388/26',
            name: 'Ashish kumar',
            className: 'Nursery',
            section: 'B',
            gender: 'M',
            fatherName: 'Vijay shankar mallah',
            villageMatch: 'Pipra (Ramgarh)',
            mobile: '7542095293',
          },
          {
            admissionNo: 'NEV811/22',
            name: 'Priyanshu Kumar',
            className: 'Class III',
            section: 'B',
            gender: 'M',
            fatherName: 'Chandra Prakash Ojha',
            villageMatch: 'Pipra (Ramgarh)',
            mobile: '8873493952',
          },
          {
            admissionNo: 'NEV801/22',
            name: 'Shri Ganesh',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'Girdhar Tripathi',
            villageMatch: 'Pipra (Ramgarh)',
            mobile: '9162846953',
          },
          {
            admissionNo: 'NEV1008/24',
            name: 'Shri Ganeshwar',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Giridhar Tripathi',
            villageMatch: 'Pipra (Ramgarh)',
            mobile: '8581975537',
          },
          {
            admissionNo: 'NEV1088/24',
            name: 'Srishti Sahani',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Vijay Shankar Mallah',
            villageMatch: 'Pipra (Ramgarh)',
            mobile: '9631219760',
          },
          {
            admissionNo: 'NEV1079/24',
            name: 'Abhinandan Singh',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Anshuman Singh',
            villageMatch: 'Ramgarh',
            mobile: '7479737100',
          },
          {
            admissionNo: 'NEV1016/24',
            name: 'Adarsh Kumar Mishra',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Arun Kumar Mishra',
            villageMatch: 'Ramgarh',
            mobile: '7654037383',
          },
          {
            admissionNo: 'NEV959/23',
            name: 'Aniket Kumar Sah',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Raj Kishor Sah',
            villageMatch: 'Ramgarh',
            mobile: '9128688808',
          },
          {
            admissionNo: 'NEV1395/26',
            name: 'Ansh kumar',
            className: 'LKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Dinesh sah',
            villageMatch: 'Ramgarh',
            mobile: '9708371562',
          },
          {
            admissionNo: 'NEV1118/24',
            name: 'Anshika Kumari',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Abhishek Kumar',
            villageMatch: 'Ramgarh',
            mobile: '8000080411',
          },
          {
            admissionNo: 'NEV1416/26',
            name: 'Ayansh Chaurasiya',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Ram Babu Chaurasiya',
            villageMatch: 'Ramgarh',
            mobile: '9801026260',
          },
          {
            admissionNo: 'NEV1102/24',
            name: 'Arpit Kumar Chaurasiya',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Ram Babu Chaurasiya',
            villageMatch: 'Ramgarh',
            mobile: '9801026260',
          },
          {
            admissionNo: 'NEV1394/26',
            name: 'Ayush kumar',
            className: 'LKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Munna sah',
            villageMatch: 'Ramgarh',
            mobile: '8207356386',
          },
          {
            admissionNo: 'NEV1081/24',
            name: 'Ayushman Bhardwaj',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Raj Kishor Sharma',
            villageMatch: 'Ramgarh',
            mobile: '9973561075',
          },
          {
            admissionNo: 'NEV1077/24',
            name: 'Ayushvardhan Singh',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Vikas Singh',
            villageMatch: 'Ramgarh',
            mobile: '9122321321',
          },
          {
            admissionNo: 'NEV1293/25',
            name: 'Deepak Kumar Gupta',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'Ramlal Sah',
            villageMatch: 'Ramgarh',
            mobile: '7352504929',
          },
          {
            admissionNo: 'NEV781/21',
            name: 'Jay Shankar',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Vijay Shankar Mallah',
            villageMatch: 'Ramgarh',
            mobile: '9631219760',
          },
          {
            admissionNo: 'NEV955/23',
            name: 'Jaya Kumari',
            className: 'Class II',
            section: 'B',
            gender: 'F',
            fatherName: 'Raju Sah',
            villageMatch: 'Ramgarh',
            mobile: '9525465635',
          },
          {
            admissionNo: 'NEV836/22',
            name: 'Kavyansh Kaushik',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'Kulmani Kaushik',
            villageMatch: 'Ramgarh',
            mobile: '9955605919',
          },
          {
            admissionNo: 'NEV960/23',
            name: 'Krishu Kumar',
            className: 'Class II',
            section: 'B',
            gender: 'M',
            fatherName: 'Raj Kishor Sah',
            villageMatch: 'Ramgarh',
            mobile: '9525465635',
          },
          {
            admissionNo: 'NEV1146/24',
            name: 'Manya Kumari',
            className: 'UKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Ravi Shankar Upadhyay',
            villageMatch: 'Ramgarh',
            mobile: '8084422118',
          },
          {
            admissionNo: 'NEV1061/24',
            name: 'Minakshi Kumari',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Vinit Kumar',
            villageMatch: 'Ramgarh',
            mobile: '9576459532',
          },
          {
            admissionNo: 'NEV1107/24',
            name: 'Mohini Kumari',
            className: 'Class II',
            section: 'A',
            gender: 'F',
            fatherName: 'Aswani Kumar Mishra',
            villageMatch: 'Ramgarh',
            mobile: '7481906310',
          },
          {
            admissionNo: 'NEV1017/24',
            name: 'Mohit Kumar Mishra',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Aswani Kumar Mishra',
            villageMatch: 'Ramgarh',
            mobile: '7481906310',
          },
          {
            admissionNo: 'NEV957/23',
            name: 'Rani Kumari',
            className: 'Class I',
            section: 'A',
            gender: 'F',
            fatherName: 'Raj Kumar Sah',
            villageMatch: 'Ramgarh',
            mobile: '9128688808',
          },
          {
            admissionNo: 'NEV733/21',
            name: 'Ratik Kumar',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Ravishankar Upadhayay',
            villageMatch: 'Ramgarh',
            mobile: '7367947460',
          },
          {
            admissionNo: 'NEV958/23',
            name: 'Ravi Kumar',
            className: 'Class II',
            section: 'A',
            gender: 'M',
            fatherName: 'Raj Kumar Sah',
            villageMatch: 'Ramgarh',
            mobile: '9525465635',
          },
          {
            admissionNo: 'NEV759/21',
            name: 'Riddhish Ranjit',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Kumar Aprajit',
            villageMatch: 'Ramgarh',
            mobile: '9507403424',
          },
          {
            admissionNo: 'NEV826/22',
            name: 'RishiKant Singh',
            className: 'Class IV',
            section: 'A',
            gender: 'M',
            fatherName: 'Krishna Kant Singh',
            villageMatch: 'Ramgarh',
            mobile: '7739511460',
          },
          {
            admissionNo: 'NEV956/23',
            name: 'Riya Kumari',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Raju Sah',
            villageMatch: 'Ramgarh',
            mobile: '9128688808',
          },
          {
            admissionNo: 'NEV1190/25',
            name: 'Samir Kumar',
            className: 'UKG',
            section: 'B',
            gender: 'M',
            fatherName: 'Anil Kumar Thakur',
            villageMatch: 'Ramgarh',
            mobile: '8207697740',
          },
          {
            admissionNo: 'NEV1145/24',
            name: 'Shanvi Gupta',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Arjun Kumar Prasad',
            villageMatch: 'Ramgarh',
            mobile: '7091931486',
          },
          {
            admissionNo: 'NEV1411/26',
            name: 'Anushika Kumari',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Kamlesh yadav',
            villageMatch: 'Ramgarh',
            mobile: '9931169429',
          },
          {
            admissionNo: 'NEV1097/24',
            name: 'Shreyansh Kaushik',
            className: 'UKG',
            section: 'A',
            gender: 'M',
            fatherName: 'Kulmani Kaushik',
            villageMatch: 'Ramgarh',
            mobile: '9199704211',
          },
          {
            admissionNo: 'NEV1082/24',
            name: 'Shrishti Bhardwaj',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: 'Raj Kishor Sharma',
            villageMatch: 'Ramgarh',
            mobile: '9973561075',
          },
          {
            admissionNo: 'NEV1135/24',
            name: 'Siddhi Kumari',
            className: 'UKG',
            section: 'B',
            gender: 'F',
            fatherName: 'Om Prakash Upadhyay',
            villageMatch: 'Ramgarh',
            mobile: '7209933863',
          },
          {
            admissionNo: 'NEV1062/24',
            name: 'Sonakshi Kumari',
            className: 'Class II',
            section: 'A',
            gender: 'F',
            fatherName: 'Vinit Kumar',
            villageMatch: 'Ramgarh',
            mobile: '9576459532',
          },
          {
            admissionNo: 'NEV936/23',
            name: 'Anshika Kumari',
            className: 'Class II',
            section: 'B',
            gender: 'F',
            fatherName: 'Jitendra Kumar Yadav',
            villageMatch: 'Nagai',
            mobile: '7761922378',
          },
          {
            admissionNo: 'NEV935/23',
            name: 'Pratigya Kumari Yadav',
            className: 'Class III',
            section: 'B',
            gender: 'F',
            fatherName: 'Jitendra Kumar Yadav',
            villageMatch: 'Nagai',
            mobile: '7761922378',
          },
          {
            admissionNo: 'NEV1321/25',
            name: 'Vedansh kumar Singh',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Krishankant signh',
            villageMatch: 'Ramgarh',
            mobile: '7739511460',
          },
          {
            admissionNo: 'NEV1419/26',
            name: 'Pramit kumar Tiwari',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Pramod Tiwari',
            villageMatch: 'Mubarakhpur',
            mobile: '7654821819',
          },
          {
            admissionNo: 'NEV1418/26',
            name: 'Aarohi kumari',
            className: 'Class III',
            section: 'A',
            gender: 'F',
            fatherName: 'Pramod Tiwari',
            villageMatch: 'Mubarakhpur',
            mobile: '7654821819',
          },
          {
            admissionNo: 'NEV1308/25',
            name: 'Aradhya Tiwari',
            className: 'UKG',
            section: 'A',
            gender: 'F',
            fatherName: 'Rahul kumar Tiwari',
            villageMatch: 'Mubarakhpur',
            mobile: '7250499292',
          },
          {
            admissionNo: '',
            name: 'Shidarth Singh',
            className: 'Class IV',
            section: '',
            gender: 'M',
            fatherName: '',
            villageMatch: 'Mubarakhpur',
            mobile: '',
          },
          {
            admissionNo: 'NEV1268/25',
            name: 'Pratik Kumar',
            className: 'Class III',
            section: 'A',
            gender: 'M',
            fatherName: 'Nitesh Kumar',
            villageMatch: 'Chainpur',
            mobile: '8083332670',
          },
          {
            admissionNo: 'NEV1434/26',
            name: 'Ritesh Kumar',
            className: 'Class I',
            section: 'A',
            gender: 'M',
            fatherName: 'Rambachan Chaursiya',
            villageMatch: 'Ramgarh',
            mobile: '9973098657',
          },
          {
            admissionNo: 'NEV1435/26',
            name: 'Aditya Kumar',
            className: 'Nursery',
            section: 'A',
            gender: 'M',
            fatherName: 'Kamlesh Yadav',
            villageMatch: 'Ramgarh',
            mobile: '9931169429',
          },
          {
            admissionNo: 'NEV1453/26',
            name: 'Soniya Kumari',
            className: 'Class I',
            section: 'B',
            gender: 'F',
            fatherName: '',
            villageMatch: 'Ramgarh',
            mobile: '',
          },
        ],
      },
    ];

    let changed = false;
    const todayStr = new Date().toISOString().split('T')[0];

    // Ensure default System Users (including Principal, Senior & Junior Attendance Incharge and Assistants) exist and Principal role/campus stay intact
    for (const defUser of initialSystemUsers) {
      if (this.explicitlyDeletedIds.has(defUser.id)) continue;
      const existingUser = this.systemUsers.find(
        u =>
          u.id === defUser.id ||
          u.username.trim().toLowerCase() === defUser.username.trim().toLowerCase()
      );
      if (!existingUser) {
        this.systemUsers.push({ ...defUser });
        changed = true;
      } else if (defUser.role === 'Principal') {
        if (existingUser.role !== 'Principal' || existingUser.campus !== 'All Campuses') {
          existingUser.role = 'Principal';
          existingUser.campus = 'All Campuses';
          changed = true;
        }
      }
    }

    // Deduplicate any accidental duplicate route codes (e.g. duplicate Sr/3794/1)
    const seenRouteCodes = new Set<string>();
    const dedupedRoutes = this.routes.filter(r => {
      const key = normalizeCode(r.code);
      if (seenRouteCodes.has(key)) return false;
      seenRouteCodes.add(key);
      return true;
    });
    if (dedupedRoutes.length !== this.routes.length) {
      this.routes = dedupedRoutes;
      changed = true;
    }

    // Rectify village "Old school" monthly charges to ₹0 (Zero) across Village Master, Routes, Members, and Invoices
    for (const vil of this.villages) {
      if (normalizeVillage(vil.name) === 'old school') {
        if (vil.monthlyRate !== 0) {
          vil.monthlyRate = 0;
          changed = true;
        }
        if (Array.isArray(vil.stops)) {
          for (const stp of vil.stops) {
            if (Number(stp.fee) !== 0) {
              stp.fee = 0;
              changed = true;
            }
          }
        }
      }
    }
    for (const rt of this.routes) {
      if (Array.isArray(rt.stops)) {
        for (const stp of rt.stops) {
          if (
            normalizeVillage(stp.name || '') === 'old school' ||
            normalizeVillage((stp as any).villageName || '') === 'old school'
          ) {
            if (Number(stp.fee) !== 0) {
              stp.fee = 0;
              changed = true;
            }
          }
        }
      }
    }

    // Also ensure all existing students have their campus aligned with Playgroup-IV -> Jr, V-X -> Sr, normalized NEV admissionNo prefix, and Old school students have ₹0 fee
    for (const st of this.students) {
      const rawAdm = String(st.admissionNo || '').trim();
      if (/^\d+\/\d+$/.test(rawAdm)) {
        st.admissionNo = `NEV${rawAdm}`;
        changed = true;
      }
      if ((st.memberType || 'Student').toLowerCase() === 'student') {
        const expectedCampus = this.inferCampusFromClass(st.class, st.campus || 'Sr');
        if (st.campus !== expectedCampus) {
          st.campus = expectedCampus;
          changed = true;
        }
      }
      if (!st.villageId && st.villageName) {
        const matchedVil = findMatchingVillage(st.villageName);
        if (matchedVil) {
          const firstStop = matchedVil.stops?.[0];
          st.villageId = matchedVil.id;
          st.villageName = matchedVil.name;
          if (!st.pickupDropStopId && firstStop) {
            st.pickupDropStopId = firstStop.id;
            st.pickupDropStopName = firstStop.name;
            st.morningStopId = firstStop.id;
            st.morningStopName = firstStop.name;
            st.eveningStopId = firstStop.id;
            st.eveningStopName = firstStop.name;
            st.monthlyFee =
              firstStop.fee !== undefined && firstStop.fee !== null
                ? Number(firstStop.fee)
                : matchedVil.monthlyRate !== undefined && matchedVil.monthlyRate !== null
                ? Number(matchedVil.monthlyRate)
                : Number(st.monthlyFee ?? 0);
          }
          changed = true;
        }
      }
      if (
        normalizeVillage(st.villageName || '') === 'old school' ||
        normalizeVillage(st.pickupDropStopName || '') === 'old school'
      ) {
        if (Number(st.monthlyFee) !== 0) {
          st.monthlyFee = 0;
          changed = true;
        }
        const remainingDue = this.invoices
          .filter(inv => inv.studentId === st.id && inv.status !== 'Paid')
          .reduce((sum, inv) => sum + (Number(inv.balanceDue) || 0), 0);
        if (Number(st.balanceDue) !== remainingDue) {
          st.balanceDue = remainingDue;
          changed = true;
        }
      }
    }

    // Ensure every route has stops, stopIds, and stopNames synced from its villages
    for (const r of this.routes) {
      if (!Array.isArray(r.stops) || r.stops.length === 0 || !Array.isArray(r.stopIds) || r.stopIds.length === 0) {
        const routeVillages = this.villages.filter(
          v =>
            (Array.isArray(r.villageIds) && r.villageIds.includes(v.id)) ||
            (Array.isArray(r.villageNames) &&
              r.villageNames.some(vn => normalizeVillage(vn) === normalizeVillage(v.name)))
        );
        if (routeVillages.length > 0) {
          const derivedStops = routeVillages.flatMap(v => v.stops || []);
          if (derivedStops.length > 0) {
            r.stops = derivedStops;
            r.stopIds = derivedStops.map(st => st.id);
            r.stopNames = derivedStops.map(st => st.name);
            changed = true;
          }
        }
      }
    }

    // Only seed initial members when the database has zero members; NEVER overwrite user-edited route assignments on existing live data
    if (shouldBootstrapInitialSeed) {
      for (const batch of routeSeedBatches) {
        const targetRouteId = batch.routeObj?.id || batch.fallbackRouteId;
        const targetRouteCode = batch.routeObj?.code || batch.fallbackRouteCode;
        for (let i = 0; i < batch.members.length; i++) {
          const item = batch.members[i];
          const deterministicId = `${batch.seedPrefix}-${i + 1}`;
          const matchedVil = findMatchingVillage(item.villageMatch);
          const firstStop = matchedVil?.stops?.[0];
          const villageId = matchedVil?.id || '';
          const villageName = matchedVil?.name || item.villageMatch;
          const stopId = firstStop?.id || '';
          const stopName = firstStop?.name || villageName;
          const rawFee =
            normalizeVillage(villageName) === 'old school'
              ? 0
              : firstStop?.fee !== undefined && firstStop?.fee !== null
              ? Number(firstStop.fee)
              : matchedVil?.monthlyRate !== undefined && matchedVil?.monthlyRate !== null
              ? Number(matchedVil.monthlyRate)
              : 800;
          const fee = isNaN(rawFee) ? 0 : Math.max(0, rawFee);

          const inferredCampus = this.inferCampusFromClass(
            item.className,
            batch.routeObj?.campus || 'Sr'
          );

          const rawSeedAdm = String(item.admissionNo || '').trim();
          const normalizedSeedAdm = /^\d+\/\d+$/.test(rawSeedAdm) ? `NEV${rawSeedAdm}` : rawSeedAdm;

          const newStudent: StudentMember = {
            id: deterministicId,
            admissionNo: normalizedSeedAdm,
            name: item.name,
            profilePhoto: '',
            memberType: 'Student',
            class: item.className,
            section: item.section || 'A',
            gender: item.gender,
            campus: inferredCampus,
            academicSession: this.config.currentAcademicSession || '2026-2027',
            fatherName: item.fatherName,
            mobile: item.mobile,
            address: villageName,
            routeId: targetRouteId,
            routeCode: targetRouteCode,
            villageId,
            villageName,
            pickupDropStopId: stopId,
            pickupDropStopName: stopName,
            morningStopId: stopId,
            morningStopName: stopName,
            eveningStopId: stopId,
            eveningStopName: stopName,
            serviceType: 'both',
            transportStatus: 'Active',
            emergencyContact: item.emergencyContact || item.mobile,
            monthlyFee: fee,
            concessionAmount: 0,
            balanceDue: 0,
            joiningDate: todayStr,
            documents: [],
            specialHistory: [],
            version: 1,
          };

          this.students.push(newStudent);
          this.ensureAutoFeeForMember(newStudent);
          changed = true;
        }
      }
    }

    // One-time idempotent migration for Vehicle 0626->2073, MAXIMO->7022, and new Vehicle 0626 (XYLO Trip 1 + Katokhar/Teghra/Mohammadpur -> Trip 1, XYLO Trip 2 -> Trip 2)
    if (
      (!this.isGoogleConfigured || this.hasHydratedFromSheets) &&
      this.students.length > 0 &&
      !(this.config as any).appliedVehicle2073_7022_0626Shift_v1
    ) {
      // 1. Vehicle 2073 (renamed from old 0626, veh-1793009334623)
      const rtSr2073_1 = this.routes.find(r => r.id === 'rot-1793104600020');
      if (rtSr2073_1) {
        rtSr2073_1.code = 'Sr/2073/1';
        rtSr2073_1.vehicleId = 'veh-1793009334623';
        rtSr2073_1.vehicleNumber = '2073';
        rtSr2073_1.vehicleLast4 = '2073';
        for (const s of this.students) {
          if (s.routeId === rtSr2073_1.id) {
            s.routeCode = 'Sr/2073/1';
          }
        }
      }
      const rtJr2073_2 = this.routes.find(r => r.id === 'rot-1793010433329');
      if (rtJr2073_2) {
        rtJr2073_2.code = 'Jr/2073/2';
        rtJr2073_2.vehicleId = 'veh-1793009334623';
        rtJr2073_2.vehicleNumber = '2073';
        rtJr2073_2.vehicleLast4 = '2073';
        for (const s of this.students) {
          if (s.routeId === rtJr2073_2.id) {
            s.routeCode = 'Jr/2073/2';
          }
        }
      }

      // 2. Vehicle 7022 (renamed from MAXIMO, veh-1793009480244)
      const rtJr7022_1 = this.routes.find(r => r.id === 'rot-1793120194793');
      if (rtJr7022_1) {
        rtJr7022_1.code = 'Jr/7022/1';
        rtJr7022_1.vehicleId = 'veh-1793009480244';
        rtJr7022_1.vehicleNumber = '7022';
        rtJr7022_1.vehicleLast4 = '7022';
        for (const s of this.students) {
          if (
            s.routeId === 'rot-1793120194793' ||
            s.routeId === 'rot-jrximo1' ||
            normalizeCode(s.routeCode || '') === 'jrximo1' ||
            normalizeCode(s.routeCode || '') === 'jrmaximo1'
          ) {
            s.routeId = rtJr7022_1.id;
            s.routeCode = 'Jr/7022/1';
          }
        }
      }
      const rtJr7022_2 = this.routes.find(r => r.id === 'rot-1793120806527');
      if (rtJr7022_2) {
        rtJr7022_2.code = 'Jr/7022/2';
        rtJr7022_2.vehicleId = 'veh-1793009480244';
        rtJr7022_2.vehicleNumber = '7022';
        rtJr7022_2.vehicleLast4 = '7022';
        for (const s of this.students) {
          if (
            s.routeId === 'rot-1793120806527' ||
            s.routeId === 'rot-jrximo2' ||
            normalizeCode(s.routeCode || '') === 'jrximo2' ||
            normalizeCode(s.routeCode || '') === 'jrmaximo2'
          ) {
            s.routeId = rtJr7022_2.id;
            s.routeCode = 'Jr/7022/2';
          }
        }
      }
      // Remove bogus auto-seeded duplicate routes rot-jrximo1 / rot-jrximo2 / rot-jrxylo2
      for (const bogusId of ['rot-jrximo1', 'rot-jrximo2', 'rot-jrxylo2']) {
        this.explicitlyDeletedIds.add(bogusId);
      }
      this.routes = this.routes.filter(
        r => !['rot-jrximo1', 'rot-jrximo2', 'rot-jrxylo2'].includes(r.id)
      );

      // 3. New Vehicle 0626 (veh-1794979466774) — 1st Trip (Sr/0626/1, rot-1794981011297)
      const newVeh0626 = this.vehicles.find(
        v => v.id === 'veh-1794979466774' || v.registrationNumber === '0626'
      );
      const rtNewSr0626_1 = this.routes.find(
        r =>
          r.id === 'rot-1794981011297' ||
          (newVeh0626 && r.vehicleId === newVeh0626.id && Number(r.tripNumber) === 1)
      );
      if (rtNewSr0626_1) {
        rtNewSr0626_1.code = 'Sr/0626/1';
        rtNewSr0626_1.vehicleNumber = '0626';
        rtNewSr0626_1.vehicleLast4 = '0626';
        rtNewSr0626_1.active = true;

        const targetShiftVillages = new Set(['katokhar', 'teghra', 'mohammadpur']);
        for (const s of this.students) {
          const isXylo1Member =
            s.routeId === 'rot-1793104832357' ||
            normalizeCode(s.routeCode || '') === 'srxylo1';
          const isKtmVillageMember = targetShiftVillages.has(
            normalizeVillage(s.villageName || '')
          );
          if (isXylo1Member || isKtmVillageMember) {
            s.routeId = rtNewSr0626_1.id;
            s.routeCode = 'Sr/0626/1';
          }
        }

        // Remove Katokhar, Teghra, and Mohammadpur from Sr/OPLO/1 (rot-1793104522784) so they belong cleanly to Sr/0626/1
        const rtSrOplo1 = this.routes.find(r => r.id === 'rot-1793104522784');
        if (rtSrOplo1) {
          const ktmVilIds = new Set(
            this.villages
              .filter(v => targetShiftVillages.has(normalizeVillage(v.name)))
              .map(v => v.id)
          );
          const ktmStopIds = new Set(
            this.villages
              .filter(v => targetShiftVillages.has(normalizeVillage(v.name)))
              .flatMap(v => (v.stops || []).map(st => st.id))
          );
          rtSrOplo1.villageIds = (rtSrOplo1.villageIds || []).filter(id => !ktmVilIds.has(id));
          rtSrOplo1.villageNames = (rtSrOplo1.villageNames || []).filter(
            vn => !targetShiftVillages.has(normalizeVillage(vn))
          );
          rtSrOplo1.stops = (rtSrOplo1.stops || []).filter(
            st =>
              !ktmStopIds.has(st.id) &&
              !targetShiftVillages.has(normalizeVillage((st as any).villageName || st.name || ''))
          );
          rtSrOplo1.stopIds = (rtSrOplo1.stopIds || []).filter(id => !ktmStopIds.has(id));
          rtSrOplo1.stopNames = rtSrOplo1.stops.map(st => st.name);
        }
      }

      // 4. New Vehicle 0626 (veh-1794979466774) — 2nd Trip (Jr/0626/2, rot-1794981144024)
      const rtNewJr0626_2 = this.routes.find(
        r =>
          r.id === 'rot-1794981144024' ||
          (newVeh0626 && r.vehicleId === newVeh0626.id && Number(r.tripNumber) === 2)
      );
      if (rtNewJr0626_2) {
        rtNewJr0626_2.code = 'Jr/0626/2';
        rtNewJr0626_2.vehicleNumber = '0626';
        rtNewJr0626_2.vehicleLast4 = '0626';
        rtNewJr0626_2.active = true;

        for (const s of this.students) {
          const isXylo2Member =
            s.routeId === 'rot-1793120996145' ||
            s.routeId === 'rot-jrxylo2' ||
            normalizeCode(s.routeCode || '') === 'jrxylo2';
          if (isXylo2Member) {
            s.routeId = rtNewJr0626_2.id;
            s.routeCode = 'Jr/0626/2';
          }
        }
      }

      // Mark retired 0-member XYLO routes inactive so they don't hijack village auto-matching
      for (const oldXyloId of ['rot-1793104832357', 'rot-1793120996145']) {
        const oldXyloRt = this.routes.find(r => r.id === oldXyloId);
        if (oldXyloRt) {
          const remaining = this.students.filter(
            s => s.routeId === oldXyloRt.id && s.transportStatus !== 'Left'
          ).length;
          if (remaining === 0) {
            oldXyloRt.active = false;
          }
        }
      }

      // 5. Sync >= 2026-11-18 Daily_Trips labels for 2073 & 7022 and ensure 2026-11-18 Daily_Trips exist for new 0626 routes
      for (const trp of this.trips) {
        if (trp.date >= '2026-11-18') {
          if (trp.routeId === 'rot-1793104600020') {
            trp.routeName = 'Sr/2073/1';
            trp.vehicleNumber = '2073';
            trp.vehicleId = 'veh-1793009334623';
          } else if (trp.routeId === 'rot-1793010433329') {
            trp.routeName = 'Jr/2073/2';
            trp.vehicleNumber = '2073';
            trp.vehicleId = 'veh-1793009334623';
          } else if (trp.routeId === 'rot-1793120194793') {
            trp.routeName = 'Jr/7022/1';
            trp.vehicleNumber = '7022';
            trp.vehicleId = 'veh-1793009480244';
          } else if (trp.routeId === 'rot-1793120806527') {
            trp.routeName = 'Jr/7022/2';
            trp.vehicleNumber = '7022';
            trp.vehicleId = 'veh-1793009480244';
            trp.rosterCount = this.students.filter(
              s => s.routeId === 'rot-1793120806527' && s.transportStatus !== 'Left'
            ).length;
          } else if (trp.routeId === 'rot-1793104522784') {
            trp.rosterCount = this.students.filter(
              s => s.routeId === 'rot-1793104522784' && s.transportStatus !== 'Left'
            ).length;
          }
        }
      }

      const activeTripDates = Array.from(
        new Set(this.trips.filter(t => t.date >= '2026-11-18').map(t => t.date))
      );
      for (const dtStr of activeTripDates) {
        for (const newRt of [rtNewSr0626_1, rtNewJr0626_2]) {
          if (!newRt) continue;
          const exists = this.trips.some(t => t.date === dtStr && t.routeId === newRt.id);
          if (!exists) {
            const rosterLen = this.students.filter(
              s => s.routeId === newRt.id && s.transportStatus !== 'Left'
            ).length;
            this.trips.push({
              id: `dt-${newRt.id}-${dtStr}`,
              date: dtStr,
              campus: newRt.campus,
              routeId: newRt.id,
              routeName: newRt.code,
              vehicleId: newRt.vehicleId,
              vehicleNumber: newRt.vehicleNumber,
              driverName: newVeh0626?.assignedDriverName || 'Assigned Driver',
              helperName: newVeh0626?.assignedHelperName,
              tripNumber: newRt.tripNumber,
              shiftName: `Trip ${newRt.tripNumber} — ${newRt.code}`,
              status: 'Ready',
              rosterCount: rosterLen,
              presentCount: 0,
              absentCount: 0,
              mismatchCount: 0,
              plannedStartTime: newRt.tripNumber === 1 ? '06:40 AM' : '07:45 AM',
              plannedEndTime: newRt.tripNumber === 1 ? '07:30 AM' : '08:30 AM',
            });
          }
        }
      }

      (this.config as any).appliedVehicle2073_7022_0626Shift_v1 = true;
      changed = true;
    }

    // Keep all vehicleId-linked Expenses, Log Book entries, Fuel Advances, Maintenance, Assignments, Vouchers & Route Trips aligned with current Vehicle Master registrationNumber
    if (!this.isGoogleConfigured || this.hasHydratedFromSheets) {
      const vehById = new Map<string, Vehicle>();
      for (const v of this.vehicles) {
        if (v.id && v.registrationNumber) vehById.set(v.id, v);
      }
      const routeById = new Map<string, Route>();
      for (const r of this.routes) {
        if (r.id) routeById.set(r.id, r);
      }

      const expVoucherSyncMap = new Map<string, string>();
      for (const exp of this.expenses) {
        if (exp.vehicleNumber !== 'General' && exp.vehicleId && vehById.has(exp.vehicleId)) {
          const targetReg = vehById.get(exp.vehicleId)!.registrationNumber;
          if (exp.vehicleNumber !== targetReg) {
            exp.vehicleNumber = targetReg;
            changed = true;
          }
          if (exp.expenseNo) expVoucherSyncMap.set(`JV-${exp.expenseNo}`, targetReg);
          if (exp.voucherId) expVoucherSyncMap.set(exp.voucherId, targetReg);
        }
      }

      for (const vch of this.vouchers) {
        const expectedCostCenter =
          expVoucherSyncMap.get(vch.id) || expVoucherSyncMap.get(vch.voucherNo);
        if (expectedCostCenter && Array.isArray(vch.lines)) {
          for (const line of vch.lines) {
            if (line.debit > 0 && line.costCenter !== expectedCostCenter) {
              line.costCenter = expectedCostCenter;
              changed = true;
            }
          }
        }
      }

      for (const log of this.odometerLogs) {
        if (log.vehicleId && vehById.has(log.vehicleId)) {
          const targetReg = vehById.get(log.vehicleId)!.registrationNumber;
          if (log.vehicleNumber !== targetReg) {
            log.vehicleNumber = targetReg;
            changed = true;
          }
        }
      }

      for (const fa of this.fuelAdvances) {
        if (fa.vehicleId && vehById.has(fa.vehicleId)) {
          const targetReg = vehById.get(fa.vehicleId)!.registrationNumber;
          if (fa.vehicleNumber !== targetReg) {
            fa.vehicleNumber = targetReg;
            changed = true;
          }
        }
      }

      for (const m of this.maintenance) {
        if (m.vehicleId && vehById.has(m.vehicleId)) {
          const targetReg = vehById.get(m.vehicleId)!.registrationNumber;
          if (m.vehicleNumber !== targetReg) {
            m.vehicleNumber = targetReg;
            changed = true;
          }
        }
      }

      for (const va of this.vehicleAssignments) {
        if (va.vehicleId && vehById.has(va.vehicleId)) {
          const targetReg = vehById.get(va.vehicleId)!.registrationNumber;
          if (va.vehicleNumber !== targetReg) {
            va.vehicleNumber = targetReg;
            changed = true;
          }
        }
      }

      for (const trp of this.trips) {
        const rt = trp.routeId ? routeById.get(trp.routeId) : undefined;
        if (rt && rt.vehicleId && vehById.has(rt.vehicleId)) {
          const targetReg = vehById.get(rt.vehicleId)!.registrationNumber;
          if (trp.vehicleNumber !== targetReg || trp.routeName !== rt.code || trp.vehicleId !== rt.vehicleId) {
            trp.vehicleId = rt.vehicleId;
            trp.vehicleNumber = targetReg;
            trp.routeName = rt.code;
            changed = true;
          }
        } else if (trp.vehicleId && vehById.has(trp.vehicleId)) {
          const targetReg = vehById.get(trp.vehicleId)!.registrationNumber;
          if (trp.vehicleNumber !== targetReg) {
            trp.vehicleNumber = targetReg;
            changed = true;
          }
        }
      }
    }

    // One-time idempotent restoration of Riddhi Krishna's (NEV837/22, stu-sr71751-9) 02-11-2026 fee receipt after Google Sheets hydration
    if (
      (this.isGoogleConfigured ? this.hasHydratedFromSheets : true) &&
      !this.config.restoredRiddhi261102LiveSynced
    ) {
      const riddhiStu = this.students.find(
        s =>
          s.id === 'stu-sr71751-9' ||
          String(s.admissionNo || '').trim().toUpperCase() === 'NEV837/22'
      );
      if (riddhiStu) {
        const hasExistingRiddhiReceipt = this.receipts.some(
          r =>
            r.studentId === riddhiStu.id ||
            String(r.admissionNo || '').trim().toUpperCase() === 'NEV837/22'
        );
        if (
          !hasExistingRiddhiReceipt &&
          !this.explicitlyDeletedIds.has('rec-1793600100001') &&
          !this.explicitlyDeletedIds.has('REC-2611-0001')
        ) {
          const usedRecNos = new Set(this.receipts.map(r => String(r.receiptNo || '').trim()));
          let targetRecNo = 'REC-2611-0001';
          if (usedRecNos.has(targetRecNo)) {
            let seq = 1;
            while (usedRecNos.has(`REC-2611-${seq.toString().padStart(4, '0')}`)) seq++;
            targetRecNo = `REC-2611-${seq.toString().padStart(4, '0')}`;
          }
          const feeAmt = Math.max(0, (Number(riddhiStu.monthlyFee) || 650) - (Number(riddhiStu.concessionAmount) || 0));
          const restoredReceipt: FeeReceipt = {
            id: 'rec-1793600100001',
            receiptNo: targetRecNo,
            date: '2026-11-02',
            studentId: riddhiStu.id,
            admissionNo: riddhiStu.admissionNo || 'NEV837/22',
            studentName: riddhiStu.name || 'Riddhi Krishna',
            campus: 'Sr',
            amount: feeAmt,
            discountAmount: 0,
            lateFine: 0,
            lateFineAmount: 0,
            lateFineWaiver: 0,
            balanceDueBefore: feeAmt,
            balanceDueAfter: 0,
            feeBreakupDescription: 'Transport Fee (2026-11)',
            advanceLiabilityAmount: 0,
            paymentMode: 'UPI',
            referenceNo: '',
            receivedBy: 'Transport Assistant (Sr Campus)',
            remarks: 'Transport Fee (2026-11) — Received on 02-11-2026',
          };
          this.receipts.unshift(restoredReceipt);
          const novInv = this.invoices.find(
            i => i.studentId === riddhiStu.id && i.month === '2026-11'
          );
          if (novInv) {
            novInv.paidAmount = novInv.netAmount;
            novInv.balanceDue = 0;
            novInv.status = 'Paid';
          }
          riddhiStu.balanceDue = 0;
        }
        this.config.restoredRiddhi261102LiveSynced = true;
        changed = true;
      }
    }

    // One-time idempotent restoration of Anmol Kumar Dubey's (NEV1250/25, stu-jr37942-9) 12-11-2026 fee receipt (collided on REC-2611-0047 during sync)
    if (
      (this.isGoogleConfigured ? this.hasHydratedFromSheets : true) &&
      !(this.config as any).restoredAnmolDubey261112LiveSynced
    ) {
      const anmolStu = this.students.find(
        s =>
          s.id === 'stu-jr37942-9' ||
          String(s.admissionNo || '').trim().toUpperCase() === 'NEV1250/25'
      );
      if (anmolStu) {
        const hasNovReceipt = this.receipts.some(
          r =>
            (r.studentId === anmolStu.id ||
              String(r.admissionNo || '').trim().toUpperCase() === 'NEV1250/25') &&
            (String(r.date || '').startsWith('2026-11') ||
              String(r.feeBreakupDescription || '').includes('2026-11'))
        );
        if (!hasNovReceipt && !this.explicitlyDeletedIds.has('rec-1794458820001')) {
          const usedRecNos = new Set(this.receipts.map(r => String(r.receiptNo || '').trim()));
          let maxNovSeq = 0;
          for (const rNo of usedRecNos) {
            if (rNo.startsWith('REC-2611-')) {
              const parsed = parseInt(rNo.slice('REC-2611-'.length), 10);
              if (!isNaN(parsed) && parsed > maxNovSeq) maxNovSeq = parsed;
            }
          }
          let seq = Math.max(195, maxNovSeq + 1);
          let targetRecNo = `REC-2611-${seq.toString().padStart(4, '0')}`;
          while (usedRecNos.has(targetRecNo) || this.explicitlyDeletedIds.has(targetRecNo)) {
            seq++;
            targetRecNo = `REC-2611-${seq.toString().padStart(4, '0')}`;
          }

          const novInv = this.invoices.find(
            i =>
              (i.studentId === anmolStu.id ||
                String(i.admissionNo || '').trim().toUpperCase() === 'NEV1250/25') &&
              i.month === '2026-11'
          );
          const feeAmt = novInv
            ? Math.max(0, Number(novInv.netAmount ?? novInv.baseFee) || 575)
            : Math.max(0, (Number(anmolStu.monthlyFee) || 575) - (Number(anmolStu.concessionAmount) || 0));

          const restoredAnmolReceipt: FeeReceipt = {
            id: 'rec-1794458820001',
            receiptNo: targetRecNo,
            date: '2026-11-12',
            studentId: anmolStu.id,
            admissionNo: anmolStu.admissionNo || 'NEV1250/25',
            studentName: anmolStu.name || 'Anmol Kumar Dubey',
            campus: 'Jr',
            amount: feeAmt,
            discountAmount: 0,
            lateFine: 0,
            lateFineAmount: 0,
            lateFineWaiver: 100,
            balanceDueBefore: feeAmt,
            balanceDueAfter: 0,
            feeBreakupDescription:
              'Transport Fee (2026-11) (Late Fine ₹100 Discounted by Transport Assistant)',
            advanceLiabilityAmount: 0,
            paymentMode: 'Cash',
            referenceNo: '',
            receivedBy: 'Transport Assistant (Jr Campus)',
            remarks:
              'Transport Fee (2026-11) (Late Fine ₹100 Discounted by Transport Assistant) — Restored from printed receipt REC-2611-0047',
          };

          // Insert in chronological order (after Dec receipts, near Nov 12 receipts)
          const insertIdx = this.receipts.findIndex(r => String(r.date || '') <= '2026-11-12');
          if (insertIdx >= 0) {
            this.receipts.splice(insertIdx, 0, restoredAnmolReceipt);
          } else {
            this.receipts.push(restoredAnmolReceipt);
          }

          if (novInv) {
            novInv.paidAmount = novInv.netAmount;
            novInv.balanceDue = 0;
            novInv.status = 'Paid';
          }

          // Reconcile Anmol's December receipt (REC-2612-0321) running balances so ledger matches ₹0 balance
          const decRec = this.receipts.find(
            r =>
              r.studentId === anmolStu.id &&
              r.receiptNo === 'REC-2612-0321' &&
              Number(r.balanceDueBefore) === 1150 &&
              Number(r.balanceDueAfter) === 575
          );
          if (decRec) {
            decRec.balanceDueBefore = 575;
            decRec.balanceDueAfter = 0;
          }

          const anmolInvs = this.invoices.filter(i => i.studentId === anmolStu.id);
          anmolStu.balanceDue =
            anmolInvs.length > 0
              ? anmolInvs
                  .filter(i => i.status !== 'Paid')
                  .reduce((sum, i) => sum + (Number(i.balanceDue) || 0), 0)
              : 0;
        }
        (this.config as any).restoredAnmolDubey261112LiveSynced = true;
        changed = true;
      }
    }

    // One-time placement fix if rec-1794458820001 sits ahead of Dec receipts
    const anmolRestoredIdx = this.receipts.findIndex(r => r.id === 'rec-1794458820001');
    if (
      anmolRestoredIdx >= 0 &&
      this.receipts.some((r, i) => i > anmolRestoredIdx && String(r.date || '') > '2026-11-12')
    ) {
      const [moved] = this.receipts.splice(anmolRestoredIdx, 1);
      const targetIdx = this.receipts.findIndex(r => String(r.date || '') <= '2026-11-12');
      if (targetIdx >= 0) {
        this.receipts.splice(targetIdx, 0, moved);
      } else {
        this.receipts.push(moved);
      }
      changed = true;
    }

    if (this.purgeOctober2026AppliedFeesAndSyncBalances()) {
      changed = true;
    }
    if (this.runAutoFirstOfMonthBillingIfDue()) {
      changed = true;
    }

    if (this.normalizeExpenseHeadsOrder()) {
      changed = true;
    }

    if (
      (!this.isGoogleConfigured || this.hasHydratedFromSheets) &&
      !(this.config as any).clearedTrialWarningLetters20261117_v3
    ) {
      if (this.warningLetters.length > 0) {
        for (const wl of this.warningLetters) {
          if (wl?.id) this.explicitlyDeletedIds.add(String(wl.id).trim());
        }
        this.warningLetters = [];
      }
      (this.config as any).clearedTrialWarningLetters20261117 = true;
      (this.config as any).clearedTrialWarningLetters20261117_v2 = true;
      (this.config as any).clearedTrialWarningLetters20261117_v3 = true;
      changed = true;
    }

    for (const delKey of Array.from(this.explicitlyDeletedIds)) {
      if (/^WL-\d{4}-/i.test(delKey)) {
        this.explicitlyDeletedIds.delete(delKey);
        changed = true;
      }
    }

    if (changed) {
      this.rebuildScheduledServices();
      this.saveLocalSnapshot();
    }
    return changed;
  }

  private syncPreviousDuesInvoiceForStudent(
    student: StudentMember,
    rawAmount?: number,
    rawRemarks?: string
  ) {
    if (rawAmount === undefined || rawAmount === null || isNaN(Number(rawAmount))) {
      return;
    }
    const amount = Math.max(0, Number(rawAmount) || 0);
    const cleanRemarks = (rawRemarks ?? student.previousDuesRemarks ?? '').trim();
    const headLabel = cleanRemarks
      ? `Previous Dues (${cleanRemarks})`
      : 'Previous Dues (Old Software)';
    const key = `PREV-DUES-${student.id}`;

    const existingInv = this.invoices.find(
      inv =>
        inv.studentId === student.id &&
        (inv.idempotencyKey === key || inv.month.toLowerCase().startsWith('previous dues'))
    );

    if (amount > 0) {
      student.previousDues = amount;
      student.previousDuesRemarks = cleanRemarks || 'Old Software Arrears';
      if (existingInv) {
        existingInv.month = headLabel;
        existingInv.baseFee = amount;
        existingInv.netAmount = Math.max(0, amount - (Number(existingInv.concession) || 0));
        existingInv.balanceDue = Math.max(
          0,
          existingInv.netAmount - (Number(existingInv.paidAmount) || 0)
        );
        existingInv.status =
          existingInv.balanceDue <= 0
            ? 'Paid'
            : (Number(existingInv.paidAmount) || 0) > 0
            ? 'Partially Paid'
            : 'Unpaid';
      } else {
        const inv: FeeInvoice = {
          id: `inv-prev-${student.id}-${Date.now()}`,
          invoiceNo: `INV-PREV-${(this.invoices.length + 1).toString().padStart(4, '0')}`,
          studentId: student.id,
          admissionNo: student.admissionNo,
          studentName: student.name,
          month: headLabel,
          baseFee: amount,
          concession: 0,
          netAmount: amount,
          paidAmount: 0,
          balanceDue: amount,
          status: 'Unpaid',
          dueDate: new Date().toISOString().split('T')[0],
          idempotencyKey: key,
        };
        this.invoices.unshift(inv);
      }
    } else {
      student.previousDues = 0;
      student.previousDuesRemarks = '';
      if (existingInv && (Number(existingInv.paidAmount) || 0) === 0) {
        this.invoices = this.invoices.filter(i => i.id !== existingInv.id);
      }
    }

    student.balanceDue = this.invoices
      .filter(inv => inv.studentId === student.id && inv.status !== 'Paid')
      .reduce((sum, inv) => sum + (Number(inv.balanceDue) || 0), 0);
  }

  public async setStudentPreviousDues(
    studentId: string,
    amount: number,
    remarks?: string
  ): Promise<StudentMember> {
    return this.enqueueWrite(async () => {
      const student = this.students.find(s => s.id === studentId);
      if (!student) throw new Error('Member not found.');
      this.syncPreviousDuesInvoiceForStudent(student, amount, remarks);
      student.version = (student.version || 1) + 1;
      await this.internalSyncToGoogleSheets();
      return student;
    });
  }

  public async bulkSetPreviousDues(
    entries: { studentId: string; amount: number; remarks?: string }[]
  ): Promise<{ updatedCount: number; totalPreviousDuesAdded: number }> {
    return this.enqueueWrite(async () => {
      let updatedCount = 0;
      let totalPreviousDuesAdded = 0;
      for (const item of entries) {
        const student = this.students.find(s => s.id === item.studentId);
        if (!student) continue;
        const amt = Math.max(0, Number(item.amount) || 0);
        this.syncPreviousDuesInvoiceForStudent(student, amt, item.remarks);
        student.version = (student.version || 1) + 1;
        updatedCount++;
        totalPreviousDuesAdded += amt;
      }
      if (updatedCount > 0) {
        await this.internalSyncToGoogleSheets();
      }
      return { updatedCount, totalPreviousDuesAdded };
    });
  }

  public async saveStudent(data: Partial<StudentMember>): Promise<StudentMember> {
    return this.enqueueWrite(async () => {
      // Core identity checks (optional fields like admissionNo, profilePhoto, mobile, fatherName, section, address, documents are ignored if missing)
      if (!data.name || !data.name.trim()) {
        throw new Error('Member Full Name is mandatory.');
      }

      const matchedVil =
        this.villages.find(v => v.id === data.villageId) ||
        (data.villageName
          ? this.villages.find(
              v =>
                v.name.trim().toLowerCase() === data.villageName!.trim().toLowerCase() ||
                v.name.trim().toLowerCase().startsWith(data.villageName!.trim().toLowerCase())
            )
          : undefined);

      const resolvedVillageId = matchedVil?.id || data.villageId || '';
      const resolvedVillageName = matchedVil?.name || data.villageName?.trim() || '';

      if (this.villages.length === 0 || (!resolvedVillageId && !resolvedVillageName)) {
        throw new Error('Mandatory prerequisite record missing: Please select a valid Village from Village Master.');
      }

      const defaultStop = matchedVil?.stops?.[0];
      const stopId = data.pickupDropStopId || defaultStop?.id || '';
      const stopName =
        data.pickupDropStopName && data.pickupDropStopName.trim() && data.pickupDropStopName !== 'Assigned Stop'
          ? data.pickupDropStopName.trim()
          : defaultStop?.name || resolvedVillageName;

      // Resolve best matching Route for the student's Village / Stop, while always respecting explicit user route choices
      const autoMatchedRoute = this.findBestRouteForVillageOrStop(
        resolvedVillageId,
        resolvedVillageName,
        stopId,
        stopName,
        data.campus
      );
      const explicitRoute = this.routes.find(
        r => r.id === data.routeId || (data.routeCode && r.code === data.routeCode)
      );
      const resolvedRoute = explicitRoute || autoMatchedRoute;

      if (this.routes.length === 0 || (!resolvedRoute && !data.routeId && !data.routeCode?.trim())) {
        throw new Error('Mandatory prerequisite record missing: Please select a valid Assigned Route from Route Master.');
      }

      const defaultStopFee =
        defaultStop?.fee !== undefined && defaultStop?.fee !== null
          ? Number(defaultStop.fee)
          : matchedVil?.monthlyRate !== undefined && matchedVil?.monthlyRate !== null
          ? Number(matchedVil.monthlyRate)
          : 0;
      const resolvedFee =
        data.monthlyFee !== undefined &&
        data.monthlyFee !== null &&
        !isNaN(Number(data.monthlyFee)) &&
        Number(data.monthlyFee) >= 0
          ? Number(data.monthlyFee)
          : Math.max(0, defaultStopFee);

      const memberTypeStr = (data.memberType || 'Student').trim();
      const classStr = (data.class || 'Class I').trim();
      const sectionStr = (data.section || 'A').trim();
      const campusStr =
        memberTypeStr.toLowerCase() === 'student'
          ? this.inferCampusFromClass(classStr, (data.campus || resolvedRoute?.campus || 'Sr').trim())
          : (data.campus || resolvedRoute?.campus || 'Sr').trim();

      // Auto-register any custom Member Type, Campus, Class, or Section typed by the user
      if (memberTypeStr) {
        if (!this.memberTypesMaster.some(m => m.name.toLowerCase() === memberTypeStr.toLowerCase())) {
          this.memberTypesMaster.push({ id: `mt-${Date.now()}`, name: memberTypeStr });
        }
      }
      if (campusStr) {
        if (
          !this.campusesMaster.some(
            c => c.code.toLowerCase() === campusStr.toLowerCase() || c.name.toLowerCase() === campusStr.toLowerCase()
          )
        ) {
          this.campusesMaster.push({ id: `cmp-${Date.now()}`, name: campusStr, code: campusStr });
          this.config.campuses = [...this.campusesMaster];
        }
      }
      if (classStr) {
        if (!this.classesMaster.some(c => c.toLowerCase() === classStr.toLowerCase())) {
          this.classesMaster.push(classStr);
        }
      }
      if (sectionStr) {
        if (!this.sectionsMaster.some(s => s.toLowerCase() === sectionStr.toLowerCase())) {
          this.sectionsMaster.push(sectionStr);
        }
      }

      if (data.id) {
        const idx = this.students.findIndex(s => s.id === data.id);
        if (idx >= 0) {
          const existing = this.students[idx];
          const villageOrStopChanged =
            (resolvedVillageId && resolvedVillageId !== existing.villageId) ||
            (resolvedVillageName && resolvedVillageName !== existing.villageName) ||
            (stopId && stopId !== existing.pickupDropStopId) ||
            (stopName && stopName !== existing.pickupDropStopName);
          const routeExplicitlyChanged = Boolean(
            explicitRoute &&
              explicitRoute.id !== existing.routeId &&
              explicitRoute.code !== existing.routeCode
          );
          const existingRouteObj = this.routes.find(
            r => r.id === existing.routeId || r.code === existing.routeCode
          );
          const finalRoute = routeExplicitlyChanged
            ? explicitRoute
            : villageOrStopChanged
            ? autoMatchedRoute || explicitRoute || existingRouteObj
            : explicitRoute || existingRouteObj || autoMatchedRoute;

          const updated: StudentMember = {
            ...existing,
            ...data,
            name: data.name.trim(),
            admissionNo: (data.admissionNo ?? existing.admissionNo ?? '').trim(),
            profilePhoto: data.profilePhoto !== undefined ? data.profilePhoto : existing.profilePhoto,
            memberType: memberTypeStr,
            campus: campusStr,
            class: classStr,
            section: sectionStr,
            fatherName: (data.fatherName ?? existing.fatherName ?? '').trim(),
            mobile: (data.mobile ?? existing.mobile ?? '').trim(),
            address: (data.address ?? existing.address ?? resolvedVillageName).trim(),
            villageId: resolvedVillageId,
            villageName: resolvedVillageName,
            routeId: finalRoute ? finalRoute.id : data.routeId || existing.routeId,
            routeCode: finalRoute ? finalRoute.code : data.routeCode || existing.routeCode,
            pickupDropStopId: stopId,
            pickupDropStopName: stopName,
            morningStopId: stopId,
            morningStopName: stopName,
            eveningStopId: stopId,
            eveningStopName: stopName,
            monthlyFee: resolvedFee,
            concessionAmount: Number(data.concessionAmount ?? existing.concessionAmount ?? 0),
            previousDues:
              data.previousDues !== undefined
                ? Math.max(0, Number(data.previousDues) || 0)
                : existing.previousDues,
            previousDuesRemarks:
              data.previousDuesRemarks !== undefined
                ? data.previousDuesRemarks
                : existing.previousDuesRemarks,
            documents: data.documents !== undefined ? data.documents : existing.documents,
            specialHistory: data.specialHistory !== undefined ? data.specialHistory : existing.specialHistory,
            activePermissionLetter: data.activePermissionLetter !== undefined ? data.activePermissionLetter : existing.activePermissionLetter,
            version: existing.version + 1,
          };
          if (resolvedFee === 0) {
            this.invoices = this.invoices.filter(
              inv =>
                !(
                  inv.studentId === updated.id &&
                  (Number(inv.paidAmount) || 0) === 0 &&
                  !inv.idempotencyKey?.startsWith('PREV-DUES-') &&
                  !inv.month.toLowerCase().startsWith('previous dues')
                )
            );
            updated.balanceDue = this.invoices
              .filter(inv => inv.studentId === updated.id)
              .reduce((sum, inv) => sum + (Number(inv.balanceDue) || 0), 0);
          }
          this.students[idx] = updated;
          if (updated.transportStatus === 'Left') {
            const todayStr = new Date().toISOString().split('T')[0];
            if (!(updated as any).leavingDate) {
              (updated as any).leavingDate = todayStr;
            }
            const leavingMonth = String((updated as any).leavingDate || todayStr).slice(0, 7);
            this.invoices = this.invoices.filter(inv => {
              if (inv.studentId !== updated.id) return true;
              const key = String(inv.idempotencyKey || '').trim();
              const mStr = String(inv.month || '').trim();
              if (key.startsWith('PREV-DUES-') || mStr.toLowerCase().includes('previous dues')) return true;
              if ((Number(inv.paidAmount) || 0) > 0) return true;
              if (/^\d{4}-\d{2}$/.test(mStr) && mStr > leavingMonth) return false;
              return true;
            });
            updated.balanceDue = this.invoices
              .filter(inv => inv.studentId === updated.id && inv.status !== 'Paid')
              .reduce((sum, inv) => sum + (Number(inv.balanceDue) || 0), 0);
          } else {
            // Auto-calculate monthly fee for both Active and Suspended members
            this.ensureAutoFeeForMember(updated);
          }
          if (data.previousDues !== undefined) {
            this.syncPreviousDuesInvoiceForStudent(updated, data.previousDues, data.previousDuesRemarks);
          }
          this.rebuildScheduledServices();
          await this.internalSyncToGoogleSheets();
          return updated;
        }
      }

      const newStudent: StudentMember = {
        id: `stu-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        admissionNo: (data.admissionNo || '').trim(),
        name: data.name.trim(),
        profilePhoto: data.profilePhoto || '',
        memberType: memberTypeStr,
        class: classStr,
        section: sectionStr,
        gender: data.gender || 'M',
        campus: campusStr,
        academicSession: data.academicSession || this.config.currentAcademicSession || '2026-2027',
        fatherName: (data.fatherName || '').trim(),
        mobile: (data.mobile || '').trim(),
        address: (data.address || resolvedVillageName || '').trim(),
        routeId: resolvedRoute ? resolvedRoute.id : data.routeId || '',
        routeCode: resolvedRoute ? resolvedRoute.code : data.routeCode || '',
        villageId: resolvedVillageId,
        villageName: resolvedVillageName,
        pickupDropStopId: stopId,
        pickupDropStopName: stopName,
        morningStopId: stopId,
        morningStopName: stopName,
        eveningStopId: stopId,
        eveningStopName: stopName,
        serviceType: 'both',
        transportStatus: data.transportStatus || 'Active',
        statusReason: data.statusReason,
        emergencyContact: (data.emergencyContact || data.mobile || '').trim(),
        monthlyFee: resolvedFee,
        concessionAmount: Number(data.concessionAmount) || 0,
        previousDues: data.previousDues ? Math.max(0, Number(data.previousDues) || 0) : 0,
        previousDuesRemarks: data.previousDuesRemarks || '',
        balanceDue: Number(data.balanceDue) || 0,
        joiningDate: data.joiningDate || new Date().toISOString().split('T')[0],
        documents: data.documents || [],
        specialHistory: data.specialHistory || [],
        version: 1,
      };

      this.students.unshift(newStudent);
      // Auto-calculate monthly fee for both Active and Suspended members immediately upon creation
      this.ensureAutoFeeForMember(newStudent);
      if (data.previousDues && Number(data.previousDues) > 0) {
        this.syncPreviousDuesInvoiceForStudent(newStudent, data.previousDues, data.previousDuesRemarks);
      }
      this.rebuildScheduledServices();
      await this.internalSyncToGoogleSheets();
      return newStudent;
    });
  }

  public async deleteStudent(id: string) {
    return this.enqueueWrite(async () => {
      this.students = this.students.filter(s => s.id !== id);
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }

  public async reactivateMember(studentId: string, authorizedBy: string, reason: string): Promise<StudentMember> {
    return this.enqueueWrite(async () => {
      const student = this.students.find(s => s.id === studentId);
      if (!student) throw new Error('Member not found');
      const today = new Date().toISOString().split('T')[0];
      student.transportStatus = 'Active';
      student.statusReason = `Reactivated by ${authorizedBy} on ${today}. Reason: ${reason}`;
      student.pendingSuspensionRequest = undefined;
      const evt: SuspensionAndPermissionEvent = {
        id: `spc-${Date.now()}`,
        date: today,
        eventType: 'Revoked_Dues_Cleared',
        reason,
        authorizedBy,
        overdueAmountAtTime: student.balanceDue,
      };
      student.specialHistory = [evt, ...(student.specialHistory || [])];
      student.version += 1;
      await this.internalSyncToGoogleSheets();
      return student;
    });
  }

  public async grantPermissionLetter(
    studentId: string,
    payload: {
      allowedUntilDate: string;
      letterAttachment: string;
      letterFileName?: string;
      approvedBy: string;
      reason: string;
    }
  ): Promise<StudentMember> {
    return this.enqueueWrite(async () => {
      const student = this.students.find(s => s.id === studentId);
      if (!student) throw new Error('Member not found');
      const today = new Date().toISOString().split('T')[0];
      const defaultUntil = new Date(Date.now() + 15 * 86400000).toISOString().split('T')[0];
      const allowedUntil = payload.allowedUntilDate || defaultUntil;
      const attachmentData = payload.letterAttachment || 'Permission_Letter_Verified_In_Office';

      student.transportStatus = 'Active';
      student.statusReason = `Allowed with Permission Letter until ${allowedUntil} (${payload.reason || 'Approved'})`;
      student.pendingSuspensionRequest = undefined;
      student.activePermissionLetter = {
        allowedUntilDate: allowedUntil,
        letterAttachment: attachmentData,
        letterFileName: payload.letterFileName || 'Permission_Letter.pdf',
        approvedBy: payload.approvedBy || 'Admin',
        reason: payload.reason || 'Permission Granted',
        grantedAt: today,
      };
      const evt: SuspensionAndPermissionEvent = {
        id: `spc-${Date.now()}`,
        date: today,
        eventType: 'Revoked_Permission_Letter',
        reason: payload.reason,
        authorizedBy: payload.approvedBy || 'Admin',
        overdueAmountAtTime: student.balanceDue,
        allowedUntilDate: payload.allowedUntilDate,
        letterAttachment: payload.letterAttachment,
        letterFileName: payload.letterFileName || 'Permission_Letter.pdf',
      };
      student.specialHistory = [evt, ...(student.specialHistory || [])];
      // Also archive in member's documents
      student.documents = [
        {
          id: `doc-${Date.now()}`,
          type: 'Permission Letter',
          name: payload.letterFileName || `Permission_Letter_${today}.pdf`,
          fileData: payload.letterAttachment,
          uploadedAt: today,
        },
        ...(student.documents || []),
      ];
      student.version += 1;
      await this.internalSyncToGoogleSheets();
      return student;
    });
  }

  public async suspendStudent(studentId: string, reason: string, authorizedBy = 'Admin'): Promise<StudentMember> {
    return this.enqueueWrite(async () => {
      const student = this.students.find(s => s.id === studentId);
      if (!student) throw new Error('Member not found');

      const trimmedReason = (reason || '').trim();
      if (!trimmedReason || trimmedReason.length < 3) {
        throw new Error('A valid reason is mandatory to suspend a member.');
      }

      if (authorizedBy === 'Transport Assistant') {
        throw new Error(
          'Transport Assistant is not authorized to suspend a member. Suspension can only be done by Transport Coordinator (with Admin approval) or Admin.'
        );
      }

      const today = new Date().toISOString().split('T')[0];

      // Transport Coordinator alone cannot suspend a member; it creates a Pending Approval request for Admin
      if (authorizedBy === 'Transport Coordinator') {
        student.pendingSuspensionRequest = {
          id: `susreq-${Date.now()}`,
          requestedBy: 'Transport Coordinator',
          requestedAt: today,
          reason: trimmedReason,
          status: 'Pending Approval',
        };
        const evt: SuspensionAndPermissionEvent = {
          id: `spc-${Date.now()}`,
          date: today,
          eventType: 'Suspension_Requested',
          reason: `Suspension Requested (Awaiting Admin Approval): ${trimmedReason}`,
          authorizedBy: 'Transport Coordinator',
          overdueAmountAtTime: student.balanceDue,
        };
        student.specialHistory = [evt, ...(student.specialHistory || [])];
        student.version += 1;
        await this.internalSyncToGoogleSheets();
        return student;
      }

      // Admin suspends directly (or approves)
      student.transportStatus = 'Suspended';
      student.statusReason = trimmedReason;
      student.activePermissionLetter = undefined;
      if (student.pendingSuspensionRequest) {
        student.pendingSuspensionRequest = {
          ...student.pendingSuspensionRequest,
          status: 'Approved',
          reviewedBy: 'Admin',
          reviewedAt: today,
        };
      }
      const evt: SuspensionAndPermissionEvent = {
        id: `spc-${Date.now()}`,
        date: today,
        eventType: 'Suspended',
        reason: trimmedReason,
        authorizedBy: authorizedBy || 'Admin',
        overdueAmountAtTime: student.balanceDue,
      };
      student.specialHistory = [evt, ...(student.specialHistory || [])];
      // Ensure suspended member continues to have auto-fee calculated for the current month
      this.ensureAutoFeeForMember(student);
      student.version += 1;
      await this.internalSyncToGoogleSheets();
      return student;
    });
  }

  public async reviewSuspensionRequest(
    studentId: string,
    action: 'Approve' | 'Reject',
    reviewedBy = 'Admin',
    rejectionReason?: string
  ): Promise<StudentMember> {
    return this.enqueueWrite(async () => {
      if (reviewedBy !== 'Admin') {
        throw new Error('Only Admin can approve or reject a member suspension request.');
      }
      const student = this.students.find(s => s.id === studentId);
      if (!student) throw new Error('Member not found');
      const req = student.pendingSuspensionRequest;
      if (!req || req.status !== 'Pending Approval') {
        throw new Error('No pending suspension request found for this member.');
      }

      const today = new Date().toISOString().split('T')[0];

      if (action === 'Approve') {
        student.transportStatus = 'Suspended';
        student.statusReason = req.reason;
        student.activePermissionLetter = undefined;
        student.pendingSuspensionRequest = {
          ...req,
          status: 'Approved',
          reviewedBy: 'Admin',
          reviewedAt: today,
        };
        const evt: SuspensionAndPermissionEvent = {
          id: `spc-${Date.now()}`,
          date: today,
          eventType: 'Suspended',
          reason: `${req.reason} (Initiated by ${req.requestedBy}, Approved by Admin)`,
          authorizedBy: 'Admin (Approved Coordinator Request)',
          overdueAmountAtTime: student.balanceDue,
        };
        student.specialHistory = [evt, ...(student.specialHistory || [])];
        this.ensureAutoFeeForMember(student);
      } else {
        const rejNote = (rejectionReason || 'Suspension request declined by Admin').trim();
        student.pendingSuspensionRequest = {
          ...req,
          status: 'Rejected',
          reviewedBy: 'Admin',
          reviewedAt: today,
          rejectionReason: rejNote,
        };
        const evt: SuspensionAndPermissionEvent = {
          id: `spc-${Date.now()}`,
          date: today,
          eventType: 'Suspension_Rejected',
          reason: `Coordinator Suspension Request Rejected by Admin: ${rejNote} (Original reason: ${req.reason})`,
          authorizedBy: 'Admin',
          overdueAmountAtTime: student.balanceDue,
        };
        student.specialHistory = [evt, ...(student.specialHistory || [])];
      }

      student.version += 1;
      await this.internalSyncToGoogleSheets();
      return student;
    });
  }

  // --- 24-Hour Daily Log Book (No shift needed) ---
  public getOdometerLogs(vehicleId?: string) {
    if (vehicleId) return this.odometerLogs.filter(o => o.vehicleId === vehicleId);
    return this.odometerLogs;
  }

  public getLiteOdometerLogs(vehicleId?: string) {
    return this.getOdometerLogs(vehicleId).map(o => this.toLiteOdometerLog(o));
  }

  public async recordOdometerEntry(entry: Omit<OdometerLog, 'id'> & { reading?: number }): Promise<OdometerLog> {
    return this.enqueueWrite(async () => {
      const vehicle = this.vehicles.find(v => v.id === entry.vehicleId || v.registrationNumber === entry.vehicleNumber);
      if (!vehicle) throw new Error('Mandatory prerequisite missing: Please select a valid Vehicle.');
      if (!entry.driverName || !entry.driverName.trim()) {
        throw new Error('Driver Name is mandatory to record a Daily Vehicle Log Book entry.');
      }

      // Auto-track exact IST timestamp at moment of submission
      const now = new Date();
      const ist = getIstDateTimeParts(now);
      const entryDate = entry.date || ist.dateStr;
      const entryTime = entry.entryTime || ist.timeStr;
      const recordedAtIso = entry.recordedAtIso || ist.iso;

      // Locate yesterday's / chronologically previous Log Book entry for this vehicle
      const previousLog = findPreviousLogForVehicle(
        this.odometerLogs,
        vehicle.id,
        vehicle.registrationNumber,
        {
          beforeTimestampMs: Date.parse(recordedAtIso) || Date.now(),
        }
      );

      const startKm =
        previousLog !== undefined
          ? Number(previousLog.endOdometer ?? previousLog.closingOdometer ?? previousLog.startOdometer ?? 0)
          : entry.startOdometer !== undefined && !isNaN(Number(entry.startOdometer))
          ? Number(entry.startOdometer)
          : Number(vehicle.currentOdometer || 0);

      const rawEnd = entry.endOdometer ?? entry.reading ?? entry.closingOdometer;
      const endKm = Number(rawEnd);

      if (rawEnd === undefined || rawEnd === null || isNaN(startKm) || isNaN(endKm) || startKm < 0 || endKm < 0) {
        throw new Error('Valid Current Odometer Reading is mandatory.');
      }
      if (endKm < startKm) {
        throw new Error(
          `Current odometer reading (${endKm.toLocaleString('en-IN')} km) cannot be less than previous reading (${startKm.toLocaleString('en-IN')} km).`
        );
      }

      const tripKm = endKm - startKm;

      let timeDiffMinutes = entry.timeDiffMinutes;
      let timeDiffLabel = entry.timeDiffLabel;
      if (previousLog) {
        const prevMs = getLogComparableTimestampMs(previousLog);
        const currMs = Date.parse(recordedAtIso);
        if (prevMs > 0 && !isNaN(currMs) && currMs >= prevMs) {
          timeDiffMinutes = Math.round((currMs - prevMs) / 60000);
          timeDiffLabel = formatTimeDifferenceLabel(timeDiffMinutes);
        }
      }

      const cleanOutside = entry.cleanOutside !== undefined ? !!entry.cleanOutside : !!entry.neatnessChecked;
      const cleanInside = entry.cleanInside !== undefined ? !!entry.cleanInside : !!entry.neatnessChecked;

      const newLog: OdometerLog = {
        ...entry,
        id: `odo-${Date.now()}`,
        date: entryDate,
        entryTime,
        recordedAtIso,
        previousLogId: previousLog?.id,
        previousDate: previousLog?.date,
        previousTime: previousLog?.entryTime,
        timeDiffMinutes,
        timeDiffLabel,
        vehicleId: vehicle.id,
        vehicleNumber: vehicle.registrationNumber,
        driverName: entry.driverName.trim(),
        startOdometer: startKm,
        endOdometer: endKm,
        tripKm,
        fuelLitresAdded: Number(entry.fuelLitresAdded) || 0,
        fuelCost: Number(entry.fuelCost) || 0,
        cleanOutside,
        cleanInside,
        hasStepny: !!entry.hasStepny,
        hasJack: !!entry.hasJack,
        hasRod: !!entry.hasRod,
        mobileCheckedInMorning: !!entry.mobileCheckedInMorning,
        neatnessChecked: cleanOutside && cleanInside,
        odometerPhoto: typeof entry.odometerPhoto === 'string' && entry.odometerPhoto.startsWith('data:') ? entry.odometerPhoto : undefined,
        exteriorFrontPhoto: typeof entry.exteriorFrontPhoto === 'string' && entry.exteriorFrontPhoto.startsWith('data:') ? entry.exteriorFrontPhoto : undefined,
        exteriorLhsPhoto: typeof entry.exteriorLhsPhoto === 'string' && entry.exteriorLhsPhoto.startsWith('data:') ? entry.exteriorLhsPhoto : undefined,
        exteriorRhsPhoto: typeof entry.exteriorRhsPhoto === 'string' && entry.exteriorRhsPhoto.startsWith('data:') ? entry.exteriorRhsPhoto : undefined,
        exteriorBackPhoto: typeof entry.exteriorBackPhoto === 'string' && entry.exteriorBackPhoto.startsWith('data:') ? entry.exteriorBackPhoto : undefined,
        insidePhoto: typeof entry.insidePhoto === 'string' && entry.insidePhoto.startsWith('data:') ? entry.insidePhoto : undefined,
        recordedBy: entry.recordedBy || 'Transport Staff',
        entryType: entry.entryType || 'General Daily Reading',
      };

      this.odometerLogs.unshift(newLog);
      if (endKm > (vehicle.currentOdometer || 0)) {
        vehicle.currentOdometer = endKm;
      }

      // If fuel cost is recorded in the daily log book, directly post fuel expense without nested enqueueWrite deadlock
      let fuelExpRecord: ExpenseRecord | undefined;
      let fuelVoucher: JournalVoucher | undefined;
      if (newLog.fuelCost && newLog.fuelCost > 0) {
        const expNo = `EXP-${new Date().toISOString().slice(2, 7).replace('-', '')}-${(this.expenses.length + 1).toString().padStart(3, '0')}`;
        fuelExpRecord = {
          id: `exp-${Date.now()}`,
          expenseNo: expNo,
          date: newLog.date || ist.dateStr,
          category: 'Fuel (Diesel / CNG)',
          vehicleId: vehicle.id,
          vehicleNumber: vehicle.registrationNumber,
          amount: newLog.fuelCost,
          paymentMode: 'Cash',
          vendorName: 'Daily Fuel Log Entry',
          narration: `Daily log book fuel entry: ${newLog.fuelLitresAdded || 0}L at ${vehicle.registrationNumber}`,
          recordedBy: newLog.recordedBy,
          requiresApproval: false,
          approvalStatus: 'Approved',
          approvedBy: 'Direct Acceptance (No Approval Required)',
          approvedAt: ist.dateStr,
        };
        this.expenses.unshift(fuelExpRecord);
        const sideEffects = this.postApprovedExpenseSideEffects(fuelExpRecord, true);
        fuelVoucher = sideEffects.voucher;
      }

      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          const ops: Promise<any>[] = [
            this.appendRowToSheet('Daily_Log_Book_24H', 'Y', this.formatOdometerSheetRow(newLog, true)),
          ];
          const tinyTabs = ['Vehicles_Master'];
          if (fuelExpRecord) {
            ops.push(
              this.appendRowToSheet('Expenses_Fuel_Ledger', 'R', this.formatExpenseSheetRow(fuelExpRecord, true))
            );
            if (fuelVoucher) {
              ops.push(
                this.appendRowToSheet('Journal_Vouchers', 'J', this.formatVoucherSheetRow(fuelVoucher))
              );
            }
            tinyTabs.push('Chart_Of_Accounts');
          }
          ops.push(this.flushToGoogleSheetsRemote(tinyTabs));
          await Promise.all(ops);
          this.markFastWriteRemoteSuccess();
        } catch (err: any) {
          // Fallback to full chunked tab sync only if fast row append fails
          const tabsToSync = ['Daily_Log_Book_24H', 'Vehicles_Master'];
          if (fuelExpRecord) {
            tabsToSync.push('Expenses_Fuel_Ledger', 'Journal_Vouchers', 'Chart_Of_Accounts');
          }
          try {
            await this.internalSyncToGoogleSheets(true, tabsToSync);
          } catch (fallbackErr: any) {
            if (process.env.VERCEL) {
              throw new Error(
                `Google Sheets logbook save failed: ${fallbackErr?.message || err?.message || 'Please retry.'}`
              );
            }
          }
        }
      }
      return this.toLiteOdometerLog(newLog);
    });
  }

  // --- Expenses & Ledgers ---
  public getExpenses(vehicleNumber?: string, category?: string) {
    let list = this.sortExpensesNewestFirst(this.expenses);
    if (vehicleNumber && vehicleNumber !== 'all') list = list.filter(e => e.vehicleNumber === vehicleNumber);
    if (category && category !== 'all') list = list.filter(e => e.category === category);
    return list;
  }

  public getLiteExpenses(vehicleNumber?: string, category?: string) {
    return this.getExpenses(vehicleNumber, category).map(e => this.toLiteExpense(e));
  }

  private resolveExpenseAccountHead(category: string): {
    debitAccountId: string;
    debitAccountCode: string;
    debitAccountName: string;
  } {
    const catLower = String(category || '').toLowerCase();
    if (catLower.includes('fuel')) {
      return {
        debitAccountId: 'acc-501',
        debitAccountCode: '5010',
        debitAccountName: 'Vehicle Fuel Expense (Diesel / CNG)',
      };
    }
    if (
      catLower.includes('tax') ||
      catLower.includes('permit') ||
      catLower.includes('toll') ||
      catLower.includes('insurance') ||
      catLower.includes('challan')
    ) {
      return {
        debitAccountId: 'acc-505',
        debitAccountCode: '5050',
        debitAccountName: 'Taxes, Permits & Insurance Expense',
      };
    }
    if (catLower.includes('rent')) {
      return {
        debitAccountId: 'acc-504',
        debitAccountCode: '5040',
        debitAccountName: 'Vehicle Rent Expense (Hired Fleet)',
      };
    }
    if (catLower.includes('salary') || catLower.includes('advance')) {
      return {
        debitAccountId: 'acc-503',
        debitAccountCode: '5030',
        debitAccountName: 'Drivers & Helpers Salary Expense',
      };
    }
    return {
      debitAccountId: 'acc-502',
      debitAccountCode: '5020',
      debitAccountName: 'Fleet Repairs & Maintenance Expense',
    };
  }

  private recalculateAllLedgerBalances(): boolean {
    let changed = false;
    const approvedExpenses = this.expenses.filter(
      e => e.approvalStatus !== 'Pending Approval' && e.approvalStatus !== 'Rejected'
    );

    // Sum manual journal vouchers (excluding auto-generated JV-EXP-* / JV-INC-* vouchers so we never double-count)
    const manualAdjustments = new Map<string, number>();
    for (const v of this.vouchers) {
      const vNo = String(v.voucherNo || '');
      if (vNo.startsWith('JV-EXP-') || vNo.startsWith('JV-INC-')) continue;
      for (const line of v.lines || []) {
        const acc = this.accounts.find(a => a.id === line.accountId);
        if (!acc) continue;
        const delta =
          acc.accountClass === 'Asset' || acc.accountClass === 'Expense'
            ? (Number(line.debit) || 0) - (Number(line.credit) || 0)
            : (Number(line.credit) || 0) - (Number(line.debit) || 0);
        manualAdjustments.set(acc.id, (manualAdjustments.get(acc.id) || 0) + delta);
      }
    }

    const setAccBalance = (accId: string, baseVal: number) => {
      const acc = this.accounts.find(a => a.id === accId);
      if (!acc) return;
      const nextBal = Math.round((baseVal + (manualAdjustments.get(accId) || 0)) * 100) / 100;
      if (Number(acc.balance) !== nextBal) {
        acc.balance = nextBal;
        changed = true;
      }
    };

    const cashReceipts = this.receipts
      .filter(r => r.paymentMode === 'Cash')
      .reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const cashIncomes = this.incomes
      .filter(i => i.paymentMode === 'Cash')
      .reduce((s, i) => s + (Number(i.amount) || 0), 0);
    const cashExp = approvedExpenses
      .filter(e => e.paymentMode === 'Cash')
      .reduce((s, e) => s + (Number(e.amount) || 0), 0);
    setAccBalance('acc-101', cashReceipts + cashIncomes - cashExp);

    const onlineReceipts = this.receipts
      .filter(r => r.paymentMode !== 'Cash')
      .reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const onlineIncomes = this.incomes
      .filter(i => i.paymentMode !== 'Cash')
      .reduce((s, i) => s + (Number(i.amount) || 0), 0);
    const onlineExp = approvedExpenses
      .filter(e => e.paymentMode !== 'Cash')
      .reduce((s, e) => s + (Number(e.amount) || 0), 0);
    setAccBalance('acc-102', onlineReceipts + onlineIncomes - onlineExp);

    const totalOutstanding = this.students.reduce((sum, s) => sum + (Number(s.balanceDue) || 0), 0);
    setAccBalance('acc-103', totalOutstanding);

    const totalAdvanceLiability = this.receipts.reduce(
      (sum, r) => sum + (Number(r.advanceLiabilityAmount) || 0),
      0
    );
    setAccBalance('acc-201', totalAdvanceLiability);

    const totalReceiptsIncome = this.receipts.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const totalOtherIncome = this.incomes.reduce((s, i) => s + (Number(i.amount) || 0), 0);
    setAccBalance('acc-401', totalReceiptsIncome + totalOtherIncome);

    const expTotals: Record<string, number> = {
      'acc-501': 0,
      'acc-502': 0,
      'acc-503': 0,
      'acc-504': 0,
      'acc-505': 0,
    };
    for (const exp of approvedExpenses) {
      const { debitAccountId } = this.resolveExpenseAccountHead(exp.category);
      expTotals[debitAccountId] = (expTotals[debitAccountId] || 0) + (Number(exp.amount) || 0);
    }
    for (const [accId, sumVal] of Object.entries(expTotals)) {
      setAccBalance(accId, sumVal);
    }

    return changed;
  }

  private syncExpenseVoucher(record: ExpenseRecord): {
    voucher?: JournalVoucher;
    removedVoucherId?: string;
    removedVoucherNo?: string;
  } {
    const targetVoucherNo = `JV-${record.expenseNo}`;
    const existingIdx = this.vouchers.findIndex(
      v => (record.voucherId && v.id === record.voucherId) || v.voucherNo === targetVoucherNo
    );
    const isApproved =
      record.approvalStatus !== 'Pending Approval' && record.approvalStatus !== 'Rejected';

    if (!isApproved) {
      let removedVoucherId: string | undefined;
      let removedVoucherNo: string | undefined;
      if (existingIdx >= 0) {
        const [removed] = this.vouchers.splice(existingIdx, 1);
        removedVoucherId = removed?.id;
        removedVoucherNo = removed?.voucherNo || targetVoucherNo;
        if (removed?.id) this.explicitlyDeletedIds.add(removed.id);
        if (removed?.id && /^vch-row-/i.test(removed.id) && removed?.voucherNo) {
          this.explicitlyDeletedIds.add(removed.voucherNo);
        }
      }
      record.voucherId = undefined;
      return { removedVoucherId, removedVoucherNo };
    }

    const { debitAccountId, debitAccountCode, debitAccountName } = this.resolveExpenseAccountHead(
      record.category
    );
    const creditAccountId = record.paymentMode === 'Cash' ? 'acc-101' : 'acc-102';
    const creditAccountCode = record.paymentMode === 'Cash' ? '1010' : '1020';
    const creditAccountName =
      record.paymentMode === 'Cash'
        ? 'Cash in Hand (Transport Counter)'
        : 'State Bank of India - School Transport A/C';

    this.explicitlyDeletedIds.delete(targetVoucherNo);

    const updatedFields = {
      voucherNo: targetVoucherNo,
      date: record.date,
      voucherType: 'Expense' as const,
      narration: `${record.category} - ${record.narration} (Vendor: ${record.vendorName})`,
      status: 'Posted' as const,
      totalDebit: record.amount,
      totalCredit: record.amount,
      createdBy: record.recordedBy,
      approvedBy: record.approvedBy,
      lines: [
        {
          accountId: debitAccountId,
          accountCode: debitAccountCode,
          accountName: debitAccountName,
          debit: record.amount,
          credit: 0,
          costCenter: record.vehicleNumber,
        },
        {
          accountId: creditAccountId,
          accountCode: creditAccountCode,
          accountName: creditAccountName,
          debit: 0,
          credit: record.amount,
          partyName: record.vendorName,
        },
      ],
    };

    if (existingIdx >= 0) {
      const existing = this.vouchers[existingIdx];
      this.explicitlyDeletedIds.delete(existing.id);
      const updatedVoucher: JournalVoucher = {
        ...existing,
        ...updatedFields,
      };
      this.vouchers[existingIdx] = updatedVoucher;
      record.voucherId = existing.id;
      return { voucher: updatedVoucher };
    } else {
      const vch: JournalVoucher = {
        id: `vch-${Date.now()}-${Math.floor(Math.random() * 100)}`,
        ...updatedFields,
      };
      this.vouchers.unshift(vch);
      record.voucherId = vch.id;
      return { voucher: vch };
    }
  }

  private resolveExpenseFuelLitres(record: ExpenseRecord, veh?: Vehicle): number {
    if (Number(record.fuelLitres) > 0) {
      return Number(record.fuelLitres);
    }
    if (!String(record.category || '').toLowerCase().includes('fuel')) {
      return 0;
    }
    const cleanedNarr = String(record.narration || '').replace(/fuel\s*\(\s*diesel\s*\/\s*cng\s*\)/gi, ' ');
    const hasPetrol = /\bpetrol\b/i.test(cleanedNarr) || cleanedNarr.includes('पेट्रोल');
    const hasCng = /\bcng\b/i.test(cleanedNarr) || cleanedNarr.includes('सीएनजी');
    const hasDiesel = /\bdiesel\b/i.test(cleanedNarr) || cleanedNarr.includes('डीजल');
    const narrMatchCount = Number(hasPetrol) + Number(hasCng) + Number(hasDiesel);
    const narrFuelType =
      narrMatchCount === 1
        ? hasPetrol
          ? 'Petrol'
          : hasCng
          ? 'CNG'
          : 'Diesel'
        : undefined;
    const fuelType = record.fuelType || narrFuelType || veh?.fuelType;
    if (!fuelType || fuelType === 'Electric') return 0;
    const explicitRate = Number(record.fuelRate || 0);
    const cfgRate =
      fuelType === 'Petrol'
        ? Number(this.config.fuelRates?.Petrol || 0)
        : fuelType === 'CNG'
        ? Number(this.config.fuelRates?.CNG || 0)
        : Number(this.config.fuelRates?.Diesel || 0);
    const rate = explicitRate > 0 ? explicitRate : cfgRate;
    if (rate <= 0) return 0;
    return Math.round((Number(record.amount || 0) / rate) * 100) / 100;
  }

  private removeExpenseLogbookEffects(prevRecord: ExpenseRecord): {
    deletedLogIds: string[];
    updatedLogs: OdometerLog[];
  } {
    const expPrefix = `[Expense ${prevRecord.expenseNo}]`;
    const prevVeh = this.vehicles.find(
      v => v.registrationNumber === prevRecord.vehicleNumber || v.id === prevRecord.vehicleId
    );
    const prevLitres = this.resolveExpenseFuelLitres(prevRecord, prevVeh);

    const keptLogs: OdometerLog[] = [];
    const deletedLogIds: string[] = [];
    const updatedLogs: OdometerLog[] = [];
    for (const log of this.odometerLogs) {
      const matchesId = log.expenseId === prevRecord.id;
      const matchesNote = (log.defectsReported || '').includes(expPrefix);
      if (!matchesId && !matchesNote) {
        keptLogs.push(log);
        continue;
      }
      if (String(log.id || '').startsWith('odo-exp-')) {
        this.explicitlyDeletedIds.add(log.id);
        deletedLogIds.push(log.id);
        continue;
      }
      // Manual log that had this expense merged onto it: strip this expense's numbers & note cleanly
      if (matchesId) {
        log.expenseId = undefined;
        log.expenseCategory = undefined;
        log.expenseAmount = Math.max(0, (log.expenseAmount || 0) - prevRecord.amount);
      }
      if (prevLitres > 0 && log.fuelLitresAdded) {
        log.fuelLitresAdded = Math.max(0, Math.round(((log.fuelLitresAdded || 0) - prevLitres) * 10) / 10);
      }
      if (prevRecord.category.toLowerCase().includes('fuel') && log.fuelCost) {
        log.fuelCost = Math.max(0, (log.fuelCost || 0) - prevRecord.amount);
      }
      if (log.defectsReported) {
        log.defectsReported = log.defectsReported
          .split(' | ')
          .filter(seg => !seg.includes(expPrefix))
          .join(' | ');
      }
      updatedLogs.push(log);
      keptLogs.push(log);
    }
    this.odometerLogs = keptLogs;
    return { deletedLogIds, updatedLogs };
  }

  private syncVehicleCurrentOdometer(vehicleNumber?: string, vehicleId?: string) {
    if (!vehicleNumber || vehicleNumber === 'General') return;
    const veh = this.vehicles.find(
      v => v.registrationNumber === vehicleNumber || (vehicleId && v.id === vehicleId)
    );
    if (!veh) return;
    let maxOdo = 0;
    for (const log of this.odometerLogs) {
      if (log.vehicleNumber === veh.registrationNumber || log.vehicleId === veh.id) {
        if ((log.endOdometer || 0) > maxOdo) maxOdo = log.endOdometer;
      }
    }
    for (const exp of this.expenses) {
      if (
        exp.approvalStatus !== 'Pending Approval' &&
        exp.approvalStatus !== 'Rejected' &&
        (exp.vehicleNumber === veh.registrationNumber || (veh.id && exp.vehicleId === veh.id)) &&
        exp.odometerReading &&
        exp.odometerReading > maxOdo
      ) {
        maxOdo = Number(exp.odometerReading);
      }
    }
    if (maxOdo > 0) {
      veh.currentOdometer = maxOdo;
    }
  }

  private postApprovedExpenseSideEffects(
    record: ExpenseRecord,
    skipLogbookSync = false
  ): {
    voucher?: JournalVoucher;
    touchedOdometerLog?: OdometerLog;
    isNewOdometerLog?: boolean;
  } {
    const { voucher } = this.syncExpenseVoucher(record);
    let touchedOdometerLog: OdometerLog | undefined;
    let isNewOdometerLog = false;

    // Reflect in Vehicle Log Book whenever a vehicle is selected on an accepted/approved expense
    if (!skipLogbookSync && record.vehicleNumber && record.vehicleNumber !== 'General') {
      const veh = this.vehicles.find(
        v => v.registrationNumber === record.vehicleNumber || v.id === record.vehicleId
      );
      if (veh) {
        const prevOdo = veh.currentOdometer || 0;
        const enteredOdo =
          record.odometerReading && Number(record.odometerReading) > 0
            ? Number(record.odometerReading)
            : prevOdo;
        const startOdo = enteredOdo >= prevOdo ? prevOdo : enteredOdo;
        const runKm = Math.max(0, enteredOdo - startOdo);
        if (enteredOdo > prevOdo) {
          veh.currentOdometer = enteredOdo;
        }
        const litresAdded = this.resolveExpenseFuelLitres(record, veh);

        const activeExpenseIds = new Set(
          this.expenses.filter(e => e.id !== record.id).map(e => String(e.id || '').trim())
        );
        const orphanedLog = this.odometerLogs.find(
          l =>
            l.date === record.date &&
            (l.vehicleNumber === veh.registrationNumber || l.vehicleId === veh.id) &&
            Number(l.expenseAmount || 0) === Number(record.amount || 0) &&
            ((String(l.id || '').startsWith('odo-exp-') &&
              (!l.expenseId || !activeExpenseIds.has(String(l.expenseId).trim()))) ||
              (Boolean(l.expenseId) && !activeExpenseIds.has(String(l.expenseId).trim())))
        );
        const existingLog =
          orphanedLog ||
          this.odometerLogs.find(
            l => l.vehicleNumber === veh.registrationNumber && l.date === record.date && !l.expenseId
          );
        const expNote = `[Expense ${record.expenseNo}] ${record.category}: ₹${record.amount}${
          litresAdded ? ` (${litresAdded}L)` : ''
        } (${record.vendorName || 'Vendor'}) - ${record.narration || ''}`;
        if (orphanedLog) {
          orphanedLog.expenseId = record.id;
          orphanedLog.expenseCategory = record.category;
          orphanedLog.expenseAmount = record.amount;
          orphanedLog.defectsReported = expNote;
          touchedOdometerLog = orphanedLog;
          isNewOdometerLog = false;
        } else if (existingLog) {
          existingLog.expenseId = record.id;
          existingLog.expenseCategory = record.category;
          existingLog.expenseAmount = (existingLog.expenseAmount || 0) + record.amount;
          if (enteredOdo > existingLog.endOdometer) {
            existingLog.endOdometer = enteredOdo;
            existingLog.tripKm = Math.max(0, existingLog.endOdometer - existingLog.startOdometer);
          }
          if (litresAdded > 0) {
            existingLog.fuelLitresAdded = (existingLog.fuelLitresAdded || 0) + litresAdded;
          }
          if (record.category.toLowerCase().includes('fuel')) {
            existingLog.fuelCost = (existingLog.fuelCost || 0) + record.amount;
          }
          existingLog.defectsReported = existingLog.defectsReported
            ? `${existingLog.defectsReported} | ${expNote}`
            : expNote;
          touchedOdometerLog = existingLog;
          isNewOdometerLog = false;
        } else {
          const autoLog: OdometerLog = {
            id: `odo-exp-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            date: record.date,
            vehicleId: veh.id,
            vehicleNumber: veh.registrationNumber,
            driverName: record.driverName || veh.assignedDriverName || 'Assigned Driver',
            startOdometer: startOdo,
            endOdometer: enteredOdo,
            tripKm: runKm,
            fuelLitresAdded: litresAdded,
            fuelCost: record.category.toLowerCase().includes('fuel') ? record.amount : 0,
            neatnessChecked: true,
            defectsReported: expNote,
            recordedBy: record.recordedBy || 'Expense Sync',
            expenseId: record.id,
            expenseCategory: record.category,
            expenseAmount: record.amount,
          };
          this.odometerLogs.unshift(autoLog);
          touchedOdometerLog = autoLog;
          isNewOdometerLog = true;
        }
      }
    }

    this.recalculateAllLedgerBalances();
    return { voucher, touchedOdometerLog, isNewOdometerLog };
  }

  public async addExpense(
    data: Omit<ExpenseRecord, 'id' | 'expenseNo'> & { skipLogbookSync?: boolean }
  ): Promise<ExpenseRecord> {
    return this.enqueueWrite(async () => {
      if (!data.category || !data.category.trim()) {
        throw new Error('Expense Category is mandatory.');
      }
      if (!data.amount || Number(data.amount) <= 0) {
        throw new Error('Expense Amount is mandatory and must be greater than ₹0.');
      }
      if (!data.vendorName || !data.vendorName.trim()) {
        throw new Error('Vendor / Payee Name is mandatory to record an expense.');
      }
      if (!data.paymentMode) {
        throw new Error('Payment Mode (Cash / Bank / UPI) is mandatory.');
      }

      // Idempotency & rapid-duplicate guard (prevents double-entries from mobile network retries or double-taps)
      const cleanReqId = String(data.clientRequestId || '').trim();
      const normText = (s?: string) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const incomingDate = String(data.date || '').trim().slice(0, 10);
      const incomingVeh = normText(data.vehicleNumber || 'General');
      const incomingCat = normText(data.category);
      const incomingVendor = normText(data.vendorName);
      const incomingNarr = normText(data.narration);
      const incomingAmt = Number(data.amount);
      const incomingMode = String(data.paymentMode || '').trim();
      const incomingBy = normText(data.recordedBy || 'Finance Officer');
      const nowMs = Date.now();

      const existingDuplicate = this.expenses.find((e) => {
        if (cleanReqId && e.clientRequestId && e.clientRequestId === cleanReqId) {
          return true;
        }
        const existingTsMatch = String(e.id || '').match(/(\d{13})/);
        const existingTs = existingTsMatch ? Number(existingTsMatch[1]) : 0;
        if (!existingTs || Math.abs(nowMs - existingTs) > 90000) return false;
        return (
          String(e.date || '').trim().slice(0, 10) === incomingDate &&
          normText(e.vehicleNumber || 'General') === incomingVeh &&
          Number(e.amount) === incomingAmt &&
          normText(e.category) === incomingCat &&
          String(e.paymentMode || '').trim() === incomingMode &&
          normText(e.vendorName) === incomingVendor &&
          normText(e.narration) === incomingNarr &&
          normText(e.recordedBy) === incomingBy
        );
      });
      if (existingDuplicate) {
        return this.toLiteExpense(existingDuplicate);
      }

      const ymPrefix = `EXP-${new Date().toISOString().slice(2, 7).replace('-', '')}-`;
      const usedExpNos = new Set(
        this.expenses.map(e => String(e.expenseNo || '').trim()).filter(Boolean)
      );
      let maxSeq = this.expenses.reduce((max, e) => {
        const m = String(e.expenseNo || '').match(/EXP-\d{4}-(\d+)/);
        const n = m ? parseInt(m[1], 10) : 0;
        return n > max ? n : max;
      }, 0);
      for (const delId of this.explicitlyDeletedIds) {
        const m = String(delId || '').match(/^EXP-\d{4}-(\d+)$/);
        if (m) {
          const n = parseInt(m[1], 10);
          if (!isNaN(n) && n > maxSeq) maxSeq = n;
        }
      }
      for (const aud of this.deletionAuditLog) {
        if (aud.entityType === 'Expense' && aud.referenceNo) {
          const m = String(aud.referenceNo).match(/EXP-\d{4}-(\d+)/);
          if (m) {
            const n = parseInt(m[1], 10);
            if (!isNaN(n) && n > maxSeq) maxSeq = n;
          }
        }
      }
      const auditedDeletedExpNos = new Set(
        this.deletionAuditLog
          .filter(aud => aud.entityType === 'Expense' && aud.referenceNo)
          .map(aud => String(aud.referenceNo || '').trim())
      );
      let nextSeq = Math.max(this.expenses.length + 1, maxSeq + 1);
      let expNo = `${ymPrefix}${nextSeq.toString().padStart(3, '0')}`;
      while (
        usedExpNos.has(expNo) ||
        auditedDeletedExpNos.has(expNo) ||
        this.explicitlyDeletedIds.has(expNo) ||
        this.explicitlyDeletedIds.has(`JV-${expNo}`)
      ) {
        nextSeq++;
        expNo = `${ymPrefix}${nextSeq.toString().padStart(3, '0')}`;
      }
      const matchedHead = this.expenseHeads.find(
        h => h.name.toLowerCase() === (data.category || '').toLowerCase()
      );
      const requiresApproval =
        data.requiresApproval !== undefined ? data.requiresApproval : !!matchedHead?.requiresApproval;
      const approvalStatus: ExpenseRecord['approvalStatus'] = requiresApproval
        ? 'Pending Approval'
        : 'Approved';

      const veh =
        data.vehicleNumber && data.vehicleNumber !== 'General'
          ? this.vehicles.find(
              v => v.registrationNumber === data.vehicleNumber || v.id === data.vehicleId
            )
          : undefined;

      const cleanSummary = sanitizeBillExtractedSummary(data.billExtractedSummary);
      const record: ExpenseRecord = {
        ...data,
        clientRequestId: cleanReqId || undefined,
        billExtractedSummary: cleanSummary,
        billScannedAt:
          data.billExtractedSummary && !cleanSummary ? undefined : data.billScannedAt,
        id: `exp-${Date.now()}`,
        expenseNo: expNo,
        vehicleId: veh?.id || data.vehicleId,
        vehicleNumber: veh?.registrationNumber || data.vehicleNumber || 'General',
        vendorName: data.vendorName.trim(),
        amount: Number(data.amount),
        recordedBy: data.recordedBy || 'Finance Officer',
        requiresApproval,
        approvalStatus,
        approvedBy:
          approvalStatus === 'Approved' ? 'Direct Acceptance (No Approval Required)' : undefined,
        approvedAt:
          approvalStatus === 'Approved' ? getIstDateTimeParts().dateStr : undefined,
      };

      // Snapshot previous state so if primary Google Sheets write fails, memory rolls back cleanly
      const prevExpenses = [...this.expenses];
      const prevVouchers = [...this.vouchers];
      const prevOdometerLogs = this.odometerLogs.map(l => ({ ...l }));
      const prevVehicles = this.vehicles.map(v => ({ ...v }));

      this.expenses.unshift(record);
      this.expenses = this.sortExpensesNewestFirst(this.expenses);

      let sideEffects: {
        voucher?: JournalVoucher;
        touchedOdometerLog?: OdometerLog;
        isNewOdometerLog?: boolean;
      } = {};
      if (record.approvalStatus === 'Approved') {
        sideEffects = this.postApprovedExpenseSideEffects(record, !!data.skipLogbookSync);
      } else {
        this.recalculateAllLedgerBalances();
      }

      const hasVehicleSync = Boolean(
        record.approvalStatus === 'Approved' &&
          !data.skipLogbookSync &&
          record.vehicleNumber &&
          record.vehicleNumber !== 'General'
      );

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        // STEP 1 (PRIMARY — MUST SUCCEED & BE VERIFIED IN COLUMN A BEFORE ANY SIDE EFFECTS):
        // Never create orphan Journal Vouchers or Logbook links if Expenses_Fuel_Ledger write fails,
        // and never trigger a 42 MB full-tab rewrite that stalls for 20+ seconds.
        const expenseRow = this.formatExpenseSheetRow(record, true);
        try {
          const writtenRow = await this.appendRowToSheet('Expenses_Fuel_Ledger', 'R', expenseRow);
          const confirmed =
            writtenRow >= 2 &&
            (await this.verifyWrittenRowId('Expenses_Fuel_Ledger', writtenRow, record.id));
          if (!confirmed) {
            const fallbackRow = await this.upsertRowInSheet(
              'Expenses_Fuel_Ledger',
              record.id,
              'R',
              expenseRow,
              record.expenseNo
            );
            const fallbackConfirmed =
              fallbackRow >= 2 &&
              (await this.verifyWrittenRowId('Expenses_Fuel_Ledger', fallbackRow, record.id));
            if (!fallbackConfirmed) {
              throw new Error('Expense row could not be confirmed in Google Sheets Expenses_Fuel_Ledger.');
            }
          }
        } catch (primaryErr: any) {
          // Clean rollback of in-memory state on primary failure
          this.expenses = prevExpenses;
          this.vouchers = prevVouchers;
          this.odometerLogs = prevOdometerLogs;
          this.vehicles = prevVehicles;
          this.recalculateAllLedgerBalances();
          throw new Error(
            `Google Sheets save failed for ${record.expenseNo}: ${primaryErr?.message || 'Please retry in a moment.'}`
          );
        }

        // STEP 2 (SECONDARY SIDE EFFECTS — INDEPENDENT LIGHTWEIGHT ROW WRITES):
        // Expenses_Fuel_Ledger is now 100% confirmed saved in Google Sheets.
        const secondaryOps: Array<() => Promise<any>> = [];
        if (sideEffects.voucher) {
          const voucherRow = this.formatVoucherSheetRow(sideEffects.voucher);
          const vchId = sideEffects.voucher.id;
          const vchNo = sideEffects.voucher.voucherNo;
          secondaryOps.push(() =>
            this.upsertRowInSheet('Journal_Vouchers', vchId, 'J', voucherRow, vchNo)
          );
        }
        if (sideEffects.touchedOdometerLog) {
          const touchedLog = sideEffects.touchedOdometerLog;
          if (sideEffects.isNewOdometerLog) {
            secondaryOps.push(() =>
              this.appendRowToSheet('Daily_Log_Book_24H', 'Y', this.formatOdometerSheetRow(touchedLog, true))
            );
          } else {
            // Preserve existing Coordinator photos in N:Y by updating only metadata columns A:M
            secondaryOps.push(() =>
              this.upsertRowInSheet('Daily_Log_Book_24H', touchedLog.id, 'M', this.formatOdometerSheetRow(touchedLog, false))
            );
          }
        }
        const tinyTabs = ['Chart_Of_Accounts'];
        if (hasVehicleSync) tinyTabs.push('Vehicles_Master');
        secondaryOps.push(() => this.flushToGoogleSheetsRemote(tinyTabs));

        const results = await Promise.allSettled(secondaryOps.map(op => op()));
        // Retry any single failed lightweight secondary op once (never rewrite Expenses_Fuel_Ledger!)
        for (let i = 0; i < results.length; i++) {
          if (results[i].status === 'rejected') {
            try {
              await secondaryOps[i]();
            } catch {
              // Secondary ledger sync can catch up on next sync without failing the confirmed expense
            }
          }
        }

        this.markFastWriteLocalState();
        this.markFastWriteRemoteSuccess();
      } else {
        this.markFastWriteLocalState();
      }
      return this.toLiteExpense(record);
    });
  }

  public async updateExpense(
    id: string,
    data: Partial<ExpenseRecord> & { removeBillPhoto?: boolean }
  ): Promise<ExpenseRecord> {
    return this.enqueueWrite(async () => {
      const cleanId = String(id || '').trim();
      const idx = this.expenses.findIndex(e => e.id === cleanId || e.expenseNo === cleanId);
      if (idx < 0) {
        throw new Error('Expense record not found.');
      }

      const existing = this.expenses[idx];
      const prevSnapshot: ExpenseRecord = { ...existing };

      const nextCategory = (data.category ?? existing.category ?? '').trim();
      if (!nextCategory) {
        throw new Error('Expense Category is mandatory.');
      }
      const nextAmount = data.amount !== undefined ? Number(data.amount) : existing.amount;
      if (!nextAmount || nextAmount <= 0) {
        throw new Error('Expense Amount must be greater than ₹0.');
      }
      const nextVendor = (data.vendorName ?? existing.vendorName ?? '').trim();
      if (!nextVendor) {
        throw new Error('Vendor / Payee Name is mandatory.');
      }
      const nextMode = data.paymentMode || existing.paymentMode;
      if (!nextMode) {
        throw new Error('Payment Mode (Cash / Bank / UPI) is mandatory.');
      }

      // 1. Cleanly reverse previous logbook side effects before applying edited values
      const removedLogEffects = this.removeExpenseLogbookEffects(prevSnapshot);

      const nextVehNum = data.vehicleNumber !== undefined ? data.vehicleNumber || 'General' : existing.vehicleNumber || 'General';
      const veh =
        nextVehNum && nextVehNum !== 'General'
          ? this.vehicles.find(
              v => v.registrationNumber === nextVehNum || (data.vehicleId && v.id === data.vehicleId)
            )
          : undefined;

      // Preserve existing base64 billPhoto when frontend sends back the /api/attachments/expense/... URL
      let resolvedBillPhoto = existing.billPhoto;
      let photoChanged = false;
      if (data.removeBillPhoto) {
        resolvedBillPhoto = undefined;
        photoChanged = true;
      } else if (typeof data.billPhoto === 'string') {
        if (data.billPhoto.startsWith('data:')) {
          resolvedBillPhoto = data.billPhoto;
          photoChanged = true;
        } else if (data.billPhoto.trim() === '') {
          resolvedBillPhoto = undefined;
          photoChanged = true;
        }
      }

      const nextStatus: ExpenseRecord['approvalStatus'] =
        data.approvalStatus || existing.approvalStatus || 'Approved';
      const matchedHead = this.expenseHeads.find(
        h => h.name.toLowerCase() === nextCategory.toLowerCase()
      );

      const hasOdometer =
        nextVehNum !== 'General' &&
        data.odometerReading !== undefined &&
        data.odometerReading !== null &&
        String(data.odometerReading).trim() !== '' &&
        Number(data.odometerReading) > 0;

      const hasFuelLitres =
        nextVehNum !== 'General' &&
        data.fuelLitres !== undefined &&
        data.fuelLitres !== null &&
        String(data.fuelLitres).trim() !== '' &&
        Number(data.fuelLitres) > 0;

      const updated: ExpenseRecord = {
        ...existing,
        date: data.date || existing.date,
        campus: data.campus || existing.campus,
        category: nextCategory,
        vehicleId: nextVehNum === 'General' ? undefined : veh?.id || data.vehicleId || existing.vehicleId,
        vehicleNumber: nextVehNum === 'General' ? 'General' : veh?.registrationNumber || nextVehNum,
        driverName:
          nextVehNum === 'General'
            ? undefined
            : data.driverName !== undefined
            ? data.driverName
            : existing.driverName || veh?.assignedDriverName,
        odometerReading: hasOdometer ? Number(data.odometerReading) : undefined,
        fuelLitres: hasFuelLitres ? Number(data.fuelLitres) : undefined,
        fuelType: nextVehNum === 'General' ? undefined : data.fuelType || existing.fuelType,
        fuelRate:
          nextVehNum === 'General'
            ? undefined
            : data.fuelRate !== undefined
            ? Number(data.fuelRate) || undefined
            : existing.fuelRate,
        amount: nextAmount,
        paymentMode: nextMode,
        vendorName: nextVendor,
        billNumber: data.billNumber !== undefined ? data.billNumber : existing.billNumber,
        billPhoto: resolvedBillPhoto,
        billExtractedSummary: data.removeBillPhoto
          ? undefined
          : sanitizeBillExtractedSummary(
              data.billExtractedSummary !== undefined
                ? data.billExtractedSummary
                : existing.billExtractedSummary
            ),
        billScannedAt: data.removeBillPhoto
          ? undefined
          : data.billExtractedSummary !== undefined &&
            !sanitizeBillExtractedSummary(data.billExtractedSummary)
          ? undefined
          : data.billScannedAt !== undefined
          ? data.billScannedAt
          : existing.billScannedAt,
        narration:
          data.narration !== undefined && data.narration.trim()
            ? data.narration.trim()
            : existing.narration,
        requiresApproval:
          matchedHead !== undefined ? !!matchedHead.requiresApproval : existing.requiresApproval,
        approvalStatus: nextStatus,
        approvedBy:
          nextStatus === 'Approved'
            ? existing.approvedBy || 'Admin (Edited & Approved)'
            : nextStatus === 'Rejected'
            ? 'Admin'
            : undefined,
        approvedAt:
          nextStatus === 'Approved'
            ? existing.approvedAt || new Date().toISOString().split('T')[0]
            : undefined,
      };

      this.expenses[idx] = updated;
      this.expenses = this.sortExpensesNewestFirst(this.expenses);

      // 2. Sync Journal Voucher, Vehicle Log Book, Vehicle Odometer, and all Chart of Accounts balances
      let activeVoucher: JournalVoucher | undefined;
      let removedVoucherId: string | undefined;
      let removedVoucherNo: string | undefined;
      let touchedOdometerLog: OdometerLog | undefined;
      let isNewOdometerLog = false;

      if (updated.approvalStatus === 'Approved') {
        const res = this.postApprovedExpenseSideEffects(updated, false);
        activeVoucher = res.voucher;
        touchedOdometerLog = res.touchedOdometerLog;
        isNewOdometerLog = Boolean(res.isNewOdometerLog);
      } else {
        const vchRes = this.syncExpenseVoucher(updated);
        activeVoucher = vchRes.voucher;
        removedVoucherId = vchRes.removedVoucherId;
        removedVoucherNo = vchRes.removedVoucherNo;
        this.recalculateAllLedgerBalances();
      }

      if (prevSnapshot.vehicleNumber && prevSnapshot.vehicleNumber !== 'General') {
        this.syncVehicleCurrentOdometer(prevSnapshot.vehicleNumber, prevSnapshot.vehicleId);
      }
      if (updated.vehicleNumber && updated.vehicleNumber !== 'General') {
        this.syncVehicleCurrentOdometer(updated.vehicleNumber, updated.vehicleId);
      }

      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        // Primary row update first (must succeed or throw — never fall back to a 42 MB full-tab rewrite)
        try {
          const updatedRow = await this.upsertRowInSheet(
            'Expenses_Fuel_Ledger',
            updated.id,
            photoChanged ? 'R' : 'M',
            this.formatExpenseSheetRow(updated, photoChanged),
            updated.expenseNo
          );
          if (updatedRow < 2) {
            throw new Error('Could not confirm updated expense row in Google Sheets.');
          }
        } catch (primaryErr: any) {
          throw new Error(
            `Failed to update expense in Google Sheets: ${primaryErr?.message || 'Please retry in a moment.'}`
          );
        }

        const secondaryOps: Array<() => Promise<any>> = [];
        if (activeVoucher) {
          secondaryOps.push(() =>
            this.upsertRowInSheet(
              'Journal_Vouchers',
              activeVoucher!.id,
              'J',
              this.formatVoucherSheetRow(activeVoucher!),
              activeVoucher!.voucherNo
            )
          );
        } else if (removedVoucherId || removedVoucherNo) {
          secondaryOps.push(() =>
            this.clearRowsInSheetByIds(
              'Journal_Vouchers',
              'J',
              removedVoucherId ? [removedVoucherId] : [],
              removedVoucherNo ? [removedVoucherNo] : undefined
            )
          );
        }
        if (removedLogEffects.deletedLogIds.length > 0) {
          secondaryOps.push(() =>
            this.clearRowsInSheetByIds('Daily_Log_Book_24H', 'Y', removedLogEffects.deletedLogIds)
          );
        }
        for (const modLog of removedLogEffects.updatedLogs) {
          if (!touchedOdometerLog || modLog.id !== touchedOdometerLog.id) {
            secondaryOps.push(() =>
              this.upsertRowInSheet('Daily_Log_Book_24H', modLog.id, 'M', this.formatOdometerSheetRow(modLog, false))
            );
          }
        }
        if (touchedOdometerLog) {
          const targetLog = touchedOdometerLog;
          if (isNewOdometerLog) {
            secondaryOps.push(() =>
              this.appendRowToSheet('Daily_Log_Book_24H', 'Y', this.formatOdometerSheetRow(targetLog, true))
            );
          } else {
            secondaryOps.push(() =>
              this.upsertRowInSheet('Daily_Log_Book_24H', targetLog.id, 'M', this.formatOdometerSheetRow(targetLog, false))
            );
          }
        }
        secondaryOps.push(() => this.flushToGoogleSheetsRemote(['Chart_Of_Accounts', 'Vehicles_Master']));

        const secResults = await Promise.allSettled(secondaryOps.map(op => op()));
        for (let i = 0; i < secResults.length; i++) {
          if (secResults[i].status === 'rejected') {
            try {
              await secondaryOps[i]();
            } catch {
              // Best-effort secondary sync
            }
          }
        }
        this.markFastWriteRemoteSuccess();
      }
      return this.toLiteExpense(updated);
    });
  }

  private applyBillExtractionInMemory(
    expenseId: string,
    extraction: FuelBillExtractionResult,
    options?: { savePumpRateToConfig?: boolean; updatedBy?: string }
  ): { updated: ExpenseRecord; configUpdated: boolean } {
    const cleanId = String(expenseId || '').trim();
    const idx = this.expenses.findIndex(e => e.id === cleanId || e.expenseNo === cleanId);
    if (idx < 0) {
      throw new Error('Expense record not found.');
    }

    const existing = this.expenses[idx];
    const prevSnapshot: ExpenseRecord = { ...existing };

    const validFuelType =
      extraction.fuelType === 'Diesel' ||
      extraction.fuelType === 'Petrol' ||
      extraction.fuelType === 'CNG'
        ? extraction.fuelType
        : undefined;

    const extractedRate =
      extraction.ratePerUnit && Number(extraction.ratePerUnit) > 0
        ? Math.round(Number(extraction.ratePerUnit) * 100) / 100
        : undefined;

    const extractedQty =
      extraction.quantity && Number(extraction.quantity) > 0
        ? Math.round(Number(extraction.quantity) * 100) / 100
        : extractedRate && existing.amount > 0
        ? Math.round((existing.amount / extractedRate) * 100) / 100
        : undefined;

    const nextBillNumber =
      (!existing.billNumber || !existing.billNumber.trim()) && extraction.billNumber
        ? extraction.billNumber
        : existing.billNumber;

    const scannedAt = new Date().toISOString();

    this.removeExpenseLogbookEffects(prevSnapshot);

    const updated: ExpenseRecord = {
      ...existing,
      fuelType: validFuelType || existing.fuelType,
      fuelRate: extractedRate || existing.fuelRate,
      fuelLitres: extractedQty || existing.fuelLitres,
      billNumber: nextBillNumber,
      billExtractedSummary: sanitizeBillExtractedSummary(extraction.summary) || 'Bill read successfully.',
      billScannedAt: scannedAt,
    };

    this.expenses[idx] = updated;

    if (updated.approvalStatus === 'Approved') {
      this.postApprovedExpenseSideEffects(updated, false);
    }

    let configUpdated = false;
    if (options?.savePumpRateToConfig && validFuelType && extractedRate) {
      this.config.fuelRates = {
        ...(this.config.fuelRates || {}),
        [validFuelType]: extractedRate,
        location: this.config.fuelRates?.location || 'Chainpur, Siwan, Bihar 841203',
        updatedAt: scannedAt,
        updatedBy: options.updatedBy || 'Bill Reader',
      };
      configUpdated = true;
    }

    return { updated, configUpdated };
  }

  public async applyBatchFuelBillExtractions(
    items: Array<{ expenseId: string; extraction: FuelBillExtractionResult }>,
    options?: { saveLatestPumpRatesToConfig?: boolean; updatedBy?: string }
  ): Promise<{ updatedExpenses: ExpenseRecord[]; updatedRates: Partial<Record<'Diesel' | 'Petrol' | 'CNG', number>> }> {
    return this.enqueueWrite(async () => {
      const updatedExpenses: ExpenseRecord[] = [];
      const latestRateByType: Record<string, { date: string; rate: number }> = {};

      for (const item of items) {
        const { updated } = this.applyBillExtractionInMemory(item.expenseId, item.extraction, {
          savePumpRateToConfig: false,
        });
        updatedExpenses.push(updated);

        if (
          options?.saveLatestPumpRatesToConfig &&
          (item.extraction.fuelType === 'Diesel' ||
            item.extraction.fuelType === 'Petrol' ||
            item.extraction.fuelType === 'CNG') &&
          item.extraction.ratePerUnit &&
          item.extraction.ratePerUnit > 0
        ) {
          const ft = item.extraction.fuelType;
          const dt = item.extraction.billDate || updated.date || '';
          const prev = latestRateByType[ft];
          if (!prev || dt >= prev.date) {
            latestRateByType[ft] = {
              date: dt,
              rate: Math.round(Number(item.extraction.ratePerUnit) * 100) / 100,
            };
          }
        }
      }

      const updatedRates: Partial<Record<'Diesel' | 'Petrol' | 'CNG', number>> = {};
      if (Object.keys(latestRateByType).length > 0) {
        const nextFuelRates = { ...(this.config.fuelRates || {}) };
        for (const ft of ['Diesel', 'Petrol', 'CNG'] as const) {
          if (latestRateByType[ft]) {
            nextFuelRates[ft] = latestRateByType[ft].rate;
            updatedRates[ft] = latestRateByType[ft].rate;
          }
        }
        nextFuelRates.location = nextFuelRates.location || 'Chainpur, Siwan, Bihar 841203';
        nextFuelRates.updatedAt = new Date().toISOString();
        nextFuelRates.updatedBy = options?.updatedBy || 'Attached Bill Reader';
        this.config.fuelRates = nextFuelRates;
      }

      const tabsToSync = [
        'Expenses_Fuel_Ledger',
        'Daily_Log_Book_24H',
        'Vehicles_Master',
      ];
      if (Object.keys(updatedRates).length > 0) {
        tabsToSync.push('School_Masters');
      }

      await this.internalSyncToGoogleSheets(false, tabsToSync);
      return { updatedExpenses, updatedRates };
    });
  }

  public async updateExpenseApproval(
    id: string,
    payload: { status: 'Approved' | 'Rejected'; approvedBy?: string; rejectionReason?: string }
  ): Promise<ExpenseRecord> {
    return this.enqueueWrite(async () => {
      const record = this.expenses.find(e => e.id === id);
      if (!record) throw new Error('Expense record not found.');
      const prevSnapshot: ExpenseRecord = { ...record };
      record.approvalStatus = payload.status;
      record.approvedBy = payload.approvedBy || 'Admin';
      record.approvedAt = new Date().toISOString().split('T')[0];
      if (payload.rejectionReason) {
        record.rejectionReason = payload.rejectionReason;
      }

      const removedLogEffects = this.removeExpenseLogbookEffects(prevSnapshot);
      let activeVoucher: JournalVoucher | undefined;
      let removedVoucherId: string | undefined;
      let removedVoucherNo: string | undefined;
      let touchedOdometerLog: OdometerLog | undefined;
      let isNewOdometerLog = false;

      if (payload.status === 'Approved') {
        const res = this.postApprovedExpenseSideEffects(record, false);
        activeVoucher = res.voucher;
        touchedOdometerLog = res.touchedOdometerLog;
        isNewOdometerLog = Boolean(res.isNewOdometerLog);
      } else {
        const vchRes = this.syncExpenseVoucher(record);
        activeVoucher = vchRes.voucher;
        removedVoucherId = vchRes.removedVoucherId;
        removedVoucherNo = vchRes.removedVoucherNo;
        this.recalculateAllLedgerBalances();
      }
      if (record.vehicleNumber && record.vehicleNumber !== 'General') {
        this.syncVehicleCurrentOdometer(record.vehicleNumber, record.vehicleId);
      }

      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          const ops: Promise<any>[] = [
            this.upsertRowInSheet(
              'Expenses_Fuel_Ledger',
              record.id,
              'M',
              this.formatExpenseSheetRow(record, false),
              record.expenseNo
            ),
          ];
          if (activeVoucher) {
            ops.push(
              this.upsertRowInSheet(
                'Journal_Vouchers',
                activeVoucher.id,
                'J',
                this.formatVoucherSheetRow(activeVoucher),
                activeVoucher.voucherNo
              )
            );
          } else if (removedVoucherId || removedVoucherNo) {
            ops.push(
              this.clearRowsInSheetByIds(
                'Journal_Vouchers',
                'J',
                removedVoucherId ? [removedVoucherId] : [],
                removedVoucherNo ? [removedVoucherNo] : undefined
              )
            );
          }
          if (removedLogEffects.deletedLogIds.length > 0) {
            ops.push(
              this.clearRowsInSheetByIds('Daily_Log_Book_24H', 'Y', removedLogEffects.deletedLogIds)
            );
          }
          for (const modLog of removedLogEffects.updatedLogs) {
            if (!touchedOdometerLog || modLog.id !== touchedOdometerLog.id) {
              ops.push(
                this.upsertRowInSheet('Daily_Log_Book_24H', modLog.id, 'M', this.formatOdometerSheetRow(modLog, false))
              );
            }
          }
          if (touchedOdometerLog) {
            if (isNewOdometerLog) {
              ops.push(
                this.appendRowToSheet('Daily_Log_Book_24H', 'Y', this.formatOdometerSheetRow(touchedOdometerLog, true))
              );
            } else {
              ops.push(
                this.upsertRowInSheet('Daily_Log_Book_24H', touchedOdometerLog.id, 'M', this.formatOdometerSheetRow(touchedOdometerLog, false))
              );
            }
          }
          ops.push(this.flushToGoogleSheetsRemote(['Chart_Of_Accounts', 'Vehicles_Master']));
          await Promise.all(ops);
          this.markFastWriteRemoteSuccess();
        } catch (primaryErr: any) {
          try {
            await this.internalSyncToGoogleSheets(true, [
              'Expenses_Fuel_Ledger',
              'Chart_Of_Accounts',
              'Journal_Vouchers',
              'Vehicles_Master',
              'Daily_Log_Book_24H',
              'School_Masters',
            ]);
          } catch (fallbackErr: any) {
            if (process.env.VERCEL) {
              throw new Error(
                `Failed to update expense approval in Google Sheets: ${fallbackErr?.message || primaryErr?.message || 'Remote sync failed'}`
              );
            }
          }
        }
      }
      return this.toLiteExpense(record);
    });
  }

  public async deleteExpense(
    id: string,
    audit?: { reason?: string; deletedBy?: string }
  ) {
    return this.enqueueWrite(async () => {
      const reason = String(audit?.reason || '').trim();
      if (reason.length < 3) {
        throw new Error('Deletion reason is mandatory (minimum 3 characters).');
      }
      const target = this.expenses.find(e => e.id === id);
      let removedVoucherId: string | undefined;
      let removedVoucherNo: string | undefined;
      let removedLogEffects: { deletedLogIds: string[]; updatedLogs: OdometerLog[] } = {
        deletedLogIds: [],
        updatedLogs: [],
      };

      if (id) this.explicitlyDeletedIds.add(String(id).trim());
      if (target) {
        if (target.id) this.explicitlyDeletedIds.add(String(target.id).trim());
        if (target.id && /^exp-row-/i.test(target.id) && target.expenseNo) {
          this.explicitlyDeletedIds.add(String(target.expenseNo).trim());
        }
        const targetVoucherNo = `JV-${target.expenseNo}`;
        removedVoucherNo = targetVoucherNo;
        const vch = this.vouchers.find(
          v => (target.voucherId && v.id === target.voucherId) || v.voucherNo === targetVoucherNo
        );
        if (vch) {
          removedVoucherId = vch.id;
          if (vch.id) this.explicitlyDeletedIds.add(vch.id);
          if (vch.id && /^vch-row-/i.test(vch.id) && vch.voucherNo) {
            this.explicitlyDeletedIds.add(vch.voucherNo);
          }
          this.vouchers = this.vouchers.filter(v => v.id !== vch.id && v.voucherNo !== targetVoucherNo);
        }
        removedLogEffects = this.removeExpenseLogbookEffects(target);
      }
      this.deletionAuditLog.push({
        id: String(target?.id || id),
        entityType: 'Expense',
        referenceNo: target?.expenseNo,
        campus: target?.campus,
        amount: target?.amount,
        summary: target ? `${target.category} | ${target.vendorName} | ${target.date}` : undefined,
        reason,
        deletedBy: String(audit?.deletedBy || 'Admin').trim(),
        deletedAt: new Date().toISOString(),
      });
      this.expenses = this.expenses.filter(e => e.id !== id);
      if (target?.vehicleNumber && target.vehicleNumber !== 'General') {
        this.syncVehicleCurrentOdometer(target.vehicleNumber, target.vehicleId);
      }
      this.recalculateAllLedgerBalances();
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          const ops: Promise<any>[] = [
            this.clearRowsInSheetByIds(
              'Expenses_Fuel_Ledger',
              'R',
              [id, target?.id || ''].filter(Boolean),
              target?.expenseNo ? [target.expenseNo] : undefined
            ),
          ];
          if (removedVoucherId || removedVoucherNo) {
            ops.push(
              this.clearRowsInSheetByIds(
                'Journal_Vouchers',
                'J',
                removedVoucherId ? [removedVoucherId] : [],
                removedVoucherNo ? [removedVoucherNo] : undefined
              )
            );
          }
          if (removedLogEffects.deletedLogIds.length > 0) {
            ops.push(
              this.clearRowsInSheetByIds('Daily_Log_Book_24H', 'Y', removedLogEffects.deletedLogIds)
            );
          }
          for (const modLog of removedLogEffects.updatedLogs) {
            ops.push(
              this.upsertRowInSheet('Daily_Log_Book_24H', modLog.id, 'M', this.formatOdometerSheetRow(modLog, false))
            );
          }
          ops.push(this.updateSchoolMastersAuditRows());
          ops.push(this.flushToGoogleSheetsRemote(['Chart_Of_Accounts', 'Vehicles_Master']));
          await Promise.all(ops);
          this.markFastWriteRemoteSuccess();
        } catch (primaryErr: any) {
          try {
            await this.internalSyncToGoogleSheets(true, [
              'Expenses_Fuel_Ledger',
              'Chart_Of_Accounts',
              'Journal_Vouchers',
              'Vehicles_Master',
              'Daily_Log_Book_24H',
              'School_Masters',
            ]);
          } catch (fallbackErr: any) {
            if (process.env.VERCEL) {
              throw new Error(
                `Failed to delete expense in Google Sheets: ${fallbackErr?.message || primaryErr?.message || 'Remote sync failed'}`
              );
            }
          }
        }
      }
      return { success: true };
    });
  }

  // --- Dynamic Expense Heads & Income Heads & Other Incomes ---
  private getExpenseHeadSortBucket(head: ExpenseHead): number {
    const name = String(head?.name || '').trim().toLowerCase();
    if (head?.id === 'eh-1' || /^fuel\b/.test(name) || name.includes('fuel (diesel')) {
      return 0; // Always top
    }
    if (
      name.includes('rental due to breakdown') ||
      (name.includes('rental') && name.includes('breakdown'))
    ) {
      return 2; // Always last
    }
    return 1;
  }

  private normalizeExpenseHeadsOrder(): boolean {
    if (!Array.isArray(this.expenseHeads) || this.expenseHeads.length <= 1) return false;
    const indexed = this.expenseHeads.map((head, idx) => ({
      head,
      idx,
      bucket: this.getExpenseHeadSortBucket(head),
    }));
    indexed.sort((a, b) => (a.bucket !== b.bucket ? a.bucket - b.bucket : a.idx - b.idx));
    const sorted = indexed.map(item => item.head);
    const reordered = sorted.some((h, i) => h.id !== this.expenseHeads[i]?.id);
    if (reordered) {
      this.expenseHeads = sorted;
    }
    return reordered;
  }

  public getExpenseHeads() {
    this.normalizeExpenseHeadsOrder();
    return this.expenseHeads;
  }

  public async saveExpenseHead(data: {
    id?: string;
    name: string;
    category?: string;
    requiresApproval?: boolean;
  }): Promise<ExpenseHead> {
    return this.enqueueWrite(async () => {
      const trimmed = data.name?.trim();
      if (!trimmed) throw new Error('Expense Category name is required.');

      if (data.id) {
        const existingById = this.expenseHeads.find(h => h.id === data.id);
        if (existingById) {
          const prevName = existingById.name;
          existingById.name = trimmed;
          if (data.category) existingById.category = data.category;
          if (data.requiresApproval !== undefined) {
            existingById.requiresApproval = !!data.requiresApproval;
          }
          this.normalizeExpenseHeadsOrder();
          let renamedLinkedExpenses = false;
          if (prevName && prevName !== trimmed) {
            for (const exp of this.expenses) {
              if (exp.category === prevName) {
                exp.category = trimmed;
                this.syncExpenseVoucher(exp);
                renamedLinkedExpenses = true;
              }
            }
            if (renamedLinkedExpenses) {
              this.recalculateAllLedgerBalances();
            }
          }
          await this.internalSyncToGoogleSheets(
            false,
            renamedLinkedExpenses
              ? ['Expense_Heads', 'Expenses_Fuel_Ledger', 'Journal_Vouchers', 'Chart_Of_Accounts']
              : ['Expense_Heads']
          );
          return existingById;
        }
      }

      const existing = this.expenseHeads.find(h => h.name.toLowerCase() === trimmed.toLowerCase());
      if (existing) {
        if (data.category) existing.category = data.category;
        if (data.requiresApproval !== undefined) existing.requiresApproval = !!data.requiresApproval;
        this.normalizeExpenseHeadsOrder();
        await this.internalSyncToGoogleSheets(false, ['Expense_Heads']);
        return existing;
      }

      const head: ExpenseHead = {
        id: `eh-${Date.now()}`,
        name: trimmed,
        category: data.category || 'Direct Expense',
        requiresApproval: !!data.requiresApproval,
        createdAt: new Date().toISOString().split('T')[0],
      };
      this.expenseHeads.push(head);
      this.normalizeExpenseHeadsOrder();
      await this.internalSyncToGoogleSheets(false, ['Expense_Heads']);
      return head;
    });
  }

  public async deleteExpenseHead(id: string) {
    return this.enqueueWrite(async () => {
      const head = this.expenseHeads.find(h => h.id === id);
      if (head) {
        const linked = this.expenses.filter(e => e.category === head.name);
        if (linked.length > 0) {
          throw new Error(
            `Cannot delete Expense Category "${head.name}" because ${linked.length} expense record(s) use it.`
          );
        }
      }
      if (id) this.explicitlyDeletedIds.add(String(id).trim());
      this.expenseHeads = this.expenseHeads.filter(h => h.id !== id);
      await this.internalSyncToGoogleSheets(false, ['Expense_Heads', 'School_Masters']);
      return { success: true };
    });
  }

  public getIncomeHeads() {
    return this.incomeHeads;
  }

  private syncIncomeVoucher(record: IncomeRecord) {
    const targetVoucherNo = `JV-${record.incomeNo}`;
    const existingIdx = this.vouchers.findIndex(
      v => (record.voucherId && v.id === record.voucherId) || v.voucherNo === targetVoucherNo
    );

    const isCash = (record.receivedTo || record.paymentMode || 'Cash') === 'Cash';
    const debitAccountId = isCash ? 'acc-101' : 'acc-102';
    const debitAccountCode = isCash ? '1010' : '1020';
    const debitAccountName = isCash
      ? 'Cash in Hand (Transport Counter)'
      : 'State Bank of India - School Transport A/C';

    const incAcc = this.accounts.find(a => a.id === 'acc-401' || a.code === '4010') || {
      id: 'acc-401',
      code: '4010',
      name: 'Transport Fee & Operations Revenue',
    };

    const headName = record.incomeHeadName || record.headName || 'Other Income';
    const payer = record.name || record.receivedFrom || record.partyName || 'General Payer';
    const desc = record.description || record.narration || record.remarks || headName;
    const campus = String(record.campus || 'Sr').trim().toLowerCase().startsWith('jr') ? 'Jr' : 'Sr';

    this.explicitlyDeletedIds.delete(targetVoucherNo);

    const updatedFields = {
      voucherNo: targetVoucherNo,
      date: record.date,
      campus,
      voucherType: 'Receipt' as const,
      narration: `${headName} - ${desc} (From: ${payer})`,
      status: 'Posted' as const,
      totalDebit: record.amount,
      totalCredit: record.amount,
      createdBy: record.recordedBy,
      partyName: payer,
      referenceNo: record.invoiceNumber || record.referenceNo,
      lines: [
        {
          accountId: debitAccountId,
          accountCode: debitAccountCode,
          accountName: debitAccountName,
          debit: record.amount,
          credit: 0,
          partyName: payer,
        },
        {
          accountId: incAcc.id,
          accountCode: incAcc.code,
          accountName: incAcc.name,
          debit: 0,
          credit: record.amount,
          partyName: payer,
        },
      ],
    };

    if (existingIdx >= 0) {
      const existing = this.vouchers[existingIdx];
      this.explicitlyDeletedIds.delete(existing.id);
      this.vouchers[existingIdx] = {
        ...existing,
        ...updatedFields,
      };
      record.voucherId = existing.id;
      record.voucherNo = targetVoucherNo;
    } else {
      const vch: JournalVoucher = {
        id: `vch-inc-${Date.now()}-${Math.floor(Math.random() * 100)}`,
        ...updatedFields,
      };
      this.vouchers.unshift(vch);
      record.voucherId = vch.id;
      record.voucherNo = targetVoucherNo;
    }
  }

  public async saveIncomeHead(data: {
    id?: string;
    name: string;
    category?: string;
    description?: string;
  }): Promise<IncomeHead> {
    return this.enqueueWrite(async () => {
      const trimmed = data.name?.trim();
      if (!trimmed) throw new Error('Income Head name is required.');
      const trimmedDesc = data.description?.trim() || undefined;

      if (data.id) {
        const existingById = this.incomeHeads.find(h => h.id === data.id);
        if (existingById) {
          const prevName = existingById.name;
          existingById.name = trimmed;
          if (data.category) existingById.category = data.category;
          if (trimmedDesc !== undefined) existingById.description = trimmedDesc;
          let renamedLinked = false;
          if (prevName && prevName !== trimmed) {
            for (const inc of this.incomes) {
              if (inc.incomeHeadId === existingById.id || inc.incomeHeadName === prevName) {
                inc.incomeHeadName = trimmed;
                this.syncIncomeVoucher(inc);
                renamedLinked = true;
              }
            }
          }
          await this.syncTabsWithBoundedTimeout(
            renamedLinked
              ? ['Income_Heads', 'Other_Incomes', 'Journal_Vouchers']
              : ['Income_Heads']
          );
          return existingById;
        }
      }

      const existing = this.incomeHeads.find(h => h.name.toLowerCase() === trimmed.toLowerCase());
      if (existing) {
        if (data.category) existing.category = data.category;
        if (trimmedDesc && !existing.description) existing.description = trimmedDesc;
        await this.syncTabsWithBoundedTimeout(['Income_Heads']);
        return existing;
      }

      const head: IncomeHead = {
        id: `ih-${Date.now()}-${Math.floor(Math.random() * 100)}`,
        name: trimmed,
        category: data.category || 'Indirect Income',
        description: trimmedDesc,
        createdAt: getIstDateTimeParts().dateStr,
      };
      this.incomeHeads.unshift(head);
      await this.syncTabsWithBoundedTimeout(['Income_Heads']);
      return head;
    });
  }

  public async deleteIncomeHead(id: string) {
    return this.enqueueWrite(async () => {
      const head = this.incomeHeads.find(h => h.id === id);
      if (head) {
        const linked = this.incomes.filter(
          i => i.incomeHeadId === head.id || i.incomeHeadName === head.name
        );
        if (linked.length > 0) {
          throw new Error(
            `Cannot delete Income Head "${head.name}" because ${linked.length} income record(s) use it.`
          );
        }
      }
      if (id) this.explicitlyDeletedIds.add(String(id).trim());
      this.incomeHeads = this.incomeHeads.filter(h => h.id !== id);
      await this.syncTabsWithBoundedTimeout(['Income_Heads', 'School_Masters']);
      return { success: true };
    });
  }

  public getIncomes() {
    return this.sortIncomesNewestFirst(this.incomes);
  }

  public async addIncome(data: Omit<IncomeRecord, 'id' | 'incomeNo'>): Promise<IncomeRecord> {
    return this.enqueueWrite(async () => {
      const amt = Math.round((Number(data.amount) || 0) * 100) / 100;
      if (!Number.isFinite(amt) || amt <= 0) {
        throw new Error('Income amount must be greater than ₹0.');
      }
      const istToday = getIstDateTimeParts().dateStr;
      const entryDate = /^\d{4}-\d{2}-\d{2}$/.test(String(data.date || '').trim())
        ? String(data.date).trim()
        : istToday;
      const ymPrefix = `INC-${entryDate.slice(2, 7).replace('-', '')}-`;
      const usedNos = new Set(
        this.incomes.map(i => String(i.incomeNo || '').trim()).filter(Boolean)
      );
      let nextSeq = 1;
      for (const no of usedNos) {
        if (no.startsWith(ymPrefix)) {
          const parsed = parseInt(no.slice(ymPrefix.length), 10);
          if (!isNaN(parsed) && parsed >= nextSeq) nextSeq = parsed + 1;
        }
      }
      for (const delId of this.explicitlyDeletedIds) {
        const cleanDel = String(delId || '').trim();
        if (cleanDel.startsWith(ymPrefix)) {
          const parsed = parseInt(cleanDel.slice(ymPrefix.length), 10);
          if (!isNaN(parsed) && parsed >= nextSeq) nextSeq = parsed + 1;
        }
      }
      const auditedDeletedIncNos = new Set<string>();
      for (const aud of this.deletionAuditLog) {
        if (aud.entityType === 'Income' && aud.referenceNo) {
          const cleanRef = String(aud.referenceNo).trim();
          auditedDeletedIncNos.add(cleanRef);
          if (cleanRef.startsWith(ymPrefix)) {
            const parsed = parseInt(cleanRef.slice(ymPrefix.length), 10);
            if (!isNaN(parsed) && parsed >= nextSeq) nextSeq = parsed + 1;
          }
        }
      }
      let incNo = `${ymPrefix}${nextSeq.toString().padStart(3, '0')}`;
      while (
        usedNos.has(incNo) ||
        auditedDeletedIncNos.has(incNo) ||
        this.explicitlyDeletedIds.has(incNo) ||
        this.explicitlyDeletedIds.has(`JV-${incNo}`)
      ) {
        nextSeq++;
        incNo = `${ymPrefix}${nextSeq.toString().padStart(3, '0')}`;
      }

      const modeRaw = String(data.receivedTo || data.paymentMode || 'Cash').trim();
      const mode: 'Cash' | 'UPI' | 'Bank' =
        modeRaw.toLowerCase() === 'upi' ? 'UPI' : modeRaw.toLowerCase() === 'bank' ? 'Bank' : 'Cash';
      const payer = String(data.name || data.receivedFrom || data.partyName || '').trim() || 'General Payer';
      const desc = String(data.description || data.narration || data.remarks || '').trim();
      const invRef = String(data.invoiceNumber || data.referenceNo || incNo).trim();
      const campus: 'Sr' | 'Jr' =
        String(data.campus || '').trim().toLowerCase().startsWith('jr') ? 'Jr' : 'Sr';

      const record: IncomeRecord = {
        ...data,
        id: `inc-${Date.now()}-${Math.floor(Math.random() * 100)}`,
        incomeNo: incNo,
        date: entryDate,
        campus,
        incomeHeadName: data.incomeHeadName || data.headName || 'Other Income',
        name: payer,
        receivedFrom: payer,
        receivedTo: mode,
        paymentMode: mode,
        invoiceNumber: invRef,
        referenceNo: invRef,
        description: desc,
        narration: desc,
        amount: amt,
        recordedBy: data.recordedBy || 'Admin',
      };

      this.incomes.unshift(record);
      this.incomes = this.sortIncomesNewestFirst(this.incomes);
      this.syncIncomeVoucher(record);
      this.recalculateAllLedgerBalances();

      await this.syncTabsWithBoundedTimeout([
        'Other_Incomes',
        'Journal_Vouchers',
        'Chart_Of_Accounts',
      ]);
      return record;
    });
  }

  public async deleteIncome(
    id: string,
    audit?: { reason?: string; deletedBy?: string }
  ) {
    return this.enqueueWrite(async () => {
      const reason = String(audit?.reason || '').trim();
      if (reason.length < 3) {
        throw new Error('Deletion reason is mandatory (minimum 3 characters).');
      }
      const target = this.incomes.find(i => i.id === id);
      if (id) this.explicitlyDeletedIds.add(String(id).trim());
      if (target?.id) this.explicitlyDeletedIds.add(String(target.id).trim());
      if (target?.id && /^inc-row-/i.test(target.id) && target?.incomeNo) {
        this.explicitlyDeletedIds.add(String(target.incomeNo).trim());
      }
      this.incomes = this.incomes.filter(i => i.id !== id);

      if (target) {
        const linkedVoucherNo = `JV-${target.incomeNo}`;
        const linkedVoucher = this.vouchers.find(
          v => (target.voucherId && v.id === target.voucherId) || v.voucherNo === linkedVoucherNo
        );
        if (linkedVoucher) {
          if (linkedVoucher.id) this.explicitlyDeletedIds.add(String(linkedVoucher.id).trim());
          if (linkedVoucher.id && /^vch-row-/i.test(linkedVoucher.id) && linkedVoucher.voucherNo) {
            this.explicitlyDeletedIds.add(String(linkedVoucher.voucherNo).trim());
          }
          this.vouchers = this.vouchers.filter(
            v => v.id !== linkedVoucher.id && v.voucherNo !== linkedVoucher.voucherNo
          );
        }
      }

      this.deletionAuditLog.push({
        id: String(target?.id || id),
        entityType: 'Income',
        referenceNo: target?.incomeNo,
        campus: target?.campus,
        amount: target?.amount,
        summary: target ? `${target.incomeHeadName || target.headName || 'Other Income'} | ${target.name} | ${target.date}` : undefined,
        reason,
        deletedBy: String(audit?.deletedBy || 'Admin').trim(),
        deletedAt: new Date().toISOString(),
      });

      this.recalculateAllLedgerBalances();
      await this.syncTabsWithBoundedTimeout([
        'Other_Incomes',
        'Journal_Vouchers',
        'Chart_Of_Accounts',
        'School_Masters',
      ]);
      return { success: true };
    });
  }

  // --- Behaviour & Discipline Records ---
  public getDisciplineRecords() {
    return this.disciplineRecords;
  }

  public async saveDisciplineRecord(data: Partial<DisciplineRecord>): Promise<DisciplineRecord> {
    return this.enqueueWrite(async () => {
      const student = this.students.find(s => s.id === data.studentId);
      if (!student && !data.studentName) {
        throw new Error('Member selection is required to record a behaviour/discipline issue.');
      }
      if (!data.concern?.trim()) {
        throw new Error('Concern / mischief description is required.');
      }
      if (!data.actionTaken?.trim()) {
        throw new Error('Action taken is required.');
      }

      const routeObj = this.routes.find(r => r.id === student?.routeId || r.code === student?.routeCode);

      if (data.id) {
        const idx = this.disciplineRecords.findIndex(d => d.id === data.id);
        if (idx >= 0) {
          this.disciplineRecords[idx] = {
            ...this.disciplineRecords[idx],
            ...data,
          } as DisciplineRecord;
          await this.internalSyncToGoogleSheets();
          return this.disciplineRecords[idx];
        }
      }

      const newRec: DisciplineRecord = {
        id: `disc-${Date.now()}`,
        date: data.date || new Date().toISOString().split('T')[0],
        studentId: student?.id || data.studentId || '',
        admissionNo: student?.admissionNo || data.admissionNo || '',
        studentName: student?.name || data.studentName || '',
        memberType: student?.memberType || data.memberType || 'Student',
        classSection: student ? `${student.class}-${student.section}` : (data.classSection || ''),
        routeCode: student?.routeCode || data.routeCode || routeObj?.code || '',
        vehicleNumber: data.vehicleNumber || routeObj?.vehicleNumber || 'UP 70 BT 7175',
        concern: data.concern.trim(),
        actionTaken: data.actionTaken.trim(),
        reportedBy: data.reportedBy || 'Transport Coordinator',
        severity: data.severity || 'Moderate',
      };

      this.disciplineRecords.unshift(newRec);
      await this.internalSyncToGoogleSheets();
      return newRec;
    });
  }

  public async deleteDisciplineRecord(id: string) {
    return this.enqueueWrite(async () => {
      if (id) this.explicitlyDeletedIds.add(String(id).trim());
      this.disciplineRecords = this.disciplineRecords.filter(d => d.id !== id);
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }

  // --- Accounts & Vouchers ---
  public getAccounts() { return this.accounts; }
  public getVouchers() { return this.vouchers; }

  public async postJournalVoucher(v: Omit<JournalVoucher, 'id' | 'voucherNo' | 'status'> & { id?: string; voucherNo?: string }): Promise<JournalVoucher> {
    return this.enqueueWrite(async () => {
      const lines = Array.isArray(v.lines) ? v.lines : [];
      if (lines.length < 2) {
        throw new Error('Journal voucher must have at least two balanced lines.');
      }
      const totalDebit = lines.reduce((sum, l) => sum + Number(l.debit || 0), 0);
      const totalCredit = lines.reduce((sum, l) => sum + Number(l.credit || 0), 0);

      if (totalDebit <= 0 || Math.abs(totalDebit - totalCredit) > 0.01) {
        throw new Error(`Unbalanced Voucher! Total Debit (₹${totalDebit.toFixed(2)}) must equal Total Credit (₹${totalCredit.toFixed(2)}).`);
      }

      const voucher: JournalVoucher = {
        ...v,
        lines,
        id: v.id || `vch-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        voucherNo: v.voucherNo || `JV-${Date.now().toString().slice(-6)}`,
        status: 'Posted',
        totalDebit,
        totalCredit,
      };

      this.vouchers.unshift(voucher);
      this.recalculateAllLedgerBalances();
      await this.internalSyncToGoogleSheets(false, ['Journal_Vouchers', 'Chart_Of_Accounts']);
      return voucher;
    });
  }

  private async recordCashBankContraTransfer(
    direction: 'deposit' | 'withdrawal',
    data: {
      campus?: 'Sr' | 'Jr' | string;
      date?: string;
      amount: number;
      bankAccountName?: string;
      referenceNo?: string;
      narration?: string;
      depositedBy?: string;
      role?: string;
    }
  ): Promise<{ voucher: JournalVoucher; accounts: AccountHead[] }> {
    return this.enqueueWrite(async () => {
      const actionLabel = direction === 'withdrawal' ? 'bank withdrawals' : 'bank deposits';
      if (data.role === 'Principal') {
        throw new Error(`Principal role is view-only and cannot record ${actionLabel}.`);
      }
      const amt = Math.round((Number(data.amount) || 0) * 100) / 100;
      if (!Number.isFinite(amt) || amt <= 0) {
        throw new Error(
          direction === 'withdrawal'
            ? 'Withdrawal amount must be greater than ₹0.'
            : 'Deposit amount must be greater than ₹0.'
        );
      }

      const todayStr = getIstDateTimeParts().dateStr;
      const requestedDate = String(data.date || '').trim();
      const isIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate);
      const transferDate = data.role === 'Admin' && isIsoDate ? requestedDate : todayStr;
      const campus: 'Sr' | 'Jr' =
        String(data.campus || '').trim().toLowerCase().startsWith('jr') ? 'Jr' : 'Sr';

      const cashAcc = this.accounts.find(a => a.id === 'acc-101' || a.code === '1010') || {
        id: 'acc-101',
        code: '1010',
        name: 'Cash in Hand (Transport Counter)',
      };
      const bankAcc = this.accounts.find(a => a.id === 'acc-102' || a.code === '1020') || {
        id: 'acc-102',
        code: '1020',
        name: 'State Bank of India - School Transport A/C',
      };

      const bankAccountName = String(data.bankAccountName || '').trim() || bankAcc.name;
      const referenceNo = String(data.referenceNo || '').trim();
      const handledBy = String(data.depositedBy || data.role || 'Coordinator').trim();
      const customNote = String(data.narration || '').trim();

      const dateToken = transferDate.replace(/-/g, '');
      const existingSeq = this.vouchers.filter(v => String(v.voucherNo || '').startsWith(`CNTR-${dateToken}`)).length;
      const voucherNo = `CNTR-${dateToken}-${String(existingSeq + 1).padStart(3, '0')}-${Math.floor(10 + Math.random() * 90)}`;

      const defaultNarration =
        direction === 'withdrawal'
          ? `Cash Withdrawn from ${bankAccountName} (${campus} Campus)${referenceNo ? ` • Cheque/Ref: ${referenceNo}` : ''}`
          : `Cash Deposited into ${bankAccountName} (${campus} Campus)${referenceNo ? ` • Slip/Ref: ${referenceNo}` : ''}`;

      const lines =
        direction === 'withdrawal'
          ? [
              {
                accountId: cashAcc.id,
                accountCode: cashAcc.code,
                accountName: cashAcc.name,
                debit: amt,
                credit: 0,
                partyName: `${campus} Campus Cash Counter`,
              },
              {
                accountId: bankAcc.id,
                accountCode: bankAcc.code,
                accountName: bankAcc.name,
                debit: 0,
                credit: amt,
                partyName: bankAccountName,
              },
            ]
          : [
              {
                accountId: bankAcc.id,
                accountCode: bankAcc.code,
                accountName: bankAcc.name,
                debit: amt,
                credit: 0,
                partyName: bankAccountName,
              },
              {
                accountId: cashAcc.id,
                accountCode: cashAcc.code,
                accountName: cashAcc.name,
                debit: 0,
                credit: amt,
                partyName: `${campus} Campus Cash Counter`,
              },
            ];

      const voucher: JournalVoucher = {
        id: `vch-cntr-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        voucherNo,
        date: transferDate,
        campus,
        voucherType: 'Contra',
        narration: customNote || defaultNarration,
        status: 'Posted',
        totalDebit: amt,
        totalCredit: amt,
        createdBy: handledBy,
        partyName: bankAccountName,
        bankAccountName,
        referenceNo: referenceNo || undefined,
        depositedBy: handledBy,
        lines,
      };

      this.vouchers.unshift(voucher);
      this.recalculateAllLedgerBalances();
      await this.syncTabsWithBoundedTimeout(['Journal_Vouchers', 'Chart_Of_Accounts']);
      return { voucher, accounts: this.accounts };
    });
  }

  public async recordCashToBankDeposit(data: {
    campus?: 'Sr' | 'Jr' | string;
    date?: string;
    amount: number;
    bankAccountName?: string;
    referenceNo?: string;
    narration?: string;
    depositedBy?: string;
    role?: string;
  }): Promise<{ voucher: JournalVoucher; accounts: AccountHead[] }> {
    return this.recordCashBankContraTransfer('deposit', data);
  }

  public async recordBankToCashWithdrawal(data: {
    campus?: 'Sr' | 'Jr' | string;
    date?: string;
    amount: number;
    bankAccountName?: string;
    referenceNo?: string;
    narration?: string;
    depositedBy?: string;
    role?: string;
  }): Promise<{ voucher: JournalVoucher; accounts: AccountHead[] }> {
    return this.recordCashBankContraTransfer('withdrawal', data);
  }

  public async recordInterCampusBalanceTransfer(data: {
    fromCampus: 'Sr' | 'Jr' | string;
    fromMode: 'Cash' | 'Bank' | string;
    toCampus: 'Sr' | 'Jr' | string;
    toMode: 'Cash' | 'Bank' | string;
    date?: string;
    amount: number;
    bankAccountName?: string;
    referenceNo?: string;
    narration?: string;
    transferredBy?: string;
    role?: string;
  }): Promise<{ voucher: JournalVoucher; accounts: AccountHead[] }> {
    return this.enqueueWrite(async () => {
      if (data.role !== 'Admin') {
        throw new Error('Access Denied: Only Admin can transfer balances between campuses.');
      }
      const amt = Math.round((Number(data.amount) || 0) * 100) / 100;
      if (!Number.isFinite(amt) || amt <= 0) {
        throw new Error('Transfer amount must be greater than ₹0.');
      }

      const fromCampus: 'Sr' | 'Jr' =
        String(data.fromCampus || '').trim().toLowerCase().startsWith('jr') ? 'Jr' : 'Sr';
      const toCampus: 'Sr' | 'Jr' =
        String(data.toCampus || '').trim().toLowerCase().startsWith('jr') ? 'Jr' : 'Sr';
      const fromMode: 'Cash' | 'Bank' =
        String(data.fromMode || '').trim().toLowerCase() === 'cash' ? 'Cash' : 'Bank';
      const toMode: 'Cash' | 'Bank' =
        String(data.toMode || '').trim().toLowerCase() === 'cash' ? 'Cash' : 'Bank';

      if (fromCampus === toCampus && fromMode === toMode) {
        throw new Error(
          'Source and destination campus/mode cannot be identical. Please choose a different destination campus or fund mode.'
        );
      }

      const todayStr = getIstDateTimeParts().dateStr;
      const requestedDate = String(data.date || '').trim();
      const isIsoDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate);
      const transferDate = isIsoDate ? requestedDate : todayStr;

      const cashAcc = this.accounts.find(a => a.id === 'acc-101' || a.code === '1010') || {
        id: 'acc-101',
        code: '1010',
        name: 'Cash in Hand (Transport Counter)',
      };
      const bankAcc = this.accounts.find(a => a.id === 'acc-102' || a.code === '1020') || {
        id: 'acc-102',
        code: '1020',
        name: 'State Bank of India - School Transport A/C',
      };

      const bankAccountName = String(data.bankAccountName || '').trim() || bankAcc.name;
      const referenceNo = String(data.referenceNo || '').trim();
      const handledBy = String(data.transferredBy || data.role || 'Admin').trim();
      const customNote = String(data.narration || '').trim();

      const dateToken = transferDate.replace(/-/g, '');
      const existingSeq = this.vouchers.filter(v =>
        String(v.voucherNo || '').startsWith(`XFER-${dateToken}`)
      ).length;
      const voucherNo = `XFER-${dateToken}-${String(existingSeq + 1).padStart(3, '0')}-${Math.floor(10 + Math.random() * 90)}`;

      const fromModeLabel = fromMode === 'Cash' ? 'Cash' : 'Online / Bank';
      const toModeLabel = toMode === 'Cash' ? 'Cash' : 'Online / Bank';
      const defaultNarration = `Inter-Campus Balance Transfer: ${fromCampus} Campus (${fromModeLabel}) ➔ ${toCampus} Campus (${toModeLabel})${
        referenceNo ? ` • Ref/Chq: ${referenceNo}` : ''
      }`;

      const destAcc = toMode === 'Cash' ? cashAcc : bankAcc;
      const srcAcc = fromMode === 'Cash' ? cashAcc : bankAcc;

      const voucher: JournalVoucher = {
        id: `vch-xfer-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        voucherNo,
        date: transferDate,
        campus: fromCampus,
        voucherType: 'Contra',
        narration: customNote || defaultNarration,
        status: 'Posted',
        totalDebit: amt,
        totalCredit: amt,
        createdBy: handledBy,
        approvedBy: handledBy,
        partyName: `${fromCampus} (${fromModeLabel}) ➔ ${toCampus} (${toModeLabel})`,
        bankAccountName: fromMode === 'Bank' || toMode === 'Bank' ? bankAccountName : undefined,
        referenceNo: referenceNo || undefined,
        depositedBy: handledBy,
        transferFromCampus: fromCampus,
        transferFromMode: fromMode,
        transferToCampus: toCampus,
        transferToMode: toMode,
        lines: [
          {
            accountId: destAcc.id,
            accountCode: destAcc.code,
            accountName: destAcc.name,
            debit: amt,
            credit: 0,
            partyName: `${toCampus} Campus ${toMode === 'Cash' ? 'Cash Counter' : bankAccountName}`,
          },
          {
            accountId: srcAcc.id,
            accountCode: srcAcc.code,
            accountName: srcAcc.name,
            debit: 0,
            credit: amt,
            partyName: `${fromCampus} Campus ${fromMode === 'Cash' ? 'Cash Counter' : bankAccountName}`,
          },
        ],
      };

      this.vouchers.unshift(voucher);
      this.recalculateAllLedgerBalances();
      await this.syncTabsWithBoundedTimeout(['Journal_Vouchers', 'Chart_Of_Accounts']);
      return { voucher, accounts: this.accounts };
    });
  }

  public async deleteVoucher(
    id: string,
    audit?: { reason?: string; deletedBy?: string }
  ): Promise<{ success: boolean; accounts: AccountHead[] }> {
    return this.enqueueWrite(async () => {
      const reason = String(audit?.reason || '').trim();
      if (reason.length < 3) {
        throw new Error('Deletion reason is mandatory (minimum 3 characters).');
      }
      const target = this.vouchers.find(v => v.id === id || v.voucherNo === id);
      if (!target) {
        throw new Error('Voucher not found.');
      }
      const vNo = String(target.voucherNo || '');
      if (vNo.startsWith('JV-EXP-')) {
        const hasLinkedExpense = this.expenses.some(
          e => e.voucherId === target.id || `JV-${e.expenseNo}` === vNo
        );
        if (hasLinkedExpense) {
          throw new Error('Linked expense vouchers must be deleted from the Expenses ledger.');
        }
      }
      if (vNo.startsWith('JV-INC-')) {
        throw new Error('Linked other-income vouchers must be deleted from the Other Income ledger.');
      }
      if (target.id) this.explicitlyDeletedIds.add(String(target.id).trim());
      if (target.id && /^vch-row-/i.test(target.id) && target.voucherNo) {
        this.explicitlyDeletedIds.add(String(target.voucherNo).trim());
      }
      this.deletionAuditLog.push({
        id: target.id,
        entityType: 'Voucher',
        referenceNo: target.voucherNo,
        campus: target.campus,
        amount: target.totalDebit,
        summary: `${target.voucherType} | ${target.narration} | ${target.date}`,
        reason,
        deletedBy: String(audit?.deletedBy || 'Admin').trim(),
        deletedAt: new Date().toISOString(),
      });
      this.vouchers = this.vouchers.filter(v => v.id !== target.id && v.voucherNo !== target.voucherNo);
      this.recalculateAllLedgerBalances();
      await this.syncTabsWithBoundedTimeout(['Journal_Vouchers', 'Chart_Of_Accounts', 'School_Masters']);
      return { success: true, accounts: this.accounts };
    });
  }

  // --- Fees & Invoices ---
  public getInvoices(month?: string) {
    if (month) return this.invoices.filter(i => i.month === month);
    return this.invoices;
  }
  public getReceipts() { return this.receipts; }
  public getLiteReceipts() { return this.receipts.map(r => this.toLiteReceipt(r)); }
  public getFollowUps() { return this.followUps; }
  public getWarningLetters() { return this.warningLetters; }

  public async runMonthlyBilling(month: string, runBy = 'Admin'): Promise<{ createdCount: number; totalBilled: number }> {
    return this.enqueueWrite(async () => {
      if (!month || !month.trim()) {
        throw new Error('Billing Month is mandatory.');
      }
      let createdCount = 0;
      let totalBilled = 0;

      for (const student of this.students) {
        // Generate monthly auto-fee dues for both Active and Suspended members (exclude only 'Left' or 'Needs Setup')
        if (student.transportStatus !== 'Active' && student.transportStatus !== 'Suspended') continue;
        const key = `BILL-${month}-${student.id}`;
        const already = this.invoices.find(
          i => i.idempotencyKey === key || (i.studentId === student.id && i.month.toLowerCase() === month.toLowerCase())
        );
        if (already) continue;

        const net = Math.max(0, (Number(student.monthlyFee) || 0) - (Number(student.concessionAmount) || 0));
        if (net <= 0) continue;

        const inv: FeeInvoice = {
          id: `inv-${Date.now()}-${createdCount}`,
          invoiceNo: `INV-${month.replace(/\s+/g, '').replace('-', '')}-${(this.invoices.length + 1).toString().padStart(4, '0')}`,
          studentId: student.id,
          admissionNo: student.admissionNo,
          studentName: student.name,
          month,
          baseFee: Number(student.monthlyFee) || 0,
          concession: Number(student.concessionAmount) || 0,
          netAmount: net,
          paidAmount: 0,
          balanceDue: net,
          status: 'Unpaid',
          dueDate: `${month}-10`,
          idempotencyKey: key,
        };

        this.invoices.unshift(inv);
        student.balanceDue = (Number(student.balanceDue) || 0) + net;
        createdCount++;
        totalBilled += net;
      }

      await this.internalSyncToGoogleSheets();
      return { createdCount, totalBilled };
    });
  }

  public async recordReceipt(data: {
    studentId: string;
    campus?: string;
    role?: string;
    amount: number;
    discountAmount?: number;
    lateFine?: number;
    lateFineAmount?: number;
    lateFineWaiver?: number;
    invoiceDiscounts?: Record<string, number>;
    selectedInvoiceIds?: string[];
    feeBreakupDescription?: string;
    date?: string;
    paymentMode: 'Cash' | 'Bank' | 'UPI';
    referenceNo?: string;
    upiScreenshot?: string;
    receivedBy: string;
    remarks?: string;
  }) {
    return this.enqueueWrite(async () => {
      if (!data.studentId) throw new Error('Member selection is mandatory to receive fees.');
      const student = this.students.find(s => s.id === data.studentId);
      if (!student) throw new Error('Selected member record was not found.');

      const callerRoleStr = String(data.role || data.receivedBy || '').trim().toLowerCase();
      const isCallerAdmin =
        !callerRoleStr ||
        callerRoleStr.startsWith('admin') ||
        callerRoleStr.includes('chief transport');

      const requestedFeeDiscount = Math.max(0, Number(data.discountAmount) || 0);
      const hasRequestedInvoiceDiscount = Object.values(data.invoiceDiscounts || {}).some(
        v => (Number(v) || 0) > 0
      );

      if (!isCallerAdmin && (requestedFeeDiscount > 0 || hasRequestedInvoiceDiscount)) {
        throw new Error(
          'Only Admin can discount member actual transport fees or previous dues. Transport Assistant and Coordinator can only discount Late Fine.'
        );
      }

      const totalDiscount = isCallerAdmin ? requestedFeeDiscount : 0;
      const lateFineCharged = Math.max(0, Number(data.lateFine ?? data.lateFineAmount) || 0);
      const lateFineWaiver = Math.min(100, Math.max(0, Number(data.lateFineWaiver) || 0));
      const netPaid = Number(data.amount) || 0;
      if (netPaid <= 0 && totalDiscount <= 0) {
        throw new Error('Received Fee Amount must be greater than ₹0.');
      }
      if (!data.paymentMode) {
        throw new Error('Payment Mode (Cash / Bank / UPI) is mandatory.');
      }
      if (
        (data.paymentMode === 'UPI' || data.paymentMode === 'Bank') &&
        (!data.upiScreenshot ||
          !String(data.upiScreenshot).trim() ||
          data.upiScreenshot === '[ATTACHMENT_STORED]')
      ) {
        throw new Error(
          `Payment Proof / Screenshot attachment is compulsory when payment is made through ${
            data.paymentMode === 'UPI' ? 'UPI' : 'Bank Transfer'
          }.`
        );
      }
      const feePortionPaid = Math.max(0, netPaid - lateFineCharged);
      const receiptDate = data.date || new Date().toISOString().split('T')[0];

      // Idempotency & Duplicate Prevention Guard:
      // 1. If an identical receipt for this student + amount + breakup was just recorded within the last 45 seconds, return it directly
      const recentDuplicate = this.receipts.find(r => {
        if (r.studentId !== student.id) return false;
        if (Number(r.amount) !== netPaid) return false;
        if (
          data.feeBreakupDescription &&
          String(r.feeBreakupDescription || '').trim() !== String(data.feeBreakupDescription).trim()
        ) {
          return false;
        }
        const tsMatch = /^rec-(\d+)/.exec(String(r.id || ''));
        if (tsMatch) {
          const elapsedMs = Date.now() - Number(tsMatch[1]);
          if (elapsedMs >= 0 && elapsedMs < 45000) return true;
        }
        return false;
      });
      if (recentDuplicate) {
        return recentDuplicate;
      }

      // 2. If specific invoices were selected and ALL of them are already Paid, prevent creating a duplicate receipt
      if (data.selectedInvoiceIds && data.selectedInvoiceIds.length > 0) {
        const selectedInvs = this.invoices.filter(
          i => data.selectedInvoiceIds!.includes(i.id) && i.studentId === student.id
        );
        if (
          selectedInvs.length > 0 &&
          selectedInvs.every(i => i.status === 'Paid' || Number(i.balanceDue) <= 0)
        ) {
          const matchingExisting = this.receipts.find(
            r => r.studentId === student.id && Number(r.amount) === netPaid
          );
          if (matchingExisting) {
            return matchingExisting;
          }
          throw new Error(
            'The selected fee month(s) / dues are already marked as Paid for this member. Duplicate receipt prevented.'
          );
        }
      }

      // Apply month-specific discounts if provided (Strictly Admin Only)
      if (isCallerAdmin && data.invoiceDiscounts) {
        for (const [invId, discVal] of Object.entries(data.invoiceDiscounts)) {
          const d = Number(discVal) || 0;
          if (d > 0) {
            const inv = this.invoices.find(i => i.id === invId && i.studentId === student.id);
            if (inv) {
              inv.concession += d;
              inv.netAmount = Math.max(0, inv.baseFee - inv.concession);
              inv.balanceDue = Math.max(0, inv.netAmount - inv.paidAmount);
            }
          }
        }
      }

      // Collision-free sequential receipt number (check remote Fee_Receipts!B2:B if Google Sheets is active)
      const ymSource = /^\d{4}-\d{2}/.test(receiptDate)
        ? receiptDate
        : new Date().toISOString().split('T')[0];
      const ymPrefix = `REC-${ymSource.slice(2, 7).replace('-', '')}-`;
      const knownReceiptNos = new Set<string>(
        this.receipts.map(r => String(r.receiptNo || '').trim()).filter(Boolean)
      );
      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          const remoteNosRes = await Promise.race([
            this.sheetsClient.spreadsheets.values.get({
              spreadsheetId: this.sheetId,
              range: 'Fee_Receipts!B2:B',
            }),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
          ]);
          const rows = (remoteNosRes as any)?.data?.values;
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const rNo = String(row?.[0] || '').trim();
              if (rNo) knownReceiptNos.add(rNo);
            }
          }
        } catch {
          // Non-fatal: proceed with local receipt numbers
        }
      }
      let maxSeq = 0;
      for (const rNo of knownReceiptNos) {
        if (rNo.startsWith(ymPrefix)) {
          const num = parseInt(rNo.slice(ymPrefix.length), 10);
          if (!isNaN(num) && num > maxSeq) maxSeq = num;
        }
      }
      for (const delId of this.explicitlyDeletedIds) {
        if (delId.startsWith(ymPrefix)) {
          const num = parseInt(delId.slice(ymPrefix.length), 10);
          if (!isNaN(num) && num > maxSeq) maxSeq = num;
        }
      }
      const auditedDeletedRecNos = new Set<string>();
      for (const aud of this.deletionAuditLog) {
        if (aud.entityType === 'Receipt' && aud.referenceNo) {
          const cleanRef = String(aud.referenceNo).trim();
          auditedDeletedRecNos.add(cleanRef);
          if (cleanRef.startsWith(ymPrefix)) {
            const num = parseInt(cleanRef.slice(ymPrefix.length), 10);
            if (!isNaN(num) && num > maxSeq) maxSeq = num;
          }
        }
      }
      let nextSeq = Math.max(this.receipts.length + 1, maxSeq + 1);
      let receiptNo = `${ymPrefix}${nextSeq.toString().padStart(4, '0')}`;
      while (
        knownReceiptNos.has(receiptNo) ||
        auditedDeletedRecNos.has(receiptNo) ||
        this.explicitlyDeletedIds.has(receiptNo)
      ) {
        nextSeq++;
        receiptNo = `${ymPrefix}${nextSeq.toString().padStart(4, '0')}`;
      }

      const studentAllInvoices = this.invoices.filter(i => i.studentId === student.id);
      const balanceDueBefore =
        studentAllInvoices.length > 0
          ? studentAllInvoices
              .filter(i => i.status !== 'Paid')
              .reduce((sum, i) => sum + (Number(i.balanceDue) || 0), 0)
          : Number(student.balanceDue) || 0;

      // Mark unpaid invoices as Paid/Partially Paid
      let remaining = feePortionPaid;
      const targetInvoices =
        data.selectedInvoiceIds && data.selectedInvoiceIds.length > 0
          ? this.invoices.filter(
              i =>
                data.selectedInvoiceIds!.includes(i.id) &&
                i.studentId === student.id &&
                i.status !== 'Paid' &&
                Number(i.balanceDue) > 0
            )
          : this.invoices.filter(
              i => i.studentId === student.id && i.status !== 'Paid' && Number(i.balanceDue) > 0
            );

      const paidMonths: string[] = [];
      for (const inv of targetInvoices) {
        if (remaining <= 0 && inv.balanceDue > 0) break;
        const pay = Math.min(remaining, inv.balanceDue);
        inv.paidAmount += pay;
        inv.balanceDue = Math.max(0, inv.balanceDue - pay);
        inv.status = inv.balanceDue <= 0 ? 'Paid' : 'Partially Paid';
        remaining -= pay;
        paidMonths.push(inv.month);
      }

      if (studentAllInvoices.length > 0) {
        student.balanceDue = studentAllInvoices
          .filter(i => i.status !== 'Paid')
          .reduce((sum, i) => sum + (Number(i.balanceDue) || 0), 0);
      } else {
        student.balanceDue = Math.max(0, balanceDueBefore - feePortionPaid - totalDiscount);
      }
      const balanceDueAfter = student.balanceDue;

      const resolvedStudentCampus: 'Sr' | 'Jr' =
        data.campus === 'Jr' || data.campus === 'Sr'
          ? data.campus
          : student.campus === 'Jr' || student.campus === 'Sr'
          ? student.campus
          : this.inferCampusFromClass(student.class, 'Sr') === 'Jr'
          ? 'Jr'
          : 'Sr';

      const receipt: FeeReceipt = {
        id: `rec-${Date.now()}`,
        receiptNo,
        date: receiptDate,
        studentId: student.id,
        admissionNo: student.admissionNo,
        studentName: student.name,
        campus: resolvedStudentCampus,
        amount: netPaid,
        discountAmount: totalDiscount,
        lateFine: lateFineCharged,
        lateFineAmount: lateFineCharged,
        lateFineWaiver,
        balanceDueBefore,
        balanceDueAfter,
        feeBreakupDescription:
          data.feeBreakupDescription ||
          (paidMonths.length > 0
            ? `Transport Fee (${paidMonths.join(', ')})${
                lateFineCharged > 0 ? ` + Late Fine ₹${lateFineCharged}` : ''
              }`
            : 'Transport Fee'),
        advanceLiabilityAmount: Math.max(0, remaining),
        paymentMode: data.paymentMode,
        referenceNo: data.referenceNo,
        upiScreenshot: data.upiScreenshot,
        receivedBy: data.receivedBy,
        remarks: data.remarks || 'Transport fee received',
      };

      // Update Cash or Bank account balance
      const debitAccountId = data.paymentMode === 'Cash' ? 'acc-101' : 'acc-102';
      const debitAcc = this.accounts.find(a => a.id === debitAccountId);
      if (debitAcc) debitAcc.balance += netPaid;

      this.receipts.unshift(receipt);
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          // Fast 1-row receipt append (~40 KB) + lightweight invoice/member/account sync (~1.2s total)
          await Promise.all([
            this.appendRowToSheet('Fee_Receipts', 'T', this.formatReceiptSheetRow(receipt, true)),
            this.flushToGoogleSheetsRemote(['Fee_Invoices', 'Members_Transport', 'Chart_Of_Accounts']),
          ]);
          this.markFastWriteRemoteSuccess();
        } catch (err: any) {
          try {
            await this.internalSyncToGoogleSheets(true, [
              'Fee_Receipts',
              'Fee_Invoices',
              'Members_Transport',
              'Chart_Of_Accounts',
            ]);
          } catch (fallbackErr: any) {
            if (process.env.VERCEL) {
              throw new Error(
                `Google Sheets receipt save failed: ${fallbackErr?.message || err?.message || 'Please retry.'}`
              );
            }
          }
        }
      }
      return this.toLiteReceipt(this.receipts.find(r => r.id === receipt.id) || receipt);
    });
  }

  public async updateReceiptAttachment(receiptId: string, upiScreenshot: string): Promise<FeeReceipt> {
    return this.enqueueWrite(async () => {
      const cleanId = String(receiptId || '').trim();
      const target = this.receipts.find(r => r.id === cleanId || r.receiptNo === cleanId);
      if (!target) {
        throw new Error('Receipt not found.');
      }
      if (!upiScreenshot || !String(upiScreenshot).trim()) {
        throw new Error('Valid Payment Proof / Screenshot attachment is required.');
      }
      target.upiScreenshot = upiScreenshot;
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          await this.upsertRowInSheet(
            'Fee_Receipts',
            target.id,
            'T',
            this.formatReceiptSheetRow(target, true),
            target.receiptNo
          );
          this.markFastWriteRemoteSuccess();
        } catch (err: any) {
          try {
            await this.internalSyncToGoogleSheets(true, ['Fee_Receipts']);
          } catch (fallbackErr: any) {
            if (process.env.VERCEL) {
              throw new Error(
                `Failed to save receipt attachment to Google Sheets: ${fallbackErr?.message || err?.message || 'Please retry.'}`
              );
            }
          }
        }
      }
      return this.toLiteReceipt(target);
    });
  }

  public async deleteReceipt(
    id: string,
    audit?: { reason?: string; deletedBy?: string }
  ) {
    return this.enqueueWrite(async () => {
      const reason = String(audit?.reason || '').trim();
      if (reason.length < 3) {
        throw new Error('Deletion reason is mandatory (minimum 3 characters).');
      }
      const targetId = String(id || '').trim();
      if (!targetId) {
        throw new Error('Receipt ID is required to delete a fee receipt.');
      }
      const idx = this.receipts.findIndex(
        r => r.id === targetId || r.receiptNo === targetId
      );
      if (idx === -1) {
        return {
          success: true,
          alreadyDeleted: true,
          deletedReceiptId: targetId,
          receiptNo: targetId,
          studentId: '',
          studentName: 'Member',
          revertedAmount: 0,
          updatedBalanceDue: 0,
        };
      }

      const [deleted] = this.receipts.splice(idx, 1);
      if (deleted.id) this.explicitlyDeletedIds.add(String(deleted.id).trim());
      if (deleted.id && /^rec-row-/i.test(deleted.id) && deleted.receiptNo) {
        this.explicitlyDeletedIds.add(String(deleted.receiptNo).trim());
      }
      this.deletionAuditLog.push({
        id: deleted.id,
        entityType: 'Receipt',
        referenceNo: deleted.receiptNo,
        campus: undefined,
        amount: deleted.amount,
        summary: `${deleted.studentName} (${deleted.admissionNo}) | ${deleted.paymentMode} | ${deleted.date}`,
        reason,
        deletedBy: String(audit?.deletedBy || 'Admin').trim(),
        deletedAt: new Date().toISOString(),
      });
      const netPaidDeleted = Number(deleted.amount) || 0;
      const lateFineDeleted = Number(deleted.lateFine ?? deleted.lateFineAmount) || 0;
      const discountDeleted = Number(deleted.discountAmount) || 0;
      const feePortionDeleted = Math.max(0, netPaidDeleted - lateFineDeleted);

      // Revert Cash or Bank account balance
      const debitAccountId = deleted.paymentMode === 'Cash' ? 'acc-101' : 'acc-102';
      const debitAcc = this.accounts.find(a => a.id === debitAccountId);
      if (debitAcc) {
        debitAcc.balance = Math.max(0, (Number(debitAcc.balance) || 0) - netPaidDeleted);
      }

      const student = this.students.find(
        s =>
          s.id === deleted.studentId ||
          (deleted.admissionNo && s.admissionNo === deleted.admissionNo)
      );

      if (student) {
        this.recentlyRevertedStudentIds.add(student.id);
        const studentInvoices = this.invoices.filter(i => i.studentId === student.id);

        if (studentInvoices.length > 0) {
          // 1. Reset all invoices of this student to their base unpaid state
          for (const inv of studentInvoices) {
            const key = String(inv.idempotencyKey || '').trim();
            const mStr = String(inv.month || '').trim();
            const isPrevDues =
              key.startsWith('PREV-DUES-') || mStr.toLowerCase().includes('previous dues');
            const base = Math.max(0, Number(inv.baseFee) || 0);
            const stdConc = isPrevDues
              ? 0
              : Math.min(base, Math.max(0, Number(student.concessionAmount) || 0));
            inv.concession = stdConc;
            inv.netAmount = Math.max(0, base - stdConc);
            inv.paidAmount = 0;
            inv.balanceDue = inv.netAmount;
            inv.status = inv.balanceDue <= 0 ? 'Paid' : 'Unpaid';
          }

          // 2. Replay all remaining receipts for this student in chronological order
          const remainingReceipts = this.receipts
            .filter(
              r =>
                r.studentId === student.id ||
                (student.admissionNo && r.admissionNo === student.admissionNo)
            )
            .slice()
            .sort((a, b) => {
              const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
              if (dateCmp !== 0) return dateCmp;
              return String(a.id || '').localeCompare(String(b.id || ''));
            });

          for (const rec of remainingReceipts) {
            const currentStudentDue = studentInvoices
              .filter(i => i.status !== 'Paid')
              .reduce((sum, i) => sum + (Number(i.balanceDue) || 0), 0);
            rec.balanceDueBefore = currentStudentDue;

            const recDiscount = Math.max(0, Number(rec.discountAmount) || 0);
            const recLateFine = Math.max(0, Number(rec.lateFine ?? rec.lateFineAmount) || 0);
            const recNetPaid = Math.max(0, Number(rec.amount) || 0);
            let recFeeRemaining = Math.max(0, recNetPaid - recLateFine);

            // Order invoices so any month explicitly mentioned in feeBreakupDescription is settled first
            const desc = String(rec.feeBreakupDescription || '').toLowerCase();
            const orderedInvoices = [...studentInvoices].sort((a, b) => {
              const aMentioned = desc.includes(String(a.month || '').toLowerCase()) ? 0 : 1;
              const bMentioned = desc.includes(String(b.month || '').toLowerCase()) ? 0 : 1;
              return aMentioned - bMentioned;
            });

            let discountLeft = recDiscount;
            for (const inv of orderedInvoices) {
              if (inv.balanceDue <= 0) continue;
              if (discountLeft > 0) {
                const applyDisc = Math.min(discountLeft, inv.balanceDue);
                inv.concession += applyDisc;
                inv.netAmount = Math.max(0, inv.baseFee - inv.concession);
                inv.balanceDue = Math.max(0, inv.netAmount - inv.paidAmount);
                discountLeft -= applyDisc;
              }
              if (recFeeRemaining > 0 && inv.balanceDue > 0) {
                const pay = Math.min(recFeeRemaining, inv.balanceDue);
                inv.paidAmount += pay;
                inv.balanceDue = Math.max(0, inv.balanceDue - pay);
                recFeeRemaining -= pay;
              }
              inv.status =
                inv.balanceDue <= 0
                  ? 'Paid'
                  : inv.paidAmount > 0
                  ? 'Partially Paid'
                  : 'Unpaid';
            }

            const afterStudentDue = studentInvoices
              .filter(i => i.status !== 'Paid')
              .reduce((sum, i) => sum + (Number(i.balanceDue) || 0), 0);
            rec.balanceDueAfter = afterStudentDue;
            rec.advanceLiabilityAmount = Math.max(0, recFeeRemaining);
          }

          student.balanceDue = studentInvoices
            .filter(i => i.status !== 'Paid')
            .reduce((sum, i) => sum + (Number(i.balanceDue) || 0), 0);
        } else {
          // Student has no invoice records; directly restore balanceDue
          student.balanceDue = Math.max(
            0,
            (Number(student.balanceDue) || 0) + feePortionDeleted + discountDeleted
          );
        }
      }

      this.purgeOctober2026AppliedFeesAndSyncBalances();
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          await Promise.all([
            this.clearRowsInSheetByIds('Fee_Receipts', 'T', [deleted.id], [deleted.receiptNo]),
            this.updateSchoolMastersAuditRows(),
            this.flushToGoogleSheetsRemote(['Fee_Invoices', 'Members_Transport', 'Chart_Of_Accounts']),
          ]);
          this.markFastWriteRemoteSuccess();
        } catch (err: any) {
          try {
            await this.internalSyncToGoogleSheets(true, [
              'School_Masters',
              'Fee_Receipts',
              'Fee_Invoices',
              'Members_Transport',
              'Chart_Of_Accounts',
            ]);
          } catch (fallbackErr: any) {
            if (process.env.VERCEL) {
              throw new Error(
                `Failed to delete receipt in Google Sheets: ${fallbackErr?.message || err?.message || 'Please retry.'}`
              );
            }
          }
        }
      }
      return {
        success: true,
        deletedReceiptId: deleted.id,
        receiptNo: deleted.receiptNo,
        studentId: deleted.studentId,
        studentName: deleted.studentName,
        revertedAmount: netPaidDeleted,
        updatedBalanceDue: student?.balanceDue ?? 0,
      };
    });
  }

  public async addFollowUp(
    data: Partial<FollowUpRecord> & {
      memberId?: string;
      memberName?: string;
      personTalkedTo?: string;
      contactedPerson?: string;
      responseReceived?: string;
      remarks?: string;
      promisedDate?: string;
      promisedPayDate?: string;
      nextFollowUpDate?: string;
      callOutcome?: string;
      callDate?: string;
      loggedBy?: string;
      recordedBy?: string;
    }
  ): Promise<FollowUpRecord> {
    return this.enqueueWrite(async () => {
      const targetStudentId = String(data.studentId || data.memberId || '').trim();
      const student =
        (targetStudentId ? this.students.find(s => s.id === targetStudentId) : undefined) ||
        (data.admissionNo
          ? this.students.find(
              s =>
                String(s.admissionNo || '').trim().toLowerCase() ===
                String(data.admissionNo || '').trim().toLowerCase()
            )
          : undefined);

      const resolvedStudentName = String(
        student?.name || data.studentName || data.memberName || ''
      ).trim();
      if (!student && !resolvedStudentName && !targetStudentId) {
        throw new Error('Member selection is mandatory to log a fee follow-up.');
      }

      const contactPerson = String(
        data.contactPerson ||
          data.contactedPerson ||
          data.personTalkedTo ||
          student?.fatherName ||
          'Parent'
      ).trim();
      const notes = String(
        data.notes || data.remarks || data.responseReceived || ''
      ).trim();
      if (!notes) {
        throw new Error('Parent Response / Conversation Remarks is mandatory.');
      }

      const promiseDate = String(
        data.promiseDate || data.promisedPayDate || data.promisedDate || ''
      ).trim();
      const nextFollowUpDate = String(data.nextFollowUpDate || '').trim() || undefined;
      const callDate = String(
        data.date || data.callDate || getIstDateTimeParts().dateStr
      ).trim();
      const outcome = (data.outcome || data.callOutcome || 'Promise to Pay') as FollowUpRecord['outcome'];
      const officerName = String(
        data.officerName || data.recordedBy || data.loggedBy || 'Transport Staff'
      ).trim();

      // 60-second duplicate guard against rapid double-taps
      const nowMs = Date.now();
      const norm = (v?: string) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
      const existingDup = this.followUps.find(f => {
        const tsMatch = String(f.id || '').match(/(\d{13})/);
        const ts = tsMatch ? Number(tsMatch[1]) : 0;
        if (!ts || Math.abs(nowMs - ts) > 60000) return false;
        return (
          (f.studentId === (student?.id || targetStudentId) ||
            (data.admissionNo && norm(f.admissionNo) === norm(data.admissionNo))) &&
          String(f.date || f.callDate || '').slice(0, 10) === callDate.slice(0, 10) &&
          norm(f.notes || f.remarks || f.responseReceived) === norm(notes) &&
          norm(f.promiseDate || f.promisedPayDate || f.promisedDate) === norm(promiseDate)
        );
      });
      if (existingDup) {
        return existingDup;
      }

      const rec: FollowUpRecord = {
        id: `fol-${Date.now()}`,
        date: callDate,
        callDate,
        studentId: student?.id || targetStudentId || '',
        memberId: student?.id || targetStudentId || '',
        admissionNo: student?.admissionNo || data.admissionNo || '',
        studentName: resolvedStudentName,
        memberName: resolvedStudentName,
        campus: data.campus || student?.campus,
        contactPerson,
        contactedPerson: contactPerson,
        personTalkedTo: contactPerson,
        phone: data.phone || student?.mobile || '',
        overdueAmount: Number(data.overdueAmount ?? student?.balanceDue ?? 0),
        promiseDate,
        promisedPayDate: promiseDate || undefined,
        promisedDate: promiseDate || undefined,
        nextFollowUpDate,
        outcome,
        callOutcome: outcome as any,
        notes,
        remarks: notes,
        responseReceived: notes,
        officerName,
        recordedBy: officerName,
        status: data.status || 'Pending',
      };

      this.followUps.unshift(rec);
      this.markFastWriteLocalState();
      this.lastFollowUpsHydratedAt = Date.now();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          // Fast single-row append (~250 bytes, ~0.8s) instead of rewriting all 29 tabs (37 MB)
          await this.appendRowToSheet('Fee_FollowUps', 'L', this.formatFollowUpSheetRow(rec));
          this.markFastWriteRemoteSuccess();
          this.lastFollowUpsHydratedAt = Date.now();
        } catch (err: any) {
          try {
            await this.internalSyncToGoogleSheets(true, ['Fee_FollowUps']);
          } catch (fallbackErr: any) {
            if (process.env.VERCEL) {
              throw new Error(
                `Failed to save follow-up to Google Sheets: ${fallbackErr?.message || err?.message || 'Please retry.'}`
              );
            }
          }
        }
      }
      return rec;
    });
  }

  public async deleteFollowUp(id: string) {
    return this.enqueueWrite(async () => {
      if (id) this.explicitlyDeletedIds.add(String(id).trim());
      this.followUps = this.followUps.filter(f => f.id !== id);
      this.markFastWriteLocalState();
      this.lastFollowUpsHydratedAt = Date.now();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          await Promise.all([
            this.clearRowsInSheetByIds('Fee_FollowUps', 'L', [id]),
            this.updateSchoolMastersAuditRows(),
          ]);
          this.markFastWriteRemoteSuccess();
          this.lastFollowUpsHydratedAt = Date.now();
        } catch (primaryErr: any) {
          try {
            await this.internalSyncToGoogleSheets(true, ['Fee_FollowUps', 'School_Masters']);
          } catch (fallbackErr: any) {
            if (process.env.VERCEL) {
              throw new Error(
                `Failed to delete follow-up in Google Sheets: ${fallbackErr?.message || primaryErr?.message || 'Remote sync failed'}`
              );
            }
          }
        }
      }
      return { success: true };
    });
  }

  private getDefault30thOfMonthDate(refDateStr?: string): string {
    const baseYm =
      refDateStr && /^\d{4}-\d{2}/.test(refDateStr)
        ? refDateStr.slice(0, 7)
        : new Date().toISOString().slice(0, 7);
    const [yrStr, moStr] = baseYm.split('-');
    const lastDay = new Date(Number(yrStr), Number(moStr), 0).getDate();
    const day = Math.min(30, lastDay);
    return `${yrStr}-${moStr}-${String(day).padStart(2, '0')}`;
  }

  private getNextWarningLetterSeq(year: number): number {
    let maxSeq = 0;
    const prefix = `WL-${year}-`;
    for (const wl of this.warningLetters) {
      const no = String(wl.letterNo || '').trim();
      if (no.startsWith(prefix)) {
        const parsed = parseInt(no.slice(prefix.length), 10);
        if (!isNaN(parsed) && parsed > maxSeq) maxSeq = parsed;
      }
    }
    return maxSeq + 1;
  }

  private buildWarningLetterObject(
    data: Partial<WarningLetter>,
    seq: number,
    indexOffset = 0
  ): WarningLetter {
    const cleanAdm = String(data.admissionNo || '').trim().toLowerCase();
    const student =
      (data.studentId ? this.students.find(s => s.id === data.studentId) : undefined) ||
      (cleanAdm
        ? this.students.find(s => String(s.admissionNo || '').trim().toLowerCase() === cleanAdm)
        : undefined);
    const today = new Date().toISOString().split('T')[0];
    const default30th = this.getDefault30thOfMonthDate(data.issueDate || data.date || today);
    const year = Number((data.issueDate || data.date || today).slice(0, 4)) || new Date().getFullYear();
    const baseOverdue = Math.max(
      0,
      Number(data.baseOverdueAmount ?? student?.balanceDue ?? data.overdueAmount ?? 0)
    );
    const lateFine = Math.max(0, Number(data.lateFineAmount ?? 0));
    const totalPayable =
      data.totalPayableAmount !== undefined
        ? Math.max(0, Number(data.totalPayableAmount))
        : data.overdueAmount !== undefined
        ? Math.max(0, Number(data.overdueAmount))
        : baseOverdue + lateFine;

    const randSuffix = Math.random().toString(36).slice(2, 6);
    const newId = `wl-${Date.now()}-${randSuffix}-${indexOffset}`;
    const newLetterNo = data.letterNo || `WL-${year}-${String(seq).padStart(3, '0')}`;
    this.explicitlyDeletedIds.delete(newId);
    this.explicitlyDeletedIds.delete(newLetterNo);

    const resolvedStage: WarningLetter['letterStage'] =
      data.letterStage === 'letter_1' || data.letterStage === 'letter_2' || data.letterStage === 'letter_3'
        ? data.letterStage
        : data.warningLevel?.includes('3') || data.warningLevel?.toLowerCase().includes('stopped')
        ? 'letter_3'
        : data.warningLevel?.toLowerCase().includes('stoppage')
        ? 'letter_2'
        : 'letter_1';
    const resolvedLanguage: WarningLetter['letterLanguage'] =
      data.letterLanguage === 'hi' ? 'hi' : 'en';
    const resolvedDeadline = data.deadlineDate || default30th;
    const resolvedStopDate =
      data.effectiveStopDate ||
      (resolvedStage !== 'letter_1'
        ? data.proposedSuspensionDate || resolvedDeadline
        : undefined);
    const defaultLevelByStage: WarningLetter['warningLevel'] =
      resolvedStage === 'letter_3'
        ? 'Letter 3: Transport Stopped / Withdrawn'
        : resolvedStage === 'letter_2'
        ? 'Letter 2: Final Stoppage Warning'
        : 'Letter 1: Reminder Notice';

    return {
      id: newId,
      letterNo: newLetterNo,
      date: data.date || today,
      issueDate: data.issueDate || data.date || today,
      studentId: student?.id || data.studentId || '',
      studentName: student?.name || data.studentName || '',
      admissionNo: student?.admissionNo || data.admissionNo || '',
      campus: data.campus || (student?.campus as any),
      parentName: data.parentName || student?.fatherName || 'Parent',
      fatherName: data.fatherName || student?.fatherName || 'Parent',
      address: data.address || student?.address || '',
      overdueAmount: totalPayable,
      baseOverdueAmount: baseOverdue,
      lateFineAmount: lateFine,
      totalPayableAmount: totalPayable,
      periodOverdue: data.periodOverdue || 'Pending Transport Dues',
      deadlineDate: resolvedDeadline,
      proposedSuspensionDate: data.proposedSuspensionDate || resolvedStopDate || resolvedDeadline,
      effectiveStopDate: resolvedStopDate,
      letterStage: resolvedStage,
      letterLanguage: resolvedLanguage,
      warningLevel: data.warningLevel || defaultLevelByStage,
      sentVia: data.sentVia || 'Printed Slip',
      issuedBy: data.issuedBy || 'Admin',
    };
  }

  private purgeLegacyDeletedLetterNos(): boolean {
    let purged = false;
    for (const delKey of Array.from(this.explicitlyDeletedIds)) {
      if (/^WL-\d{4}-/i.test(delKey)) {
        this.explicitlyDeletedIds.delete(delKey);
        purged = true;
      }
    }
    return purged;
  }

  public async issueWarningLetter(data: Partial<WarningLetter>): Promise<WarningLetter> {
    return this.enqueueWrite(async () => {
      const purgedMasters = this.purgeLegacyDeletedLetterNos();
      const year = new Date().getFullYear();
      const nextSeq = this.getNextWarningLetterSeq(year);
      const wl = this.buildWarningLetterObject(data, nextSeq, 0);
      this.warningLetters.unshift(wl);
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          const ops: Promise<any>[] = [
            this.appendRowToSheet('Warning_Letters', 'P', this.formatWarningLetterSheetRow(wl, true)),
          ];
          if (purgedMasters) ops.push(this.updateSchoolMastersAuditRows());
          await Promise.all(ops);
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(
            true,
            purgedMasters ? ['Warning_Letters', 'School_Masters'] : ['Warning_Letters']
          );
        }
      }
      return wl;
    });
  }

  public async issueWarningLettersBulk(entries: Partial<WarningLetter>[]): Promise<WarningLetter[]> {
    return this.enqueueWrite(async () => {
      if (!Array.isArray(entries) || entries.length === 0) return [];
      const purgedMasters = this.purgeLegacyDeletedLetterNos();
      const year = new Date().getFullYear();
      let seq = this.getNextWarningLetterSeq(year);
      const created: WarningLetter[] = [];
      for (let i = 0; i < entries.length; i++) {
        const wl = this.buildWarningLetterObject(entries[i], seq++, i);
        created.push(wl);
      }
      // Prepend in reverse order so the latest sequential letter sits at the top of history
      this.warningLetters = [...created.slice().reverse(), ...this.warningLetters];
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          const ops: Promise<any>[] = [
            this.appendMultipleRowsToSheet(
              'Warning_Letters',
              'P',
              created.map(wl => this.formatWarningLetterSheetRow(wl, true))
            ),
          ];
          if (purgedMasters) ops.push(this.updateSchoolMastersAuditRows());
          await Promise.all(ops);
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(
            true,
            purgedMasters ? ['Warning_Letters', 'School_Masters'] : ['Warning_Letters']
          );
        }
      }
      return created;
    });
  }

  public async deleteWarningLetter(id: string) {
    return this.enqueueWrite(async () => {
      this.purgeLegacyDeletedLetterNos();
      if (id) this.explicitlyDeletedIds.add(String(id).trim());
      this.warningLetters = this.warningLetters.filter(w => w.id !== id);
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          await Promise.all([
            this.clearRowsInSheetByIds('Warning_Letters', 'P', [id]),
            this.updateSchoolMastersAuditRows(),
          ]);
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(true, ['Warning_Letters', 'School_Masters']);
        }
      }
      return { success: true };
    });
  }

  public async clearAllWarningLetters() {
    return this.enqueueWrite(async () => {
      this.purgeLegacyDeletedLetterNos();
      const removedCount = this.warningLetters.length;
      for (const wl of this.warningLetters) {
        if (wl?.id) this.explicitlyDeletedIds.add(String(wl.id).trim());
      }
      this.warningLetters = [];
      await this.internalSyncToGoogleSheets(true, ['Warning_Letters', 'School_Masters']);
      return { success: true, removedCount };
    });
  }

  public async uploadWarningLetterAcknowledgement(
    id: string,
    payload: {
      acknowledgementSlip: string;
      acknowledgementFileName?: string;
      acknowledgementReceivedDate?: string;
      acknowledgementUploadedBy?: string;
      acknowledgementRemarks?: string;
    }
  ): Promise<WarningLetter> {
    return this.enqueueWrite(async () => {
      const target = this.warningLetters.find(w => w.id === id || w.letterNo === id);
      if (!target) {
        throw new Error('Warning letter record not found.');
      }
      target.acknowledgementSlip = payload.acknowledgementSlip || '';
      target.acknowledgementFileName = payload.acknowledgementFileName || 'acknowledgement_slip';
      target.acknowledgementReceivedDate =
        payload.acknowledgementReceivedDate || new Date().toISOString().split('T')[0];
      if (payload.acknowledgementUploadedBy) {
        target.acknowledgementUploadedBy = payload.acknowledgementUploadedBy;
      }
      if (payload.acknowledgementRemarks !== undefined) {
        target.acknowledgementRemarks = payload.acknowledgementRemarks;
      }
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          await this.upsertRowInSheet(
            'Warning_Letters',
            target.id,
            'P',
            this.formatWarningLetterSheetRow(target, true),
            target.letterNo
          );
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(true, ['Warning_Letters']);
        }
      }
      return target;
    });
  }

  // --- Daily Operations & Attendance ---
  public getTrips(date?: string, campus?: string) {
    let list = [...this.trips];
    if (date) list = list.filter(t => t.date === date);
    if (campus && campus !== 'all') list = list.filter(t => t.campus === campus);
    return list;
  }

  private getStudentsForRoute(route: Route): StudentMember[] {
    return this.students
      .filter(s => {
        if (s.transportStatus === 'Left') return false;
        if (s.routeId === route.id || (route.code && s.routeCode === route.code)) return true;
        if (!s.routeId && (!s.routeCode || s.routeCode === 'Unassigned')) {
          const cov = this.doesRouteCoverStudentStopOrVillage(
            route,
            s.villageId,
            s.villageName,
            s.pickupDropStopId,
            s.pickupDropStopName
          );
          return cov.matchesStopExplicitly || cov.matchesVillageFallback;
        }
        return false;
      })
      .sort((a, b) =>
        String(a.name || '').trim().localeCompare(String(b.name || '').trim(), undefined, {
          sensitivity: 'base',
          numeric: true,
        })
      );
  }

  public async getOrCreateTripForRoute(date: string, routeId: string): Promise<{ trip: DailyTrip; attendance: TripAttendanceRecord[] }> {
    return this.enqueueWrite(async () => {
      const route = this.routes.find(r => r.id === routeId || r.code === routeId) || this.routes[0];
      if (!route) throw new Error('Route not found');

      let trip = this.trips.find(t => t.date === date && (t.routeId === route.id || t.routeName === route.code));
      const routeStudents = this.getStudentsForRoute(route);

      if (!trip) {
        const veh = this.vehicles.find(v => v.id === route.vehicleId || v.registrationNumber === route.vehicleNumber);
        trip = {
          id: `dt-${route.id}-${date}`,
          date,
          campus: route.campus,
          routeId: route.id,
          routeName: route.code,
          vehicleId: route.vehicleId,
          vehicleNumber: route.vehicleNumber,
          driverName: veh?.assignedDriverName || 'Assigned Driver',
          helperName: veh?.assignedHelperName,
          tripNumber: route.tripNumber,
          shiftName: `Trip ${route.tripNumber} — ${route.name || route.code}`,
          status: 'Ready',
          rosterCount: routeStudents.length,
          presentCount: 0,
          absentCount: 0,
          mismatchCount: 0,
          plannedStartTime: '06:40 AM',
          plannedEndTime: '07:30 AM',
        };
        this.trips.push(trip);
      }

      // Preserve all historical attendance permanently; only ensure attendance rows exist for current active/suspended route members
      let existingAtt = this.attendance.filter(a => a.tripId === trip!.id);
      const existingStuIds = new Set(existingAtt.map(a => a.studentId));
      for (const stu of routeStudents) {
        if (!existingStuIds.has(stu.id)) {
          const newAtt: TripAttendanceRecord = {
            id: `att-${trip.id}-${stu.id}`,
            tripId: trip.id,
            date,
            studentId: stu.id,
            admissionNo: stu.admissionNo,
            studentName: stu.name,
            classSection: `${stu.class}-${stu.section}`,
            stopName: stu.pickupDropStopName,
            transportStatus: stu.transportStatus,
            driverStatus: 'Pending',
            assistantStatus: 'Pending',
            reconciliationStatus: 'Assistant_Pending',
          };
          this.attendance.push(newAtt);
        }
      }

      existingAtt = this.attendance.filter(a => a.tripId === trip!.id);
      trip.rosterCount = existingAtt.length;
      trip.presentCountDriver = existingAtt.filter(a => a.driverStatus === 'Present').length;
      trip.presentCountAssistant = existingAtt.filter(a => a.assistantStatus === 'Present').length;
      const anyArrivalMarkedInit = existingAtt.some(a => a.driverStatus && a.driverStatus !== 'Pending');
      const anyDepartureMarkedInit = existingAtt.some(a => a.assistantStatus && a.assistantStatus !== 'Pending');
      trip.inStrength = anyArrivalMarkedInit ? trip.presentCountDriver : undefined;
      trip.outStrength = anyDepartureMarkedInit ? trip.presentCountAssistant : undefined;
      trip.presentCount = existingAtt.filter(
        a => a.resolvedStatus === 'Present' || a.driverStatus === 'Present' || a.assistantStatus === 'Present'
      ).length;
      trip.absentCount = existingAtt.filter(
        a =>
          a.driverStatus !== 'Present' &&
          a.assistantStatus !== 'Present' &&
          (a.resolvedStatus === 'Absent' || a.driverStatus === 'Absent' || a.assistantStatus === 'Absent')
      ).length;
      trip.mismatchCount = existingAtt.filter(
        a =>
          a.driverStatus !== 'Pending' &&
          a.assistantStatus !== 'Pending' &&
          a.driverStatus !== a.assistantStatus
      ).length;

      this.markFastWriteLocalState();
      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          await Promise.all([
            this.upsertRowInSheet('Daily_Trips', trip.id, 'S', this.formatTripSheetRow(trip)),
            this.upsertMultipleRowsInSheet(
              'Trip_Attendance',
              'K',
              existingAtt.map(a => ({ id: a.id, values: this.formatAttendanceSheetRow(a) }))
            ),
          ]);
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(true, ['Trip_Attendance', 'Daily_Trips']);
        }
      }
      return { trip, attendance: existingAtt };
    }, { skipStaleFullHydrate: true });
  }

  public getTripAttendance(tripId: string) {
    return this.attendance.filter(a => a.tripId === tripId);
  }
  public getAllAttendance() {
    return this.attendance;
  }
  public getRecentAttendance(days = 3) {
    const cutoff = new Date(Date.now() - days * 86400000).toISOString().split('T')[0];
    return this.attendance.filter(a => String(a.date || '') >= cutoff);
  }

  private applySingleAttendanceObservationInternal(
    recordId: string,
    source: 'driver' | 'assistant' | 'resolve',
    value: string,
    resolverName?: string,
    reason?: string,
    role?: string
  ): TripAttendanceRecord {
    let rec = this.attendance.find(a => a.id === recordId);

    // If record doesn't exist yet (e.g. marking directly from Arrival & Departure board or Mark Route Holiday before trip creation),
    // parse deterministic ID `att-${tripId}-${studentId}` and auto-create or reuse trip + attendance record
    if (!rec && recordId.startsWith('att-')) {
      const matchedStu = [...this.students]
        .sort((a, b) => b.id.length - a.id.length)
        .find(s => recordId.endsWith(`-${s.id}`));
      if (matchedStu) {
        const tripIdPart = recordId.slice(4, recordId.length - matchedStu.id.length - 1);
        let trip = this.trips.find(t => t.id === tripIdPart);
        if (!trip && tripIdPart.startsWith('dt-') && tripIdPart.length > 14) {
          const datePart = tripIdPart.slice(-10);
          const routeIdPart = tripIdPart.slice(3, -11);
          const route =
            this.routes.find(r => r.id === routeIdPart || r.code === routeIdPart) ||
            this.routes.find(r => r.id === matchedStu.routeId || r.code === matchedStu.routeCode);
          if (route) {
            const veh = this.vehicles.find(v => v.id === route.vehicleId || v.registrationNumber === route.vehicleNumber);
            const routeStudents = this.getStudentsForRoute(route);
            trip = {
              id: tripIdPart,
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
              status: 'Ready',
              rosterCount: routeStudents.length,
              presentCount: 0,
              absentCount: 0,
              mismatchCount: 0,
              plannedStartTime: '06:40 AM',
              plannedEndTime: '07:30 AM',
            };
            this.trips.push(trip);
          }
        }
        const effectiveTripId = trip?.id || tripIdPart;
        const effectiveDate =
          trip?.date ||
          (tripIdPart.length >= 10
            ? tripIdPart.slice(-10)
            : new Date().toISOString().split('T')[0]);

        rec = this.attendance.find(
          a =>
            a.id === recordId ||
            a.id === `att-${effectiveTripId}-${matchedStu.id}` ||
            (a.studentId === matchedStu.id &&
              (a.tripId === effectiveTripId || a.date === effectiveDate))
        );

        if (!rec) {
          rec = {
            id: recordId,
            tripId: effectiveTripId,
            date: effectiveDate,
            studentId: matchedStu.id,
            admissionNo: matchedStu.admissionNo,
            studentName: matchedStu.name,
            classSection: `${matchedStu.class}-${matchedStu.section}`,
            stopName: matchedStu.pickupDropStopName,
            transportStatus: matchedStu.transportStatus,
            driverStatus: 'Pending',
            assistantStatus: 'Pending',
            reconciliationStatus: 'Assistant_Pending',
          };
          this.attendance.push(rec);
        } else if (!rec.date) {
          rec.date = effectiveDate;
        }
      }
    }

    if (!rec) throw new Error('Attendance record could not be matched to an active member.');

    const allowedAttendanceRoles = new Set([
      'Admin',
      'Transport Coordinator',
      'Transport Assistant',
      'Attendance Incharge',
    ]);
    const normalizedRole = String(role || '').trim();
    if (normalizedRole === 'Principal') {
      throw new Error('View-Only Account: Principal cannot mark or modify attendance records.');
    }
    if (normalizedRole && !allowedAttendanceRoles.has(normalizedRole)) {
      throw new Error(`Role "${normalizedRole}" is not authorized to mark or modify attendance.`);
    }

    const tripForValidation = this.trips.find(t => t.id === rec!.tripId);
    const nowTimeHHMM = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const cleanReasonInput = typeof reason === 'string' ? reason.trim() : '';
    let savedEditRemarkApplied: string | null = null;

    if (source === 'driver') {
      if (tripForValidation && value !== 'Holiday') {
        if (!tripForValidation.inTime) {
          tripForValidation.inTime = nowTimeHHMM;
        }
        if (tripForValidation.status === 'Ready' || tripForValidation.status === 'Planned') {
          tripForValidation.status = 'Arrived';
          tripForValidation.verifiedBy = tripForValidation.verifiedBy || normalizedRole || 'Transport Assistant';
          tripForValidation.verifiedAt = tripForValidation.verifiedAt || new Date().toISOString();
        }
      }
      const prevStatus = rec.driverStatus || 'Pending';
      const isLeaveToPresentEarlyArrival = prevStatus === 'Leave' && value === 'Present';
      const isMarkingHoliday = value === 'Holiday';
      const isSavedRecordEdited =
        Boolean(prevStatus && prevStatus !== 'Pending' && prevStatus !== value && !isMarkingHoliday);
      if (isSavedRecordEdited && !isLeaveToPresentEarlyArrival && cleanReasonInput.length < 2) {
        throw new Error(
          `Reason for change is mandatory when changing already-saved Arrival attendance (${prevStatus} → ${value}) for ${rec.studentName}.`
        );
      }
      if (isSavedRecordEdited && cleanReasonInput.length >= 2) {
        const actorLabel = normalizedRole || 'Staff';
        const formatted = cleanReasonInput.startsWith('Changed ')
          ? cleanReasonInput
          : `Changed Arrival (${prevStatus}→${value}) by ${actorLabel}: ${cleanReasonInput}`;
        rec.changeReason = formatted;
        rec.resolutionReason = formatted;
        rec.notes = formatted;
        rec.lastEditedBy = actorLabel;
        rec.lastEditedAt = new Date().toISOString();
        savedEditRemarkApplied = formatted;
      } else if (reason !== undefined && !isMarkingHoliday) {
        rec.resolutionReason = cleanReasonInput;
        rec.notes = cleanReasonInput;
      }
      rec.driverStatus = value as any;
    } else if (source === 'assistant') {
      if (tripForValidation && value !== 'Holiday') {
        if (!tripForValidation.outTime) {
          tripForValidation.outTime = nowTimeHHMM;
        }
        if (
          tripForValidation.status !== 'Departed' &&
          tripForValidation.status !== 'Completed' &&
          tripForValidation.status !== 'Verified'
        ) {
          tripForValidation.status = 'Departed';
          tripForValidation.verifiedBy = tripForValidation.verifiedBy || normalizedRole || 'Transport Assistant';
          tripForValidation.verifiedAt = tripForValidation.verifiedAt || new Date().toISOString();
        }
      }
      const prevStatus = rec.assistantStatus || 'Pending';
      const isLeaveToPresentEarlyArrival = prevStatus === 'Leave' && value === 'Present';
      const isMarkingHoliday = value === 'Holiday';
      const isSavedRecordEdited =
        Boolean(prevStatus && prevStatus !== 'Pending' && prevStatus !== value && !isMarkingHoliday);
      if (isSavedRecordEdited && !isLeaveToPresentEarlyArrival && cleanReasonInput.length < 2) {
        throw new Error(
          `Reason for change is mandatory when changing already-saved Departure attendance (${prevStatus} → ${value}) for ${rec.studentName}.`
        );
      }
      if (isSavedRecordEdited && cleanReasonInput.length >= 2) {
        const actorLabel = normalizedRole || 'Staff';
        const formatted = cleanReasonInput.startsWith('Changed ')
          ? cleanReasonInput
          : `Changed Departure (${prevStatus}→${value}) by ${actorLabel}: ${cleanReasonInput}`;
        rec.changeReason = formatted;
        rec.resolutionReason = formatted;
        rec.notes = formatted;
        rec.lastEditedBy = actorLabel;
        rec.lastEditedAt = new Date().toISOString();
        savedEditRemarkApplied = formatted;
      } else if (reason !== undefined && !isMarkingHoliday) {
        rec.resolutionReason = cleanReasonInput;
        rec.notes = cleanReasonInput;
      }
      rec.assistantStatus = value as any;
    } else if (source === 'resolve') {
      rec.resolvedBy = resolverName;
      rec.resolutionReason = reason !== undefined ? cleanReasonInput : rec.resolutionReason;
      rec.notes = reason !== undefined ? cleanReasonInput : rec.notes;
    }

    // If all records on this trip are Holiday, Arrival & Departure times are not applicable
    if (tripForValidation && value === 'Holiday') {
      const tripRecs = this.attendance.filter(a => a.tripId === tripForValidation.id);
      if (tripRecs.length > 0 && tripRecs.every(a => a.driverStatus === 'Holiday')) {
        tripForValidation.inTime = '';
      }
      if (tripRecs.length > 0 && tripRecs.every(a => a.assistantStatus === 'Holiday')) {
        tripForValidation.outTime = '';
      }
    }

    const arr = rec.driverStatus || 'Pending';
    const dep = rec.assistantStatus || 'Pending';

    // Rule: If student is Present during EITHER Arrival OR Departure, overall daily attendance is Present
    if (arr === 'Present' || dep === 'Present') {
      rec.resolvedStatus = 'Present';
    } else if (dep !== 'Pending') {
      rec.resolvedStatus = dep;
    } else if (arr !== 'Pending') {
      rec.resolvedStatus = arr;
    } else {
      rec.resolvedStatus = 'Pending';
    }

    // Rule: Clear transient mismatch/pending notes when Arrival === Departure, EXCEPT preserve mandatory post-save edit reasons
    if (arr !== 'Pending' && dep !== 'Pending') {
      if (arr === dep) {
        rec.reconciliationStatus = arr === 'Present' ? 'Matched_Present' : 'Matched_Absent';
        if (arr === 'Holiday' && dep === 'Holiday') {
          rec.changeReason = undefined;
          rec.resolutionReason = '';
          rec.notes = '';
        } else if (rec.changeReason || savedEditRemarkApplied) {
          const preservedReason = savedEditRemarkApplied || rec.changeReason || '';
          rec.changeReason = preservedReason;
          rec.resolutionReason = preservedReason;
          rec.notes = preservedReason;
        } else {
          rec.resolutionReason = '';
          rec.notes = '';
        }
      } else {
        rec.reconciliationStatus =
          rec.resolutionReason && rec.resolutionReason.trim().length > 0
            ? 'Resolved_Exception'
            : 'Mismatch';
      }
    } else if (arr !== 'Pending') {
      rec.reconciliationStatus = 'Assistant_Pending';
    } else {
      rec.reconciliationStatus = 'Driver_Pending';
    }

    const trip = this.trips.find(t => t.id === rec!.tripId);
    if (trip) {
      const tripAtts = this.attendance.filter(a => a.tripId === trip.id);
      trip.rosterCount = Math.max(trip.rosterCount || 0, tripAtts.length);
      trip.presentCountDriver = tripAtts.filter(a => a.driverStatus === 'Present').length;
      trip.presentCountAssistant = tripAtts.filter(a => a.assistantStatus === 'Present').length;
      const anyArrivalMarked = tripAtts.some(a => a.driverStatus && a.driverStatus !== 'Pending');
      const anyDepartureMarked = tripAtts.some(a => a.assistantStatus && a.assistantStatus !== 'Pending');
      trip.inStrength = anyArrivalMarked ? trip.presentCountDriver : undefined;
      trip.outStrength = anyDepartureMarked ? trip.presentCountAssistant : undefined;
      trip.presentCount = tripAtts.filter(
        a => a.resolvedStatus === 'Present' || a.driverStatus === 'Present' || a.assistantStatus === 'Present'
      ).length;
      trip.absentCount = tripAtts.filter(
        a =>
          a.driverStatus !== 'Present' &&
          a.assistantStatus !== 'Present' &&
          (a.resolvedStatus === 'Absent' || a.driverStatus === 'Absent' || a.assistantStatus === 'Absent')
      ).length;
      trip.mismatchCount = tripAtts.filter(
        a =>
          a.driverStatus !== 'Pending' &&
          a.assistantStatus !== 'Pending' &&
          a.driverStatus !== a.assistantStatus
      ).length;
      const memberMismatchNotes = tripAtts
        .filter(
          a =>
            (a.changeReason ||
              (a.driverStatus !== 'Pending' && a.assistantStatus !== 'Pending' && a.driverStatus !== a.assistantStatus)) &&
            (a.resolutionReason || a.notes)
        )
        .map(a => `${a.studentName.split(' ')[0]}: ${a.resolutionReason || a.notes}`)
        .join('; ');
      if (memberMismatchNotes && !trip.strengthMismatchRemark) {
        trip.strengthMismatchRemark = memberMismatchNotes;
      }
    }

    return rec;
  }

  public async updateAttendanceObservation(
    recordId: string,
    source: 'driver' | 'assistant' | 'resolve',
    value: string,
    resolverName?: string,
    reason?: string,
    role?: string
  ) {
    return this.enqueueWrite(async () => {
      const rec = this.applySingleAttendanceObservationInternal(
        recordId,
        source,
        value,
        resolverName,
        reason,
        role
      );
      this.markFastWriteLocalState();
      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        const affectedTrip = this.trips.find(t => t.id === rec.tripId);
        try {
          const ops: Promise<any>[] = [
            this.upsertRowInSheet('Trip_Attendance', rec.id, 'K', this.formatAttendanceSheetRow(rec)),
          ];
          if (affectedTrip) {
            ops.push(
              this.upsertRowInSheet('Daily_Trips', affectedTrip.id, 'S', this.formatTripSheetRow(affectedTrip))
            );
          }
          await Promise.all(ops);
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(true, ['Trip_Attendance', 'Daily_Trips']);
        }
      }
      return rec;
    }, { skipStaleFullHydrate: true });
  }

  private applyTripTimingInternal(
    tripId: string,
    verifiedBy: string,
    notes?: string,
    statusOverride?: 'Arrived' | 'Departed' | 'Completed',
    timingPayload?: {
      inTime?: string;
      outTime?: string;
      inStrength?: number;
      outStrength?: number;
      strengthMismatchRemark?: string;
    }
  ): DailyTrip {
    let trip = this.trips.find(t => t.id === tripId);
    if (!trip && tripId.startsWith('dt-') && tripId.length > 14) {
      const datePart = tripId.slice(-10);
      const routeIdPart = tripId.slice(3, -11);
      const route = this.routes.find(r => r.id === routeIdPart || r.code === routeIdPart);
      if (route) {
        const veh = this.vehicles.find(v => v.id === route.vehicleId || v.registrationNumber === route.vehicleNumber);
        const routeStudents = this.getStudentsForRoute(route);
        trip = {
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
          status: 'Ready',
          rosterCount: routeStudents.length,
          presentCount: 0,
          absentCount: 0,
          mismatchCount: 0,
          plannedStartTime: '06:40 AM',
          plannedEndTime: '07:30 AM',
        };
        this.trips.push(trip);
      }
    }
    if (!trip) throw new Error('Trip not found');
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    const matchingTrips = this.trips.filter(
      t =>
        t.id === trip!.id ||
        (t.date === trip!.date &&
          ((trip!.routeId && t.routeId === trip!.routeId) ||
            (trip!.routeName && t.routeName === trip!.routeName)))
    );
    const tripAtts = this.attendance.filter(a => a.tripId === trip!.id);
    const anyArrivalMarked = tripAtts.some(a => a.driverStatus && a.driverStatus !== 'Pending');
    const anyDepartureMarked = tripAtts.some(a => a.assistantStatus && a.assistantStatus !== 'Pending');

    for (const targetTrip of matchingTrips) {
      targetTrip.verifiedBy = verifiedBy;
      targetTrip.verifiedAt = new Date().toISOString();
      if (statusOverride) targetTrip.status = statusOverride;
      if (notes !== undefined) targetTrip.notes = notes;

      if (statusOverride === 'Arrived' && !targetTrip.inTime && !timingPayload?.inTime) {
        targetTrip.inTime = nowTime;
      }
      if (statusOverride === 'Departed' && !targetTrip.outTime && !timingPayload?.outTime) {
        targetTrip.outTime = nowTime;
      }
      if (timingPayload) {
        if (timingPayload.inTime !== undefined) targetTrip.inTime = timingPayload.inTime;
        if (timingPayload.outTime !== undefined) targetTrip.outTime = timingPayload.outTime;
        if (anyArrivalMarked) {
          targetTrip.inStrength = tripAtts.filter(a => a.driverStatus === 'Present').length;
        } else if (timingPayload.inStrength !== undefined) {
          targetTrip.inStrength = Number(timingPayload.inStrength);
        }
        if (anyDepartureMarked) {
          targetTrip.outStrength = tripAtts.filter(a => a.assistantStatus === 'Present').length;
        } else if (timingPayload.outStrength !== undefined) {
          targetTrip.outStrength = Number(timingPayload.outStrength);
        }
        if (timingPayload.strengthMismatchRemark !== undefined) {
          targetTrip.strengthMismatchRemark = timingPayload.strengthMismatchRemark.trim();
        }
      }
    }
    return trip;
  }

  public async batchSaveAttendanceObservations(
    entries: Array<{
      recordId: string;
      source: 'driver' | 'assistant';
      value: string;
      reason?: string;
    }>,
    role?: string,
    tripTiming?: {
      tripId: string;
      notes?: string;
      statusOverride?: 'Arrived' | 'Departed' | 'Completed';
      inTime?: string;
      outTime?: string;
    }
  ): Promise<{ records: TripAttendanceRecord[]; trips: DailyTrip[] }> {
    return this.enqueueWrite(async () => {
      const touchedTripIds = new Set<string>();
      if (tripTiming?.tripId) {
        const verifiedTrip = this.applyTripTimingInternal(
          tripTiming.tripId,
          role || 'Transport Staff',
          tripTiming.notes,
          tripTiming.statusOverride,
          {
            inTime: tripTiming.inTime,
            outTime: tripTiming.outTime,
          }
        );
        touchedTripIds.add(verifiedTrip.id);
      }

      const updatedRecordsMap = new Map<string, TripAttendanceRecord>();
      for (const item of entries) {
        const rec = this.applySingleAttendanceObservationInternal(
          item.recordId,
          item.source,
          item.value,
          undefined,
          item.reason,
          role
        );
        updatedRecordsMap.set(rec.id, rec);
        if (rec.tripId) touchedTripIds.add(rec.tripId);
      }

      // Re-sync trip strength after attendance entries are applied if tripTiming was supplied
      if (tripTiming?.tripId) {
        const trip = this.trips.find(t => t.id === tripTiming.tripId);
        if (trip) {
          const tripAtts = this.attendance.filter(a => a.tripId === trip.id);
          if (tripTiming.inTime !== undefined) trip.inTime = tripTiming.inTime;
          if (tripTiming.outTime !== undefined) trip.outTime = tripTiming.outTime;
          if (tripAtts.some(a => a.driverStatus && a.driverStatus !== 'Pending')) {
            trip.inStrength = tripAtts.filter(a => a.driverStatus === 'Present').length;
          }
          if (tripAtts.some(a => a.assistantStatus && a.assistantStatus !== 'Pending')) {
            trip.outStrength = tripAtts.filter(a => a.assistantStatus === 'Present').length;
          }
        }
      }

      const affectedTrips = this.trips.filter(t => touchedTripIds.has(t.id));
      const updatedRecords = Array.from(updatedRecordsMap.values());
      this.markFastWriteLocalState();

      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          const ops: Promise<any>[] = [];
          if (updatedRecords.length > 0) {
            ops.push(
              this.upsertMultipleRowsInSheet(
                'Trip_Attendance',
                'K',
                updatedRecords.map(r => ({ id: r.id, values: this.formatAttendanceSheetRow(r) }))
              )
            );
          }
          if (affectedTrips.length > 0) {
            ops.push(
              this.upsertMultipleRowsInSheet(
                'Daily_Trips',
                'S',
                affectedTrips.map(t => ({ id: t.id, values: this.formatTripSheetRow(t) }))
              )
            );
          }
          await Promise.all(ops);
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(true, ['Trip_Attendance', 'Daily_Trips']);
        }
      }
      return {
        records: updatedRecords,
        trips: affectedTrips,
      };
    }, { skipStaleFullHydrate: true });
  }

  public async verifyTrip(
    tripId: string,
    verifiedBy: string,
    notes?: string,
    statusOverride?: 'Arrived' | 'Departed' | 'Completed',
    timingPayload?: {
      inTime?: string;
      outTime?: string;
      inStrength?: number;
      outStrength?: number;
      strengthMismatchRemark?: string;
    }
  ) {
    return this.enqueueWrite(async () => {
      const trip = this.applyTripTimingInternal(
        tripId,
        verifiedBy,
        notes,
        statusOverride,
        timingPayload
      );
      this.markFastWriteLocalState();
      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          await this.upsertRowInSheet('Daily_Trips', trip.id, 'S', this.formatTripSheetRow(trip));
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(true, ['Daily_Trips']);
        }
      }
      return trip;
    }, { skipStaleFullHydrate: true });
  }

  public async cancelTrip(tripId: string, reason: string, cancelledBy: string) {
    return this.enqueueWrite(async () => {
      const trip = this.trips.find(t => t.id === tripId);
      if (!trip) throw new Error('Trip not found');
      trip.status = 'Cancelled';
      trip.notes = `Cancelled by ${cancelledBy}: ${reason}`;
      this.markFastWriteLocalState();
      if (this.isGoogleConfigured && this.sheetsClient && this.sheetId) {
        try {
          await this.upsertRowInSheet('Daily_Trips', trip.id, 'S', this.formatTripSheetRow(trip));
          this.markFastWriteRemoteSuccess();
        } catch {
          await this.internalSyncToGoogleSheets(true, ['Daily_Trips']);
        }
      }
      return trip;
    }, { skipStaleFullHydrate: true });
  }

  public generateDriverWeeklyPack(routeId: string, shiftName: string, weekStartDate: string, weekEndDate?: string): DriverRegisterWeekPack {
    const route = this.routes.find(r => r.id === routeId) || this.routes[0];
    // Exclude members with status 'Left' ("if left do not print their name")
    const members = this.students
      .filter(s => (s.routeId === route?.id || s.routeCode === route?.code) && s.transportStatus !== 'Left')
      .map((s, idx) => ({
        srNo: idx + 1,
        admissionNo: s.admissionNo,
        name: s.name,
        profilePhoto: s.profilePhoto,
        memberType: s.memberType,
        classSection: `${s.class}-${s.section}`,
        pickupStop: s.pickupDropStopName,
        dropStop: s.pickupDropStopName,
        status: s.transportStatus,
        emergencyPhone: s.emergencyContact,
      }));

    let computedEnd = weekEndDate;
    if (!computedEnd) {
      const endD = new Date(weekStartDate);
      endD.setDate(endD.getDate() + 5);
      computedEnd = endD.toISOString().split('T')[0];
    }

    const vehicle = this.vehicles.find(v => v.id === route?.vehicleId || v.registrationNumber === route?.vehicleNumber);

    return {
      id: `pack-${route?.id || 'r1'}-${weekStartDate}`,
      weekStartDate,
      weekEndDate: computedEnd,
      academicSession: this.config.currentAcademicSession || '2026-27',
      campus: route?.campus || 'Sr',
      routeId: route?.id || 'r1',
      routeName: route?.code ? `${route.code} — ${route.name}` : 'Route List',
      vehicleNumber: route?.vehicleNumber || 'UP 70 BT 7175',
      driverName: vehicle?.assignedDriverName || 'Assigned Driver',
      shiftName: shiftName || `Trip ${route?.tripNumber || 1}`,
      direction: 'both',
      version: 1,
      generatedAt: new Date().toISOString(),
      generatedBy: 'Transport Coordinator',
      roster: members,
    };
  }

  public getFuelAdvances() { return this.fuelAdvances; }
  public async settleFuelAdvance(data: any) {
    return this.enqueueWrite(async () => {
      if (data.id) {
        const idx = this.fuelAdvances.findIndex(f => f.id === data.id);
        if (idx >= 0) {
          this.fuelAdvances[idx] = {
            ...this.fuelAdvances[idx],
            ...data,
          };
          await this.internalSyncToGoogleSheets();
          return this.fuelAdvances[idx];
        }
      }
      const newRecord: FuelAdvanceAndPurchase = {
        id: `fa-${Date.now()}`,
        date: data.date || new Date().toISOString().split('T')[0],
        vehicleId: data.vehicleId || '',
        vehicleNumber: data.vehicleNumber || '',
        driverId: data.driverId || '',
        driverName: data.driverName || '',
        advanceAmount: Number(data.advanceGiven ?? data.advanceAmount ?? 0),
        advanceGiven: Number(data.advanceGiven ?? data.advanceAmount ?? 0),
        litresPurchased: Number(data.litresPurchased) || 0,
        ratePerLitre: Number(data.fuelRate ?? data.ratePerLitre ?? 90),
        fuelRate: Number(data.fuelRate ?? data.ratePerLitre ?? 90),
        actualBillAmount: Number(data.fuelBillAmount ?? data.actualBillAmount ?? 0),
        fuelBillAmount: Number(data.fuelBillAmount ?? data.actualBillAmount ?? 0),
        cashReturned: Number(data.cashReturned) || 0,
        unsettledAdvance: Number(data.unsettledAdvance ?? 0),
        odometerReading: Number(data.odometerReading) || 0,
        vendorName: data.vendorName || 'Fuel Station',
        receiptNumber: data.receiptNumber || '—',
        paymentMode: data.paymentMode || 'Cash',
        status: data.status || 'Settled',
        settledBy: data.settledBy || 'Admin',
        notes: data.notes,
      };
      this.fuelAdvances.unshift(newRecord);
      await this.internalSyncToGoogleSheets();
      return newRecord;
    });
  }

  public getMaintenance() { return this.maintenance; }
  public getMaintenanceRequests() { return this.maintenance; }
  public async addMaintenance(data: Partial<MaintenanceRequest> & { description?: string; reportedDate?: string; reportedBy?: string }) {
    return this.enqueueWrite(async () => {
      const veh = this.vehicles.find(
        v => v.id === data.vehicleId || v.registrationNumber === data.vehicleNumber
      );
      if (!veh && !data.vehicleNumber) {
        throw new Error('Mandatory prerequisite missing: Please select a valid Vehicle to raise a Work Order.');
      }
      const desc = (data.issueDescription || data.description || '').trim();
      if (!desc) {
        throw new Error('Issue / Repair Description is mandatory to raise a Work Order.');
      }
      if (!data.estimatedCost || Number(data.estimatedCost) <= 0) {
        throw new Error('Estimated Cost is mandatory and must be greater than ₹0.');
      }
      const woNo = `WO-${new Date().getFullYear()}-${(this.maintenance.length + 1).toString().padStart(3, '0')}`;
      const maint: MaintenanceRequest = {
        id: `maint-${Date.now()}`,
        workOrderNo: data.workOrderNo || woNo,
        date: data.date || data.reportedDate || new Date().toISOString().split('T')[0],
        vehicleId: veh?.id || data.vehicleId || '',
        vehicleNumber: veh?.registrationNumber || data.vehicleNumber || '',
        issueDescription: desc,
        severity: data.severity || (data.priority as any) || 'Medium',
        vendorName: (data.vendorName || 'Assigned Workshop').trim(),
        estimatedCost: Number(data.estimatedCost),
        actualCost: Number(data.actualCost) || 0,
        status: data.status || 'Pending Approval',
        requestedBy: data.requestedBy || data.reportedBy || 'Transport Staff',
        workDoneDetails: data.workDoneDetails,
        approvedBy: data.approvedBy,
        approvedAt: data.approvedAt,
        invoiceNumber: data.invoiceNumber,
        attachment: data.attachment,
      };
      this.maintenance.unshift(maint);
      await this.internalSyncToGoogleSheets();
      return maint;
    });
  }

  public async updateMaintenanceStatus(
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
  ): Promise<MaintenanceRequest> {
    return this.enqueueWrite(async () => {
      const maint = this.maintenance.find(m => m.id === id);
      if (!maint) throw new Error('Work Order not found.');
      const prevStatus = maint.status;
      maint.status = payload.status;
      if (payload.approvedBy) {
        maint.approvedBy = payload.approvedBy;
        maint.approvedAt = new Date().toISOString().split('T')[0];
      }
      if (payload.rejectionReason !== undefined) maint.rejectionReason = payload.rejectionReason;
      if (payload.actualCost !== undefined) maint.actualCost = Number(payload.actualCost);
      if (payload.workDoneDetails !== undefined) maint.workDoneDetails = payload.workDoneDetails;
      if (payload.invoiceNumber !== undefined) maint.invoiceNumber = payload.invoiceNumber;
      if (payload.vendorName !== undefined) maint.vendorName = payload.vendorName;

      // When a Work Order is marked Completed or Paid and wasn't previously Completed/Paid, record it in the Vehicle's Log Book
      if ((payload.status === 'Completed' || payload.status === 'Paid') && prevStatus !== 'Completed' && prevStatus !== 'Paid') {
        const veh = this.vehicles.find(v => v.id === maint.vehicleId || v.registrationNumber === maint.vehicleNumber);
        if (veh) {
          const cost = maint.actualCost || maint.estimatedCost || 0;
          const curOdo = veh.currentOdometer || 0;
          this.odometerLogs.unshift({
            id: `odo-wo-${Date.now()}`,
            date: new Date().toISOString().split('T')[0],
            vehicleId: veh.id,
            vehicleNumber: veh.registrationNumber,
            driverName: veh.assignedDriverName || 'Workshop Service',
            startOdometer: curOdo,
            endOdometer: curOdo,
            tripKm: 0,
            neatnessChecked: true,
            defectsReported: `[Work Order ${maint.workOrderNo || maint.id}] ${maint.issueDescription} (${maint.workDoneDetails || 'Completed'}) - ₹${cost}`,
            recordedBy: payload.approvedBy || 'Maintenance Action',
            expenseCategory: 'Work Order Maintenance',
            expenseAmount: cost,
          });
        }
      }

      await this.internalSyncToGoogleSheets();
      return maint;
    });
  }

  public async evaluateOverdueSuspensions(threshold = 500, triggeredBy = 'Admin') {
    return this.enqueueWrite(async () => {
      if (triggeredBy === 'Transport Assistant') {
        throw new Error('Transport Assistant is not authorized to initiate member suspensions.');
      }
      let count = 0;
      const today = new Date().toISOString().split('T')[0];
      for (const s of this.students) {
        // Respect active permission letter if within stipulated period
        if (s.activePermissionLetter && s.activePermissionLetter.allowedUntilDate >= today) {
          continue;
        }
        if (s.transportStatus === 'Active' && s.balanceDue >= threshold) {
          const validReason = `Overdue fee balance ₹${s.balanceDue} exceeded 20th cutoff threshold (₹${threshold}).`;
          if (triggeredBy === 'Transport Coordinator') {
            if (s.pendingSuspensionRequest?.status === 'Pending Approval') continue;
            s.pendingSuspensionRequest = {
              id: `susreq-${Date.now()}-${count}`,
              requestedBy: 'Transport Coordinator',
              requestedAt: today,
              reason: validReason,
              status: 'Pending Approval',
            };
            s.specialHistory = [
              {
                id: `spc-${Date.now()}-${count}`,
                date: today,
                eventType: 'Suspension_Requested',
                reason: `Suspension Requested by Transport Coordinator: ${validReason}`,
                authorizedBy: 'Transport Coordinator',
                overdueAmountAtTime: s.balanceDue,
              },
              ...(s.specialHistory || []),
            ];
            count++;
          } else {
            s.transportStatus = 'Suspended';
            s.statusReason = validReason;
            s.specialHistory = [
              {
                id: `spc-${Date.now()}-${count}`,
                date: today,
                eventType: 'Suspended',
                reason: validReason,
                authorizedBy: triggeredBy,
                overdueAmountAtTime: s.balanceDue,
              },
              ...(s.specialHistory || []),
            ];
            count++;
          }
        }
      }
      await this.internalSyncToGoogleSheets();
      return { suspendedCount: count, affectedStudents: [] };
    });
  }

  // --- Staff Attendance, Holidays, Advances & Monthly Payroll ---
  public getStaffAttendance(date?: string, month?: string) {
    let list = [...this.staffAttendance];
    if (date) list = list.filter(a => a.date === date);
    if (month) list = list.filter(a => a.date.startsWith(month));
    return list;
  }

  public async markStaffAttendance(payload: {
    employeeId: string;
    date: string;
    status: StaffAttendanceStatus;
    markedBy?: string;
    remarks?: string;
  }): Promise<StaffAttendanceRecord> {
    return this.enqueueWrite(async () => {
      const emp = this.employees.find(e => e.id === payload.employeeId);
      if (!emp) throw new Error('Employee not found');

      const existingIdx = this.staffAttendance.findIndex(
        a => a.employeeId === payload.employeeId && a.date === payload.date
      );
      if (existingIdx >= 0) {
        this.staffAttendance[existingIdx] = {
          ...this.staffAttendance[existingIdx],
          status: payload.status,
          markedBy: payload.markedBy || 'Admin',
          remarks: payload.remarks,
        };
        await this.internalSyncToGoogleSheets();
        return this.staffAttendance[existingIdx];
      }

      const rec: StaffAttendanceRecord = {
        id: `sa-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        employeeId: emp.id,
        employeeName: emp.name,
        employeeCode: emp.employeeCode,
        campus: emp.campus || 'Sr',
        date: payload.date,
        status: payload.status,
        markedBy: payload.markedBy || 'Admin',
        remarks: payload.remarks,
      };
      this.staffAttendance.push(rec);
      await this.internalSyncToGoogleSheets();
      return rec;
    });
  }

  public getHolidays() {
    return this.holidays;
  }

  public async declareHoliday(payload: {
    date: string;
    occasion: string;
    campus?: string;
    declaredBy?: string;
  }): Promise<HolidayRecord> {
    return this.enqueueWrite(async () => {
      if (!payload.date || !payload.occasion?.trim()) {
        throw new Error('Holiday Date and Occasion are mandatory.');
      }
      const existing = this.holidays.find(h => h.date === payload.date);
      if (existing) {
        existing.occasion = payload.occasion.trim();
        existing.campus = payload.campus || 'all';
        await this.internalSyncToGoogleSheets();
        return existing;
      }
      const hol: HolidayRecord = {
        id: `hol-${Date.now()}`,
        date: payload.date,
        occasion: payload.occasion.trim(),
        campus: payload.campus || 'all',
        declaredBy: payload.declaredBy || 'Admin',
      };
      this.holidays.push(hol);
      await this.internalSyncToGoogleSheets();
      return hol;
    });
  }

  public async addHoliday(payload: { date: string; occasion: string; campus?: string; declaredBy?: string }) {
    return this.declareHoliday(payload);
  }

  public async removeHoliday(dateOrId: string) {
    return this.enqueueWrite(async () => {
      this.holidays = this.holidays.filter(h => h.date !== dateOrId && h.id !== dateOrId);
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }

  public async deleteHoliday(dateOrId: string) {
    return this.removeHoliday(dateOrId);
  }

  public getStaffAdvances() {
    return this.staffAdvances;
  }

  public async giveStaffAdvance(data: Omit<StaffAdvanceRecord, 'id'>): Promise<StaffAdvanceRecord> {
    return this.enqueueWrite(async () => {
      const emp = this.employees.find(e => e.id === data.employeeId);
      const amount = Number(data.amount) || 0;
      const rec: StaffAdvanceRecord = {
        id: `sadv-${Date.now()}`,
        employeeId: data.employeeId,
        employeeName: emp?.name || data.employeeName || 'Staff',
        employeeCode: emp?.employeeCode || data.employeeCode || '',
        date: data.date || new Date().toISOString().split('T')[0],
        amount,
        adjustedAmount: 0,
        balanceAmount: amount,
        paymentMode: data.paymentMode || 'Cash',
        reason: data.reason || 'Salary Advance',
        status: 'Active',
        recordedBy: data.recordedBy || 'Admin',
      };
      this.staffAdvances.unshift(rec);
      await this.internalSyncToGoogleSheets();
      return rec;
    });
  }

  public getStaffPayrolls(month?: string) {
    if (month) return this.staffPayrolls.filter(p => p.month === month);
    return this.staffPayrolls;
  }

  public async finalizeStaffPayroll(record: StaffPayrollRecord): Promise<StaffPayrollRecord> {
    return this.enqueueWrite(async () => {
      // Adjust active advances for this employee if advanceDeducted > 0
      let toDeduct = Number(record.advanceDeducted) || 0;
      if (toDeduct > 0) {
        for (const adv of this.staffAdvances) {
          if (adv.employeeId === record.employeeId && adv.status === 'Active' && adv.balanceAmount > 0 && toDeduct > 0) {
            const adj = Math.min(adv.balanceAmount, toDeduct);
            adv.adjustedAmount += adj;
            adv.balanceAmount -= adj;
            toDeduct -= adj;
            if (adv.balanceAmount <= 0) {
              adv.balanceAmount = 0;
              adv.status = 'Settled';
            }
          }
        }
      }

      const existingIdx = this.staffPayrolls.findIndex(
        p => p.employeeId === record.employeeId && p.month === record.month
      );
      const finalized: StaffPayrollRecord = {
        ...record,
        id: record.id || `pay-${Date.now()}`,
        status: 'Finalized & Paid',
        paymentDate: record.paymentDate || new Date().toISOString().split('T')[0],
      };

      if (existingIdx >= 0) {
        this.staffPayrolls[existingIdx] = finalized;
      } else {
        this.staffPayrolls.unshift(finalized);
      }

      await this.internalSyncToGoogleSheets();
      return finalized;
    });
  }

  public async stageImportStudents(rows: any[]) {
    return this.enqueueWrite(async () => {
      let created = 0;
      for (const row of rows) {
        const name = String(row.Name || row.name || '').trim();
        if (!name) continue;
        const initials = name.split(' ').map((w: string) => w[0]).join('').slice(0, 2).toUpperCase() || 'ST';
        const defaultPhoto = `data:image/svg+xml;utf8,${encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" rx="24" fill="#4f46e5"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="sans-serif" font-weight="bold" font-size="36">${initials}</text></svg>`
        )}`;
        await this.saveStudent({
          admissionNo: row.AdmissionNo || row.admissionNo,
          name,
          profilePhoto: row.profilePhoto || defaultPhoto,
          class: row.Class || 'Class I',
          section: row.Section || 'A',
          campus: row.Campus || 'Sr',
          villageName: row.Village || '',
          pickupDropStopName: row.TransportStop || row.Stop || '',
          monthlyFee: Number(row.Fee) || 700,
        });
        created++;
      }
      return { created, updated: 0, conflicted: 0, needsSetup: 0, summary: `Imported ${created} records.` };
    });
  }

  // --- Masters: Session Fees Setup (Single-Screen Session Months Attachment + Edit Transport Fees) ---
  public async updateFeesSetup(payload: {
    attachedSessionMonths?: SessionMonthCode[];
    effectiveBillingStartMonth?: string;
    applyMonthsToAllStops?: boolean;
    villageId?: string;
    stopId?: string;
    transportName?: string;
    distanceRoute?: string;
    selectedMonths?: SessionMonthCode[];
    monthlyFee?: number;
    effectiveFromDate?: string;
    acknowledged?: boolean;
  }) {
    return this.enqueueWrite(async () => {
      const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
      const currentMonthIst = todayIst.slice(0, 7);

      if (payload.effectiveBillingStartMonth) {
        this.config.effectiveBillingStartMonth = payload.effectiveBillingStartMonth;
      }
      if (Array.isArray(payload.attachedSessionMonths) && payload.attachedSessionMonths.length > 0) {
        this.config.attachedSessionMonths = payload.attachedSessionMonths;
        if (payload.applyMonthsToAllStops) {
          for (const vil of this.villages) {
            vil.selectedMonths = [...payload.attachedSessionMonths];
            const vRate = Number(vil.stops?.[0]?.fee ?? vil.monthlyRate ?? 0);
            vil.totalSessionFee = vRate * vil.selectedMonths.length;
            for (const st of vil.stops || []) {
              st.selectedMonths = [...payload.attachedSessionMonths];
              st.totalSessionFee = (Number(st.fee) || 0) * st.selectedMonths.length;
            }
          }
        }
      }

      // Specific Transport / Village / Stop edit (matching "Edit Transport Fees" screen)
      if (payload.villageId || payload.transportName) {
        const vil = this.villages.find(
          v =>
            (payload.villageId && v.id === payload.villageId) ||
            (payload.transportName && v.name.trim().toLowerCase() === payload.transportName.trim().toLowerCase())
        );
        if (vil) {
          const targetStop =
            (payload.stopId ? vil.stops?.find(s => s.id === payload.stopId) : undefined) || vil.stops?.[0];
          const oldFee = Number(targetStop?.fee ?? vil.monthlyRate ?? 0);
          const months =
            payload.selectedMonths && payload.selectedMonths.length > 0
              ? payload.selectedMonths
              : vil.selectedMonths || this.config.attachedSessionMonths || ['nov', 'dec', 'jan', 'feb', 'mar'];
          const distRoute = payload.distanceRoute?.trim() || vil.distanceRoute || `School - ${vil.name}`;
          const newFee =
            payload.monthlyFee !== undefined && !isNaN(Number(payload.monthlyFee))
              ? Math.max(0, Number(payload.monthlyFee))
              : oldFee;

          const isFeeChanged = oldFee !== newFee;
          const effectiveDateToApply = (payload.effectiveFromDate || '').trim();
          const effectiveMonthToApply = effectiveDateToApply ? effectiveDateToApply.slice(0, 7) : currentMonthIst;

          if (isFeeChanged) {
            if (!effectiveDateToApply || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDateToApply)) {
              throw new Error('Effective Date is required when changing a Village or Stop Monthly Fee.');
            }
            if (effectiveDateToApply < todayIst) {
              throw new Error(
                `Effective Date (${effectiveDateToApply}) is from the past, which will affect previous entries. Fee change from a past effective date is not permitted.`
              );
            }
            if (payload.acknowledged === false) {
              throw new Error('Please acknowledge the new monthly fee and effective month before saving.');
            }
          }

          vil.distanceRoute = distRoute;
          vil.selectedMonths = [...months];
          vil.monthlyRate = newFee;
          vil.totalSessionFee = newFee * months.length;
          if (isFeeChanged && effectiveDateToApply) {
            vil.effectiveFromDate = effectiveDateToApply;
            vil.effectiveFromMonth = effectiveMonthToApply;
          }

          for (const st of vil.stops || []) {
            if (!payload.stopId || st.id === payload.stopId || vil.stops.length === 1) {
              st.fee = newFee;
              st.distanceRoute = distRoute;
              st.selectedMonths = [...months];
              st.totalSessionFee = newFee * months.length;
              if (isFeeChanged && effectiveDateToApply) {
                st.effectiveFromDate = effectiveDateToApply;
                st.effectiveFromMonth = effectiveMonthToApply;
              }
            }
          }

          // Also sync monthlyFee for active/suspended members belonging to this village/stop
          for (const stu of this.students) {
            const matchesVil =
              stu.villageId === vil.id ||
              stu.villageName.trim().toLowerCase() === vil.name.trim().toLowerCase();
            const matchesStop =
              !payload.stopId ||
              stu.pickupDropStopId === payload.stopId ||
              vil.stops.length <= 1;
            if (matchesVil && matchesStop && stu.transportStatus !== 'Left') {
              stu.monthlyFee = newFee;
            }
          }
        }
      }

      this.purgeOctober2026AppliedFeesAndSyncBalances();
      this.runAutoFirstOfMonthBillingIfDue();
      await this.internalSyncToGoogleSheets();
      return {
        config: this.config,
        villages: this.villages,
      };
    });
  }

  // --- Member Add / Drop ("Left School") / Suspend Multi-Stage Approval Requests ---
  public getMemberRequests(): MemberLifecycleRequest[] {
    return this.memberRequests;
  }

  public async createMemberLifecycleRequest(payload: {
    requestType: 'ADD_MEMBER' | 'DROP_MEMBER' | 'SUSPEND_MEMBER';
    requestedBy: string;
    requestedByRole: UserRole;
    requestReason: string;
    memberId?: string;
    leavingDate?: string;
    memberPayload?: Partial<StudentMember>;
    coordinatorRemarks?: string;
  }): Promise<MemberLifecycleRequest> {
    return this.enqueueWrite(async () => {
      const today = new Date().toISOString().split('T')[0];
      const role = payload.requestedByRole || 'Transport Assistant';
      const reason = (payload.requestReason || '').trim();
      if (!reason || reason.length < 3) {
        throw new Error('Please provide a valid reason / remark for this request.');
      }

      if (payload.requestType === 'SUSPEND_MEMBER' && role === 'Transport Assistant') {
        throw new Error('Transport Assistant cannot raise a suspension request. Only Transport Coordinator can raise a suspension request for Admin approval.');
      }

      let targetStudent: StudentMember | undefined;
      if (payload.requestType === 'DROP_MEMBER' || payload.requestType === 'SUSPEND_MEMBER') {
        targetStudent = this.students.find(s => s.id === payload.memberId);
        if (!targetStudent) {
          throw new Error('Selected member was not found.');
        }
      } else if (payload.requestType === 'ADD_MEMBER') {
        if (!payload.memberPayload?.name?.trim()) {
          throw new Error('Member Full Name is mandatory to raise an Add Member request.');
        }
      }

      // Determine initial workflow stage:
      // - Transport Assistant raises ADD_MEMBER or DROP_MEMBER -> 'Pending Coordinator Approval'
      // - Transport Coordinator raises SUSPEND_MEMBER (or ADD/DROP directly) -> 'Pending Admin Approval'
      // - Admin -> immediately 'Approved' and executed
      const initialStatus: MemberLifecycleRequest['status'] =
        role === 'Admin'
          ? 'Approved'
          : role === 'Transport Coordinator'
          ? 'Pending Admin Approval'
          : 'Pending Coordinator Approval';

      const req: MemberLifecycleRequest = {
        id: `mreq-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        requestType: payload.requestType,
        status: initialStatus,
        requestedBy: payload.requestedBy || role,
        requestedByRole: role,
        requestedAt: today,
        requestReason: reason,
        memberId: targetStudent?.id,
        memberAdmissionNo: targetStudent?.admissionNo || payload.memberPayload?.admissionNo || '',
        memberName: targetStudent?.name || payload.memberPayload?.name?.trim() || 'New Member',
        memberClassSection: targetStudent
          ? `${targetStudent.class}-${targetStudent.section}`
          : `${payload.memberPayload?.class || 'Class I'}-${payload.memberPayload?.section || 'A'}`,
        memberCampus: targetStudent?.campus || payload.memberPayload?.campus || 'Sr',
        memberVillageName: targetStudent?.villageName || payload.memberPayload?.villageName || '',
        memberStopName: targetStudent?.pickupDropStopName || payload.memberPayload?.pickupDropStopName || '',
        memberRouteCode: targetStudent?.routeCode || payload.memberPayload?.routeCode || '',
        memberMonthlyFee: targetStudent?.monthlyFee ?? payload.memberPayload?.monthlyFee ?? 0,
        leavingDate: payload.leavingDate || today,
        memberPayload: payload.memberPayload,
        ...(role === 'Transport Coordinator'
          ? {
              coordinatorApprovedBy: payload.requestedBy || 'Transport Coordinator',
              coordinatorApprovedAt: today,
              coordinatorRemarks: payload.coordinatorRemarks || reason,
            }
          : {}),
        ...(role === 'Admin'
          ? {
              coordinatorApprovedBy: 'Admin (Direct)',
              coordinatorApprovedAt: today,
              coordinatorRemarks: reason,
              adminReviewedBy: 'Admin',
              adminReviewedAt: today,
              adminRemarks: reason,
            }
          : {}),
      };

      this.memberRequests.unshift(req);

      // If SUSPEND_MEMBER raised by Coordinator, also tag student.pendingSuspensionRequest so both tables stay in sync
      if (payload.requestType === 'SUSPEND_MEMBER' && targetStudent && initialStatus === 'Pending Admin Approval') {
        targetStudent.pendingSuspensionRequest = {
          id: req.id,
          requestedBy: req.requestedBy,
          requestedAt: today,
          reason,
          status: 'Pending Approval',
        };
      }

      // If Admin submitted directly, execute immediately
      if (initialStatus === 'Approved') {
        await this.executeApprovedMemberRequestInternal(req);
      }

      await this.internalSyncToGoogleSheets();
      return req;
    });
  }

  public async coordinatorReviewMemberRequest(
    requestId: string,
    payload: {
      action: 'Approve' | 'Reject';
      coordinatorName?: string;
      remarks: string;
    }
  ): Promise<MemberLifecycleRequest> {
    return this.enqueueWrite(async () => {
      const req = this.memberRequests.find(r => r.id === requestId);
      if (!req) throw new Error('Member request not found.');
      if (req.status !== 'Pending Coordinator Approval') {
        throw new Error(`Request is currently in "${req.status}" state and cannot be reviewed at Coordinator stage.`);
      }
      const cleanRemarks = (payload.remarks || '').trim();
      if (!cleanRemarks || cleanRemarks.length < 2) {
        throw new Error('Transport Coordinator remarks are mandatory to approve or reject this request.');
      }
      const today = new Date().toISOString().split('T')[0];
      req.coordinatorApprovedBy = payload.coordinatorName || 'Transport Coordinator';
      req.coordinatorApprovedAt = today;
      req.coordinatorRemarks = cleanRemarks;
      req.status = payload.action === 'Approve' ? 'Pending Admin Approval' : 'Rejected';

      await this.internalSyncToGoogleSheets();
      return req;
    });
  }

  public async adminReviewMemberRequest(
    requestId: string,
    payload: {
      action: 'Approve' | 'Reject';
      adminName?: string;
      remarks?: string;
    }
  ): Promise<MemberLifecycleRequest> {
    return this.enqueueWrite(async () => {
      const req = this.memberRequests.find(r => r.id === requestId);
      if (!req) throw new Error('Member request not found.');
      if (req.status === 'Approved' || req.status === 'Rejected') {
        throw new Error(`Request has already been ${req.status.toLowerCase()}.`);
      }
      const today = new Date().toISOString().split('T')[0];
      req.adminReviewedBy = payload.adminName || 'Admin';
      req.adminReviewedAt = today;
      req.adminRemarks = (payload.remarks || '').trim() || (payload.action === 'Approve' ? 'Approved by Admin' : 'Rejected by Admin');

      if (payload.action === 'Approve') {
        req.status = 'Approved';
        await this.executeApprovedMemberRequestInternal(req);
      } else {
        req.status = 'Rejected';
        if (req.requestType === 'SUSPEND_MEMBER' && req.memberId) {
          const st = this.students.find(s => s.id === req.memberId);
          if (st && st.pendingSuspensionRequest) {
            st.pendingSuspensionRequest.status = 'Rejected';
            st.pendingSuspensionRequest.reviewedBy = 'Admin';
            st.pendingSuspensionRequest.reviewedAt = today;
            st.pendingSuspensionRequest.rejectionReason = req.adminRemarks;
          }
        }
      }

      await this.internalSyncToGoogleSheets();
      return req;
    });
  }

  private async executeApprovedMemberRequestInternal(req: MemberLifecycleRequest) {
    const today = new Date().toISOString().split('T')[0];
    if (req.requestType === 'ADD_MEMBER' && req.memberPayload) {
      const data = req.memberPayload;
      const matchedVil =
        this.villages.find(v => v.id === data.villageId) ||
        (data.villageName
          ? this.villages.find(v => v.name.trim().toLowerCase() === data.villageName!.trim().toLowerCase())
          : undefined) ||
        this.villages[0];
      const firstStop =
        matchedVil?.stops.find(s => s.id === data.pickupDropStopId || s.name === data.pickupDropStopName) ||
        matchedVil?.stops?.[0];
      const matchedRoute =
        this.routes.find(r => r.id === data.routeId || r.code === data.routeCode) ||
        this.routes.find(r => matchedVil && r.villageIds.includes(matchedVil.id)) ||
        this.routes[0];

      const feeVal =
        data.monthlyFee !== undefined && Number(data.monthlyFee) >= 0
          ? Number(data.monthlyFee)
          : Number(firstStop?.fee ?? matchedVil?.monthlyRate ?? 0);

      const newStudent: StudentMember = {
        id: `stu-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        admissionNo: (data.admissionNo || '').trim(),
        name: (data.name || req.memberName).trim(),
        profilePhoto: data.profilePhoto || '',
        memberType: (data.memberType || 'Student') as any,
        class: (data.class || 'Class I').trim(),
        section: (data.section || 'A').trim(),
        gender: data.gender || 'M',
        campus: (data.campus || matchedRoute?.campus || 'Sr') as any,
        academicSession: this.config.currentAcademicSession || '2026-2027',
        fatherName: (data.fatherName || '').trim(),
        mobile: (data.mobile || '').trim(),
        address: (data.address || matchedVil?.name || '').trim(),
        routeId: matchedRoute?.id || '',
        routeCode: matchedRoute?.code || '',
        villageId: matchedVil?.id || '',
        villageName: matchedVil?.name || data.villageName || '',
        pickupDropStopId: firstStop?.id || '',
        pickupDropStopName: firstStop?.name || data.pickupDropStopName || matchedVil?.name || '',
        morningStopId: firstStop?.id || '',
        morningStopName: firstStop?.name || data.pickupDropStopName || matchedVil?.name || '',
        eveningStopId: firstStop?.id || '',
        eveningStopName: firstStop?.name || data.pickupDropStopName || matchedVil?.name || '',
        serviceType: 'both',
        transportStatus: 'Active',
        statusReason: `Added after Coordinator (${req.coordinatorApprovedBy || 'Coordinator'}) & Admin Approval on ${today}`,
        emergencyContact: (data.emergencyContact || data.mobile || '').trim(),
        monthlyFee: feeVal,
        concessionAmount: Number(data.concessionAmount) || 0,
        previousDues: data.previousDues ? Math.max(0, Number(data.previousDues) || 0) : 0,
        previousDuesRemarks: data.previousDuesRemarks || '',
        balanceDue: 0,
        joiningDate: data.joiningDate || today,
        documents: data.documents || [],
        specialHistory: [],
        version: 1,
      };
      this.students.unshift(newStudent);
      req.memberId = newStudent.id;
      this.ensureAutoFeeForMember(newStudent);
      if (newStudent.previousDues && newStudent.previousDues > 0) {
        this.syncPreviousDuesInvoiceForStudent(newStudent, newStudent.previousDues, newStudent.previousDuesRemarks);
      }
      this.rebuildScheduledServices();
    } else if (req.requestType === 'DROP_MEMBER' && req.memberId) {
      const student = this.students.find(s => s.id === req.memberId);
      if (student) {
        const effLeaveDate = req.leavingDate || today;
        student.transportStatus = 'Left';
        (student as any).leavingDate = effLeaveDate;
        student.statusReason = `Dropped (Left School/Transport) w.e.f ${effLeaveDate}. Reason: ${req.requestReason} | Coordinator: ${req.coordinatorRemarks || 'Approved'} | Admin: ${req.adminRemarks || 'Approved'}`;
        // Remove any unpaid monthly invoices strictly after the leaving month, keeping whatever was charged before marking Left
        const leavingMonth = effLeaveDate.slice(0, 7);
        this.invoices = this.invoices.filter(inv => {
          if (inv.studentId !== student.id) return true;
          const key = String(inv.idempotencyKey || '').trim();
          const mStr = String(inv.month || '').trim();
          if (key.startsWith('PREV-DUES-') || mStr.toLowerCase().includes('previous dues')) return true;
          if ((Number(inv.paidAmount) || 0) > 0) return true;
          if (/^\d{4}-\d{2}$/.test(mStr) && mStr > leavingMonth) return false;
          return true;
        });
        student.balanceDue = this.invoices
          .filter(inv => inv.studentId === student.id && inv.status !== 'Paid')
          .reduce((sum, inv) => sum + (Number(inv.balanceDue) || 0), 0);
        student.version = (student.version || 1) + 1;
        this.rebuildScheduledServices();
      }
    } else if (req.requestType === 'SUSPEND_MEMBER' && req.memberId) {
      const student = this.students.find(s => s.id === req.memberId);
      if (student) {
        student.transportStatus = 'Suspended';
        student.statusReason = req.requestReason;
        student.activePermissionLetter = undefined;
        if (student.pendingSuspensionRequest) {
          student.pendingSuspensionRequest.status = 'Approved';
          student.pendingSuspensionRequest.reviewedBy = 'Admin';
          student.pendingSuspensionRequest.reviewedAt = today;
        }
        const evt: SuspensionAndPermissionEvent = {
          id: `spc-${Date.now()}`,
          date: today,
          eventType: 'Suspended',
          reason: `${req.requestReason} (Approved by Admin)`,
          authorizedBy: 'Admin',
          overdueAmountAtTime: student.balanceDue,
        };
        student.specialHistory = [evt, ...(student.specialHistory || [])];
        student.version = (student.version || 1) + 1;
      }
    }
  }

  // --- Attendance Module: Call Absentees, Consecutive Absence Escalation & Expected Date of Arrival ---
  public getAbsenteeCalls(date?: string, campus?: string): AbsenteeCallRecord[] {
    let list = [...this.absenteeCalls];
    if (date) list = list.filter(c => c.date === date);
    if (campus && campus !== 'all' && campus !== 'All Campuses') {
      const cLower = campus.trim().toLowerCase();
      list = list.filter(c => {
        const itemC = (c.campus || '').trim().toLowerCase();
        if (cLower === 'sr' || cLower.includes('senior')) return itemC === 'sr' || itemC.includes('senior');
        if (cLower === 'jr' || cLower.includes('junior')) return itemC === 'jr' || itemC.includes('junior');
        return itemC === cLower;
      });
    }
    return list;
  }

  public async saveAbsenteeCall(
    payload: Partial<AbsenteeCallRecord> & {
      studentId: string;
      date: string;
      callerRole?: UserRole;
      callerName?: string;
      clearExpectedReturn?: boolean;
    }
  ): Promise<AbsenteeCallRecord> {
    return this.enqueueWrite(async () => {
      const student =
        this.students.find(s => s.id === payload.studentId) ||
        (payload.admissionNo
          ? this.students.find(
              s =>
                s.admissionNo &&
                s.admissionNo.trim().toLowerCase() === String(payload.admissionNo).trim().toLowerCase()
            )
          : undefined) ||
        (payload.studentName
          ? this.students.find(
              s => s.name.trim().toLowerCase() === String(payload.studentName).trim().toLowerCase()
            )
          : undefined);
      if (!student) throw new Error('Student member not found.');

      const routeObj = this.routes.find(r => r.id === student.routeId || r.code === student.routeCode);
      const dateStr = payload.date || new Date().toISOString().split('T')[0];
      const nowTimeStr = new Date().toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });

      const existingIdx = this.absenteeCalls.findIndex(
        c => c.studentId === student.id && c.date === dateStr
      );
      const existing = existingIdx >= 0 ? this.absenteeCalls[existingIdx] : undefined;

      const effectiveRole: UserRole =
        payload.callerRole || payload.calledByRole || 'Transport Coordinator';
      const effectiveCallerName =
        payload.callerName ||
        payload.calledByName ||
        payload.calledBy ||
        (effectiveRole === 'Transport Coordinator'
          ? 'Transport Coordinator'
          : effectiveRole === 'Transport Assistant'
          ? 'Transport Assistant'
          : 'Transport Admin');

      const isCoordinatorOrAdmin =
        effectiveRole === 'Transport Coordinator' ||
        effectiveRole === 'Admin' ||
        Boolean(payload.calledByCoordinator) ||
        Boolean(payload.coordinatorRemarks !== undefined && payload.coordinatorRemarks.trim() !== '');
      const isAssistant =
        effectiveRole === 'Transport Assistant' ||
        Boolean(payload.calledByAssistant) ||
        Boolean(payload.assistantRemarks !== undefined && payload.assistantRemarks.trim() !== '');

      const effectiveCallStatus: AbsenteeCallRecord['callStatus'] =
        payload.callStatus && payload.callStatus !== 'Pending'
          ? payload.callStatus
          : existing?.callStatus && existing.callStatus !== 'Pending'
          ? existing.callStatus
          : 'Answered - Will Return on Date';

      const rawAssistantRemarks =
        payload.assistantRemarks !== undefined ? payload.assistantRemarks.trim() : undefined;
      const rawCoordinatorRemarks =
        payload.coordinatorRemarks !== undefined ? payload.coordinatorRemarks.trim() : undefined;

      let nextAssistantRemarks =
        rawAssistantRemarks !== undefined && rawAssistantRemarks !== ''
          ? rawAssistantRemarks
          : existing?.assistantRemarks || student.lastAbsentAssistantRemark || '';

      let nextCoordinatorRemarks =
        rawCoordinatorRemarks !== undefined && rawCoordinatorRemarks !== ''
          ? rawCoordinatorRemarks
          : existing?.coordinatorRemarks || student.lastAbsentCoordinatorRemark || '';

      // If Transport Coordinator (or Admin) calls directly and typed remarks in the Assistant/Parent box
      // while leaving Coordinator box empty, or if Coordinator called directly without Assistant calling first:
      if (isCoordinatorOrAdmin) {
        if (!nextCoordinatorRemarks && rawAssistantRemarks) {
          nextCoordinatorRemarks = rawAssistantRemarks;
        }
        if (!nextCoordinatorRemarks && effectiveCallStatus) {
          nextCoordinatorRemarks = `Direct Call (${effectiveCallStatus})`;
        }
      }
      if (isAssistant && !nextAssistantRemarks && effectiveCallStatus) {
        nextAssistantRemarks = `Parent Call (${effectiveCallStatus})`;
      }

      const nextExpectedReturnDate =
        payload.clearExpectedReturn
          ? undefined
          : payload.expectedReturnDate !== undefined
          ? payload.expectedReturnDate.trim() || undefined
          : existing?.expectedReturnDate || student.expectedReturnDate;

      const nextExpectedReturnReason =
        payload.clearExpectedReturn
          ? undefined
          : payload.expectedReturnReason !== undefined
          ? payload.expectedReturnReason.trim() || undefined
          : existing?.expectedReturnReason ||
            student.expectedReturnReason ||
            nextCoordinatorRemarks ||
            nextAssistantRemarks;

      // Update student's persistent expectedReturnDate and latest absentee remarks
      student.expectedReturnDate = nextExpectedReturnDate;
      student.expectedReturnReason = nextExpectedReturnReason;
      if (nextExpectedReturnDate) {
        student.expectedReturnSetOn = dateStr;
        student.expectedReturnSetBy = effectiveCallerName;
      } else if (payload.clearExpectedReturn) {
        student.expectedReturnSetOn = undefined;
        student.expectedReturnSetBy = undefined;
      }
      if (nextAssistantRemarks) student.lastAbsentAssistantRemark = nextAssistantRemarks;
      if (nextCoordinatorRemarks) student.lastAbsentCoordinatorRemark = nextCoordinatorRemarks;

      const consecutiveDays = Number(
        payload.consecutiveAbsentDays ??
          payload.consecutiveDaysAbsent ??
          existing?.consecutiveAbsentDays ??
          existing?.consecutiveDaysAbsent ??
          1
      );

      const computedStatus: AbsenteeCallRecord['status'] = nextExpectedReturnDate
        ? nextExpectedReturnDate <= dateStr
          ? 'Overdue Return'
          : 'Scheduled Return'
        : isCoordinatorOrAdmin ||
          isAssistant ||
          Boolean(effectiveCallStatus) ||
          Boolean(nextAssistantRemarks || nextCoordinatorRemarks)
        ? 'Called'
        : 'Pending Call';

      const record: AbsenteeCallRecord = {
        id: existing?.id || `abcall-${student.id}-${dateStr}`,
        date: dateStr,
        studentId: student.id,
        admissionNo: student.admissionNo,
        studentName: student.name,
        classSection: `${student.class}-${student.section}`,
        className: student.class,
        section: student.section,
        campus: student.campus || routeObj?.campus || 'Sr',
        routeId: student.routeId || routeObj?.id || '',
        routeCode: student.routeCode || routeObj?.code || '',
        stopName: student.pickupDropStopName || student.villageName || '',
        fatherName: student.fatherName,
        parentName: student.fatherName,
        phone: payload.phone || student.mobile || student.emergencyContact || '',
        consecutiveAbsentDays: consecutiveDays,
        consecutiveDaysAbsent: consecutiveDays,
        absentSinceDate: payload.absentSinceDate || existing?.absentSinceDate || dateStr,
        attendanceRemarks: payload.attendanceRemarks ?? existing?.attendanceRemarks ?? '',
        callStatus: effectiveCallStatus,
        calledBy: effectiveCallerName,
        calledByName: effectiveCallerName,
        calledByRole: effectiveRole,
        calledAt: nowTimeStr,
        calledByAssistant: isAssistant ? true : existing?.calledByAssistant || Boolean(nextAssistantRemarks),
        assistantName: isAssistant
          ? effectiveCallerName
          : existing?.assistantName,
        assistantCalledAt: isAssistant ? nowTimeStr : existing?.assistantCalledAt,
        assistantRemarks: nextAssistantRemarks,
        calledByCoordinator: isCoordinatorOrAdmin
          ? true
          : existing?.calledByCoordinator || Boolean(nextCoordinatorRemarks),
        coordinatorName: isCoordinatorOrAdmin
          ? effectiveCallerName
          : existing?.coordinatorName,
        coordinatorCalledAt: isCoordinatorOrAdmin ? nowTimeStr : existing?.coordinatorCalledAt,
        coordinatorRemarks: nextCoordinatorRemarks,
        expectedReturnDate: nextExpectedReturnDate,
        expectedReturnReason: nextExpectedReturnReason,
        earlyArrivalConfirmedAt: existing?.earlyArrivalConfirmedAt,
        earlyArrivalConfirmedBy: existing?.earlyArrivalConfirmedBy,
        earlyArrivalRemarks: existing?.earlyArrivalRemarks,
        status: computedStatus,
      };

      if (existingIdx >= 0) {
        this.absenteeCalls[existingIdx] = record;
      } else {
        this.absenteeCalls.unshift(record);
      }

      await this.internalSyncToGoogleSheets(false, ['Transport_Members', 'School_Masters']);
      return record;
    }, { skipStaleFullHydrate: true });
  }

  public async confirmEarlyArrival(payload: {
    studentId: string;
    date: string;
    confirmedBy: string;
    remarks?: string;
  }): Promise<{ student: StudentMember; callRecord?: AbsenteeCallRecord }> {
    return this.enqueueWrite(async () => {
      const student = this.students.find(s => s.id === payload.studentId);
      if (!student) throw new Error('Student member not found.');

      const nowTimeStr = new Date().toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });

      const previousExpectedDate = student.expectedReturnDate;
      student.expectedReturnDate = undefined;
      student.expectedReturnReason = undefined;
      student.expectedReturnSetOn = undefined;
      student.expectedReturnSetBy = undefined;

      // Update any active Scheduled Return call record for this student
      let updatedCall: AbsenteeCallRecord | undefined;
      for (const c of this.absenteeCalls) {
        if (c.studentId === student.id && (c.status === 'Scheduled Return' || c.expectedReturnDate)) {
          c.status = 'Returned Early';
          c.earlyArrivalConfirmedAt = nowTimeStr;
          c.earlyArrivalConfirmedBy = payload.confirmedBy || 'Transport Staff';
          c.earlyArrivalRemarks =
            payload.remarks || `Arrived early on ${payload.date} (was scheduled for ${previousExpectedDate})`;
          c.expectedReturnDate = undefined;
          updatedCall = c;
        }
      }

      await this.internalSyncToGoogleSheets(false, ['Transport_Members', 'School_Masters']);
      return { student, callRecord: updatedCall };
    }, { skipStaleFullHydrate: true });
  }

  // --- Feedback & Complaint Module (Grievances & Feedbacks from Members / Parents) ---
  public getComplaints(campus?: string, status?: string): MemberComplaintRecord[] {
    let list = [...this.complaints];
    if (campus && campus !== 'all' && campus !== 'All Campuses') {
      const cLower = campus.trim().toLowerCase();
      list = list.filter(c => {
        const itemC = (c.campus || '').trim().toLowerCase();
        if (cLower === 'sr' || cLower.includes('senior')) return itemC === 'sr' || itemC.includes('senior');
        if (cLower === 'jr' || cLower.includes('junior')) return itemC === 'jr' || itemC.includes('junior');
        return itemC === cLower;
      });
    }
    if (status && status !== 'all') {
      list = list.filter(c => c.status.toLowerCase() === status.toLowerCase());
    }
    return list.sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  }

  public async saveComplaint(payload: Partial<MemberComplaintRecord>): Promise<MemberComplaintRecord> {
    return this.enqueueWrite(async () => {
      const student = this.students.find(
        s => s.id === payload.memberId || (payload.admissionNo && s.admissionNo === payload.admissionNo)
      );
      if (!student && !payload.memberName?.trim()) {
        throw new Error('Please select a valid Member from whom the complaint or feedback is received.');
      }
      const words = (payload.wordsOfMember || '').trim();
      if (!words) {
        throw new Error('Words of Member / Parent (complaint or feedback details) are mandatory.');
      }

      const routeObj =
        this.routes.find(r => r.id === payload.routeId || r.code === payload.routeCode) ||
        (student ? this.routes.find(r => r.id === student.routeId || r.code === student.routeCode) : undefined);
      const vehicleObj =
        this.vehicles.find(v => v.id === payload.vehicleId || v.registrationNumber === payload.vehicleNumber) ||
        (routeObj ? this.vehicles.find(v => v.id === routeObj.vehicleId || v.registrationNumber === routeObj.vehicleNumber) : undefined);

      const today = new Date().toISOString().split('T')[0];

      if (payload.id) {
        const idx = this.complaints.findIndex(c => c.id === payload.id);
        if (idx >= 0) {
          const existing = this.complaints[idx];
          const updated: MemberComplaintRecord = {
            ...existing,
            ...payload,
            wordsOfMember: words,
            seriousness: payload.seriousness || existing.seriousness || 'General',
            status: payload.status || existing.status || 'Pending',
          };
          this.complaints[idx] = updated;
          await this.internalSyncToGoogleSheets();
          return updated;
        }
      }

      const complaintNo = `CMP-${new Date().getFullYear()}-${String(this.complaints.length + 1).padStart(3, '0')}`;
      const newRec: MemberComplaintRecord = {
        id: `cmp-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        complaintNo,
        date: payload.date || today,
        memberId: student?.id || payload.memberId || '',
        admissionNo: student?.admissionNo || payload.admissionNo || '',
        memberName: student?.name || payload.memberName?.trim() || '',
        fatherName: student?.fatherName || payload.fatherName || '',
        mobile: student?.mobile || payload.mobile || '',
        campus: student?.campus || payload.campus || routeObj?.campus || 'Sr',
        classSection: student ? `${student.class}-${student.section}` : payload.classSection || '',
        routeId: routeObj?.id || payload.routeId || student?.routeId || '',
        routeCode: routeObj?.code || payload.routeCode || student?.routeCode || '',
        vehicleId: vehicleObj?.id || payload.vehicleId || routeObj?.vehicleId || '',
        vehicleNumber: vehicleObj?.registrationNumber || payload.vehicleNumber || routeObj?.vehicleNumber || '',
        driverName:
          payload.driverName?.trim() ||
          vehicleObj?.assignedDriverName ||
          routeObj?.driverName ||
          'Assigned Driver',
        seriousness: payload.seriousness || 'General',
        wordsOfMember: words,
        status: payload.status || 'Pending',
        actionTaken: payload.actionTaken?.trim() || '',
        resolvedBy: payload.status === 'Resolved' ? payload.resolvedBy || payload.recordedBy || 'Admin' : undefined,
        resolvedAt: payload.status === 'Resolved' ? today : undefined,
        recordedBy: payload.recordedBy || 'Transport Staff',
        recordedByRole: payload.recordedByRole || 'Admin',
        createdAt: new Date().toISOString(),
      };

      this.complaints.unshift(newRec);
      await this.internalSyncToGoogleSheets();
      return newRec;
    });
  }

  public async resolveComplaint(
    id: string,
    payload: {
      status: 'Pending' | 'Resolved';
      actionTaken: string;
      resolvedBy?: string;
    }
  ): Promise<MemberComplaintRecord> {
    return this.enqueueWrite(async () => {
      const rec = this.complaints.find(c => c.id === id);
      if (!rec) throw new Error('Complaint / Feedback record not found.');
      const today = new Date().toISOString().split('T')[0];
      rec.status = payload.status || 'Resolved';
      if (payload.actionTaken !== undefined) {
        rec.actionTaken = payload.actionTaken.trim();
      }
      if (rec.status === 'Resolved') {
        rec.resolvedBy = payload.resolvedBy || 'Admin';
        rec.resolvedAt = today;
      } else {
        rec.resolvedBy = undefined;
        rec.resolvedAt = undefined;
      }
      await this.internalSyncToGoogleSheets();
      return rec;
    });
  }

  public async deleteComplaint(id: string) {
    return this.enqueueWrite(async () => {
      this.complaints = this.complaints.filter(c => c.id !== id);
      await this.internalSyncToGoogleSheets();
      return { success: true };
    });
  }
}

export const sheetsDb = new SheetsDatabaseManager();

