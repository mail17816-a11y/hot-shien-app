import { useState } from "react";
import {
  propertyCsvMaxBytes,
  type PropertyCsvResult,
  type PropertyCsvRow,
} from "./propertyCsv";

const resultLabels = {
  created: "新規登録",
  updated: "紐付け更新",
  unchanged: "変更なし",
  skipped: "スキップ",
} as const;

export default function PropertyCsvImport<
  Row extends PropertyCsvRow,
  Result extends PropertyCsvResult,
>({
  busy,
  onImport,
  parse,
  workPlan = false,
}: {
  busy: boolean;
  onImport: (rows: Row[]) => Promise<Result[] | null>;
  parse: (text: string) => { rows: Row[]; skipped: Result[] };
  workPlan?: boolean;
}) {
  const [file, setFile] = useState<ReturnType<typeof parse> | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");

  const displayed = results ?? file?.skipped ?? [];
  const counts = { created: 0, updated: 0, unchanged: 0, skipped: 0 };
  for (const row of displayed) counts[row.status]++;
  const name = workPlan ? "作業予定CSV" : "物件CSV";

  return (
    <details className="panel property-registration">
      <summary>{name}の取り込み</summary>
      <p className="muted">
        {workPlan
          ? "顧客・物件をWebに登録してから、Patch-workの作業予定CSVを取り込みます。適用開始月から毎年同じ予定が使われます。"
          : "顧客アカウントを先に作成し、Patch-workから出力した物件CSVを選びます。登録済み物件は、CSVの顧客番号に基づいて紐付け先を更新します。"}
      </p>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || reading || results || !file?.rows.length) return;
          const imported = await onImport(file.rows);
          if (imported)
            setResults(
              [...imported, ...file.skipped].sort(
                (a, b) => a.row_number - b.row_number,
              ),
            );
        }}
      >
        <label>
          {name}
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={busy || reading}
            onChange={async (event) => {
              const selected = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              setFile(null);
              setResults(null);
              setError("");
              if (!selected) return;
              if (selected.size > propertyCsvMaxBytes) {
                setError("CSVファイルは256KB以内にしてください。");
                return;
              }
              setReading(true);
              try {
                setFile(parse(await selected.text()));
              } catch (error) {
                setError(
                  error instanceof Error
                    ? error.message
                    : "CSVファイルを読み込めませんでした。",
                );
              } finally {
                setReading(false);
              }
            }}
          />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {file && !results && (
          <p role="status">
            取り込み対象 {file.rows.length}件 ／ スキップ {file.skipped.length}
            件
          </p>
        )}
        <button disabled={busy || reading || !file?.rows.length || !!results}>
          CSVを取り込む
        </button>
      </form>
      {results && (
        <p role="status">
          {workPlan ? "反映" : "紐付け更新"} {counts.updated}件 ／
          {!workPlan && <> 新規登録 {counts.created}件 ／ </>}
          変更なし {counts.unchanged}件 ／ スキップ {counts.skipped}件
        </p>
      )}
      {displayed.length > 0 && (
        <div className="inbox-scroll">
          <table className="inbox-table">
            <caption className="sr-only">{name}の行別結果</caption>
            <thead>
              <tr>
                <th scope="col">行</th>
                <th scope="col">顧客番号</th>
                <th scope="col">物件番号</th>
                {workPlan && <th scope="col">適用開始月</th>}
                <th scope="col">結果</th>
                <th scope="col">理由</th>
              </tr>
            </thead>
            <tbody>
              {displayed.map((row) => (
                <tr key={row.row_number}>
                  <td>{row.row_number}</td>
                  <td>{row.customer_number || "—"}</td>
                  <td>{row.property_number || "—"}</td>
                  {workPlan && (
                    <td>
                      {"effective_from" in row &&
                      typeof row.effective_from === "string"
                        ? row.effective_from || "—"
                        : "—"}
                    </td>
                  )}
                  <td>
                    {workPlan && row.status === "updated"
                      ? "反映"
                      : resultLabels[row.status]}
                  </td>
                  <td>{row.reason || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
