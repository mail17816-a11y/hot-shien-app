import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { parseWorkPlanCsv } from "../src/workPlanCsv.ts";

test("保存済みの月別予定・公開済み実施報告・共通料金で請求する", async () => {
  const db = new PGlite();
  const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
  const admin = id(1),
    customer = id(2),
    property = id(3),
    other = id(4),
    otherProperty = id(5),
    worker = id(6);
  const directory = new URL("../supabase/migrations/", import.meta.url);
  const splitMailMigration = "20261201070643_split_mail_service_rates.sql";
  const renameMailMigration = "20261201071916_rename_mail_image_report.sql";
  const workUnitsMigration = "20261202055800_report_work_units.sql";
  const workPlanMigration = "20261210032150_patch_work_recurring_schedule.sql";
  const quantitiesMigration = "20261217031358_billing_actual_quantities.sql";
  const pricingMigration = "20261217035859_pricing_configuration.sql";
  const extraWorkMigration = "20261217043639_approved_extra_work.sql";
  const ownershipMigration = "20261221025823_report_customer_ownership.sql";
  const mediaMigration = "20261224035940_inspection_related_photos.sql";
  const documentMigration = "20261221062031_billing_document_requests.sql";
  const undoDocumentMigration =
    "20261224023147_billing_document_status_undo.sql";
  async function as(user, fn) {
    await db.exec(`begin; set local role authenticated;
      set local request.jwt.claim.sub='${user}';
      set local request.jwt.claims='{"iat":2000000000}';`);
    try {
      const result = await fn();
      await db.exec("commit");
      return result;
    } catch (error) {
      await db.exec("rollback");
      throw error;
    }
  }
  const action = async (user, kind, data) =>
    as(
      user,
      async () =>
        (
          await db.query("select public.billing_action($1,$2) as id", [
            kind,
            JSON.stringify(data),
          ])
        ).rows[0].id,
    );
  const fullYear = Array.from({ length: 12 }, (_, index) => index + 1);
  const octoberOff = fullYear.filter((month) => month !== 10);
  const schedule = (service_code, months = fullYear) => ({
    customer_id: customer,
    property_id: property,
    service_code,
    year: 2026,
    months,
  });
  const rate = (service_code, amount_yen, effective_from = "2026-01-01") =>
    action(admin, "rate", { service_code, amount_yen, effective_from });
  const invoice = (period) =>
    action(admin, "invoice", {
      customer_id: customer,
      period,
      expense_ids: [],
    });
  const lines = async (invoiceId) =>
    (
      await db.query(
        "select item, amount_yen from public.billing_lines where invoice_id=$1 order by item",
        [invoiceId],
      )
    ).rows;

  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; grant usage on schema auth to authenticated;
      create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}')$$;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
      create function storage.foldername(text) returns text[] language sql immutable as $$select string_to_array($1,'/')$$;`);
    for (const file of (await readdir(directory))
      .filter(
        (name) =>
          name.endsWith(".sql") &&
          name !== splitMailMigration &&
          name !== renameMailMigration &&
          name !== workUnitsMigration &&
          name !== workPlanMigration &&
          name !== quantitiesMigration &&
          name !== pricingMigration &&
          name !== extraWorkMigration &&
          name !== ownershipMigration &&
          name !== documentMigration &&
          name !== undoDocumentMigration &&
          name !== mediaMigration,
      )
      .sort()) {
      if (file === "003_identifier_only.sql") {
        await db.query(
          "insert into auth.users(id,email) values ($1,'admin@example.com'),($2,'customer@example.com'),($3,'other@example.com'),($4,'worker@example.com')",
          [admin, customer, other, worker],
        );
        await db.query("update public.profiles set role='admin' where id=$1", [
          admin,
        ]);
        await db.query("update public.profiles set role='worker' where id=$1", [
          worker,
        ]);
      }
      await db.exec(await readFile(new URL(file, directory), "utf8"));
    }
    await db.query(
      "insert into public.properties(id,customer_id,property_number) values($1,$2,'P1'),($3,$4,'P2')",
      [property, customer, otherProperty, other],
    );

    await assert.rejects(
      action(customer, "contract", schedule("system")),
      /管理者権限/,
    );
    await assert.rejects(
      action(customer, "rate", { service_code: "system" }),
      /管理者権限/,
    );
    await assert.rejects(
      action(admin, "contract", schedule("system", [13])),
      /1〜12月/,
    );
    await action(admin, "contract", schedule("system"));
    const work = await action(admin, "contract", schedule("light_work"));
    await action(admin, "contract", schedule("patrol"));
    await action(admin, "contract", schedule("mail"));
    await assert.rejects(invoice("2026-10-01"), /共通料金が未登録/);
    assert.equal(
      (await db.query("select count(*)::int n from public.billing_invoices"))
        .rows[0].n,
      0,
    );

    await rate("system", 500);
    await rate("system", 600, "2026-11-01");
    await rate("light_work", 3000);
    await rate("patrol", 3000);
    await rate("mail", 200);
    await as(customer, async () => {
      for (const table of [
        "service_schedule_months",
        "service_schedule_changes",
        "service_rates",
      ]) {
        assert.equal(
          (await db.query(`select * from public.${table}`)).rows.length,
          0,
        );
      }
    });

    await action(admin, "contract", {
      ...schedule("light_work", octoberOff),
      id: work,
      expected_months: fullYear,
    });
    await assert.rejects(
      action(admin, "contract", {
        ...schedule("light_work"),
        id: work,
        expected_months: fullYear,
      }),
      /再読み込み/,
    );
    const changes = (
      await db.query(
        "select period::text, old_planned, new_planned, changed_by from public.service_schedule_changes",
      )
    ).rows;
    assert.deepEqual(changes, [
      {
        period: "2026-10-01",
        old_planned: true,
        new_planned: false,
        changed_by: admin,
      },
    ]);
    assert.deepEqual(
      (
        await db.query(
          "select normal_months from public.customer_contracts where id=$1",
          [work],
        )
      ).rows[0].normal_months,
      fullYear,
    );

    for (const [prop, kind, day, state, status] of [
      [property, "除草・清掃", "2026-10-03", "completed", "published"],
      [property, "定期巡回", "2026-10-03", "completed", "draft"],
      [property, "郵便物対応", "2026-10-04", "not_performed", "published"],
      [otherProperty, "定期巡回", "2026-10-04", "completed", "published"],
      [property, "除草・清掃", "2026-11-05", "completed", "published"],
      [property, "除草・清掃", "2026-11-10", "completed", "published"],
      [property, "定期巡回", "2026-11-10", "completed", "published"],
    ]) {
      await db.query(
        `insert into public.reports(property_id,author_id,kind,body,performed_on,work_status,publication_status,published_at,not_performed_reason)
          values($1,$2,$3,'報告',$4,$5,$6,case when $6='published' then now() end,case when $5='not_performed' then '雨天' else '' end)`,
        [prop, admin, kind, day, state, status],
      );
    }

    const october = await invoice("2026-10-01");
    assert.deepEqual(await lines(october), [
      { item: "システム利用料", amount_yen: 500 },
    ]);
    const november = await invoice("2026-11-01");
    assert.deepEqual(
      (await lines(november))
        .map((line) => line.amount_yen)
        .sort((a, b) => a - b),
      [600, 3000, 3000],
    );
    await action(admin, "publish", { id: october });
    await rate("system", 800);
    assert.deepEqual(await lines(october), [
      { item: "システム利用料", amount_yen: 500 },
    ]);
    assert.equal(await invoice("2026-11-01"), november);

    await action(admin, "publish", { id: november });
    const novemberLines = await lines(november);
    assert.ok(novemberLines.some(({ item }) => item === "除草・清掃"));
    await db.exec(
      await readFile(new URL(splitMailMigration, directory), "utf8"),
    );
    assert.deepEqual(await lines(november), novemberLines);
    assert.equal(
      (
        await db.query(
          "select item from public.customer_contracts where id=$1",
          [work],
        )
      ).rows[0].item,
      "除草・清掃等",
    );

    await action(admin, "contract", schedule("mail_photo", [12]));
    await action(admin, "contract", schedule("mail_forward", [12]));
    await rate("mail_photo", 100);
    await rate("mail_forward", 250);
    const report = (
      kind,
      reportId,
      status = "published",
      expectedKind = kind,
      attributes = {},
    ) =>
      as(admin, async () => {
        const { rows } = await db.query(
          "select public.save_patrol_report($1::jsonb, '[]'::jsonb) as report",
          [
            JSON.stringify({
              id: reportId,
              property_id: property,
              kind,
              body: "検証用の作業報告",
              performed_on: "2026-12-02",
              publication_status: status,
              work_status: "completed",
              photo_paths: [],
              results: [],
              ...attributes,
            }),
          ],
        );
        assert.equal(rows[0].report.kind, expectedKind);
        return rows[0].report;
      });
    await report("除草・清掃", id(40));
    await report("郵便物写真報告", id(41));
    await report("郵便物転送", id(42), "draft");

    const december = await invoice("2026-12-01");
    const amounts = async () =>
      (await lines(december))
        .map(({ amount_yen }) => amount_yen)
        .sort((a, b) => a - b);
    assert.deepEqual(await amounts(), [100, 600, 3000]);

    await report("除草・清掃等", id(43));
    await report("郵便物転送", id(44));
    assert.equal(await invoice("2026-12-01"), december);
    assert.deepEqual(await amounts(), [100, 250, 600, 3000]);
    const workSchedule = (user, month) =>
      as(
        user,
        async () =>
          (
            await db.query(
              "select * from public.staff_work_schedule($1) order by service_code",
              [month],
            )
          ).rows,
      );
    const decemberSchedule = await workSchedule(admin, "2026-12-01");
    assert.deepEqual(
      decemberSchedule.map((row) => row.service_code),
      ["light_work", "mail", "mail_forward", "mail_photo", "patrol"],
    );
    assert.deepEqual(
      await workSchedule(worker, "2026-12-01"),
      decemberSchedule,
    );
    assert.deepEqual(Object.keys(decemberSchedule[0]).sort(), [
      "contract_id",
      "item",
      "property_id",
      "property_number",
      "service_code",
    ]);
    assert.ok(
      !(await workSchedule(worker, "2026-10-01")).some(
        (row) => row.service_code === "light_work",
      ),
    );
    await assert.rejects(
      workSchedule(customer, "2026-12-01"),
      /作業予定を閲覧できません/,
    );
    await assert.rejects(
      workSchedule(worker, "2026-12-02"),
      /対象月を指定してください/,
    );
    await as(worker, async () =>
      assert.deepEqual(
        (await db.query("select * from public.service_rates")).rows,
        [],
      ),
    );
    assert.deepEqual(
      (await lines(december)).map(({ item }) => item).sort(),
      ["システム利用料", "郵便物写真報告", "郵便物転送", "除草・清掃等"].sort(),
    );

    const originalLines = await lines(december);
    await db.exec(
      await readFile(new URL(renameMailMigration, directory), "utf8"),
    );
    assert.equal(
      (await db.query("select kind from public.reports where id=$1", [id(41)]))
        .rows[0].kind,
      "郵便物画像報告",
    );
    assert.deepEqual(await lines(december), originalLines);
    assert.equal(await invoice("2026-12-01"), december);
    assert.deepEqual(await amounts(), [100, 250, 600, 3000]);
    assert.ok(
      (await lines(december)).some(({ item }) => item === "郵便物画像報告"),
    );
    await report("郵便物画像報告", id(45));
    await report("郵便物写真報告", id(46), "draft", "郵便物画像報告");
    await db.exec(
      await readFile(new URL(workUnitsMigration, directory), "utf8"),
    );
    assert.equal(
      (
        await db.query("select work_units from public.reports where id=$1", [
          id(43),
        ])
      ).rows[0].work_units,
      null,
    );
    assert.equal(
      (
        await report("除草・清掃等", id(47), "draft", "除草・清掃等", {
          work_units: 3,
        })
      ).work_units,
      3,
    );
    const corrected = await report(
      "除草・清掃等",
      id(47),
      "published",
      "除草・清掃等",
      {
        revision: 1,
        reason: "実績を確認",
        work_units: 4,
      },
    );
    assert.equal(corrected.work_units, 4);
    const history = await db.query(
      "select after_values from public.report_revisions where report_id=$1",
      [id(47)],
    );
    assert.equal(history.rows[0].after_values.work_units, 4);
    for (const work_units of [0, 1.25, 2_147_483_648, null])
      await assert.rejects(
        report("除草・清掃等", id(48), "draft", "除草・清掃等", { work_units }),
        /実績単位数/,
      );
    await assert.rejects(
      report("郵便物転送", id(49), "draft", "郵便物転送", { work_units: 2 }),
      /実績単位数/,
    );
    assert.equal(await invoice("2026-12-01"), december);
    assert.deepEqual(await amounts(), [100, 250, 600, 3000]);
    const month = "2026-12-01";
    const bulkPreview = (user, period = month) =>
      as(
        user,
        async () =>
          (
            await db.query(
              "select public.preview_monthly_billing($1) as data",
              [period],
            )
          ).rows[0].data,
      );
    const bulkCreate = (user, rows, period = month) =>
      as(
        user,
        async () =>
          (
            await db.query(
              "select public.create_monthly_billing_drafts($1,$2) as data",
              [period, JSON.stringify(rows)],
            )
          ).rows[0].data,
      );
    const bulkExport = (user) =>
      as(
        user,
        async () =>
          (
            await db.query("select public.export_monthly_billing($1) as data", [
              month,
            ])
          ).rows[0].data,
      );
    await db.query(
      "insert into public.reports(id,property_id,author_id,kind,body,performed_on,publication_status,published_at) values ($1,$2,$3,'郵便物転送','実費の検証','2026-11-02','published',now()),($4,$2,$3,'郵便物転送','未公開の実費','2026-12-02','draft',null)",
      [id(70), otherProperty, admin, id(71)],
    );
    await db.query(
      "insert into public.report_expenses(id,report_id,item,amount_yen) values ($1,$2,'送料',300),($3,$2,'資材費',200),($4,$5,'下書きの実費',100)",
      [id(72), id(70), id(73), id(74), id(71)],
    );
    await assert.rejects(bulkPreview(worker), /管理者権限/);
    await assert.rejects(
      bulkCreate(customer, [{ customer_id: customer, expenses: [] }]),
      /管理者権限/,
    );
    await assert.rejects(bulkExport(customer), /管理者権限/);
    assert.equal(
      (await bulkPreview(admin, "2026-11-01")).find(
        (row) => row.customer_id === customer,
      ).status,
      "existing_published",
    );
    const preview = await bulkPreview(admin);
    const otherCandidate = preview.find((row) => row.customer_id === other);
    assert.equal(
      preview.find((row) => row.customer_id === customer).status,
      "existing_draft",
    );
    assert.equal(otherCandidate.status, "ready");
    assert.deepEqual(
      otherCandidate.expenses.map((expense) => expense.id),
      [id(72), id(73)],
    );

    const savedDecember = await lines(december);
    const selected = otherCandidate.expenses[0];
    const stale = await bulkCreate(admin, [
      {
        customer_id: other,
        expenses: [{ ...selected, amount_yen: selected.amount_yen + 1 }],
      },
    ]);
    assert.equal(stale[0].status, "failed");
    assert.match(stale[0].reason, /実費が変更/);
    const results = await bulkCreate(admin, [
      { customer_id: customer, expenses: [] },
      { customer_id: id(99), expenses: [] },
      { customer_id: other, expenses: [selected] },
    ]);
    assert.deepEqual(
      results.map((row) => row.status),
      ["skipped", "failed", "created"],
    );
    assert.deepEqual(await lines(december), savedDecember);
    assert.deepEqual(await lines(results[2].invoice_id), [
      { item: "送料", amount_yen: 300 },
    ]);
    assert.equal(
      (
        await db.query(
          "select billed_at from public.report_expenses where id=$1",
          [id(73)],
        )
      ).rows[0].billed_at,
      null,
    );
    const retry = await bulkCreate(admin, [
      { customer_id: other, expenses: [otherCandidate.expenses[1]] },
    ]);
    assert.equal(retry[0].status, "skipped");
    assert.deepEqual(await lines(results[2].invoice_id), [
      { item: "送料", amount_yen: 300 },
    ]);
    const exported = await bulkExport(admin);
    assert.deepEqual(
      [
        ...new Set(
          exported.map(
            (line) => line.billing_invoices.customer.customer_number,
          ),
        ),
      ],
      ["CUSTOMER", "OTHER"],
    );
    assert.ok(
      exported.every(
        (line) =>
          line.billing_invoices.status === "draft" &&
          line.billing_invoices.period === month,
      ),
    );
    const otherDecember = results[2].invoice_id;
    const bulkPublish = (user, ids, period = month) =>
      as(
        user,
        async () =>
          (
            await db.query(
              "select public.publish_monthly_billing($1,$2) as count",
              [period, ids],
            )
          ).rows[0].count,
      );
    await assert.rejects(bulkPublish(worker, [december]), /管理者権限/);
    await assert.rejects(bulkPublish(customer, [december]), /管理者権限/);
    await assert.rejects(bulkPublish(admin, []), /公開対象の請求/);
    await assert.rejects(
      bulkPublish(admin, [december, december]),
      /公開対象の請求/,
    );
    await assert.rejects(
      bulkPublish(admin, [december, id(99)]),
      /状態が変わりました/,
    );
    await assert.rejects(
      bulkPublish(admin, [december], "2026-11-01"),
      /状態が変わりました/,
    );
    assert.ok(
      (await bulkExport(admin)).every(
        (line) => line.billing_invoices.status === "draft",
      ),
    );
    assert.equal(await bulkPublish(admin, [december, otherDecember]), 2);
    assert.ok(
      (await bulkExport(admin)).every(
        (line) => line.billing_invoices.status === "published",
      ),
    );
    await assert.rejects(bulkPublish(admin, [december]), /状態が変わりました/);
    assert.deepEqual(await lines(december), savedDecember);
    const customerDecember = await as(
      customer,
      async () =>
        (
          await db.query(
            "select id from public.billing_invoices where period=$1",
            [month],
          )
        ).rows,
    );
    assert.deepEqual(customerDecember, [{ id: december }]);

    await db.query("update public.properties set customer_id=$1 where id=$2", [
      other,
      property,
    ]);
    assert.deepEqual(await workSchedule(worker, "2026-12-01"), []);
    await db.query("update public.profiles set active=false where id=$1", [
      worker,
    ]);
    await assert.rejects(
      workSchedule(worker, "2026-12-01"),
      /作業予定を閲覧できません/,
    );

    await db.exec(
      await readFile(new URL(workPlanMigration, directory), "utf8"),
    );
    await db.query("update public.properties set customer_id=$1 where id=$2", [
      customer,
      property,
    ]);
    await db.query("update public.profiles set active=true where id=$1", [
      worker,
    ]);
    const beforeWorkPlan = await workSchedule(worker, "2026-12-01");
    const importPlan = (user, rows) =>
      as(
        user,
        async () =>
          (
            await db.query("select * from public.import_work_plan_csv($1)", [
              JSON.stringify(rows),
            ])
          ).rows,
      );
    const { rows: workPlanRows } = parseWorkPlanCsv(
      "\uFEFFcustomer_number,property_number,effective_from,revision,patrol,mail_photo,mail_forward,light_work_units\r\n" +
        "CUSTOMER,P1,2027-01,100,000000000000,110000000000,100000000000,2|0|0|0|0|0|0|0|0|0|0|0\r\n",
    );
    const [january] = workPlanRows;
    const february = {
      ...january,
      effective_from: "2027-02",
      revision: "200",
      row_number: 3,
      mail_photo: "000000000000",
      mail_forward: "010000000000",
      light_work_units: "0|3|0|0|0|0|0|0|0|0|0|0",
    };
    await assert.rejects(importPlan(worker, [january]), /管理者権限/);
    assert.equal(
      (await importPlan(admin, [{ ...january, customer_number: "OTHER" }]))[0]
        .status,
      "skipped",
    );
    assert.deepEqual(
      (await importPlan(admin, [january, february])).map((row) => row.status),
      ["updated", "updated"],
    );
    assert.equal((await importPlan(admin, [january]))[0].status, "unchanged");
    assert.equal(
      (await importPlan(admin, [{ ...january, revision: "99" }]))[0].status,
      "skipped",
    );
    await assert.rejects(
      action(admin, "contract", schedule("patrol")),
      /Patch-workで更新/,
    );
    assert.deepEqual(await workSchedule(worker, "2026-12-01"), beforeWorkPlan);
    const workCodes = async (date) =>
      (await workSchedule(worker, date)).map((row) => row.service_code);
    assert.deepEqual(await workCodes("2027-01-01"), [
      "light_work",
      "mail_forward",
      "mail_photo",
    ]);
    assert.deepEqual(await workCodes("2027-02-01"), [
      "light_work",
      "mail_forward",
    ]);
    assert.deepEqual(await workCodes("2028-02-01"), [
      "light_work",
      "mail_forward",
    ]);
    assert.match(
      (await workSchedule(worker, "2027-02-01"))[0].item,
      /予定 3 単位/,
    );
    const candidate = async (date) =>
      (await bulkPreview(admin, date)).find(
        (row) => row.customer_id === customer,
      );
    assert.equal((await candidate("2027-02-01")).has_work, false);
    await assert.rejects(
      invoice("2027-02-01"),
      /請求対象の契約・実費がありません/,
    );
    await db.query(
      `insert into public.reports(property_id,author_id,kind,body,performed_on,work_status,publication_status,published_at)
       values ($1,$2,'郵便物転送','検証','2027-02-08','completed','published',now()),
              ($1,$2,'郵便物画像報告','検証','2027-02-08','completed','published',now())`,
      [property, worker],
    );
    assert.equal((await candidate("2027-02-01")).has_work, true);
    assert.deepEqual(
      (await lines(await invoice("2027-02-01"))).map((line) => line.item),
      ["郵便物転送"],
    );
    assert.deepEqual(await lines(december), savedDecember);
    await db.exec(
      await readFile(new URL(quantitiesMigration, directory), "utf8"),
    );
    await db.query(
      `insert into public.reports(id,property_id,author_id,kind,body,performed_on,work_status,publication_status,published_at,work_units)
       values ($3,$1,$2,'除草・清掃等','検証','2027-01-08','completed','published',now(),2),
              ($4,$1,$2,'除草・清掃等','検証','2027-01-09','completed','published',now(),null),
              ($5,$1,$2,'除草・清掃等','検証','2027-01-09','completed','draft',null,9),
              ($6,$1,$2,'郵便物画像報告','検証','2027-01-08','completed','published',now(),null),
              ($7,$1,$2,'郵便物画像報告','検証','2027-01-09','completed','published',now(),null),
              ($8,$1,$2,'郵便物画像報告','検証','2027-01-09','not_performed','published',now(),null),
              ($9,$1,$2,'定期巡回','予定なし','2027-01-09','completed','published',now(),null)`,
      [property, worker, ...[81, 82, 83, 84, 85, 86, 87].map(id)],
    );
    await assert.rejects(invoice("2027-01-01"), /実績単位数を入力/);
    assert.equal(
      (
        await db.query(
          "select id from public.billing_invoices where period='2027-01-01'",
        )
      ).rows.length,
      0,
    );
    await db.query("update public.reports set work_units=3 where id=$1", [
      id(82),
    ]);
    const januaryInvoice = await invoice("2027-01-01");
    const exportJanuary = async () =>
      as(
        admin,
        async () =>
          (
            await db.query(
              "select public.export_monthly_billing('2027-01-01') as result",
            )
          ).rows[0].result,
      );
    const januaryLines = await exportJanuary();
    const januaryLightWork = januaryLines.find(
      (line) => line.quantity_unit === "work_unit",
    );
    const januaryMailPhoto = januaryLines.find(
      (line) => line.quantity_unit === "visit",
    );
    assert.equal(januaryLines.length, 2);
    assert.equal(januaryLightWork.quantity, 5);
    assert.equal(
      januaryLightWork.amount_yen,
      5 * januaryLightWork.unit_price_yen,
    );
    assert.equal(januaryMailPhoto.quantity, 2);
    assert.equal(
      januaryMailPhoto.amount_yen,
      2 * januaryMailPhoto.unit_price_yen,
    );
    await action(admin, "publish", { id: januaryInvoice });
    await db.query("update public.reports set work_units=4 where id=$1", [
      id(82),
    ]);
    assert.deepEqual(
      (await exportJanuary()).map((line) => line.amount_yen),
      januaryLines.map((line) => line.amount_yen),
    );
    assert.deepEqual(await lines(december), savedDecember);
    await db.query("update public.properties set customer_id=$1 where id=$2", [
      other,
      property,
    ]);
    assert.deepEqual(await workCodes("2027-02-01"), []);
    assert.equal((await importPlan(admin, [february]))[0].status, "skipped");
    assert.equal(
      (await importPlan(admin, [{ ...february, customer_number: "OTHER" }]))[0]
        .status,
      "updated",
    );
    assert.deepEqual(await workCodes("2027-02-01"), [
      "light_work",
      "mail_forward",
    ]);

    await db.exec(await readFile(new URL(pricingMigration, directory), "utf8"));
    await db.query("update public.properties set customer_id=$1 where id=$2", [
      customer,
      property,
    ]);
    const july = {
      ...january,
      effective_from: "2027-07",
      revision: "300",
      light_work_units: "0|0|0|0|0|0|3|0|0|0|0|0",
    };
    assert.equal((await importPlan(admin, [july]))[0].status, "updated");
    const charge = (code, basis_points) => ({
      code,
      basis_points,
      effective_from: "2027-07-01",
    });
    await assert.rejects(
      action(worker, "pricing_rate", charge("designated", 20000)),
      /管理者権限/,
    );
    await action(admin, "pricing_rate", charge("summer_7", 15000));
    await action(admin, "pricing_rate", charge("designated", 20000));
    await action(admin, "pricing_rate", charge("tax", 1000));
    await db.query(
      `insert into public.reports(property_id,author_id,kind,body,performed_on,work_status,publication_status,published_at,work_units,customer_designated_day)
       values ($1,$2,'除草・清掃等','検証','2027-07-08','completed','published',now(),2,true),
              ($1,$2,'除草・清掃等','検証','2027-07-09','completed','published',now(),1,false)`,
      [property, worker],
    );
    const julyId = await invoice("2027-07-01");
    const julyLines = (
      await db.query(
        "select item,quantity,unit_price_yen,amount_yen from public.billing_lines where invoice_id=$1 order by unit_price_yen",
        [julyId],
      )
    ).rows;
    assert.deepEqual(julyLines, [
      {
        item: "除草・清掃等（季節割増）",
        quantity: 1,
        unit_price_yen: 4500,
        amount_yen: 4500,
      },
      {
        item: "除草・清掃等（季節割増）（指定日割増）",
        quantity: 2,
        unit_price_yen: 9000,
        amount_yen: 18000,
      },
    ]);

    await db.exec(
      await readFile(new URL(extraWorkMigration, directory), "utf8"),
    );
    const extra = id(150);
    const forwarding = id(151);
    await db.query(
      `insert into public.work_requests(id,property_id,customer_id,kind,body,created_at)
       values ($1,$3,$4,'除草・清掃','追加作業','2026-01-01'),
              ($2,$3,$4,'郵便物転送','転送依頼','2026-01-01')`,
      [extra, forwarding, property, customer],
    );
    const quoteAction = (user, operation, data) =>
      as(user, () =>
        db.query("select public.manage_work_request_quote($1,$2)", [
          operation,
          JSON.stringify(data),
        ]),
      );
    const quote = {
      request_id: extra,
      revision: 0,
      scope: "北側",
      max_units: 2,
      amount_yen: 6800,
    };
    await assert.rejects(quoteAction(worker, "quote", quote), /権限/);
    await quoteAction(admin, "quote", quote);
    await assert.rejects(
      quoteAction(other, "approve", { request_id: extra, revision: 1 }),
      /見つかりません/,
    );
    await quoteAction(admin, "quote", {
      ...quote,
      revision: 1,
      amount_yen: 7000,
    });
    await assert.rejects(
      quoteAction(customer, "approve", { request_id: extra, revision: 1 }),
      /更新されています/,
    );
    await assert.rejects(
      report("除草・清掃等", id(152), "published", "除草・清掃等", {
        work_request_id: extra,
        work_units: 2,
        performed_on: "2027-07-11",
      }),
      /承認済み/,
    );
    await quoteAction(customer, "approve", { request_id: extra, revision: 2 });
    await assert.rejects(
      quoteAction(admin, "quote", { ...quote, revision: 3 }),
      /承認済み/,
    );
    await assert.rejects(
      report("除草・清掃等", id(152), "published", "除草・清掃等", {
        work_request_id: extra,
        work_units: 3,
        performed_on: "2027-07-11",
      }),
      /作業上限/,
    );
    await report("除草・清掃等", id(152), "published", "除草・清掃等", {
      work_request_id: extra,
      work_units: 2,
      performed_on: "2027-07-11",
    });
    await assert.rejects(
      report("除草・清掃等", id(153), "published", "除草・清掃等", {
        work_request_id: extra,
        work_units: 1,
        performed_on: "2027-07-11",
      }),
      /既に作業報告/,
    );
    for (let i = 0; i < 2; i++) {
      const rebuilt = await invoice("2027-07-01");
      const julyWithExtra = (await lines(rebuilt))
        .map((line) => line.amount_yen)
        .sort((a, b) => a - b);
      assert.deepEqual(julyWithExtra, [4500, 7000, 18000]);
    }
    await quoteAction(admin, "quote", {
      ...quote,
      request_id: forwarding,
      max_units: 1,
      amount_yen: 800,
    });
    await quoteAction(admin, "record", {
      request_id: forwarding,
      revision: 1,
      method: "phone",
      approved_at: "2026-01-02T10:00:00+09:00",
    });
    const savedMethods = (
      await db.query(
        "select approval_method from public.work_request_quotes order by request_id",
      )
    ).rows.map((row) => row.approval_method);
    assert.deepEqual(savedMethods, ["web", "phone"]);
    assert.equal((await candidate("2027-10-01")).has_work, false);
    await report("郵便物転送", id(154), "published", "郵便物転送", {
      work_request_id: forwarding,
      performed_on: "2027-10-02",
    });
    assert.equal((await candidate("2027-10-01")).has_work, true);
    const octoberId = await invoice("2027-10-01");
    assert.deepEqual(await lines(octoberId), [
      { item: "追加作業（郵便物転送）", amount_yen: 800 },
    ]);
    const octoberCsv = await as(
      admin,
      async () =>
        (
          await db.query(
            "select public.export_monthly_billing('2027-10-01') as result",
          )
        ).rows[0].result,
    );
    assert.equal(octoberCsv[0].category, "subscription");
    assert.equal(octoberCsv[0].amount_yen, 800);
    assert.equal(octoberCsv[0].quantity, null);
    assert.deepEqual(await lines(december), savedDecember);

    await db.exec(
      await readFile(new URL(ownershipMigration, directory), "utf8"),
    );
    await db.exec(`alter table storage.objects enable row level security;
      grant usage on schema storage to authenticated;
      grant select on storage.objects to authenticated;`);

    const legacy = id(40);
    const historical = id(161);
    const enteredLate = id(162);
    const subsequent = id(163);
    const hiddenDraft = id(164);
    const expense = id(165);
    const sameDayUnknown = id(166);
    const photo = `${historical}/historical`;
    const { today, yesterday, period } = (
      await db.query(`
        select d::text as today,(d-1)::text as yesterday,'2090-01-01' as period
        from (select (now() at time zone 'Asia/Tokyo')::date as d) as dates`)
    ).rows[0];
    assert.deepEqual(
      (
        await db.query(
          "select work_customer_id from public.reports where id=$1",
          [legacy],
        )
      ).rows,
      [{ work_customer_id: null }],
    );
    assert.deepEqual(
      (
        await db.query(
          "select work_customer_id from public.reports where id=$1",
          [id(152)],
        )
      ).rows,
      [{ work_customer_id: customer }],
    );
    await db.query(
      "update palette_private.property_customer_history set effective_from=($2::date::timestamp at time zone 'Asia/Tokyo') where property_id=$1",
      [property, yesterday],
    );
    await db.query(
      "insert into storage.objects(bucket_id,name) values('report-photos',$1)",
      [photo],
    );
    const originalReport = await report(
      "郵便物転送",
      historical,
      "published",
      "郵便物転送",
      {
        performed_on: yesterday,
        photo_paths: [photo],
      },
    );
    assert.equal(originalReport.work_customer_id, customer);
    await db.query(
      "insert into public.report_expenses(id,report_id,item,amount_yen) values($1,$2,'送料',420)",
      [expense, historical],
    );
    await db.query("update public.properties set customer_id=$2 where id=$1", [
      property,
      other,
    ]);
    const { startedAt } = (
      await db.query(
        'select effective_from::text as "startedAt" from palette_private.property_customer_history where property_id=$1 and customer_id=$2',
        [property, other],
      )
    ).rows[0];
    assert.equal(
      (
        await report("郵便物転送", enteredLate, "published", "郵便物転送", {
          performed_on: yesterday,
        })
      ).work_customer_id,
      customer,
    );
    assert.equal(
      (
        await report("郵便物転送", subsequent, "published", "郵便物転送", {
          performed_on: today,
          started_at: startedAt,
          finished_at: startedAt,
        })
      ).work_customer_id,
      other,
    );
    await report("郵便物転送", hiddenDraft, "draft", "郵便物転送", {
      performed_on: today,
      started_at: startedAt,
      finished_at: startedAt,
    });
    assert.equal(
      (
        await report("郵便物転送", sameDayUnknown, "published", "郵便物転送", {
          performed_on: today,
        })
      ).work_customer_id,
      null,
    );
    const scopedReports = async (user) =>
      as(
        user,
        async () =>
          (
            await db.query(
              "select id,work_property_number from public.reports where id=any($1::uuid[]) order by id",
              [
                [
                  legacy,
                  historical,
                  enteredLate,
                  subsequent,
                  hiddenDraft,
                  sameDayUnknown,
                ],
              ],
            )
          ).rows,
      );
    assert.deepEqual(await scopedReports(customer), [
      { id: historical, work_property_number: "P1" },
      { id: enteredLate, work_property_number: "P1" },
    ]);
    assert.deepEqual(await scopedReports(other), [
      { id: subsequent, work_property_number: "P1" },
    ]);
    for (const [user, count] of [
      [customer, 1],
      [other, 0],
    ]) {
      await as(user, async () => {
        assert.equal(
          (
            await db.query("select name from storage.objects where name=$1", [
              photo,
            ])
          ).rows.length,
          count,
        );
        assert.equal(
          (
            await db.query(
              "select id from public.report_expenses where id=$1",
              [expense],
            )
          ).rows.length,
          count,
        );
      });
    }
    const resolveCustomer = (user, target, owner) =>
      as(user, () =>
        db.query(
          "select public.resolve_report_customer($1,$2,'契約台帳で確認')",
          [target, owner],
        ),
      );
    await assert.rejects(
      resolveCustomer(worker, legacy, customer),
      /管理者権限/,
    );
    await assert.rejects(
      resolveCustomer(admin, historical, other),
      /未確認の報告/,
    );
    await resolveCustomer(admin, legacy, customer);
    assert.equal((await scopedReports(customer))[0].id, legacy);
    assert.equal(
      (
        await as(admin, () =>
          db.query(
            "select reason from public.report_revisions where report_id=$1 and not customer_visible",
            [legacy],
          ),
        )
      ).rows.at(-1).reason,
      "契約台帳で確認",
    );
    const afterTransfer = await bulkPreview(admin, period);
    assert.equal(
      afterTransfer.find((row) => row.customer_id === customer).expenses[0].id,
      expense,
    );
    assert.deepEqual(
      afterTransfer.find((row) => row.customer_id === other).expenses,
      [],
    );
    await assert.rejects(
      action(admin, "invoice", {
        customer_id: other,
        period,
        expense_ids: [expense],
      }),
      /別の顧客/,
    );
    const formerInvoice = await action(admin, "invoice", {
      customer_id: customer,
      period,
      expense_ids: [expense],
    });
    assert.deepEqual(await lines(formerInvoice), [
      { item: "送料", amount_yen: 420 },
    ]);
    await action(admin, "publish", { id: formerInvoice });

    await db.exec(
      await readFile(new URL(documentMigration, directory), "utf8"),
    );
    await db.exec(
      await readFile(new URL(undoDocumentMigration, directory), "utf8"),
    );
    const documentMonth = "2091-01-01";
    const anotherExpense = id(167);
    await db.query(
      "insert into public.report_expenses(id,report_id,item,amount_yen) values($1,$2,'転送料',500)",
      [anotherExpense, historical],
    );
    const importPreferences = (user, entries) =>
      as(
        user,
        async () =>
          (
            await db.query(
              "select public.import_billing_document_preferences($1) as result",
              [JSON.stringify(entries)],
            )
          ).rows[0].result,
      );
    const ownerNumber = (
      await db.query(
        "select customer_number from public.profiles where id=$1",
        [customer],
      )
    ).rows[0].customer_number;
    const settings = {
      row_number: 2,
      customer_number: ownerNumber,
      mail_invoice: true,
      mail_receipt: true,
    };
    await assert.rejects(importPreferences(worker, [settings]), /管理者権限/);
    assert.deepEqual(
      (
        await importPreferences(admin, [
          settings,
          { ...settings, row_number: 3, customer_number: "UNKNOWN" },
        ])
      ).map((r) => r.status),
      ["updated", "skipped"],
    );
    assert.deepEqual(
      (
        await importPreferences(admin, [
          settings,
          { ...settings, row_number: 3 },
        ])
      ).map((r) => r.status),
      ["skipped", "skipped"],
    );
    const documentExpense = (await bulkPreview(admin, documentMonth))
      .find((r) => r.customer_id === customer)
      .expenses.find((e) => e.id === anotherExpense);
    const [createdDocumentInvoice] = await bulkCreate(
      admin,
      [{ customer_id: customer, expenses: [documentExpense] }],
      documentMonth,
    );
    assert.equal(createdDocumentInvoice.status, "created");
    const documentInvoice = createdDocumentInvoice.invoice_id;
    const visibleTasks = (user) =>
      as(
        user,
        async () =>
          (
            await db.query(
              "select * from public.billing_document_tasks where period=$1",
              [documentMonth],
            )
          ).rows,
      );
    assert.deepEqual(await visibleTasks(customer), []);
    assert.deepEqual(await visibleTasks(worker), []);
    assert.equal((await visibleTasks(admin))[0].invoice_requested, true);
    assert.equal((await visibleTasks(admin))[0].receipt_requested, true);
    const documents = (user, operation) =>
      as(user, () =>
        db.query("select public.manage_billing_document_task($1,$2,$3)", [
          customer,
          documentMonth,
          operation,
        ]),
      );
    await assert.rejects(documents(customer, "paid"), /管理者権限/);
    await assert.rejects(documents(admin, "send_receipt"), /入金確認/);
    await documents(admin, "paid");
    await documents(admin, "send_receipt");
    const sent = await visibleTasks(admin);
    await importPreferences(admin, [
      { ...settings, mail_invoice: false, mail_receipt: false },
    ]);
    const rebuild = () =>
      action(admin, "invoice", {
        customer_id: customer,
        period: documentMonth,
        expense_ids: [anotherExpense],
      });
    assert.equal(await rebuild(), documentInvoice);
    assert.deepEqual(await visibleTasks(admin), sent);
    const requestDocument = (user, invoiceId, kind) =>
      as(user, () =>
        db.query("select public.request_billing_document($1,$2)", [
          invoiceId,
          kind,
        ]),
      );
    await assert.rejects(
      requestDocument(customer, documentInvoice, "invoice"),
      /見つかりません/,
    );
    await action(admin, "publish", { id: documentInvoice });
    await assert.rejects(
      requestDocument(other, documentInvoice, "invoice"),
      /見つかりません/,
    );
    await requestDocument(customer, documentInvoice, "receipt");
    await requestDocument(customer, documentInvoice, "receipt");
    assert.deepEqual(await visibleTasks(customer), sent);
    assert.deepEqual(await visibleTasks(other), []);
    await action(admin, "cancel", {
      id: documentInvoice,
      customer_id: customer,
    });
    assert.notEqual(await rebuild(), documentInvoice);
    assert.deepEqual(await visibleTasks(admin), sent);

    await assert.rejects(
      documents(customer, "undo_receipt_sent"),
      /管理者権限/,
    );
    await assert.rejects(documents(admin, "undo_paid"), /領収書の発送状況/);
    await documents(admin, "send_invoice");
    assert.ok((await visibleTasks(admin))[0].invoice_sent_at);
    await documents(admin, "undo_invoice_sent");
    assert.deepEqual(await visibleTasks(admin), sent);
    await documents(admin, "undo_receipt_sent");
    assert.deepEqual(await visibleTasks(admin), [
      { ...sent[0], receipt_sent_at: null },
    ]);
    await documents(admin, "undo_paid");
    await documents(admin, "undo_paid");
    assert.deepEqual(await visibleTasks(admin), [
      { ...sent[0], paid_at: null, receipt_sent_at: null },
    ]);
    await assert.rejects(documents(admin, "send_receipt"), /入金確認/);

    await requestDocument(customer, formerInvoice, "invoice");
    const optionalTask = (
      await as(customer, () =>
        db.query(
          "select invoice_requested,receipt_requested from public.billing_document_tasks where period=$1",
          [period],
        ),
      )
    ).rows[0];
    assert.deepEqual(optionalTask, {
      invoice_requested: true,
      receipt_requested: false,
    });

    await db.exec(await readFile(new URL(mediaMigration, directory), "utf8"));
    await db.exec(
      "alter table storage.objects add column metadata jsonb; grant delete on storage.objects to authenticated",
    );
    const photoReport = id(171);
    const fullPhotos = Array.from(
      { length: 16 },
      (_, i) => `${photoReport}/report-${i}`,
    );
    const relatedPhotos = Array.from(
      { length: 17 },
      (_, i) => `${photoReport}/related-${i}`,
    );
    const tooLarge = `${photoReport}/oversized`;
    await db.query(
      "insert into storage.objects(bucket_id,name,metadata) select 'report-photos', name, jsonb_build_object('size',case when name=$2 then 500001 else 500000 end) from unnest($1::text[]) name",
      [[...fullPhotos, ...relatedPhotos, tooLarge], tooLarge],
    );
    const checks = (
      await db.query(
        "select i.id as item_id, 'not_performed'::text as status, null::text as result, ''::text as memo, ''::text as reason from public.inspection_items i join public.inspection_subjects s on s.id=i.subject_id where s.template_version=(select max(template_version) from public.inspection_subjects) order by i.id",
      )
    ).rows;
    assert.ok(checks.length);
    const inspectionData = {
      performed_on: yesterday,
      work_status: "not_performed",
      not_performed_reason: "画像表示の確認",
    };
    const withRelated = (paths) => [
      { ...checks[0], related_photo_paths: paths },
      ...checks.slice(1),
    ];
    const savePhotos = (photo_paths, results, fields = {}) =>
      report("定期巡回", photoReport, "published", "定期巡回", {
        ...inspectionData,
        ...fields,
        photo_paths,
        results,
      });
    await assert.rejects(
      savePhotos(fullPhotos, withRelated(relatedPhotos)),
      /15枚/,
    );
    await assert.rejects(
      savePhotos(fullPhotos.slice(0, 15), withRelated([tooLarge])),
      /500KB/,
    );
    await assert.rejects(
      savePhotos(
        fullPhotos.slice(0, 15),
        withRelated([`${historical}/historical`]),
      ),
      /この報告/,
    );
    const allPhotos = fullPhotos.slice(0, 15);
    const createdPhotoReport = await savePhotos(
      allPhotos,
      withRelated(relatedPhotos),
    );
    assert.deepEqual(createdPhotoReport.photo_paths, allPhotos);
    const customerPhotos = (who) =>
      as(
        who,
        async () =>
          (
            await db.query(
              "select name from storage.objects where name=any($1::text[])",
              [relatedPhotos],
            )
          ).rows.length,
      );
    assert.equal(await customerPhotos(customer), 17);
    assert.equal(await customerPhotos(other), 0);
    const keptPhotoReport = await savePhotos(allPhotos, checks, {
      revision: createdPhotoReport.revision,
      reason: "旧画面で保存",
    });
    const savedLinks = (
      await db.query(
        "select related_photo_paths from public.report_inspection_results where report_id=$1 and item_id=$2",
        [photoReport, checks[0].item_id],
      )
    ).rows[0];
    assert.deepEqual(savedLinks.related_photo_paths, relatedPhotos);
    await savePhotos(allPhotos, withRelated([]), {
      revision: keptPhotoReport.revision,
      reason: "関連画像の訂正",
    });
    assert.equal(await customerPhotos(customer), 17);
    assert.equal(await customerPhotos(other), 0);
    assert.equal(
      (
        await as(admin, () =>
          db.query("delete from storage.objects where name=$1 returning id", [
            relatedPhotos[0],
          ]),
        )
      ).rows.length,
      0,
    );
  } finally {
    await db.close();
  }
});
