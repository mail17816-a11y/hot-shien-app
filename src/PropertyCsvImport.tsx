import { useState } from "react";
import {
  parsePropertyCsv,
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

export default function PropertyCsvImport({
  busy,
  onImport,
}: {
  busy: boolean;
  onImport: (rows: PropertyCsvRow[]) => Promise<PropertyCsvResult[] | null>;
}) {
  const [file, setFile] = useState<ReturnType<typeof parsePropertyCsv> | null>(
    null,
  );
  const [results, setResults] = useState<PropertyCsvResult[] | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");

  const displayed = results ?? file?.skipped ?? [];
  const counts = { created: 0, updated: 0, unchanged: 0, skipped: 0 };
  for (const row of displayed) counts[row.status]++;

  return (
    <details className="property-registration">
      <summary>物件CSVの取り込み</summary>
      <p className="muted">
        顧客アカウントを先に作成し、Patch-workから出力した物件CSVを選びます。
        登録済み物件は、CSVの顧客番号に基づいて紐付け先を更新します。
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
          物件CSV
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
                setFile(parsePropertyCsv(await selected.text()));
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
          新規登録 {counts.created}件 ／ 紐付け更新 {counts.updated}件 ／
          変更なし {counts.unchanged}件 ／ スキップ {counts.skipped}件
        </p>
      )}
      {displayed.length > 0 && (
        <div className="inbox-scroll">
          <table className="inbox-table">
            <caption className="sr-only">物件CSVの行別結果</caption>
            <thead>
              <tr>
                <th scope="col">行</th>
                <th scope="col">顧客番号</th>
                <th scope="col">物件番号</th>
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
                  <td>{resultLabels[row.status]}</td>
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
