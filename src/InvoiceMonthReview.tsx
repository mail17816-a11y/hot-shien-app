import { Fragment, useId, useRef, useState } from "react";
import { InvoiceDetails, yen, type Invoice, type InvoiceLine } from "./Billing";
import type { InvoiceLineCorrection } from "./ExpenseCorrectionHistory";
import type { Profile } from "./Timeline";
import type { BillingCsvVersion } from "./billingCsv";

export default function InvoiceMonthReview({
  month,
  users,
  invoices,
  lines,
  corrections,
  disabled,
  onWorking,
  onPublish,
  onExport,
  onCustomer,
}: {
  month: string;
  users: Profile[];
  invoices: Invoice[];
  lines: InvoiceLine[];
  corrections: InvoiceLineCorrection[];
  disabled: boolean;
  onWorking: (working: boolean) => void;
  onPublish: (month: string, invoiceIds: string[]) => Promise<void>;
  onExport: (month: string, format: BillingCsvVersion) => Promise<void>;
  onCustomer: (id: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState("");
  const [pending, setPending] = useState<"publish" | "export" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const detailId = useId();

  const customers = new Map(users.map((user) => [user.id, user]));
  const rows = invoices
    .filter(
      (invoice) =>
        invoice.period.slice(0, 7) === month && invoice.status !== "cancelled",
    )
    .map((invoice) => ({
      invoice,
      customerNumber:
        customers.get(invoice.customer_id)?.customer_number ?? "顧客番号未設定",
    }))
    .sort((left, right) =>
      left.customerNumber.localeCompare(right.customerNumber, "ja", {
        numeric: true,
      }),
    );
  const lineGroups = new Map<string, InvoiceLine[]>();
  const monthlyIds = new Set(rows.map(({ invoice }) => invoice.id));
  for (const line of lines) {
    if (!monthlyIds.has(line.invoice_id)) continue;
    const group = lineGroups.get(line.invoice_id);
    if (group) group.push(line);
    else lineGroups.set(line.invoice_id, [line]);
  }
  const draftIds = rows
    .filter(({ invoice }) => invoice.status === "draft")
    .map(({ invoice }) => invoice.id);
  const selectedIds = draftIds.filter((id) => selected.includes(id));

  async function run(
    operation: "publish" | "export",
    format: BillingCsvVersion = 1,
  ) {
    if (disabled || pending) return;
    setPending(operation);
    onWorking(true);
    setError("");
    setNotice("");
    try {
      if (operation === "publish") {
        await onPublish(month, selectedIds);
        setSelected([]);
        setNotice(selectedIds.length + "件の請求を顧客に公開しました。");
      } else {
        await onExport(month, format);
      }
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "処理に失敗しました。",
      );
    } finally {
      if (operation === "publish") dialog.current?.close();
      setPending(null);
      onWorking(false);
    }
  }

  return (
    <section className="panel month-billing-review">
      <h2>対象月の請求一覧</h2>
      {rows.length === 0 ? (
        <p className="empty">対象月の下書き・公開済み請求はありません。</p>
      ) : (
        <>
          <p>
            下書き {draftIds.length}件 ／ 公開済み{" "}
            {rows.length - draftIds.length}件
          </p>
          {draftIds.length > 0 && (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={selectedIds.length === draftIds.length}
                disabled={disabled}
                onChange={(event) =>
                  setSelected(event.target.checked ? draftIds : [])
                }
              />
              下書きをすべて選択
            </label>
          )}
          <div className="inbox-scroll">
            <table className="inbox-table month-invoice-table">
              <caption className="sr-only">対象月の請求</caption>
              <thead>
                <tr>
                  <th scope="col">公開対象</th>
                  <th scope="col">顧客番号</th>
                  <th scope="col">状態</th>
                  <th scope="col">実費</th>
                  <th scope="col">合計</th>
                  <th scope="col">確認</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ invoice, customerNumber }) => {
                  const invoiceLines = lineGroups.get(invoice.id) ?? [];
                  const total = invoiceLines.reduce(
                    (sum, line) => sum + line.amount_yen,
                    0,
                  );
                  const expense = invoiceLines.reduce(
                    (sum, line) =>
                      sum + (line.category === "expense" ? line.amount_yen : 0),
                    0,
                  );
                  const open = expanded === invoice.id;
                  const canManage = customers.has(invoice.customer_id);
                  return (
                    <Fragment key={invoice.id}>
                      <tr>
                        <td>
                          {invoice.status === "draft" && (
                            <input
                              type="checkbox"
                              aria-label={customerNumber + "を公開対象にする"}
                              checked={selected.includes(invoice.id)}
                              disabled={disabled}
                              onChange={(event) =>
                                setSelected(
                                  event.target.checked
                                    ? [...selected, invoice.id]
                                    : selected.filter(
                                        (id) => id !== invoice.id,
                                      ),
                                )
                              }
                            />
                          )}
                        </td>
                        <th scope="row">{customerNumber}</th>
                        <td>
                          <span className="tag">
                            {invoice.status === "draft" ? "下書き" : "公開済み"}
                          </span>
                        </td>
                        <td>{yen(expense)}</td>
                        <td>
                          <strong>{yen(total)}</strong>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="quiet"
                            aria-expanded={open}
                            aria-label={
                              customerNumber +
                              (open ? "の明細を閉じる" : "の明細を確認")
                            }
                            aria-controls={open ? detailId : undefined}
                            onClick={() => setExpanded(open ? "" : invoice.id)}
                          >
                            {open ? "明細を閉じる" : "明細を確認"}
                          </button>
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={6} id={detailId}>
                            <InvoiceDetails
                              invoice={invoice}
                              lines={invoiceLines}
                              corrections={corrections}
                            />
                            {canManage && (
                              <div className="user-actions">
                                <button
                                  type="button"
                                  className="quiet"
                                  disabled={disabled}
                                  onClick={() =>
                                    onCustomer(invoice.customer_id)
                                  }
                                >
                                  顧客別請求を開く
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="user-actions">
            <button
              type="button"
              disabled={disabled || selectedIds.length === 0}
              onClick={() => dialog.current?.showModal()}
            >
              選択した {selectedIds.length}件を一括公開
            </button>
            <button
              type="button"
              className="quiet"
              disabled={disabled}
              onClick={() => void run("export")}
            >
              対象月のCSVを一括出力
            </button>
            <button
              type="button"
              className="quiet"
              disabled={disabled}
              onClick={() => void run("export", 2)}
            >
              対象月のCSVを一括出力（数量・単価付き）
            </button>
          </div>
          <small>CSVには対象月の下書きと公開済みの請求が含まれます。</small>
        </>
      )}
      {pending === "export" && <p role="status">CSVを出力しています…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <dialog
        ref={dialog}
        className="report-preview-dialog"
        aria-labelledby={titleId}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <h2 id={titleId}>一括公開の確認</h2>
        <p>
          {month}分の下書き {selectedIds.length}件を顧客に公開します。
        </p>
        <div className="user-actions">
          <button
            type="button"
            className="quiet"
            disabled={disabled}
            onClick={() => dialog.current?.close()}
          >
            戻る
          </button>
          <button
            type="button"
            disabled={disabled || selectedIds.length === 0}
            onClick={() => void run("publish")}
          >
            確認して一括公開
          </button>
        </div>
        {pending === "publish" && <p role="status">公開しています…</p>}
      </dialog>
    </section>
  );
}
