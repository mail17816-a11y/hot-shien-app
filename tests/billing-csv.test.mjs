import assert from "node:assert/strict";
import test from "node:test";
import { buildBillingCsv, buildMonthlyBillingCsv } from "../src/billingCsv.ts";

const exportedAt = "2026-11-30T02:03:04.000Z";
const line = {
  id: "line-1",
  invoice_id: "invoice-1",
  property_number: "P00012",
  category: "subscription",
  item: '巡回,「外周」 "A"\n確認',
  amount_yen: 1200,
  expense_id: null,
  billing_invoices: {
    period: "2026-11-01",
    status: "draft",
    customer: { customer_number: "00025" },
  },
};

test("monthly CSV keeps each customer's number, invoice ID and state", () => {
  const { filename, content } = buildMonthlyBillingCsv(
    [
      { ...line, item: "作業分" },
      {
        ...line,
        id: "line-2",
        invoice_id: "invoice-2",
        item: "送料",
        category: "expense",
        billing_invoices: {
          ...line.billing_invoices,
          status: "published",
          customer: { customer_number: "00026" },
        },
      },
    ],
    "2026-11",
    exportedAt,
  );
  assert.equal(filename, "patch-work-billing-all-2026-11.csv");
  assert.match(content, /,00025,2026-11,invoice-1,draft,line-1,/);
  assert.match(content, /,00026,2026-11,invoice-2,published,line-2,/);
  assert.equal(content.split("\r\n").length, 4);
});

test("exports a customer and month with separate work and expense rows", () => {
  const { filename, content } = buildBillingCsv(
    [
      line,
      {
        ...line,
        id: "line-2",
        category: "expense",
        item: "郵送料",
        amount_yen: 430,
        expense_id: "expense-1",
      },
    ],
    2,
    exportedAt,
  );
  assert.equal(filename, "patch-work-billing-00025-2026-11.csv");
  assert.equal(
    content,
    [
      "\uFEFFschema_version,exported_at,customer_number,billing_month,web_invoice_id,web_invoice_status,web_line_id,property_number,category,item,amount_yen,web_expense_id",
      `1,${exportedAt},00025,2026-11,invoice-1,draft,line-1,P00012,subscription,"巡回,「外周」 ""A""\n確認",1200,`,
      `1,${exportedAt},00025,2026-11,invoice-1,draft,line-2,P00012,expense,郵送料,430,expense-1`,
      "",
    ].join("\r\n"),
  );
});

test("escapes spreadsheet formulas and original leading apostrophes reversibly", () => {
  for (const item of [
    "=1+2",
    "  +1",
    "-1",
    "@SUM(A1)",
    "＝1",
    "\t文字",
    "'材料費",
  ]) {
    const { content } = buildBillingCsv(
      [
        {
          ...line,
          item,
          billing_invoices: { ...line.billing_invoices, status: "published" },
        },
      ],
      1,
      exportedAt,
    );
    assert.ok(
      content.includes(`,published,line-1,P00012,subscription,'${item},1200,`),
    );
  }
});

test("refuses empty or incomplete invoices and invoices without a customer number", () => {
  assert.throws(
    () => buildBillingCsv([], 0, exportedAt),
    /出力できる請求明細がありません/,
  );
  assert.throws(
    () => buildBillingCsv([line], 2, exportedAt),
    /全件取得できなかった/,
  );
  assert.throws(
    () => buildBillingCsv([line], null, exportedAt),
    /全件取得できなかった/,
  );
  assert.throws(
    () =>
      buildBillingCsv(
        [
          {
            ...line,
            billing_invoices: {
              ...line.billing_invoices,
              customer: { customer_number: null },
            },
          },
        ],
        1,
        exportedAt,
      ),
    /顧客番号が未登録/,
  );
});

test("quantity CSV includes recorded quantity, unit and unit price for recalculation", () => {
  const work = {
    ...line,
    item: "軽作業",
    amount_yen: 15000,
    quantity: 5,
    quantity_unit: "work_unit",
    unit_price_yen: 3000,
  };
  const expense = {
    ...line,
    id: "line-2",
    category: "expense",
    item: "郵送料",
    amount_yen: 430,
    expense_id: "expense-1",
  };
  const { filename, content } = buildBillingCsv(
    [work, expense],
    2,
    exportedAt,
    2,
  );
  assert.equal(filename, "patch-work-billing-00025-2026-11-v2.csv");
  assert.match(
    content,
    /web_expense_id,quantity,quantity_unit,unit_price_yen\r\n2,/,
  );
  assert.match(content, /,軽作業,15000,,5,work_unit,3000\r\n/);
  assert.match(content, /,郵送料,430,expense-1,,,\r\n/);
  assert.doesNotMatch(
    buildBillingCsv([work], 1, exportedAt).content,
    /quantity_unit/,
  );
  assert.match(
    buildMonthlyBillingCsv([work], "2026-11", exportedAt, 2).content,
    /,15000,,5,work_unit,3000\r\n/,
  );
});
