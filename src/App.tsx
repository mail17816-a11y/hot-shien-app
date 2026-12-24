import {
  useCallback,
  useEffect,
  useState,
  useRef,
  type FormEvent,
} from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase as db } from "./supabase";
import { loginEmail, normalizePropertyNumber, jwtIssuedAt } from "./login";
import ScreenNavigation from "./ScreenNavigation";
import ReportEditor from "./ReportEditor";
import PropertyRegistration from "./PropertyRegistration";
import { CustomerInvoiceList, CustomerReportList } from "./CustomerLists";
import { maxReportPhotos, validReportPhoto } from "./reportPhotos";
import BillingDocumentManagement from "./BillingDocumentManagement";
import type {
  BillingDocumentAction,
  BillingDocumentKind,
  BillingDocumentTask,
  ShippingImportResult,
  ShippingPreferenceRow,
} from "./billingDocuments";
import PropertyCsvImport from "./PropertyCsvImport";
import LedgerComparisonPanel from "./LedgerComparisonPanel";
import {
  parsePropertyCsv,
  type PropertyCsvResult,
  type PropertyCsvRow,
} from "./propertyCsv";
import {
  parseWorkPlanCsv,
  type WorkPlanCsvResult,
  type WorkPlanCsvRow,
  type WorkPlanVersion,
} from "./workPlanCsv";
import type { RegistrationResult } from "./IdentifierField";
import type {
  InspectionSubject,
  InspectionItem,
  InspectionResult,
  ReportRevision,
  ReportSave,
} from "./inspections";
import type {
  ExpenseCorrection,
  InvoiceLineCorrection,
} from "./ExpenseCorrectionHistory";
import UserManagement, { type UserOperation } from "./UserManagement";
import RequestInbox from "./RequestInbox";
import type { SaveWorkQuote, WorkQuote } from "./WorkQuote";
import type { ContactKind } from "./contactStatus";
import CustomerContact from "./CustomerContact";
import type { GeneralInquiry, InquiryReply } from "./GeneralInquiry";
import type { InboxTarget } from "./feed";
import WorkSchedule from "./WorkSchedule";
import { tokyoDate } from "./plannedWork";
import ExpenseManagement, { type Expense } from "./Expenses";
import Billing, {
  InvoiceDetails,
  type Contract,
  type Invoice,
  type InvoiceLine,
  type ServiceScheduleMonth,
} from "./Billing";
import InvoiceMonthReview from "./InvoiceMonthReview";
import ServiceRates, { type ServiceRate } from "./ServiceRates";
import type { PricingRate } from "./PricingRates";
import BulkBilling, {
  type BulkBillingRequest,
  type BulkBillingResult,
} from "./BulkBilling";
import {
  buildBillingCsv,
  buildMonthlyBillingCsv,
  type BillingCsvLine,
  type BillingCsvVersion,
} from "./billingCsv";
import Timeline, {
  type Profile,
  type Property,
  type Report,
  type WorkRequest as Request,
  type Message,
  type Post,
} from "./Timeline";
const roles = { admin: "管理者", worker: "作業者", customer: "顧客" };
async function allRows<T>(
  table: string,
  order = "id",
  ascending = true,
  tieBreakers: string[] = ["id"],
) {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) {
    let query = db!.from(table).select("*").order(order, { ascending });
    for (const field of tieBreakers)
      if (field !== order) query = query.order(field);
    const result = await query.range(offset, offset + 499);
    if (result.error) throw result.error;
    rows.push(...(result.data as T[]));
    if (result.data.length < 500) return rows;
  }
}
const errorText = (e: unknown) =>
  e instanceof Error
    ? e.message
    : typeof e === "object" && e && "message" in e
      ? String(e.message)
      : "処理に失敗しました。再度お試しください。";
function downloadBillingCsv({
  filename,
  content,
}: {
  filename: string;
  content: string;
}) {
  const url = URL.createObjectURL(
    new Blob([content], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
const lastScreenKey = "palette-link:last-screen";
const screenHistoryKey = "paletteLinkScreen";

type ScreenHistoryEntry = {
  userId: string;
  series: string;
  position: number;
  tab: string;
};

function storedScreenEntry(userId: string): ScreenHistoryEntry | undefined {
  const entry = window.history.state?.[screenHistoryKey];
  if (
    entry?.userId === userId &&
    typeof entry.series === "string" &&
    Number.isSafeInteger(entry.position) &&
    entry.position >= 0 &&
    typeof entry.tab === "string"
  )
    return entry;
}

function writeScreenEntry(
  entry: ScreenHistoryEntry,
  mode: "push" | "replace",
  hash = window.location.hash,
) {
  const state = { ...window.history.state, [screenHistoryKey]: entry };
  const url = window.location.pathname + window.location.search + hash;
  if (mode === "push") window.history.pushState(state, "", url);
  else window.history.replaceState(state, "", url);
}

function screensFor(role?: Profile["role"]) {
  return [
    ["timeline", "コミュニケーション"],
    ...(role === "customer"
      ? [
          ["customer-reports", "作業報告"],
          ["customer-invoices", "請求確認"],
        ]
      : []),
    [
      "requests",
      role === "customer" ? "ご依頼・お問い合わせ" : "顧客メッセージ管理",
    ],
    ...(role !== "customer"
      ? [
          ["schedule", "今月の作業予定"],
          ["report", "作業報告を登録"],
        ]
      : []),
    ...(role === "admin"
      ? [
          ["properties", "物件管理"],
          ["users", "ユーザー管理"],
          ["expenses", "実費管理"],
          ["monthly-billing", "月次請求"],
          ["billing-documents", "請求書類管理"],
          ["billing", "契約・顧客別請求"],
          ["service-rates", "共通料金表"],
        ]
      : []),
  ];
}

function rememberedScreen(userId: string) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(lastScreenKey) ?? "null");
    return saved?.userId === userId && typeof saved.tab === "string"
      ? saved.tab
      : "timeline";
  } catch {
    return "timeline";
  }
}

export default function App() {
  const generation = useRef(0);
  const currentSession = useRef<Session | null>(null);
  const renderGeneration = generation.current;
  const [session, setSession] = useState<Session | null>(null),
    [ready, setReady] = useState(false),
    [profile, setProfile] = useState<Profile | null>(null);
  const [properties, setProperties] = useState<Property[]>([]),
    [reports, setReports] = useState<Report[]>([]),
    [requests, setRequests] = useState<Request[]>([]),
    [people, setPeople] = useState<Profile[]>([]);
  const [peopleReady, setPeopleReady] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]),
    [messagesReady, setMessagesReady] = useState(false);
  const [workQuotes, setWorkQuotes] = useState<WorkQuote[]>([]);
  const [generalInquiries, setGeneralInquiries] = useState<{
    inquiries: GeneralInquiry[];
    replies: InquiryReply[];
  } | null>(null);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [expenseCorrections, setExpenseCorrections] = useState<
    ExpenseCorrection[]
  >([]);
  const [invoiceCorrections, setInvoiceCorrections] = useState<
    InvoiceLineCorrection[]
  >([]);
  const [billingDocumentTasks, setBillingDocumentTasks] = useState<
    BillingDocumentTask[] | null
  >(null);
  const [focusedReportId, setFocusedReportId] = useState("");
  const [focusedInboxEntry, setFocusedInboxEntry] =
    useState<InboxTarget | null>(null);
  const lastReportHash = useRef("");
  const screenHistory = useRef<ScreenHistoryEntry | undefined>(undefined);
  const revertingScreen = useRef(false);
  const [inspectionSubjects, setInspectionSubjects] = useState<
    InspectionSubject[]
  >([]);
  const [inspectionItems, setInspectionItems] = useState<InspectionItem[]>([]);
  const [inspectionResults, setInspectionResults] = useState<
    InspectionResult[]
  >([]);
  const [reportRevisions, setReportRevisions] = useState<ReportRevision[]>([]);
  const [editingReportId, setEditingReportId] = useState("");
  const [reportEditorOpen, setReportEditorOpen] = useState(true);
  const [reportPreset, setReportPreset] = useState<{
    kind: string;
    date: string;
  } | null>(null);
  const [workMonth, setWorkMonth] = useState(() => tokyoDate().slice(0, 7));
  const [workScheduleRefresh, setWorkScheduleRefresh] = useState(0);
  const reportDirty = useRef(false);
  const confirmReportNavigation = useCallback(() => {
    if (!reportDirty.current) return true;
    if (
      !window.confirm(
        "作業報告に未保存の入力があります。破棄して移動しますか？",
      )
    )
      return false;
    reportDirty.current = false;
    return true;
  }, []);
  useEffect(() => {
    function protectReport(event: BeforeUnloadEvent) {
      if (!reportDirty.current) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", protectReport);
    return () => window.removeEventListener("beforeunload", protectReport);
  }, []);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [scheduleMonths, setScheduleMonths] = useState<ServiceScheduleMonth[]>(
    [],
  );
  const [workPlanVersions, setWorkPlanVersions] = useState<WorkPlanVersion[]>(
    [],
  );
  const [serviceRates, setServiceRates] = useState<ServiceRate[]>([]);
  const [pricingRates, setPricingRates] = useState<PricingRate[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [invoiceLines, setInvoiceLines] = useState<InvoiceLine[]>([]);
  const [billingCustomer, setBillingCustomer] = useState("");
  const [monthlyWorking, setMonthlyWorking] = useState(false);
  const [billingMonth, setBillingMonth] = useState(() =>
    tokyoDate().slice(0, 7),
  );
  const [billingSection, setBillingSection] = useState<"contract" | "invoices">(
    "contract",
  );
  const [individualBillingMonth, setIndividualBillingMonth] =
    useState<string>();
  const [reportFormVersion, setReportFormVersion] = useState(0);
  const [selected, setSelected] = useState(""),
    [propertySearch, setPropertySearch] = useState(""),
    [tab, setTab] = useState("timeline"),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!db) {
      setReady(true);
      return;
    }
    const { data } = db.auth.onAuthStateChange((_event, nextSession) => {
      const previous = currentSession.current;
      currentSession.current = nextSession;
      setReady(true);
      // Refocusing a tab can emit SIGNED_IN for a session already loaded.
      if (previous?.user.id === nextSession?.user.id) {
        if (previous?.access_token !== nextSession?.access_token)
          setSession(nextSession);
        return;
      }
      if (previous) {
        try {
          sessionStorage.removeItem(lastScreenKey);
        } catch {
          // Navigation works in memory even if storage is unavailable.
        }
        window.history.replaceState(
          { ...window.history.state, [screenHistoryKey]: null },
          "",
          window.location.pathname + window.location.search,
        );
      }
      screenHistory.current = undefined;
      revertingScreen.current = false;
      generation.current++;
      setBusy(false);
      setError("");
      setNotice("");
      setSession(nextSession);
      setProfile(null);
      setProperties([]);
      setReports([]);
      setRequests([]);
      setPeople([]);
      setPeopleReady(false);
      setMessages([]);
      setWorkQuotes([]);
      setGeneralInquiries(null);
      setExpenses([]);
      setInspectionSubjects([]);
      setInspectionItems([]);
      setInspectionResults([]);
      setReportRevisions([]);
      reportDirty.current = false;
      setEditingReportId("");
      setReportEditorOpen(true);
      setReportPreset(null);
      setWorkMonth(tokyoDate().slice(0, 7));
      setExpenseCorrections([]);
      setInvoiceCorrections([]);
      setBillingDocumentTasks(null);
      setFocusedReportId("");
      setFocusedInboxEntry(null);
      lastReportHash.current = "";
      setContracts([]);
      setScheduleMonths([]);
      setWorkPlanVersions([]);
      setServiceRates([]);
      setPricingRates([]);
      setInvoices([]);
      setInvoiceLines([]);
      setBillingCustomer("");
      setMessagesReady(false);
      const userId = nextSession?.user.id;
      setTab(
        userId
          ? (storedScreenEntry(userId)?.tab ?? rememberedScreen(userId))
          : "timeline",
      );
      setSelected("");
    });
    return () => {
      data.subscription.unsubscribe();
    };
  }, []);
  useEffect(() => {
    if (
      !profile ||
      profile.id !== session?.user.id ||
      !screensFor(profile.role).some(([key]) => key === tab)
    )
      return;
    if (!screenHistory.current) {
      const entry = storedScreenEntry(profile.id) ?? {
        userId: profile.id,
        series: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`,
        position: 0,
        tab,
      };
      screenHistory.current = { ...entry, tab };
      writeScreenEntry(screenHistory.current, "replace");
    } else if (
      !screensFor(profile.role).some(
        ([key]) => key === screenHistory.current?.tab,
      )
    ) {
      screenHistory.current = { ...screenHistory.current, tab };
      writeScreenEntry(screenHistory.current, "replace");
    }
    try {
      sessionStorage.setItem(
        lastScreenKey,
        JSON.stringify({ userId: profile.id, tab }),
      );
    } catch {
      // Navigation works in memory even if storage is unavailable.
    }
  }, [profile, session?.user.id, tab]);

  useEffect(() => {
    if (!profile || profile.id !== session?.user.id) return;
    const userId = profile.id;
    function restoreScreen() {
      const current = screenHistory.current;
      if (revertingScreen.current) {
        revertingScreen.current = false;
        return;
      }
      const target = storedScreenEntry(userId);
      if (!current || !target || target.series !== current.series) return;
      if (target.position === current.position) return;
      if (monthlyWorking || !confirmReportNavigation()) {
        revertingScreen.current = true;
        window.history.go(current.position - target.position);
        return;
      }
      let nextTab = screensFor(profile?.role).some(
        ([key]) => key === target.tab,
      )
        ? target.tab
        : "timeline";
      const hash = window.location.hash;
      const report =
        (nextTab === "timeline" || nextTab === "customer-reports") &&
        hash.startsWith("#report-")
          ? reports.find((row) => row.id === hash.slice(8))
          : undefined;
      if (report) nextTab = reportScreen(report);
      screenHistory.current = { ...target, tab: nextTab };
      if (nextTab !== target.tab)
        writeScreenEntry(screenHistory.current, "replace");
      lastReportHash.current = report ? hash : "";
      if (report && nextTab === "timeline") setSelected(report.property_id);
      setFocusedReportId(report?.id ?? "");
      setFocusedInboxEntry(null);
      setTab(nextTab);
    }
    window.addEventListener("popstate", restoreScreen);
    return () => window.removeEventListener("popstate", restoreScreen);
  }, [
    profile,
    session?.user.id,
    monthlyWorking,
    reports,
    properties,
    confirmReportNavigation,
  ]);

  function navigateScreen(nextTab: string, reportId?: string) {
    const current = screenHistory.current;
    const hash = reportId ? `#report-${reportId}` : "";
    if (current && (current.tab !== nextTab || window.location.hash !== hash)) {
      screenHistory.current = {
        ...current,
        tab: nextTab,
        position: current.position + 1,
      };
      writeScreenEntry(screenHistory.current, "push", hash);
    }
    lastReportHash.current = hash;
    setFocusedReportId(reportId ?? "");
    setFocusedInboxEntry(null);
    setTab(nextTab);
  }

  function clearReportFocus() {
    setFocusedReportId("");
    setFocusedInboxEntry(null);
    if (window.location.hash.startsWith("#report-")) {
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + window.location.search,
      );
    }
    lastReportHash.current = "";
  }
  function openReport(id: string) {
    const report = reports.find((row) => row.id === id);
    if (!report || !confirmReportNavigation()) return;
    const screen = reportScreen(report);
    navigateScreen(screen, id);
    if (screen === "timeline") setSelected(report.property_id);
  }
  function reportScreen(report: Report) {
    return profile?.role === "customer" &&
      !properties.some((property) => property.id === report.property_id)
      ? "customer-reports"
      : "timeline";
  }
  useEffect(() => {
    function followReportLink() {
      if (revertingScreen.current) return;
      const hash = window.location.hash;
      if (!hash.startsWith("#report-") || hash === lastReportHash.current)
        return;
      const id = hash.slice(8);
      const report = reports.find((row) => row.id === id);
      if (!report) return;
      if (!confirmReportNavigation()) {
        window.history.replaceState(
          window.history.state,
          "",
          window.location.pathname +
            window.location.search +
            lastReportHash.current,
        );
        return;
      }
      const screen = reportScreen(report);
      const current = screenHistory.current;
      if (current) {
        const stored = storedScreenEntry(current.userId);
        screenHistory.current = {
          ...current,
          tab: screen,
          position:
            stored?.series === current.series
              ? stored.position
              : current.position + 1,
        };
        writeScreenEntry(screenHistory.current, "replace");
      }
      setTab(screen);
      if (screen === "timeline") setSelected(report.property_id);
      setFocusedReportId(id);
      setFocusedInboxEntry(null);
      lastReportHash.current = hash;
    }
    followReportLink();
    window.addEventListener("hashchange", followReportLink);
    return () => window.removeEventListener("hashchange", followReportLink);
  }, [reports, properties, profile, confirmReportNavigation]);
  async function load() {
    if (!db || !session || renderGeneration !== generation.current) return;
    const version = generation.current;
    const p = await db
      .from("profiles")
      .select("*")
      .eq("id", session.user.id)
      .single();
    if (version !== generation.current) return;
    if (p.error) throw p.error;
    if (
      p.data.auth_valid_after &&
      jwtIssuedAt(
        currentSession.current?.access_token ?? session.access_token,
      ) <= p.data.auth_valid_after
    ) {
      setError("アカウント情報が更新されました。ログインし直してください。");
      await db.auth.signOut({ scope: "local" });
      return;
    }
    if (!p.data.active) {
      setProfile(null);
      throw new Error(
        "このアカウントは停止されています。管理者にお問い合わせください。",
      );
    }
    const availableScreens = screensFor(p.data.role);
    setTab((previous) =>
      availableScreens.some(([key]) => key === previous)
        ? previous
        : "timeline",
    );
    setProfile(p.data);
    const [
      propertyData,
      reportRows,
      requestRows,
      messageRows,
      inquiryData,
      quoteRows,
    ] = await Promise.all([
      allRows<Property>("properties", "property_number"),
      allRows<Report>("reports", "created_at", false),
      allRows<Request>("work_requests", "created_at", false),
      allRows<Message>("property_messages", "created_at").catch((error) => {
        if (["PGRST205", "42P01"].includes(error?.code)) return null;
        throw error;
      }),
      Promise.all([
        allRows<GeneralInquiry>("general_inquiries", "created_at", false),
        allRows<InquiryReply>("general_inquiry_replies", "created_at"),
      ])
        .then(([inquiries, replies]) => ({ inquiries, replies }))
        .catch((error) => {
          if (["PGRST205", "42P01"].includes(error?.code)) return null;
          throw error;
        }),
      allRows<WorkQuote>("work_request_quotes", "request_id", true, []),
    ]);
    if (version !== generation.current) return;
    setProperties(propertyData);
    setRequests(requestRows);
    setWorkQuotes(quoteRows);
    setMessages(messageRows ?? []);
    setMessagesReady(messageRows !== null);
    setGeneralInquiries(inquiryData);
    const hydrated = await Promise.all(
      reportRows.map(async (r: Report) => {
        if (p.data.role === "customer" || !r.photo_paths.length)
          return { ...r, urls: [] };
        const result = await db!.storage
          .from("report-photos")
          .createSignedUrls(r.photo_paths, 3600);
        if (result.error) throw result.error;
        return {
          ...r,
          urls: result.data.map((x) => x.signedUrl || ""),
        };
      }),
    );
    if (version !== generation.current) return;
    setReports(hydrated);
    const [
      contractRows,
      scheduleRows,
      workPlanRows,
      rateRows,
      pricingRows,
      invoiceRows,
      lineRows,
      expenseRows,
      correctionRows,
      invoiceCorrectionRows,
      documentTasks,
      subjects,
      items,
      results,
      revisions,
    ] = await Promise.all([
      p.data.role === "admin"
        ? allRows<Contract>("customer_contracts", "created_at")
        : [],
      p.data.role === "admin"
        ? allRows<ServiceScheduleMonth>(
            "service_schedule_months",
            "period",
            true,
            ["contract_id"],
          )
        : [],
      p.data.role === "admin"
        ? allRows<WorkPlanVersion>(
            "property_work_plan_versions",
            "effective_from",
            false,
            ["property_id", "customer_id"],
          )
        : [],
      p.data.role === "admin"
        ? allRows<ServiceRate>("service_rates", "effective_from", false)
        : [],
      p.data.role === "admin"
        ? allRows<PricingRate>("pricing_rates", "effective_from", false, [
            "code",
          ])
        : [],
      allRows<Invoice>("billing_invoices", "period", false),
      allRows<InvoiceLine>("billing_lines", "category", false),
      allRows<Expense>("report_expenses", "created_at", false),
      allRows<ExpenseCorrection>("expense_corrections", "created_at", false),
      allRows<InvoiceLineCorrection>(
        "invoice_line_corrections",
        "created_at",
        false,
      ),
      p.data.role === "worker"
        ? null
        : allRows<BillingDocumentTask>(
            "billing_document_tasks",
            "period",
            false,
            ["customer_id"],
          ).catch(() => null),
      allRows<InspectionSubject>("inspection_subjects", "sort_order"),
      allRows<InspectionItem>("inspection_items", "sort_order"),
      allRows<InspectionResult>("report_inspection_results", "item_id", true, [
        "report_id",
      ]),
      allRows<ReportRevision>("report_revisions", "created_at", false),
    ]);
    if (version !== generation.current) return;
    setContracts(contractRows);
    setScheduleMonths(scheduleRows);
    setWorkPlanVersions(workPlanRows);
    setServiceRates(rateRows);
    setPricingRates(pricingRows);
    setInvoices(invoiceRows);
    setInvoiceLines(lineRows);
    setExpenses(expenseRows);
    setExpenseCorrections(correctionRows);
    setInvoiceCorrections(invoiceCorrectionRows);
    setBillingDocumentTasks(documentTasks);
    setInspectionSubjects(subjects);
    setInspectionItems(items);
    setInspectionResults(results);
    const historicalPaths = [
      ...new Set(
        revisions.flatMap((row) => [
          ...((row.before_values.photo_paths as string[]) || []),
          ...((row.after_values.photo_paths as string[]) || []),
        ]),
      ),
    ];
    const historicalUrls: Record<string, string> = {};
    for (
      let offset = 0;
      p.data.role !== "customer" && offset < historicalPaths.length;
      offset += 100
    ) {
      const signed = await db.storage
        .from("report-photos")
        .createSignedUrls(historicalPaths.slice(offset, offset + 100), 3600);
      for (const entry of signed.data || [])
        if (entry.path && entry.signedUrl)
          historicalUrls[entry.path] = entry.signedUrl;
    }
    if (version !== generation.current) return;
    setReportRevisions(
      revisions.map((row) => ({ ...row, photo_urls: historicalUrls })),
    );
    if (p.data.role !== "customer") {
      const all = await allRows<Profile>("profiles", "customer_number");
      if (version !== generation.current) return;
      setPeople(all);
      setPeopleReady(true);
    }
  }
  useEffect(() => {
    let cancelled = false;
    if (session)
      load().catch((e) => {
        if (!cancelled) setError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [session]);
  async function action(task: () => Promise<void>) {
    const operationGeneration = generation.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
      if (operationGeneration !== generation.current) return false;
      await load();
      if (operationGeneration !== generation.current) return false;
      setNotice("保存しました。");
      return true;
    } catch (e) {
      if (operationGeneration === generation.current) setError(errorText(e));
      return false;
    } finally {
      if (operationGeneration === generation.current) setBusy(false);
    }
  }
  function resolveReportCustomer(
    event: FormEvent<HTMLFormElement>,
    reportId: string,
  ) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    return action(async () => {
      const { error } = await db!.rpc("resolve_report_customer", {
        p_report: reportId,
        p_customer: data.get("customer"),
        p_reason: data.get("reason"),
      });
      if (error) throw error;
    });
  }
  const saveWorkQuote: SaveWorkQuote = (operation, data) =>
    action(async () => {
      const result = await db!.rpc("manage_work_request_quote", {
        p_action: operation,
        p_data: data,
      });
      if (result.error) throw result.error;
    });

  function saveBilling(kind: string, data: Record<string, unknown>) {
    return action(async () => {
      const result = await db!.rpc("billing_action", {
        p_action: kind,
        p_data: data,
      });
      if (result.error) throw result.error;
    });
  }
  async function exportBillingCsv(invoice: Invoice, format: BillingCsvVersion) {
    const operationGeneration = generation.current;
    if (
      !db ||
      profile?.role !== "admin" ||
      renderGeneration !== operationGeneration
    )
      return;
    const result = await db
      .from("billing_lines")
      .select(
        "id,invoice_id,property_number,category,item,amount_yen,expense_id,quantity,quantity_unit,unit_price_yen,billing_invoices!inner(period,status,customer:profiles!billing_invoices_customer_id_fkey!inner(customer_number))",
        { count: "exact" },
      )
      .eq("invoice_id", invoice.id)
      .eq("billing_invoices.customer_id", invoice.customer_id)
      .in("billing_invoices.status", ["draft", "published"])
      .is("released_at", null)
      .order("category", { ascending: false })
      .order("property_number")
      .order("id")
      .range(0, 999)
      .overrideTypes<Parameters<typeof buildBillingCsv>[0], { merge: false }>();
    if (operationGeneration !== generation.current) return;
    if (result.error)
      throw new Error("請求明細を取得できませんでした。再度お試しください。");

    downloadBillingCsv(
      buildBillingCsv(
        result.data,
        result.count,
        new Date().toISOString(),
        format,
      ),
    );
  }
  async function previewMonthlyBilling(month: string) {
    const version = generation.current;
    const { data, error } = await db!.rpc("preview_monthly_billing", {
      p_month: `${month}-01`,
    });
    if (version !== generation.current || error)
      throw new Error("請求候補を取得できませんでした。再度お試しください。");
    return data;
  }
  async function createMonthlyDrafts(
    month: string,
    customers: BulkBillingRequest[],
  ) {
    const version = generation.current;
    const results: BulkBillingResult[] = [];
    const batchSize = 25;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      for (let offset = 0; offset < customers.length; offset += batchSize) {
        const batch = customers.slice(offset, offset + batchSize);
        const { data, error } = await db!.rpc("create_monthly_billing_drafts", {
          p_month: `${month}-01`,
          p_customers: batch,
        });
        if (version !== generation.current) return [];
        if (error || !Array.isArray(data) || data.length !== batch.length) {
          for (const [index, customer] of customers.slice(offset).entries()) {
            results.push({
              customer_id: customer.customer_id,
              status: "unknown",
              reason:
                index < batch.length
                  ? "処理結果を確認できませんでした。請求一覧を更新して確認してください"
                  : "前の処理を確認できず、作成を中断しました",
            });
          }
          break;
        }
        results.push(...(data as BulkBillingResult[]));
      }
      await load().catch((error) => {
        if (version === generation.current) setError(errorText(error));
      });
      return results;
    } finally {
      if (version === generation.current) setBusy(false);
    }
  }
  async function publishMonthlyBilling(month: string, invoiceIds: string[]) {
    const version = generation.current;
    const { error } = await db!.rpc("publish_monthly_billing", {
      p_month: month + "-01",
      p_invoice_ids: invoiceIds,
    });
    if (version !== generation.current) return;
    await load().catch(() => {
      if (version === generation.current)
        setError("請求一覧を更新して最新の状態を確認してください。");
    });
    if (error) throw new Error(errorText(error));
  }
  async function exportMonthlyBilling(
    month: string,
    format: BillingCsvVersion,
  ) {
    const version = generation.current;
    const { data, error } = await db!.rpc("export_monthly_billing", {
      p_month: `${month}-01`,
    });
    if (version !== generation.current) return;
    if (error || !Array.isArray(data))
      throw new Error(
        "対象月の請求を取得できませんでした。再度お試しください。",
      );
    downloadBillingCsv(
      buildMonthlyBillingCsv(
        data as BillingCsvLine[],
        month,
        new Date().toISOString(),
        format,
      ),
    );
  }
  async function invokeAdminUsers(
    operation: UserOperation | { action: "suggest_identifier"; kind: "user" },
  ) {
    const version = generation.current;
    const {
      data: { session: current },
      error: sessionError,
    } = await db!.auth.getSession();
    if (sessionError || !current || version !== generation.current)
      throw new Error("ログインし直してください。");
    const response = await db!.functions.invoke("admin-users", {
      body: operation,
      headers: { Authorization: `Bearer ${current.access_token}` },
    });
    if (version !== generation.current)
      throw new Error("ログインし直してください。");
    if (response.error) {
      let detail =
        "管理サーバーに接続できません。関数の公開と追加SQLの適用を確認してください。";
      let code: string | undefined;
      if (response.error.context instanceof Response) {
        try {
          const payload = await response.error.context.json();
          detail = payload.error || detail;
          code = payload.code;
        } catch {}
      }
      throw Object.assign(new Error(detail), { code });
    }
    if (response.data?.error) throw new Error(response.data.error);
    return response.data;
  }
  async function suggestLoginId() {
    const { identifier } =
      (await invokeAdminUsers({
        action: "suggest_identifier",
        kind: "user",
      })) ?? {};
    if (
      typeof identifier !== "string" ||
      !/^U[A-Z]{3}[0-9]{3}$/.test(identifier)
    )
      throw new Error("番号を提案できませんでした。再度お試しください。");
    return identifier;
  }
  async function importShippingPreferences(rows: ShippingPreferenceRow[]) {
    let imported: ShippingImportResult[] | null = null;
    const saved = await action(async () => {
      const { data, error } = await db!.rpc(
        "import_billing_document_preferences",
        { p_rows: rows },
      );
      if (error) throw error;
      imported = data as ShippingImportResult[];
    });
    return saved ? imported : null;
  }

  function requestBillingDocument(
    invoiceId: string,
    kind: BillingDocumentKind,
  ) {
    return action(async () => {
      const { error } = await db!.rpc("request_billing_document", {
        p_invoice: invoiceId,
        p_kind: kind,
      });
      if (error) throw error;
    });
  }

  function manageBillingDocument(
    task: BillingDocumentTask,
    operation: BillingDocumentAction,
  ) {
    return action(async () => {
      const { error } = await db!.rpc("manage_billing_document_task", {
        p_customer: task.customer_id,
        p_period: task.period,
        p_action: operation,
      });
      if (error) throw error;
    });
  }

  async function importPropertyCsv(rows: PropertyCsvRow[]) {
    const operationGeneration = generation.current;
    let imported: PropertyCsvResult[] | null = null;
    await action(async () => {
      const result = await db!.rpc("import_property_csv", { p_rows: rows });
      if (result.error) {
        if (result.error.code === "PGRST202") {
          throw new Error(
            "物件CSVの取り込みに必要なDB更新が適用されていません。",
          );
        }
        throw result.error;
      }
      imported = result.data as PropertyCsvResult[];
    });
    return operationGeneration === generation.current ? imported : null;
  }

  async function importWorkPlanCsv(rows: WorkPlanCsvRow[]) {
    const operationGeneration = generation.current;
    let imported: WorkPlanCsvResult[] | null = null;
    await action(async () => {
      const result = await db!.rpc("import_work_plan_csv", { p_rows: rows });
      if (result.error) throw result.error;
      imported = result.data as WorkPlanCsvResult[];
    });
    return operationGeneration === generation.current ? imported : null;
  }

  async function saveProperty(
    customerId: string,
    number: string,
  ): Promise<RegistrationResult> {
    const version = generation.current;
    let result: RegistrationResult = false;
    await action(async () => {
      const { error } = await db!.from("properties").insert({
        customer_id: customerId,
        property_number: normalizePropertyNumber(number),
      });
      if (error?.code === "23505") {
        result = "duplicate";
        throw new Error("使用済みの物件番号です。");
      }
      if (error) throw error;
      result = true;
    });
    return version === generation.current ? result : false;
  }
  async function saveUser(
    operation: UserOperation,
  ): Promise<RegistrationResult> {
    const version = generation.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await invokeAdminUsers(operation);
      if (version !== generation.current) return false;
      const updated = data?.user as Profile | undefined;
      if (updated)
        setPeople((old) =>
          (old.some((person) => person.id === updated.id)
            ? old.map((person) => (person.id === updated.id ? updated : person))
            : [...old, updated]
          ).sort((a, b) => a.login_id.localeCompare(b.login_id)),
        );
      setNotice(
        operation.action === "delete"
          ? "ユーザーを削除済みにしました。履歴は保持しています。"
          : operation.action === "password"
            ? "パスワードを再設定しました。"
            : "ユーザー情報を保存しました。",
      );
      return true;
    } catch (error) {
      if (version !== generation.current) return false;
      if (
        operation.action === "create" &&
        error instanceof Error &&
        "code" in error &&
        error.code === "duplicate_identifier"
      )
        return "duplicate";
      setError(errorText(error));
      return false;
    } finally {
      if (version === generation.current) setBusy(false);
    }
  }
  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await action(async () => {
      const r = await db!.auth.signInWithPassword({
        email: loginEmail(String(f.get("login_id"))),
        password: String(f.get("password")),
      });
      if (r.error) throw r.error;
    });
  }
  function editReport(report: Report) {
    if (!confirmReportNavigation()) return;
    navigateScreen("report");
    setSelected(report.property_id);
    setEditingReportId(report.id);
    setReportPreset(null);
    setReportEditorOpen(true);
  }
  function startScheduledReport(
    propertyId: string,
    kind: string,
    date: string,
  ) {
    if (!confirmReportNavigation()) return;
    navigateScreen("report");
    setSelected(propertyId);
    setEditingReportId("");
    setReportPreset({ kind, date });
    setReportFormVersion((old) => old + 1);
    setReportEditorOpen(true);
  }
  async function saveStructuredReport(
    data: ReportSave,
    files: File[],
    expenses: { item: string; amount_yen: number }[],
    relatedFiles: Record<string, File[]>,
  ) {
    return action(async () => {
      const operationGeneration = generation.current;
      function requireSameSession() {
        if (operationGeneration !== generation.current)
          throw new Error("ログイン状態が変わったため操作を中断しました。");
      }
      if (data.photo_paths.length + files.length > maxReportPhotos)
        throw new Error(`報告全体の写真は合計${maxReportPhotos}枚までです。`);
      if (
        [...files, ...Object.values(relatedFiles).flat()].some(
          (file) => !validReportPhoto(file),
        )
      )
        throw new Error("画像は500KB以下のJPEG・PNG・WebPにしてください。");
      const creating = !data.id;
      let id = data.id || crypto.randomUUID(),
        revision = data.revision;
      const uploaded: string[] = [];
      if (creating) {
        const initial = await db!.rpc("save_patrol_report", {
          p_data: { ...data, id, publication_status: "draft", photo_paths: [] },
          p_expenses: expenses,
        });
        if (initial.error) throw initial.error;
        requireSameSession();
        revision = initial.data.revision;
        setReports((old) => [
          ...old.filter((row) => row.id !== id),
          initial.data as Report,
        ]);
        setInspectionResults((old) => [
          ...old.filter((row) => row.report_id !== id),
          ...data.results.map((row) => ({ ...row, report_id: id })),
        ]);
        setEditingReportId(id);
        setReportEditorOpen(true);
      }
      async function uploadPhotos(selected: File[]) {
        const paths: string[] = [];
        for (const file of selected) {
          requireSameSession();
          const path = `${id}/${crypto.randomUUID()}`;
          const result = await db!.storage
            .from("report-photos")
            .upload(path, file, { contentType: file.type });
          if (result.error) throw result.error;
          uploaded.push(path);
          paths.push(path);
        }
        return paths;
      }
      try {
        const reportPhotoPaths = [
          ...data.photo_paths,
          ...(await uploadPhotos(files)),
        ];
        const results: InspectionResult[] = [];
        for (const row of data.results) {
          const added = relatedFiles[row.item_id] ?? [];
          results.push({
            ...row,
            related_photo_paths: [
              ...(row.related_photo_paths ?? []),
              ...(await uploadPhotos(added)),
            ],
          });
        }
        requireSameSession();
        const saved = await db!.rpc("save_patrol_report", {
          p_data: {
            ...data,
            id,
            revision,
            photo_paths: reportPhotoPaths,
            results,
            reason: creating
              ? data.publication_status === "published"
                ? "初回公開"
                : "写真を追加"
              : data.reason,
          },
          p_expenses: [],
        });
        if (saved.error) throw saved.error;
        requireSameSession();
        setReports((old) => [
          ...old.filter((row) => row.id !== id),
          saved.data as Report,
        ]);
        setInspectionResults((old) => [
          ...old.filter((row) => row.report_id !== id),
          ...results.map((row) => ({ ...row, report_id: id })),
        ]);
      } catch (error) {
        if (uploaded.length)
          await db!.storage.from("report-photos").remove(uploaded);
        await load().catch(() => {});
        throw error;
      }
      reportDirty.current = false;
      await load();
      requireSameSession();
      setEditingReportId("");
      setReportEditorOpen(false);
      setReportFormVersion((old) => old + 1);
      if (data.publication_status === "published") {
        navigateScreen("timeline", id);
        setSelected(data.property_id);
      }
    });
  }
  async function postMessage(
    post: Post,
    propertyId = selected,
    replyToId?: string,
  ) {
    if (!propertyId || !profile) {
      setError("投稿先の物件を選択してください。");
      return false;
    }
    if (!post.body) {
      setError("本文を入力してください。");
      return false;
    }
    if (post.kind !== "作業依頼" && !messagesReady) {
      setError("メッセージ機能の初期設定が必要です。");
      return false;
    }
    return action(async () => {
      const result =
        post.kind === "作業依頼"
          ? await db!.from("work_requests").insert({
              property_id: propertyId,
              customer_id: profile.id,
              kind: post.workKind,
              body: post.body,
            })
          : await db!.from("property_messages").insert({
              property_id: propertyId,
              author_id: profile.id,
              kind: post.kind,
              body: post.body,
              reply_to_id: replyToId,
            });
      if (result.error) throw result.error;
    });
  }
  async function postGeneralInquiry(body: string, inquiryId?: string) {
    if (!generalInquiries) {
      setError("物件指定なしのお問い合わせは準備中です。");
      return false;
    }
    if (!body) {
      setError(
        inquiryId ? "返信内容を入力してください。" : "内容を入力してください。",
      );
      return false;
    }
    return action(async () => {
      const result = inquiryId
        ? await db!.from("general_inquiry_replies").insert({
            inquiry_id: inquiryId,
            body,
          })
        : await db!.from("general_inquiries").insert({ body });
      if (result.error) throw result.error;
    });
  }
  async function changeContactStatus(
    kind: ContactKind,
    id: string,
    status: string,
  ) {
    await action(async () => {
      const table = {
        request: "work_requests",
        message: "property_messages",
        inquiry: "general_inquiries",
      }[kind];
      const result = await db!
        .from(table)
        .update(kind === "request" ? { status } : { handling_status: status })
        .eq("id", id)
        .select("id")
        .single();
      if (result.error) throw result.error;
    });
  }
  function redactContact(kind: ContactKind | "inquiry-reply", id: string) {
    return action(async () => {
      const result = await db!.rpc("redact_customer_contact", {
        p_kind: kind,
        p_id: id,
      });
      if (result.error) throw result.error;
    });
  }
  const customerPropertyIds = new Set(
    properties.map((property) => property.id),
  );
  const invoicesInTimeline = new Set(
    invoiceLines
      .filter((line) => customerPropertyIds.has(line.property_id))
      .map((line) => line.invoice_id),
  );
  const customerInvoiceHistory = invoices.filter(
    (invoice) =>
      invoice.customer_id === profile?.id &&
      invoice.status === "published" &&
      !invoicesInTimeline.has(invoice.id),
  );
  const selectedProperty = properties.find((p) => p.id === selected);
  const propertyRows = properties
    .map((property) => ({
      property,
      owner: people.find((person) => person.id === property.customer_id),
    }))
    .filter(({ property, owner }) =>
      [property.property_number, owner?.customer_number, owner?.login_id].some(
        (value) =>
          value?.toLowerCase().includes(propertySearch.trim().toLowerCase()),
      ),
    );
  if (!ready)
    return (
      <main className="login">
        <p role="status">読み込み中…</p>
      </main>
    );
  if (!session)
    return (
      <main className="login">
        <div className="intro">
          <span className="eyebrow">TOIRO · PROPERTY CARE</span>
          <h1>
            大切な物件に、
            <br />
            いつもの安心を。
          </h1>
          <p>
            巡回の記録も、日々のお手入れも。
            <br />
            物件の「いま」を、ひとつにつなぐ。
          </p>
          <span className="brand">
            Palette <b>Link</b>
            <i>●</i>
          </span>
        </div>
        <section className="login-card">
          <h2>ログイン</h2>
          <p className="muted">登録済みのアカウントでご利用ください。</p>
          {!db ? (
            <p role="alert">
              接続設定がありません。管理者が環境変数を設定してください。
            </p>
          ) : (
            <form onSubmit={login}>
              <label>
                ログインID
                <input
                  name="login_id"
                  type="text"
                  maxLength={32}
                  autoCapitalize="none"
                  spellCheck={false}
                  autoComplete="username"
                  required
                />
              </label>
              <label>
                パスワード
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
              <button disabled={busy}>{busy ? "確認中…" : "ログイン"}</button>
            </form>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <small>アカウントについてはTOIROにお問い合わせください。</small>
        </section>
      </main>
    );
  return (
    <div className="app">
      <aside>
        <div className="brand">
          Palette <b>Link</b>
          <i>●</i>
        </div>
        <span className="eyebrow">物件定期巡回管理</span>
        <ScreenNavigation screen={tab}>
          {screensFor(profile?.role).map(([key, label]) => (
            <button
              className={tab === key ? "active" : ""}
              aria-current={tab === key ? "page" : undefined}
              disabled={tab === "monthly-billing" && monthlyWorking}
              onClick={() => {
                if (tab !== key && !confirmReportNavigation()) return;
                navigateScreen(key);
              }}
              key={key}
            >
              {label}
            </button>
          ))}
        </ScreenNavigation>
        <div className="account">
          <b>
            {profile
              ? profile.customer_number || profile.login_id
              : "アカウント"}
          </b>
          <small>{profile && roles[profile.role]}</small>
          <button
            className="quiet"
            onClick={async () => {
              if (!confirmReportNavigation()) return;
              const r = await db!.auth.signOut();
              if (r.error) setError(r.error.message);
            }}
          >
            ログアウト
          </button>
        </div>
      </aside>
      <main className="content">
        <header>
          <div>
            <span className="eyebrow">YOUR PROPERTY, CONNECTED</span>
            <h1>
              {tab === "timeline"
                ? "物件のコミュニケーション"
                : screensFor(profile?.role).find(([key]) => key === tab)?.[1]}
            </h1>
          </div>
          <button
            className="quiet"
            disabled={busy || monthlyWorking}
            onClick={() => {
              const replacingReport = reportDirty.current;
              if (!confirmReportNavigation()) return;
              if (replacingReport) setReportFormVersion((old) => old + 1);
              if (tab === "schedule")
                setWorkScheduleRefresh((previous) => previous + 1);
              void action(async () => {});
            }}
          >
            更新
          </button>
        </header>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="success" role="status">
            {notice}
          </p>
        )}
        {profile && (
          <>
            {tab !== "customer-reports" && tab !== "customer-invoices" && (
              <section className="summary">
                <div>
                  <small>管理物件</small>
                  <strong>
                    {properties.length}
                    <em>件</em>
                  </strong>
                </div>
                <div>
                  <small>作業報告</small>
                  <strong>
                    {reports.length}
                    <em>件</em>
                  </strong>
                </div>
                <div>
                  <small>未完了の依頼</small>
                  <strong>
                    {requests.filter((r) => r.status !== "完了").length}
                    <em>件</em>
                  </strong>
                </div>
              </section>
            )}
            {(tab === "timeline" || tab === "report") && (
              <label className="selector">
                対象の物件
                <select
                  value={selected}
                  onChange={(e) => {
                    if (!confirmReportNavigation()) return;
                    clearReportFocus();
                    setSelected(e.target.value);
                    if (tab === "report") {
                      setEditingReportId("");
                      setReportPreset(null);
                      setReportEditorOpen(true);
                      setReportFormVersion((old) => old + 1);
                    }
                  }}
                >
                  <option value="" disabled>
                    物件を選択してください
                  </option>
                  {properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.property_number}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {tab === "timeline" &&
              profile.role === "customer" &&
              customerInvoiceHistory.length > 0 && (
                <details className="panel">
                  <summary>過去の物件の料金案内</summary>
                  {customerInvoiceHistory.map((invoice) => (
                    <InvoiceDetails
                      key={invoice.id}
                      invoice={invoice}
                      lines={invoiceLines}
                      corrections={invoiceCorrections}
                    />
                  ))}
                </details>
              )}
            {tab === "timeline" && !selected && (
              <div className="empty">
                物件を選択すると、報告・ご依頼・メッセージが表示されます。
              </div>
            )}
            {tab === "timeline" && selected && (
              <Timeline
                reports={reports}
                requests={requests}
                messages={messages}
                invoices={invoices}
                invoiceLines={invoiceLines}
                expenseCorrections={expenseCorrections}
                invoiceCorrections={invoiceCorrections}
                focusedReportId={focusedReportId}
                focusedInboxEntry={focusedInboxEntry}
                onOpenReport={openReport}
                onEditReport={editReport}
                inspectionSubjects={inspectionSubjects}
                inspectionItems={inspectionItems}
                inspectionResults={inspectionResults}
                reportRevisions={reportRevisions}
                expenses={expenses}
                authenticatedPhotos={profile.role === "customer"}
                properties={properties}
                selected={selected}
                profile={profile}
                busy={busy}
                messagesReady={messagesReady}
                onPost={postMessage}
                onStatus={(id, status) =>
                  changeContactStatus("request", id, status)
                }
              />
            )}
            {tab === "customer-reports" && profile.role === "customer" && (
              <CustomerReportList
                customerId={profile.id}
                focusedReportId={focusedReportId}
                properties={properties}
                reports={reports}
                subjects={inspectionSubjects}
                items={inspectionItems}
                results={inspectionResults}
                revisions={reportRevisions}
                expenses={expenses}
                corrections={expenseCorrections}
              />
            )}
            {tab === "customer-invoices" && profile.role === "customer" && (
              <CustomerInvoiceList
                customerId={profile.id}
                invoices={invoices}
                lines={invoiceLines}
                corrections={invoiceCorrections}
                documentTasks={billingDocumentTasks}
                busy={busy}
                onRequestDocument={requestBillingDocument}
              />
            )}
            {tab === "schedule" && profile.role !== "customer" && (
              <WorkSchedule
                month={workMonth}
                onMonth={setWorkMonth}
                refresh={workScheduleRefresh}
                reports={reports.filter(
                  (report) =>
                    report.work_customer_id ===
                    properties.find(
                      (property) => property.id === report.property_id,
                    )?.customer_id,
                )}
                editableBy={profile.role === "admin" ? null : profile.id}
                busy={busy}
                onStart={startScheduledReport}
                onEdit={editReport}
              />
            )}
            {tab === "report" && profile.role !== "customer" && (
              <>
                <div className="user-actions report-create-actions">
                  <button
                    disabled={busy || !selectedProperty}
                    onClick={() => {
                      if (!confirmReportNavigation()) return;
                      setEditingReportId("");
                      setReportPreset(null);
                      setReportFormVersion((old) => old + 1);
                      setReportEditorOpen(true);
                    }}
                  >
                    新しい報告を作成
                  </button>
                </div>
                {!selectedProperty && (
                  <p className="hint" role="status">
                    {properties.length
                      ? "「対象の物件」を選ぶと、点検結果を入力できます。"
                      : "作業報告に使用できる物件がありません。"}
                  </p>
                )}
                {reportEditorOpen && selectedProperty && (
                  <ReportEditor
                    key={`${editingReportId || "new"}:${selected}:${reports.find((r) => r.id === editingReportId)?.revision || 0}:${reportFormVersion}`}
                    report={reports.find((r) => r.id === editingReportId)}
                    initialKind={reportPreset?.kind}
                    initialDate={reportPreset?.date}
                    property={selectedProperty}
                    extraWork={requests
                      .filter(
                        (request) =>
                          request.property_id === selected &&
                          !request.redacted_at &&
                          properties.some(
                            (property) =>
                              property.id === request.property_id &&
                              property.customer_id === request.customer_id,
                          ),
                      )
                      .flatMap((request) => {
                        const quote = workQuotes.find(
                          (row) =>
                            row.request_id === request.id && row.approved_at,
                        );
                        return quote ? [{ request, quote }] : [];
                      })}
                    subjects={inspectionSubjects}
                    items={inspectionItems}
                    results={inspectionResults.filter(
                      (r) => r.report_id === editingReportId,
                    )}
                    busy={busy}
                    savedExpenses={expenses.filter(
                      (expense) => expense.report_id === editingReportId,
                    )}
                    onChange={() => {
                      reportDirty.current = true;
                    }}
                    onSave={saveStructuredReport}
                    onClose={() => {
                      if (!confirmReportNavigation()) return;
                      setReportEditorOpen(false);
                      setEditingReportId("");
                    }}
                  />
                )}
                <section className="panel">
                  <h2>報告一覧・下書き</h2>
                  {reports
                    .filter(
                      (r) =>
                        (!selected || r.property_id === selected) &&
                        (profile.role === "admin" ||
                          r.author_id === profile.id),
                    )
                    .map((report) => (
                      <article key={report.id}>
                        <div className="report-list-row">
                          <span>
                            {report.performed_on} ／{" "}
                            {
                              properties.find(
                                (p) => p.id === report.property_id,
                              )?.property_number
                            }{" "}
                            ／ {report.kind} ／{" "}
                            {report.publication_status === "draft"
                              ? "下書き"
                              : "公開済み"}
                            {profile.role === "admin" && (
                              <>
                                {" ／ "}
                                {report.work_customer_id
                                  ? (people.find(
                                      (person) =>
                                        person.id === report.work_customer_id,
                                    )?.customer_number ?? "契約者確定済み")
                                  : "契約者未確認"}
                              </>
                            )}
                          </span>
                          <button
                            className="quiet"
                            disabled={busy}
                            onClick={() => editReport(report)}
                          >
                            報告を編集
                          </button>
                        </div>
                        {profile.role === "admin" &&
                          !report.work_customer_id && (
                            <details className="report-customer-resolution">
                              <summary>作業時点の契約者を確定</summary>
                              <form
                                onSubmit={(event) =>
                                  resolveReportCustomer(event, report.id)
                                }
                              >
                                <label>
                                  顧客番号
                                  <select
                                    name="customer"
                                    defaultValue=""
                                    required
                                  >
                                    <option value="">
                                      顧客を選択してください
                                    </option>
                                    {people
                                      .filter(
                                        (person) => person.role === "customer",
                                      )
                                      .map((person) => (
                                        <option
                                          key={person.id}
                                          value={person.id}
                                        >
                                          {person.customer_number ??
                                            person.login_id}
                                          {person.deleted_at
                                            ? "（削除済み）"
                                            : !person.active
                                              ? "（停止中）"
                                              : ""}
                                        </option>
                                      ))}
                                  </select>
                                </label>
                                <label>
                                  確認理由
                                  <textarea
                                    name="reason"
                                    rows={2}
                                    required
                                    maxLength={2000}
                                  />
                                </label>
                                <p className="muted">
                                  公開済みの報告と写真は、確定した顧客に表示されます。未請求実費はその顧客の請求対象になります。
                                </p>
                                <button disabled={busy || !peopleReady}>
                                  契約者を確定
                                </button>
                              </form>
                            </details>
                          )}
                      </article>
                    ))}
                </section>
              </>
            )}
            {tab === "requests" && profile.role !== "customer" && (
              <RequestInbox
                requests={requests}
                quotes={workQuotes}
                onQuote={profile.role === "admin" ? saveWorkQuote : undefined}
                messages={messages}
                properties={properties}
                people={people}
                busy={busy}
                messagesReady={messagesReady}
                inquiries={generalInquiries?.inquiries ?? []}
                inquiryReplies={generalInquiries?.replies ?? []}
                onInquiryReply={(id, body, propertyId) =>
                  propertyId
                    ? postMessage(
                        { kind: "その他メッセージ", workKind: "", body },
                        propertyId,
                        id,
                      )
                    : postGeneralInquiry(body, id)
                }
                onStatus={changeContactStatus}
                onRedact={profile.role === "admin" ? redactContact : undefined}
                onOpen={(target) => {
                  navigateScreen("timeline");
                  setFocusedInboxEntry(target);
                  setSelected(target.propertyId);
                }}
              />
            )}
            {tab === "requests" && profile.role === "customer" && (
              <CustomerContact
                properties={properties}
                requests={requests}
                quotes={workQuotes}
                onQuote={saveWorkQuote}
                inquiries={generalInquiries?.inquiries ?? []}
                replies={generalInquiries?.replies ?? []}
                propertyInquiries={messages.filter(
                  (message) =>
                    message.kind === "お問い合わせ" &&
                    message.author_id === profile.id,
                )}
                busy={busy}
                onPost={(kind, propertyId, body) => {
                  if (kind === "その他お問い合わせ")
                    return propertyId
                      ? postMessage(
                          { kind: "お問い合わせ", workKind: "", body },
                          propertyId,
                        )
                      : postGeneralInquiry(body);
                  return postMessage(
                    { kind: "作業依頼", workKind: kind, body },
                    propertyId,
                  );
                }}
                onOpenInquiry={(message) => {
                  navigateScreen("timeline");
                  setFocusedInboxEntry({
                    type: "message",
                    id: message.id,
                    propertyId: message.property_id,
                  });
                  setSelected(message.property_id);
                }}
              />
            )}
            {tab === "properties" && profile.role === "admin" && (
              <section className="panel">
                <h2>物件一覧</h2>
                <LedgerComparisonPanel
                  people={people}
                  properties={properties}
                  ready={peopleReady}
                />
                <PropertyRegistration
                  people={people}
                  busy={busy}
                  onSave={saveProperty}
                />
                <PropertyCsvImport
                  busy={busy}
                  onImport={importPropertyCsv}
                  parse={parsePropertyCsv}
                />
                <PropertyCsvImport
                  busy={busy}
                  onImport={importWorkPlanCsv}
                  parse={parseWorkPlanCsv}
                  workPlan
                />
                <label>
                  物件を検索
                  <input
                    type="search"
                    value={propertySearch}
                    onChange={(e) => setPropertySearch(e.target.value)}
                    placeholder="物件番号・顧客番号・ログインID"
                  />
                </label>
                <div className="inbox-scroll">
                  <table className="inbox-table">
                    <caption className="sr-only">物件一覧</caption>
                    <thead>
                      <tr>
                        <th scope="col">物件番号</th>
                        <th scope="col">顧客番号</th>
                        <th scope="col">ログインID</th>
                      </tr>
                    </thead>
                    <tbody>
                      {propertyRows.map(({ property, owner }) => (
                        <tr key={property.id}>
                          <td>{property.property_number}</td>
                          <td>{owner?.customer_number || "—"}</td>
                          <td>{owner?.login_id || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p role="status">
                  {propertyRows.length}件 / 全{properties.length}件
                </p>
                {!propertyRows.length && (
                  <p role="status">
                    {propertySearch.trim()
                      ? "該当する物件はありません。"
                      : "登録されている物件はありません。"}
                  </p>
                )}
              </section>
            )}
            {tab === "expenses" && profile.role === "admin" && (
              <ExpenseManagement
                expenses={expenses}
                reports={reports}
                properties={properties}
                busy={busy}
                onSave={async (expense, item, amount, reason) =>
                  action(async () => {
                    if (
                      !item ||
                      item.length > 200 ||
                      !Number.isInteger(amount) ||
                      amount < 1 ||
                      amount > 999999999
                    )
                      throw new Error("項目と金額を確認してください。");
                    if (!reason || reason.length > 2000)
                      throw new Error(
                        "訂正理由を1〜2000文字で入力してください。",
                      );
                    const result = await db!.rpc("correct_report_expense", {
                      p_data: {
                        id: expense.id,
                        item,
                        amount_yen: amount,
                        reason,
                        original_item: expense.item,
                        original_amount_yen: expense.amount_yen,
                      },
                    });
                    if (result.error) throw result.error;
                  })
                }
              />
            )}
            {tab === "monthly-billing" && profile.role === "admin" && (
              <>
                <BulkBilling
                  month={billingMonth}
                  onMonth={setBillingMonth}
                  busy={busy || monthlyWorking}
                  onWorking={setMonthlyWorking}
                  onPreview={previewMonthlyBilling}
                  onCreate={createMonthlyDrafts}
                />
                {billingMonth && (
                  <InvoiceMonthReview
                    key={billingMonth}
                    month={billingMonth}
                    users={people}
                    invoices={invoices}
                    lines={invoiceLines}
                    corrections={invoiceCorrections}
                    disabled={busy || monthlyWorking}
                    onWorking={setMonthlyWorking}
                    onExport={exportMonthlyBilling}
                    onPublish={publishMonthlyBilling}
                    onCustomer={(id) => {
                      setBillingCustomer(id);
                      setIndividualBillingMonth(billingMonth);
                      setBillingSection("invoices");
                      navigateScreen("billing");
                    }}
                  />
                )}
              </>
            )}
            {tab === "billing-documents" && profile.role === "admin" && (
              <BillingDocumentManagement
                month={billingMonth}
                onMonth={setBillingMonth}
                people={people}
                invoices={invoices}
                tasks={billingDocumentTasks}
                busy={busy || monthlyWorking}
                onImport={importShippingPreferences}
                onAction={manageBillingDocument}
              />
            )}
            {tab === "service-rates" && profile.role === "admin" && (
              <ServiceRates
                rates={serviceRates}
                pricingRates={pricingRates}
                busy={busy}
                onAction={saveBilling}
              />
            )}
            {tab === "billing" && profile.role === "admin" && (
              <Billing
                initialPeriod={individualBillingMonth}
                section={billingSection}
                onSection={setBillingSection}
                users={people}
                properties={properties}
                contracts={contracts}
                scheduleMonths={scheduleMonths}
                workPlanVersions={workPlanVersions}
                invoices={invoices}
                lines={invoiceLines}
                invoiceCorrections={invoiceCorrections}
                expenses={expenses}
                reports={reports}
                customerId={billingCustomer}
                onCustomer={setBillingCustomer}
                busy={busy}
                onExport={exportBillingCsv}
                onAction={saveBilling}
              />
            )}
            {tab === "users" && profile.role === "admin" && (
              <section className="panel">
                <UserManagement
                  users={people}
                  currentUserId={profile.id}
                  busy={busy}
                  saveError={error}
                  onSave={saveUser}
                  onSuggest={suggestLoginId}
                  onContracts={(id) => {
                    setBillingCustomer(id);
                    setIndividualBillingMonth(undefined);
                    setBillingSection("contract");
                    navigateScreen("billing");
                  }}
                />
              </section>
            )}
          </>
        )}
        <footer>Palette Link · TOIRO</footer>
      </main>
    </div>
  );
}
