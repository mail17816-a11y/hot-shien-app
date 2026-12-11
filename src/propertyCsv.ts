import { normalizeLoginId, normalizePropertyNumber } from "./login.ts";

export const propertyCsvMaxRows = 1000;
export const propertyCsvMaxBytes = 256 * 1024;

export type PropertyCsvRow = {
  row_number: number;
  customer_number: string;
  property_number: string;
};
export type PropertyCsvResult = PropertyCsvRow & {
  status: "created" | "updated" | "unchanged" | "skipped";
  reason: string | null;
};

export function csvFields(line: string, expected: number): string[] | null {
  const columns = line.split(",");
  if (columns.length !== expected) return null;
  const values = columns.map((column) => {
    const value = column.trim();
    if (!value.includes('"')) return value;
    return /^"([^"]*)"$/.exec(value)?.[1].trim() ?? null;
  });
  return values.every((value) => value !== null) ? values : null;
}

export function parsePropertyCsv(text: string) {
  const physicalLines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const header = csvFields(physicalLines[0] ?? "", 2);
  if (header?.[0] !== "customer_number" || header[1] !== "property_number") {
    throw new Error(
      "CSVの先頭行は customer_number,property_number にしてください。",
    );
  }
  const dataLines = physicalLines
    .map((line, index) => ({ line, row_number: index + 1 }))
    .slice(1)
    .filter(({ line }) => line.trim() !== "");
  if (dataLines.length === 0) throw new Error("CSVに物件の行がありません。");
  if (dataLines.length > propertyCsvMaxRows) {
    throw new Error(`一度に取り込めるのは${propertyCsvMaxRows}行までです。`);
  }

  const candidates = dataLines.map(({ line, row_number }) => {
    const values = csvFields(line, 2);
    if (!values && (line.match(/"/g)?.length ?? 0) % 2 !== 0) {
      throw new Error(
        `${row_number}行目の引用符が不正です。番号欄に改行は入力できません。`,
      );
    }
    let customer_number = "";
    let property_number = "";
    if (values) {
      try {
        customer_number = normalizeLoginId(values[0]).toUpperCase();
      } catch {
        /* Invalid identifier. */
      }
      try {
        property_number = normalizePropertyNumber(values[1]);
      } catch {
        /* Invalid identifier. */
      }
    }
    return { row_number, customer_number, property_number, values };
  });
  const occurrences = new Map<string, number>();
  for (const { property_number } of candidates) {
    if (property_number)
      occurrences.set(
        property_number,
        (occurrences.get(property_number) ?? 0) + 1,
      );
  }

  const rows: PropertyCsvRow[] = [];
  const skipped: PropertyCsvResult[] = [];
  for (const { values, ...row } of candidates) {
    const reason = !values
      ? "列数が2列ではありません。"
      : !row.customer_number
        ? "顧客番号の形式が不正です。"
        : !row.property_number
          ? "物件番号の形式が不正です。"
          : (occurrences.get(row.property_number) ?? 0) > 1
            ? "CSV内で同じ物件番号が複数指定されています。"
            : null;
    if (reason) skipped.push({ ...row, status: "skipped", reason });
    else rows.push(row);
  }
  return { rows, skipped };
}
