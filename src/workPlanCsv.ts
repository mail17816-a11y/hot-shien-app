import {
  csvFields,
  propertyCsvMaxRows,
  type PropertyCsvResult,
  type PropertyCsvRow,
} from "./propertyCsv.ts";

const columns = [
  "customer_number",
  "property_number",
  "effective_from",
  "revision",
  "patrol",
  "mail_photo",
  "mail_forward",
  "light_work_units",
] as const;

export type WorkPlanCsvRow = PropertyCsvRow &
  Record<(typeof columns)[number], string>;
export type WorkPlanCsvResult = PropertyCsvResult & { effective_from: string };

export function parseWorkPlanCsv(text: string) {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  const header = csvFields(lines[0] ?? "", columns.length);
  if (!header || columns.some((name, index) => name !== header[index])) {
    throw new Error(
      "Patch-workの「作業予定CSVを出力」で作成したCSVを選んでください。",
    );
  }
  const data = lines
    .slice(1)
    .map((line, index) => ({ line, row_number: index + 2 }))
    .filter(({ line }) => line.trim() !== "");
  if (!data.length) throw new Error("CSVに作業予定がありません。");
  if (data.length > propertyCsvMaxRows)
    throw new Error(`一度に取り込めるのは${propertyCsvMaxRows}行までです。`);
  const rows: WorkPlanCsvRow[] = [];
  const skipped: WorkPlanCsvResult[] = [];
  for (const { line, row_number } of data) {
    const values = csvFields(line, columns.length);
    if (values) {
      const row = Object.fromEntries(
        columns.map((name, index) => [name, values[index]]),
      ) as Record<(typeof columns)[number], string>;
      rows.push({ ...row, row_number });
    } else {
      skipped.push({
        row_number,
        customer_number: "",
        property_number: "",
        effective_from: "",
        status: "skipped",
        reason: "作業予定CSVの列数または引用符が不正です。",
      });
    }
  }
  return { rows, skipped };
}

export type WorkPlanVersion = {
  property_id: string;
  customer_id: string;
  effective_from: string;
  patrol: string;
  mail_photo: string;
  mail_forward: string;
  light_work_units: number[];
};
