export type BillingCsvVersion = 1 | 2;
export type BillingQuantity = {
  quantity?: number | null;
  quantity_unit?: "visit" | "work_unit" | "month" | null;
  unit_price_yen?: number | null;
};

export type BillingCsvLine = BillingQuantity & {
  id: string;
  invoice_id: string;
  property_number: string;
  category: "subscription" | "expense";
  item: string;
  amount_yen: number;
  expense_id: string | null;
  billing_invoices: {
    period: string;
    status: "draft" | "published";
    customer: { customer_number: string | null };
  };
};

const columns = [
  "schema_version",
  "exported_at",
  "customer_number",
  "billing_month",
  "web_invoice_id",
  "web_invoice_status",
  "web_line_id",
  "property_number",
  "category",
  "item",
  "amount_yen",
  "web_expense_id",
];

function csvCell(value: string | number) {
  const cell = String(value);
  return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

export function buildBillingCsv(
  lines: BillingCsvLine[],
  total: number | null,
  exportedAt: string,
  version: BillingCsvVersion = 1,
) {
  if (!lines.length)
    throw new Error(
      "出力できる請求明細がありません。画面を更新して確認してください。",
    );
  if (lines.length !== total)
    throw new Error(
      "請求明細を全件取得できなかったため、CSVを出力できませんでした。",
    );

  const invoice = lines[0].billing_invoices;
  const customerNumber = invoice.customer.customer_number;
  if (!customerNumber)
    throw new Error("顧客番号が未登録のため、CSVを出力できません。");
  const month = invoice.period.slice(0, 7);
  return serializeBillingCsv(
    lines,
    `patch-work-billing-${customerNumber}-${month}.csv`,
    exportedAt,
    version,
  );
}

export function buildMonthlyBillingCsv(
  lines: BillingCsvLine[],
  month: string,
  exportedAt: string,
  version: BillingCsvVersion = 1,
) {
  if (!lines.length)
    throw new Error("この月に出力できる請求明細がありません。");
  return serializeBillingCsv(
    lines,
    `patch-work-billing-all-${month}.csv`,
    exportedAt,
    version,
  );
}

function serializeBillingCsv(
  lines: BillingCsvLine[],
  filename: string,
  exportedAt: string,
  version: BillingCsvVersion,
) {
  const header =
    version === 2
      ? [...columns, "quantity", "quantity_unit", "unit_price_yen"]
      : columns;
  const rows = lines.map((line) => {
    const invoice = line.billing_invoices;
    const customerNumber = invoice.customer.customer_number;
    if (!customerNumber)
      throw new Error(
        "顧客番号が未登録の請求があるため、CSVを出力できません。",
      );
    // The importer removes one leading apostrophe from item in format version 1.
    const item = /^'|^[\t\r\n]|^\s*[=+\-@＝＋－＠]/u.test(line.item)
      ? `'${line.item}`
      : line.item;
    return [
      version,
      exportedAt,
      customerNumber,
      invoice.period.slice(0, 7),
      line.invoice_id,
      invoice.status,
      line.id,
      line.property_number,
      line.category,
      item,
      line.amount_yen,
      line.expense_id ?? "",
      ...(version === 2
        ? [
            line.quantity ?? "",
            line.quantity_unit ?? "",
            line.unit_price_yen ?? "",
          ]
        : []),
    ]
      .map(csvCell)
      .join(",");
  });
  return {
    filename: version === 2 ? filename.replace(/\.csv$/, "-v2.csv") : filename,
    content: `\uFEFF${[header.join(","), ...rows].join("\r\n")}\r\n`,
  };
}
