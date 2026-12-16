import { useMemo, useState } from "react";
import type { Profile, Property } from "./Timeline";
import {
  compareLedger,
  comparisonLabels,
  ledgerCsvMaxBytes,
  parseLedgerComparison,
} from "./ledgerComparison";

const pageSize = 50;
const categories = Object.entries(comparisonLabels) as [
  keyof typeof comparisonLabels,
  string,
][];

export default function LedgerComparisonPanel({
  people,
  properties,
  ready,
}: {
  people: Profile[];
  properties: Property[];
  ready: boolean;
}) {
  const [file, setFile] = useState<{
    name: string;
    ledger: ReturnType<typeof parseLedgerComparison>;
  } | null>(null);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const [filter, setFilter] = useState("differences");
  const [page, setPage] = useState(0);
  const rows = useMemo(
    () => (ready && file ? compareLedger(file.ledger, people, properties) : []),
    [file, people, properties, ready],
  );
  const visible = rows.filter(
    (row) =>
      filter === "all" ||
      row.findings.some((finding) =>
        filter === "differences" ? finding !== "matched" : finding === filter,
      ),
  );
  const currentPage = Math.min(
    page,
    Math.max(0, Math.ceil(visible.length / pageSize) - 1),
  );

  return (
    <details className="panel property-registration">
      <summary>Patch-work台帳との照合</summary>
      <p className="muted">
        顧客・物件の全件照合CSVを選ぶと、Webとの差分を確認できます。登録・更新には各CSV取り込みを使います。
      </p>
      <label>
        全件照合CSV
        <input
          type="file"
          accept=".csv,text/csv"
          disabled={reading || !ready}
          onChange={async (event) => {
            const selected = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (!selected) return;
            setFile(null);
            setError("");
            setPage(0);
            if (selected.size > ledgerCsvMaxBytes) {
              setError("CSVファイルは5MB以内にしてください。");
              return;
            }
            setReading(true);
            try {
              const text = new TextDecoder("utf-8", { fatal: true }).decode(
                await selected.arrayBuffer(),
              );
              setFile({
                name: selected.name,
                ledger: parseLedgerComparison(text),
              });
            } catch (error) {
              setError(
                error instanceof TypeError
                  ? "UTF-8の照合CSVを選んでください。"
                  : error instanceof Error
                    ? error.message
                    : "CSVを読み込めませんでした。",
              );
            } finally {
              setReading(false);
            }
          }}
        />
      </label>
      {!ready && <p role="status">Webの顧客・物件一覧を準備しています。</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {file && ready && (
        <>
          <p role="status">
            {file.name} ／ 表示対象 {visible.length} 件
          </p>
          <label>
            照合結果で絞り込む
            <select
              value={filter}
              onChange={(event) => {
                setFilter(event.target.value);
                setPage(0);
              }}
            >
              <option value="differences">差分のみ</option>
              <option value="all">すべて</option>
              {categories.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}（
                  {rows.filter((row) => row.findings.includes(value)).length}）
                </option>
              ))}
            </select>
          </label>
          {visible.length === 0 ? (
            <p>表示対象はありません。</p>
          ) : (
            <div className="inbox-scroll">
              <table className="inbox-table">
                <caption className="sr-only">
                  Patch-work台帳との照合結果
                </caption>
                <thead>
                  <tr>
                    <th scope="col">種別・番号</th>
                    <th scope="col">照合結果</th>
                    <th scope="col">台帳の状態・顧客番号</th>
                    <th scope="col">Webの状態・顧客番号</th>
                    <th scope="col">台帳の通常作業予定</th>
                  </tr>
                </thead>
                <tbody>
                  {visible
                    .slice(currentPage * pageSize, (currentPage + 1) * pageSize)
                    .map((row) => (
                      <tr key={row.key}>
                        <th scope="row">
                          {row.type === "customer" ? "顧客" : "物件"}{" "}
                          {row.number || "—"}
                          {row.line > 0 && <small>CSV {row.line}行目</small>}
                        </th>
                        <td>
                          {row.findings
                            .map((finding) => comparisonLabels[finding])
                            .join("、")}
                        </td>
                        <td>
                          {row.localState || "—"}
                          {row.localCustomer && (
                            <small>{row.localCustomer}</small>
                          )}
                        </td>
                        <td>
                          {row.webState || "—"}
                          {row.webCustomer && <small>{row.webCustomer}</small>}
                        </td>
                        <td>
                          {row.plan ? (
                            <details>
                              <summary>
                                {row.plan.start
                                  ? row.plan.start + " から"
                                  : "適用開始月なし"}
                              </summary>
                              <ul>
                                {row.plan.months.map((month, index) => {
                                  const labels = [
                                    month.patrol && "巡回点検",
                                    month.photo && "郵便物画像報告",
                                    month.forward && "郵便物転送",
                                    month.units > 0 &&
                                      `軽作業 ${month.units}単位`,
                                  ].filter(Boolean);
                                  return (
                                    <li key={index}>
                                      {index + 1}月{" "}
                                      {labels.join("、") || "予定なし"}
                                    </li>
                                  );
                                })}
                              </ul>
                            </details>
                          ) : (
                            "—"
                          )}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          {visible.length > pageSize && (
            <div className="user-actions">
              <button
                type="button"
                disabled={currentPage === 0}
                onClick={() => setPage(currentPage - 1)}
              >
                前へ
              </button>
              <span>
                {currentPage + 1} / {Math.ceil(visible.length / pageSize)}
              </span>
              <button
                type="button"
                disabled={(currentPage + 1) * pageSize >= visible.length}
                onClick={() => setPage(currentPage + 1)}
              >
                次へ
              </button>
            </div>
          )}
        </>
      )}
    </details>
  );
}
