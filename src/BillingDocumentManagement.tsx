import { useState, type FormEvent } from "react";
import type { Invoice } from "./Billing";
import type { Profile } from "./Timeline";
import { propertyCsvMaxBytes } from "./propertyCsv";
import {
  parseShippingPreferences,
  type BillingDocumentAction,
  type BillingDocumentTask,
  type ShippingImportResult,
  type ShippingPreferenceRow,
} from "./billingDocuments";

function shippingDate(value: string) {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    dateStyle: "medium",
  }).format(new Date(value));
}

const documentActions = {
  paid: { label: "入金を確認" },
  send_invoice: { label: "発送済みにする", name: "請求書を発送済みにする" },
  send_receipt: { label: "発送済みにする", name: "領収書を発送済みにする" },
  undo_paid: { label: "元に戻す", name: "入金確認を元に戻す" },
  undo_invoice_sent: { label: "元に戻す", name: "請求書の発送状況を元に戻す" },
  undo_receipt_sent: { label: "元に戻す", name: "領収書の発送状況を元に戻す" },
} satisfies Record<BillingDocumentAction, { label: string; name?: string }>;

function shippingStatus(
  date: string | null,
  undo: "undo_invoice_sent" | "undo_receipt_sent",
  send: "send_invoice" | "send_receipt",
) {
  return {
    text: date ? `発送済み ${shippingDate(date)}` : "未発送",
    operation: date ? undo : send,
  };
}

export default function BillingDocumentManagement({
  month,
  onMonth,
  people,
  tasks,
  invoices,
  busy,
  onImport,
  onAction,
}: {
  month: string;
  onMonth: (month: string) => void;
  people: Profile[];
  tasks: BillingDocumentTask[] | null;
  invoices: Invoice[];
  busy: boolean;
  onImport: (
    rows: ShippingPreferenceRow[],
  ) => Promise<ShippingImportResult[] | null>;
  onAction: (
    task: BillingDocumentTask,
    operation: BillingDocumentAction,
  ) => Promise<boolean>;
}) {
  const [error, setError] = useState("");
  const [imported, setImported] = useState<ShippingImportResult[]>([]);
  const [reading, setReading] = useState(false);
  const customers = people.filter((person) => person.role === "customer");
  const numbers = new Map(
    customers.map((customer) => [
      customer.id,
      customer.customer_number ?? customer.login_id,
    ]),
  );
  const activeInvoices = new Set(
    invoices
      .filter(
        (invoice) =>
          invoice.status !== "cancelled" && invoice.period === `${month}-01`,
      )
      .map((invoice) => invoice.customer_id),
  );
  const rows = (tasks ?? [])
    .filter((task) => task.period === `${month}-01`)
    .sort((left, right) =>
      (numbers.get(left.customer_id) ?? "").localeCompare(
        numbers.get(right.customer_id) ?? "",
      ),
    );

  async function importCsv(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("csv");
    if (!(file instanceof File) || !file.size || reading) return;
    setError("");
    setImported([]);
    setReading(true);
    try {
      if (file.size > propertyCsvMaxBytes)
        throw new Error("CSVは256KB以下にしてください。");
      const result = await onImport(
        parseShippingPreferences(await file.text()),
      );
      if (result) {
        setImported(result);
        form.reset();
      }
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "CSVを読み込めませんでした。",
      );
    } finally {
      setReading(false);
    }
  }

  return (
    <>
      <section className="panel">
        <label className="selector">
          対象月
          <input
            type="month"
            value={month}
            onChange={(event) => onMonth(event.target.value)}
          />
        </label>
        {tasks === null ? (
          <p role="status">
            発送タスクを取得できません。画面を更新してください。
          </p>
        ) : !rows.length ? (
          <p className="empty">対象月の発送タスクはありません。</p>
        ) : (
          <div className="inbox-scroll">
            <table className="inbox-table month-invoice-table">
              <thead>
                <tr>
                  <th>顧客番号</th>
                  <th>入金</th>
                  <th>請求書</th>
                  <th>領収書</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((task) => {
                  const hasInvoice = activeInvoices.has(task.customer_id);
                  function statusControl(
                    text: string,
                    operation: BillingDocumentAction,
                  ) {
                    const action = documentActions[operation];
                    return (
                      <div className="billing-document-status">
                        <span>{text}</span>
                        <button
                          type="button"
                          className="quiet"
                          aria-label={
                            "name" in action ? action.name : undefined
                          }
                          disabled={
                            busy ||
                            (!hasInvoice && !operation.startsWith("undo_"))
                          }
                          onClick={() => void onAction(task, operation)}
                        >
                          {action.label}
                        </button>
                      </div>
                    );
                  }
                  const invoice = shippingStatus(
                    task.invoice_sent_at,
                    "undo_invoice_sent",
                    "send_invoice",
                  );
                  const receipt = shippingStatus(
                    task.receipt_sent_at,
                    "undo_receipt_sent",
                    "send_receipt",
                  );
                  return (
                    <tr key={task.customer_id}>
                      <th scope="row">
                        {numbers.get(task.customer_id) ?? "顧客番号不明"}
                        {!hasInvoice && <small>有効な請求データなし</small>}
                      </th>
                      <td>
                        {task.paid_at
                          ? statusControl(
                              `確認済み ${shippingDate(task.paid_at)}`,
                              "undo_paid",
                            )
                          : statusControl("未確認", "paid")}
                      </td>
                      <td>
                        {task.invoice_requested
                          ? statusControl(invoice.text, invoice.operation)
                          : "—"}
                      </td>
                      <td>
                        {!task.receipt_requested
                          ? "—"
                          : !task.paid_at
                            ? "入金待ち"
                            : statusControl(receipt.text, receipt.operation)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <details className="panel">
        <summary>契約者の発送設定</summary>
        <form onSubmit={importCsv}>
          <label>
            Patch-workの発送設定CSV
            <input name="csv" type="file" accept=".csv,text/csv" required />
          </label>
          <button disabled={busy || reading}>発送設定を取り込む</button>
        </form>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {imported.length > 0 && (
          <div role="status">
            <p>
              更新 {imported.filter((row) => row.status === "updated").length}件
              ／ 変更なし{" "}
              {imported.filter((row) => row.status === "unchanged").length}件 ／
              スキップ{" "}
              {imported.filter((row) => row.status === "skipped").length}件
            </p>
            <ul>
              {imported
                .filter((row) => row.status === "skipped")
                .map((row) => (
                  <li key={row.row_number}>
                    {row.row_number}行目 ／ {row.customer_number} ／{" "}
                    {row.reason}
                  </li>
                ))}
            </ul>
          </div>
        )}
        <div className="inbox-scroll shipping-preferences-table">
          <table className="inbox-table month-invoice-table">
            <thead>
              <tr>
                <th>顧客番号</th>
                <th>請求書の発送</th>
                <th>領収書の発送</th>
              </tr>
            </thead>
            <tbody>
              {customers
                .filter((customer) => !customer.deleted_at)
                .map((customer) => (
                  <tr key={customer.id}>
                    <th scope="row">{numbers.get(customer.id)}</th>
                    <td>{customer.mail_invoice ? "要" : "不要"}</td>
                    <td>{customer.mail_receipt ? "要" : "不要"}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </>
  );
}
