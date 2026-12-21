import { useEffect, useRef, useState } from "react";
import { InvoiceDetails, yen, type Invoice, type InvoiceLine } from "./Billing";
import BillingNotice from "./BillingNotice";
import {
  billingDocumentLabels,
  type BillingDocumentKind,
  type BillingDocumentTask,
} from "./billingDocuments";
import CustomerReportPhoto from "./CustomerReportPhoto";
import ExpenseCorrectionHistory, {
  type ExpenseCorrection,
  type InvoiceLineCorrection,
} from "./ExpenseCorrectionHistory";
import {
  InspectionReportDetails,
  ReportRevisionHistory,
} from "./InspectionReportDetails";
import type { Expense } from "./Expenses";
import type {
  InspectionItem,
  InspectionResult,
  InspectionSubject,
  ReportRevision,
} from "./inspections";
import type { Property, Report } from "./Timeline";

type ReportListProps = {
  customerId: string;
  focusedReportId: string;
  properties: Property[];
  reports: Report[];
  subjects: InspectionSubject[];
  items: InspectionItem[];
  results: InspectionResult[];
  revisions: ReportRevision[];
  expenses: Expense[];
  corrections: ExpenseCorrection[];
};

function ReportEntry({
  report,
  focused,
  propertyNumber,
  subjects,
  items,
  results,
  revisions,
  expenses,
  corrections,
}: Omit<
  ReportListProps,
  "customerId" | "focusedReportId" | "properties" | "reports"
> & {
  report: Report;
  focused: boolean;
  propertyNumber: string;
}) {
  const [open, setOpen] = useState(false);
  const entry = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (focused && entry.current) {
      entry.current.open = true;
      entry.current.scrollIntoView({ block: "nearest" });
    }
  }, [focused]);
  return (
    <details
      ref={entry}
      className="panel customer-list-entry"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span className="customer-list-summary">
          <strong>{report.kind}</strong>
          <span>{propertyNumber}</span>
          <time dateTime={report.performed_on}>{report.performed_on}</time>
          {report.work_status === "not_performed" && (
            <span className="tag">未実施</span>
          )}
        </span>
      </summary>
      {open && (
        <div className="customer-list-details">
          <p className="body">{report.body}</p>
          <InspectionReportDetails
            report={report}
            subjects={subjects}
            items={items}
            results={results.filter((row) => row.report_id === report.id)}
          />
          {report.photo_paths.length > 0 && (
            <div className="photos">
              {report.photo_paths.map((path, index) => (
                <CustomerReportPhoto
                  key={path}
                  path={path}
                  alt={report.kind + "の報告写真 " + (index + 1)}
                />
              ))}
            </div>
          )}
          {expenses.length > 0 && (
            <div className="report-expenses">
              <h3>実費請求</h3>
              <ul>
                {expenses.map((expense) => (
                  <li key={expense.id}>
                    {expense.item} ／ {yen(expense.amount_yen)}
                  </li>
                ))}
              </ul>
              <p>
                実費合計{" "}
                {yen(
                  expenses.reduce(
                    (sum, expense) => sum + expense.amount_yen,
                    0,
                  ),
                )}
              </p>
              <BillingNotice />
            </div>
          )}
          <ReportRevisionHistory
            authenticatedPhotos
            subjects={subjects}
            items={items}
            revisions={revisions.filter(
              (row) => row.report_id === report.id && row.customer_visible,
            )}
          />
          <ExpenseCorrectionHistory
            corrections={corrections.filter(
              (row) =>
                row.report_id === report.id && row.customer_visible !== false,
            )}
          />
        </div>
      )}
    </details>
  );
}

export function CustomerReportList({
  customerId,
  focusedReportId,
  properties,
  reports,
  expenses,
  ...details
}: ReportListProps) {
  const [propertyId, setPropertyId] = useState("");
  useEffect(() => {
    if (focusedReportId) setPropertyId("");
  }, [focusedReportId]);
  const propertyNumbers = new Map(
    properties
      .filter((property) => property.customer_id === customerId)
      .map((property) => [property.id, property.property_number]),
  );
  const published = reports.filter(
    (report) =>
      report.publication_status === "published" &&
      report.work_customer_id === customerId,
  );
  for (const report of published) {
    if (report.work_property_number && !propertyNumbers.has(report.property_id))
      propertyNumbers.set(report.property_id, report.work_property_number);
  }
  const selected = propertyNumbers.has(propertyId) ? propertyId : "";
  const visible = published
    .filter((report) => !selected || report.property_id === selected)
    .sort(
      (left, right) =>
        right.performed_on.localeCompare(left.performed_on) ||
        (right.published_at ?? right.created_at).localeCompare(
          left.published_at ?? left.created_at,
        ),
    );
  return (
    <>
      {propertyNumbers.size > 1 && (
        <label className="selector">
          表示する物件
          <select
            value={selected}
            onChange={(event) => setPropertyId(event.target.value)}
          >
            <option value="">すべての物件</option>
            {[...propertyNumbers].map(([id, number]) => (
              <option key={id} value={id}>
                {number}
              </option>
            ))}
          </select>
        </label>
      )}
      {visible.length === 0 && (
        <p className="empty">表示できる作業報告はありません。</p>
      )}
      {visible.map((report) => (
        <ReportEntry
          key={report.id}
          report={report}
          focused={report.id === focusedReportId}
          propertyNumber={
            propertyNumbers.get(report.property_id) ?? "物件番号不明"
          }
          expenses={expenses.filter((row) => row.report_id === report.id)}
          {...details}
        />
      ))}
    </>
  );
}

export function CustomerInvoiceList({
  customerId,
  invoices,
  lines,
  corrections,
  documentTasks,
  busy,
  onRequestDocument,
}: {
  customerId: string;
  invoices: Invoice[];
  lines: InvoiceLine[];
  corrections: InvoiceLineCorrection[];
  documentTasks: BillingDocumentTask[] | null;
  busy: boolean;
  onRequestDocument: (
    invoiceId: string,
    kind: BillingDocumentKind,
  ) => Promise<boolean>;
}) {
  const visible = invoices
    .filter(
      (invoice) =>
        invoice.customer_id === customerId && invoice.status === "published",
    )
    .sort((left, right) => right.period.localeCompare(left.period));
  if (visible.length === 0)
    return <p className="empty">公開されている料金案内はありません。</p>;
  return (
    <>
      <BillingNotice />
      {visible.map((invoice) => {
        const rows = lines.filter((line) => line.invoice_id === invoice.id);
        const task = documentTasks?.find(
          (row) =>
            row.period === invoice.period && row.customer_id === customerId,
        );
        const [year, month] = invoice.period.split("-");
        return (
          <details className="panel customer-list-entry" key={invoice.id}>
            <summary>
              <span className="customer-list-summary">
                <strong>
                  {year}年{Number(month)}月分
                </strong>
                <span>
                  合計 {yen(rows.reduce((sum, row) => sum + row.amount_yen, 0))}
                </span>
              </span>
            </summary>
            <div className="customer-list-details">
              <InvoiceDetails
                invoice={invoice}
                lines={rows}
                corrections={corrections}
                showIntroduction={false}
              />
              {documentTasks !== null && (
                <div className="user-actions">
                  {(["invoice", "receipt"] as const).map((kind) => {
                    const label = billingDocumentLabels[kind];
                    const requested =
                      kind === "invoice"
                        ? task?.invoice_requested
                        : task?.receipt_requested;
                    const sent =
                      kind === "invoice"
                        ? task?.invoice_sent_at
                        : task?.receipt_sent_at;
                    return (
                      <button
                        key={kind}
                        type="button"
                        className="quiet"
                        disabled={busy || requested}
                        onClick={() => {
                          const agreed = window.confirm(
                            `${label}を依頼しますか？\n\nWeb上の請求情報は概算です。正式な金額が確定した時点で、対象月の${label}を一度だけ発行します。`,
                          );
                          if (agreed) void onRequestDocument(invoice.id, kind);
                        }}
                      >
                        {sent
                          ? `${label}は発送済み`
                          : requested
                            ? `${label}は受付済み`
                            : `${label}を依頼`}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </details>
        );
      })}
    </>
  );
}
