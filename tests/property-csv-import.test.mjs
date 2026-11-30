import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { parsePropertyCsv } from "../src/propertyCsv.ts";

test("Patch-workのCSVを正規化し、問題のある行を行番号付きで分ける", () => {
  const csv =
    '\uFEFFcustomer_number,property_number\r\n"uabc123","pdef456"\r\n\r\n' +
    "UNKNOWN,PUNKNOWN\nUABC123,PSAME\nuabc123,psame\n顧客番号,PINVALID\nUABC123,PWRONG,extra\n";
  const { rows, skipped } = parsePropertyCsv(csv);
  assert.deepEqual(rows, [
    { row_number: 2, customer_number: "UABC123", property_number: "PDEF456" },
    { row_number: 4, customer_number: "UNKNOWN", property_number: "PUNKNOWN" },
  ]);
  assert.deepEqual(
    skipped.map((row) => row.row_number),
    [5, 6, 7, 8],
  );
  assert.match(skipped[0].reason, /複数/);
  assert.match(skipped[2].reason, /顧客番号/);
  assert.match(skipped[3].reason, /列数/);
  assert.throws(
    () => parsePropertyCsv("property_number,customer_number\nA,B"),
    /先頭行/,
  );
  assert.throws(
    () => parsePropertyCsv('customer_number,property_number\n"ABC\nA,B'),
    /引用符/,
  );
});

test("管理者のCSVで物件を登録・移管し、報告と写真への権限を現在の顧客へ切り替える", async () => {
  const db = new PGlite();
  const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
  const admin = id(1),
    worker = id(2),
    oldOwner = id(3),
    newOwner = id(4),
    stopped = id(5);
  const property = id(8),
    report = id(9),
    invoice = id(10);
  const path = `${report}/test.png`;
  const migration = async (name) =>
    db.exec(
      await readFile(
        new URL(`../supabase/migrations/${name}`, import.meta.url),
        "utf8",
      ),
    );

  async function as(user, task, iat = 2000000000) {
    await db.exec(`begin;set local role authenticated;
      set local request.jwt.claim.sub='${user}';set local request.jwt.claims='{"iat":${iat}}';`);
    try {
      const result = await task();
      await db.exec("commit");
      return result;
    } catch (error) {
      await db.exec("rollback");
      throw error;
    }
  }
  const importRows = (rows) =>
    db.query("select * from public.import_property_csv($1::jsonb)", [
      JSON.stringify(rows),
    ]);

  try {
    await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
      create schema auth;grant usage on schema auth to authenticated;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)$$;
      create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
      create function storage.foldername(text) returns text[] language sql immutable as $$select string_to_array($1,'/')$$;`);
    await migration("001_initial.sql");
    await migration("002_property_messages.sql");
    for (const [uuid, number] of [
      [admin, "admin"],
      [worker, "worker"],
      [oldOwner, "uold001"],
      [newOwner, "unew002"],
      [stopped, "ustp003"],
    ])
      await db.query("insert into auth.users(id,email) values($1,$2)", [
        uuid,
        `${number}@example.com`,
      ]);
    await db.query("update public.profiles set role='admin' where id=$1", [
      admin,
    ]);
    await db.query("update public.profiles set role='worker' where id=$1", [
      worker,
    ]);

    for (const name of [
      "003_identifier_only.sql",
      "20261018110758_admin_user_management.sql",
      "20261018230614_report_expenses.sql",
      "20261018232719_customer_contract_billing.sql",
      "20261019090103_withdraw_billing_invoice.sql",
      "20261020094003_flexible_billing_cycles.sql",
      "20261020100826_customer_report_expenses.sql",
      "20261028224011_expense_corrections.sql",
      "20261028225758_patrol_inspection_reports.sql",
      "20261125060550_monthly_service_billing.sql",
      "20261130044042_property_csv_import.sql",
    ])
      await migration(name);

    await db.exec(
      "grant usage on schema storage to authenticated; alter table storage.objects enable row level security; grant select on storage.objects to authenticated;",
    );
    await db.query("update public.profiles set active=false where id=$1", [
      stopped,
    ]);
    await db.query(
      "update public.profiles set auth_valid_after=100 where id=$1",
      [admin],
    );
    await db.query(
      "insert into public.properties(id,customer_id,property_number) values($1,$2,'POLD001')",
      [property, oldOwner],
    );
    await db.query(
      `insert into public.reports(id,property_id,author_id,kind,body,performed_on,photo_paths,published_at)
      values($1,$2,$3,'定期巡回','架空の実施報告','2026-11-01',array[$4],now())`,
      [report, property, worker, path],
    );
    await db.query(
      "insert into storage.objects(bucket_id,name) values('report-photos',$1)",
      [path],
    );
    await db.query(
      "insert into public.billing_invoices(id,customer_id,period,status,published_at) values($1,$2,'2026-11-01','published',now())",
      [invoice, oldOwner],
    );

    const rows = [
      {
        row_number: 2,
        customer_number: " unew002 ",
        property_number: "pold001",
      },
      {
        row_number: 3,
        customer_number: "UN ew002",
        property_number: "PBAD001",
      },
      { row_number: 4, customer_number: "UNEW002", property_number: "PNEW002" },
      {
        row_number: 5,
        customer_number: "MISSING",
        property_number: "POLD001-MISSING",
      },
      {
        row_number: 6,
        customer_number: "USTP003",
        property_number: "PSTOPPED",
      },
      {
        row_number: 7,
        customer_number: "UOLD001",
        property_number: "PDUPLICATE",
      },
      {
        row_number: 8,
        customer_number: "UNEW002",
        property_number: "pduplicate",
      },
    ];
    await assert.rejects(
      as(worker, () => importRows(rows)),
      /管理者権限/,
    );
    await assert.rejects(
      as(newOwner, () => importRows(rows)),
      /管理者権限/,
    );
    await assert.rejects(
      as(admin, () => importRows(rows), 99),
      /管理者権限/,
    );
    await assert.rejects(
      as(admin, () => importRows({})),
      /形式/,
    );
    const readVisible = () =>
      db.query(`select
      (select count(*)::int from public.reports) reports,
      (select count(*)::int from storage.objects) photos,
      (select count(*)::int from public.billing_invoices) invoices`);
    assert.deepEqual((await as(oldOwner, readVisible)).rows, [
      { reports: 1, photos: 1, invoices: 1 },
    ]);
    assert.deepEqual((await as(newOwner, readVisible)).rows, [
      { reports: 0, photos: 0, invoices: 0 },
    ]);

    const result = (await as(admin, () => importRows(rows))).rows;
    assert.deepEqual(
      result.map((row) => row.status),
      [
        "updated",
        "skipped",
        "created",
        "skipped",
        "skipped",
        "skipped",
        "skipped",
      ],
    );
    assert.match(result[3].reason, /見つかりません/);
    assert.match(result[4].reason, /停止/);
    assert.match(result[5].reason, /複数/);
    assert.deepEqual(
      (
        await db.query(
          "select id,customer_id from public.properties where property_number='POLD001'",
        )
      ).rows,
      [{ id: property, customer_id: newOwner }],
    );
    assert.deepEqual((await as(oldOwner, readVisible)).rows, [
      { reports: 0, photos: 0, invoices: 1 },
    ]);
    assert.deepEqual((await as(newOwner, readVisible)).rows, [
      { reports: 1, photos: 1, invoices: 0 },
    ]);
    assert.equal(
      (await db.query("select count(*)::int n from public.properties")).rows[0]
        .n,
      2,
    );
    assert.deepEqual(
      (await as(admin, () => importRows(rows))).rows.map((row) => row.status),
      [
        "unchanged",
        "skipped",
        "unchanged",
        "skipped",
        "skipped",
        "skipped",
        "skipped",
      ],
    );
  } finally {
    await db.close();
  }
});
