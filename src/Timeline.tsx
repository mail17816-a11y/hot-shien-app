import CustomerReportPhoto from "./CustomerReportPhoto";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { buildTimeline, type InboxTarget } from "./feed";
import { handlingStatus, handlingStatuses } from "./contactStatus";
import {
  InspectionReportDetails,
  ReportRevisionHistory,
} from "./InspectionReportDetails";
import type {
  InspectionSubject,
  InspectionItem,
  InspectionResult,
  ReportRevision,
} from "./inspections";
import { InvoiceDetails, yen, type Invoice, type InvoiceLine } from "./Billing";
import type { Expense } from "./Expenses";
import BillingNotice from "./BillingNotice";
import ExpenseCorrectionHistory, {
  type ExpenseCorrection,
  type InvoiceLineCorrection,
  correctionDate,
} from "./ExpenseCorrectionHistory";

export type Profile = {
  id: string;
  login_id: string;
  customer_number: string | null;
  role: "admin" | "worker" | "customer";
  active: boolean;
  deleted_at?: string | null;
  auth_valid_after?: number;
  mail_invoice?: boolean;
  mail_receipt?: boolean;
};
export type Property = {
  id: string;
  property_number: string;
  customer_id: string;
};
export type Report = {
  id: string;
  property_id: string;
  work_customer_id?: string | null;
  work_property_number?: string | null;
  author_id: string;
  kind: string;
  body: string;
  performed_on: string;
  created_at: string;
  photo_paths: string[];
  urls?: string[];
  publication_status?: "draft" | "published";
  published_at?: string | null;
  revision?: number;
  inspection_version?: number | null;
  work_status?: "completed" | "not_performed";
  work_units?: number | null;
  work_request_id?: string | null;
  customer_designated_day?: boolean;
  not_performed_reason?: string;
  started_at?: string | null;
  finished_at?: string | null;
};
export type WorkRequest = {
  id: string;
  property_id: string;
  customer_id: string;
  kind: string;
  body: string;
  status: string;
  redacted_at?: string | null;
  created_at: string;
};
export type Message = {
  report_id?: string;
  reply_to_id?: string | null;
  id: string;
  property_id: string;
  author_id: string;
  author_role: Profile["role"];
  kind: string;
  body: string;
  handling_status?: string;
  redacted_at?: string | null;
  created_at: string;
};
export type Post = { kind: string; workKind: string; body: string };
const roles = { admin: "管理者", worker: "作業者", customer: "顧客" };
const displayTypes = [
  ["report", "作業報告"],
  ["invoice", "請求情報"],
  ["request", "作業依頼"],
  ["message", "メッセージ"],
] as const;
const dateTime = (value: string) =>
  new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));

export default function Timeline({
  reports,
  requests,
  messages,
  properties,
  selected,
  profile,
  busy,
  messagesReady,
  onPost,
  onStatus,
  invoices = [],
  invoiceLines = [],
  expenses = [],
  expenseCorrections = [],
  invoiceCorrections = [],
  authenticatedPhotos = false,
  focusedReportId = "",
  focusedInboxEntry,
  onOpenReport,
  onEditReport,
  inspectionSubjects = [],
  inspectionItems = [],
  inspectionResults = [],
  reportRevisions = [],
}: {
  reports: Report[];
  requests: WorkRequest[];
  messages: Message[];
  properties: Property[];
  selected: string;
  profile: Profile;
  busy: boolean;
  messagesReady: boolean;
  onPost: (post: Post) => Promise<boolean>;
  onStatus: (id: string, status: string) => Promise<void>;
  invoices?: Invoice[];
  invoiceLines?: InvoiceLine[];
  expenses?: Expense[];
  expenseCorrections?: ExpenseCorrection[];
  invoiceCorrections?: InvoiceLineCorrection[];
  authenticatedPhotos?: boolean;
  focusedReportId?: string;
  focusedInboxEntry?: InboxTarget | null;
  onOpenReport?: (id: string) => void;
  onEditReport?: (report: Report) => void;
  inspectionSubjects?: InspectionSubject[];
  inspectionItems?: InspectionItem[];
  inspectionResults?: InspectionResult[];
  reportRevisions?: ReportRevision[];
}) {
  const [visibleTypes, setVisibleTypes] = useState({
    report: true,
    invoice: true,
    request: true,
    message: true,
  });
  const [collapsedTopics, setCollapsedTopics] = useState<Set<string>>(
    new Set(),
  );
  function openReportTopic(id: string) {
    setCollapsedTopics((previous) => {
      const next = new Set(previous);
      next.delete(`report:${id}`);
      return next;
    });
  }
  const expensesByReport = new Map<string, Expense[]>();
  for (const expense of expenses) {
    const rows = expensesByReport.get(expense.report_id) || [];
    rows.push(expense);
    expensesByReport.set(expense.report_id, rows);
  }
  const entries = [
    ...buildTimeline(
      reports.map((report) => ({
        ...report,
        created_at: report.published_at || report.created_at,
      })),
      requests,
      [
        ...messages,
        ...reportRevisions
          .filter((revision) => revision.customer_visible)
          .map((revision) => ({
            id: `report-revision-${revision.id}`,
            property_id:
              reports.find((r) => r.id === revision.report_id)?.property_id ||
              "",
            author_id: revision.actor_id,
            author_role: revision.actor_role,
            kind: "報告の訂正",
            body: "報告内容を訂正しました。",
            created_at: revision.created_at,
            report_id: revision.report_id,
          })),
        ...expenseCorrections
          .filter((correction) => correction.customer_visible !== false)
          .map((correction) => ({
            id: `correction-${correction.id}`,
            property_id: correction.property_id,
            author_id: correction.actor_id,
            author_role: "admin" as const,
            kind: "報告の訂正",
            body: "報告内容を訂正しました。",
            created_at: correction.created_at,
            report_id: correction.report_id,
          })),
      ],
      selected,
    ),
    ...invoices
      .filter(
        (invoice) =>
          invoice.status === "published" &&
          invoiceLines.some(
            (line) =>
              line.invoice_id === invoice.id && line.property_id === selected,
          ),
      )
      .map((invoice) => ({
        type: "invoice" as const,
        invoice,
        data: {
          id: invoice.id,
          property_id: selected,
          created_at: invoice.published_at!,
          kind: "請求情報",
          body: "",
          author_id: "",
        },
      })),
  ].sort(
    (a, b) =>
      Date.parse(a.data.created_at) - Date.parse(b.data.created_at) ||
      `${a.type}:${a.data.id}`.localeCompare(`${b.type}:${b.data.id}`),
  );
  const visibleEntries = entries.filter((entry) => visibleTypes[entry.type]);
  const [postKind, setPostKind] = useState(
    profile.role === "customer" ? "お問い合わせ" : "その他メッセージ",
  );
  const effectiveKind =
    !messagesReady && profile.role === "customer" ? "作業依頼" : postKind;
  const bottom = useRef<HTMLDivElement>(null);
  const targetType = focusedInboxEntry?.type ?? "report";
  const targetId = focusedInboxEntry?.id ?? focusedReportId;
  useEffect(() => {
    if (!targetId) bottom.current?.scrollIntoView({ block: "end" });
  }, [selected, entries.length, targetId]);
  useEffect(() => {
    if (!targetId) return;
    setCollapsedTopics((previous) => {
      const key = `${targetType}:${targetId}`;
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
    setVisibleTypes((previous) =>
      previous[targetType] ? previous : { ...previous, [targetType]: true },
    );
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(`${targetType}-${targetId}`);
      target?.scrollIntoView({ block: "start" });
      if (targetType !== "report")
        target?.querySelector("summary")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [targetType, targetId, selected]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const saved = await onPost({
      kind: String(data.get("kind")),
      workKind: String(data.get("workKind") || ""),
      body: String(data.get("body")).trim(),
    });
    if (saved) {
      const body = form.elements.namedItem("body");
      if (body instanceof HTMLTextAreaElement) body.value = "";
    }
  }
  return (
    <section className="conversation">
      <div className="section-title">
        <div>
          <h2>物件のコミュニケーション</h2>
          <small>
            報告・ご依頼・メッセージ・料金案内を古い順に表示します。
          </small>
        </div>
        <button
          className="quiet"
          onClick={() =>
            bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" })
          }
        >
          最新へ ↓
        </button>
      </div>
      <fieldset className="timeline-filters">
        <legend>表示する種類</legend>
        <div className="timeline-filter-options">
          {displayTypes.map(([type, label]) => (
            <label className="checkbox-label" key={type}>
              <input
                type="checkbox"
                checked={visibleTypes[type]}
                onChange={(event) =>
                  setVisibleTypes((previous) => ({
                    ...previous,
                    [type]: event.target.checked,
                  }))
                }
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {!visibleEntries.length && (
        <div className="empty" role="status">
          {!Object.values(visibleTypes).some(Boolean)
            ? "表示する種類を選択してください。"
            : entries.length
              ? "選択した種類の投稿はありません。"
              : "まだ投稿がありません。"}
        </div>
      )}
      <div className="chat-tree" aria-label="物件の投稿一覧">
        {visibleEntries.map((entry) => {
          const r = entry.data;
          const topicKey = `${entry.type}:${r.id}`;
          const reportExpenses =
            entry.type === "report" ? expensesByReport.get(r.id) || [] : [];
          const own =
            entry.type === "request"
              ? entry.data.customer_id === profile.id
              : entry.data.author_id === profile.id;
          const sender =
            entry.type === "message"
              ? `${roles[entry.data.author_role]}`
              : own
                ? "あなた"
                : entry.type === "request"
                  ? "顧客"
                  : entry.type === "invoice"
                    ? "TOIRO · 料金案内"
                    : "TOIRO · 作業報告";
          return (
            <article
              className={`chat-entry ${own ? "own" : ""}`}
              key={`${entry.type}:${r.id}`}
              id={`${entry.type}-${r.id}`}
            >
              <div className="chat-sender">
                {own
                  ? `あなた${entry.type === "message" ? ` · ${roles[profile.role]}` : ""}`
                  : sender}
              </div>
              <details
                className="chat-bubble chat-topic"
                open={!collapsedTopics.has(topicKey)}
                onToggle={(event) => {
                  const isOpen = event.currentTarget.open;
                  setCollapsedTopics((previous) => {
                    if (previous.has(topicKey) === !isOpen) return previous;
                    const next = new Set(previous);
                    if (isOpen) next.delete(topicKey);
                    else next.add(topicKey);
                    return next;
                  });
                }}
              >
                <summary className="chat-topic-heading">
                  <span className="chat-topic-title">
                    <span className="tag">
                      {entry.type === "request"
                        ? `作業依頼 · ${r.kind}`
                        : entry.type === "message" &&
                            "reply_to_id" in entry.data &&
                            entry.data.reply_to_id
                          ? "お問い合わせへの返信"
                          : r.kind}
                    </span>
                    {entry.type === "report" && (
                      <small>作業日：{entry.data.performed_on}</small>
                    )}
                  </span>
                  <span className="chat-topic-toggle" aria-hidden="true">
                    <span className="when-open">閉じる</span>
                    <span className="when-closed">開く</span>
                  </span>
                  {collapsedTopics.has(topicKey) && (
                    <span className="chat-topic-preview">
                      {entry.type === "invoice"
                        ? `${entry.invoice.period} の請求情報`
                        : r.body.slice(0, 100) || "内容を表示"}
                    </span>
                  )}
                </summary>
                {!selected && (
                  <h3>
                    {properties.find((p) => p.id === r.property_id)
                      ?.property_number || "物件"}
                  </h3>
                )}
                {entry.type === "report" && (
                  <small className="performed-date">
                    作業日：{entry.data.performed_on}
                  </small>
                )}
                {entry.type === "report" &&
                  profile.role !== "customer" &&
                  entry.data.work_customer_id === null && (
                    <p className="muted">
                      契約者未確認のため、顧客画面には表示されません。
                    </p>
                  )}
                {entry.type === "invoice" ? (
                  <InvoiceDetails
                    invoice={entry.invoice}
                    lines={invoiceLines}
                    corrections={invoiceCorrections}
                  />
                ) : (
                  <p className="body">{r.body}</p>
                )}
                {entry.type === "message" && entry.data.report_id && (
                  <p>
                    対象：
                    <a
                      href={`#report-${entry.data.report_id}`}
                      onClick={(event) => {
                        const id = entry.data.report_id!;
                        openReportTopic(id);
                        setVisibleTypes((previous) => ({
                          ...previous,
                          report: true,
                        }));
                        if (onOpenReport) {
                          event.preventDefault();
                          onOpenReport(id);
                        }
                        requestAnimationFrame(() =>
                          document
                            .getElementById(`report-${id}`)
                            ?.scrollIntoView({ block: "start" }),
                        );
                      }}
                    >
                      該当の作業報告を開く
                    </a>
                  </p>
                )}
                {entry.type === "report" && (
                  <InspectionReportDetails
                    report={entry.data}
                    subjects={inspectionSubjects}
                    items={inspectionItems}
                    results={inspectionResults.filter(
                      (row) => row.report_id === r.id,
                    )}
                  />
                )}
                {reportExpenses.length > 0 && (
                  <section
                    className="report-expenses"
                    aria-label="作業報告の実費請求"
                  >
                    <h3>実費請求</h3>
                    <ul>
                      {reportExpenses.map((expense) => (
                        <li key={expense.id}>
                          {expense.item}：{yen(expense.amount_yen)}
                        </li>
                      ))}
                    </ul>
                    <p>
                      実費合計：
                      {yen(
                        reportExpenses.reduce(
                          (sum, expense) => sum + expense.amount_yen,
                          0,
                        ),
                      )}
                    </p>
                    <BillingNotice />
                  </section>
                )}
                {entry.type === "report" &&
                  authenticatedPhotos &&
                  entry.data.photo_paths.length > 0 && (
                    <div className="photos">
                      {entry.data.photo_paths.map((path, index) => (
                        <CustomerReportPhoto
                          key={path}
                          path={path}
                          alt={`${r.kind}の報告写真 ${index + 1}`}
                        />
                      ))}
                    </div>
                  )}
                {entry.type === "report" &&
                  !authenticatedPhotos &&
                  !!entry.data.urls?.length && (
                    <div className="photos">
                      {entry.data.urls.map(
                        (url, index) =>
                          url && (
                            <a
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              key={url}
                            >
                              <img
                                src={url}
                                alt={`${r.kind}の報告写真 ${index + 1}`}
                                loading="lazy"
                              />
                            </a>
                          ),
                      )}
                    </div>
                  )}
                {entry.type === "report" && (
                  <>
                    <small>
                      作成日時：
                      {correctionDate(
                        reports.find((report) => report.id === r.id)
                          ?.created_at || r.created_at,
                      )}
                    </small>
                    <ReportRevisionHistory
                      authenticatedPhotos={authenticatedPhotos}
                      revisions={reportRevisions.filter(
                        (row) => row.report_id === r.id,
                      )}
                      subjects={inspectionSubjects}
                      items={inspectionItems}
                    />
                    {onEditReport &&
                      (profile.role === "admin" ||
                        (profile.role === "worker" &&
                          entry.data.author_id === profile.id)) && (
                        <button
                          className="quiet"
                          disabled={busy}
                          onClick={() =>
                            onEditReport(
                              reports.find((report) => report.id === r.id)!,
                            )
                          }
                        >
                          報告を編集
                        </button>
                      )}
                    <ExpenseCorrectionHistory
                      corrections={expenseCorrections.filter(
                        (correction) => correction.report_id === r.id,
                      )}
                    />
                  </>
                )}
                {entry.type === "request" &&
                  (profile.role === "customer" ? (
                    <span className="request-status">
                      対応状況：{handlingStatus(entry.data.status)}
                    </span>
                  ) : (
                    <label>
                      対応状況
                      <select
                        value={handlingStatus(entry.data.status)}
                        disabled={busy}
                        onChange={(event) => onStatus(r.id, event.target.value)}
                      >
                        {handlingStatuses.map((status) => (
                          <option key={status}>{status}</option>
                        ))}
                      </select>
                    </label>
                  ))}
              </details>
              <time dateTime={r.created_at}>{dateTime(r.created_at)}</time>
            </article>
          );
        })}
      </div>
      <div ref={bottom} />
      <section className="panel composer">
        <h2>投稿する</h2>
        <p className="muted">
          {selected
            ? `${properties.find((p) => p.id === selected)?.property_number || "選択中の物件"}について投稿します。`
            : "上の一覧から投稿先の物件を選択してください。"}
        </p>
        {!messagesReady && (
          <p className="muted">
            お問い合わせ・メッセージ機能は準備中です。作業依頼と報告はこれまでどおり利用できます。
          </p>
        )}
        <form onSubmit={submit}>
          <fieldset disabled={busy || !selected}>
            <label>
              投稿の種類
              <select
                name="kind"
                value={effectiveKind}
                onChange={(event) => setPostKind(event.target.value)}
              >
                {profile.role === "customer" && (
                  <>
                    <option disabled={!messagesReady}>お問い合わせ</option>
                    <option>作業依頼</option>
                  </>
                )}
                <option disabled={!messagesReady}>その他メッセージ</option>
              </select>
            </label>
            {effectiveKind === "作業依頼" && (
              <label>
                作業種別
                <select name="workKind">
                  <option>除草・清掃</option>
                  <option>郵便物転送</option>
                  <option>その他</option>
                </select>
              </label>
            )}
            <label>
              本文
              <textarea
                name="body"
                rows={3}
                maxLength={5000}
                required
                placeholder="ご質問や連絡事項を入力してください"
              />
            </label>
            <button
              disabled={
                busy ||
                !selected ||
                (!messagesReady && profile.role !== "customer")
              }
            >
              {busy ? "送信中…" : "送信"}
            </button>
          </fieldset>
        </form>
      </section>
    </section>
  );
}
