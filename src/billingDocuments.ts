import { normalizeLoginId } from "./login.ts";
import { csvFields, propertyCsvMaxRows } from "./propertyCsv.ts";

export type BillingDocumentKind = "invoice" | "receipt";
export type BillingDocumentAction =
  | "paid"
  | "send_invoice"
  | "send_receipt"
  | "undo_paid"
  | "undo_invoice_sent"
  | "undo_receipt_sent";

export type BillingDocumentTask = {
  customer_id: string;
  period: string;
  invoice_requested: boolean;
  receipt_requested: boolean;
  paid_at: string | null;
  invoice_sent_at: string | null;
  receipt_sent_at: string | null;
};

export type ShippingPreferenceRow = {
  row_number: number;
  customer_number: string;
  mail_invoice: boolean;
  mail_receipt: boolean;
};

export type ShippingImportResult = {
  row_number: number;
  customer_number: string;
  status: "updated" | "unchanged" | "skipped";
  reason: string | null;
};

export const billingDocumentLabels = { invoice: "請求書", receipt: "領収書" };

export function parseShippingPreferences(
  text: string,
): ShippingPreferenceRow[] {
  const [header, ...lines] = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  if (
    csvFields(header, 3)?.join(",") !==
    "customer_number,mail_invoice,mail_receipt"
  )
    throw new Error(
      "Patch-workから出力した請求書類の発送設定CSVを選んでください。",
    );

  const rows = lines.flatMap((line, index) => {
    if (!line.trim()) return [];
    const row_number = index + 2;
    const values = csvFields(line, 3);
    if (
      !values ||
      !values.slice(1).every((value) => value === "0" || value === "1")
    )
      throw new Error(`${row_number}行目の列数または発送設定が不正です。`);
    let customer_number: string;
    try {
      customer_number = normalizeLoginId(values[0]).toUpperCase();
    } catch {
      throw new Error(`${row_number}行目の顧客番号が不正です。`);
    }
    return [
      {
        row_number,
        customer_number,
        mail_invoice: values[1] === "1",
        mail_receipt: values[2] === "1",
      },
    ];
  });
  if (!rows.length || rows.length > propertyCsvMaxRows)
    throw new Error(`一度に取り込めるのは1〜${propertyCsvMaxRows}行です。`);
  return rows;
}
