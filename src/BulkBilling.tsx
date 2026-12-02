import { useId, useLayoutEffect, useRef, useState } from "react";
import { tokyoDate } from "./plannedWork";

type ExpenseSnapshot = {
  id: string;
  item: string;
  amount_yen: number;
};
type Candidate = {
  customer_id: string;
  customer_number: string;
  has_work: boolean;
  status: "ready" | "existing_draft" | "existing_published" | "no_items";
  expenses: (ExpenseSnapshot & {
    property_number: string;
    performed_on: string;
  })[];
};
export type BulkBillingRequest = {
  customer_id: string;
  expenses: ExpenseSnapshot[];
};
export type BulkBillingResult = {
  customer_id: string;
  status: "created" | "skipped" | "failed" | "unknown";
  reason: string | null;
};
const excludedReasons = {
  existing_draft: "既存の下書きがあります",
  existing_published: "公開済みの請求があります",
  no_items: "請求対象の作業・実費がありません",
};

export default function BulkBilling({
  busy,
  onPreview,
  onCreate,
  onExport,
}: {
  busy: boolean;
  onPreview: (month: string) => Promise<Candidate[]>;
  onCreate: (
    month: string,
    customers: BulkBillingRequest[],
  ) => Promise<BulkBillingResult[]>;
  onExport: (month: string) => Promise<void>;
}) {
  const [month, setMonth] = useState(() => tokyoDate().slice(0, 7));
  const [preview, setPreview] = useState<Candidate[] | null>(null);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<
    (BulkBillingResult & { customer_number: string })[] | null
  >(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    if (preview && !dialog.current?.open) dialog.current?.showModal();
    if (!preview && dialog.current?.open) dialog.current.close();
  }, [preview]);

  const candidates = (preview ?? []).filter((row) => row.status === "ready");
  const excludedIds = new Set(excluded);
  const requests = candidates.flatMap((row) => {
    const expenses = row.expenses.filter(
      (expense) => !excludedIds.has(expense.id),
    );
    return row.has_work || expenses.length
      ? [{ customer_id: row.customer_id, expenses }]
      : [];
  });
  const requestedIds = new Set(requests.map((request) => request.customer_id));
  const skipped = (preview ?? []).filter(
    (row) => !requestedIds.has(row.customer_id),
  );
  const selectedExpenses = requests.flatMap((row) => row.expenses);
  const expenseTotal = selectedExpenses.reduce(
    (sum, expense) => sum + expense.amount_yen,
    0,
  );
  const disabled = busy || working;

  async function run(task: () => Promise<void>) {
    setError("");
    setWorking(true);
    try {
      await task();
    } catch (error) {
      setError(error instanceof Error ? error.message : "処理に失敗しました。");
    } finally {
      setWorking(false);
    }
  }

  async function createDrafts() {
    if (!preview || !requests.length || disabled) return;
    await run(async () => {
      const submitted = requests.map(({ customer_id, expenses }) => ({
        customer_id,
        expenses: expenses.map(({ id, item, amount_yen }) => ({
          id,
          item,
          amount_yen,
        })),
      }));
      const created = await onCreate(month, submitted);
      const outcomes = new Map(created.map((row) => [row.customer_id, row]));
      setResults(
        preview.map((row) => ({
          ...(outcomes.get(row.customer_id) ?? {
            customer_id: row.customer_id,
            status: "skipped",
            reason:
              row.status === "ready"
                ? "今回含める実費がありません"
                : excludedReasons[row.status],
          }),
          customer_number: row.customer_number,
        })),
      );
      setPreview(null);
    });
  }

  return (
    <section className="panel">
      <h2>月別の請求一括処理</h2>
      <label>
        一括処理の対象月
        <input
          type="month"
          value={month}
          disabled={disabled}
          onChange={(event) => {
            setMonth(event.target.value);
            setError("");
            setResults(null);
          }}
        />
      </label>
      <div className="user-actions">
        <button
          type="button"
          disabled={disabled || !month}
          onClick={() =>
            void run(async () => {
              const rows = await onPreview(month);
              setExcluded([]);
              setPreview(rows);
            })
          }
        >
          下書きを一括作成
        </button>
        <button
          type="button"
          className="quiet"
          disabled={disabled || !month}
          onClick={() => void run(() => onExport(month))}
        >
          対象月のCSVを一括出力
        </button>
      </div>
      {working && !preview && <p role="status">処理中です…</p>}
      {error && !preview && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {results && (
        <>
          <p role="status">
            作成 {results.filter((row) => row.status === "created").length}件 ／
            対象外 {results.filter((row) => row.status === "skipped").length}件
            ／ 要確認{" "}
            {
              results.filter(
                (row) => row.status === "failed" || row.status === "unknown",
              ).length
            }
            件
          </p>
          <details open>
            <summary>顧客ごとの処理結果</summary>
            <ul>
              {results.map((row) => (
                <li key={row.customer_id}>
                  {row.customer_number} ／{" "}
                  {row.reason ?? "下書きを作成しました"}
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      <dialog
        ref={dialog}
        className="report-preview-dialog bulk-billing-review"
        aria-labelledby={titleId}
        onCancel={(event) => {
          event.preventDefault();
          if (!disabled) setPreview(null);
        }}
      >
        {preview && (
          <>
            <h2 id={titleId}>一括作成前の確認</h2>
            <p role="status">
              {month}分 ／ 作成対象 {requests.length}顧客 ／ 実費{" "}
              {selectedExpenses.length}件・
              {expenseTotal.toLocaleString("ja-JP")}円
            </p>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <fieldset disabled={disabled}>
              {candidates.some((row) => row.expenses.length) && (
                <>
                  <p>今回見送る実費はチェックを外してください。</p>
                  <div className="user-actions">
                    <button
                      type="button"
                      className="quiet"
                      onClick={() =>
                        setExcluded(
                          candidates.flatMap((row) =>
                            row.expenses.map((expense) => expense.id),
                          ),
                        )
                      }
                    >
                      実費をすべて外す
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => setExcluded([])}
                    >
                      実費をすべて含める
                    </button>
                  </div>
                  {candidates
                    .filter((row) => row.expenses.length)
                    .map((row) => (
                      <details key={row.customer_id}>
                        <summary>
                          {row.customer_number} ／ 実費{" "}
                          {
                            row.expenses.filter(
                              (expense) => !excludedIds.has(expense.id),
                            ).length
                          }
                          件を含める
                        </summary>
                        {row.expenses.map((expense) => (
                          <label key={expense.id} className="checkbox-label">
                            <input
                              type="checkbox"
                              checked={!excludedIds.has(expense.id)}
                              onChange={(event) =>
                                setExcluded((previous) =>
                                  event.target.checked
                                    ? previous.filter((id) => id !== expense.id)
                                    : [...previous, expense.id],
                                )
                              }
                            />
                            {expense.property_number} ／ {expense.performed_on}{" "}
                            ／ {expense.item} ／{" "}
                            {expense.amount_yen.toLocaleString("ja-JP")}円
                          </label>
                        ))}
                      </details>
                    ))}
                </>
              )}
              {skipped.length > 0 && (
                <details>
                  <summary>作成対象外 {skipped.length}件</summary>
                  <ul>
                    {skipped.map((row) => (
                      <li key={row.customer_id}>
                        {row.customer_number} ／{" "}
                        {row.status === "ready"
                          ? "今回含める実費がありません"
                          : excludedReasons[row.status]}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <div className="user-actions">
                <button
                  type="button"
                  className="quiet"
                  onClick={() => setPreview(null)}
                >
                  戻る
                </button>
                <button
                  type="button"
                  disabled={!requests.length}
                  onClick={() => void createDrafts()}
                >
                  この内容で下書きを作成
                </button>
              </div>
            </fieldset>
            {working && <p role="status">下書きを作成しています…</p>}
          </>
        )}
      </dialog>
    </section>
  );
}
