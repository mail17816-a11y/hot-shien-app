import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

test("メッセージの権限をPostgreSQLのRLSで検証する", async (t) => {
  const db = new PGlite();
  const migration = await readFile(
    new URL(
      "../supabase/migrations/002_property_messages.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const users = {
    admin: "00000000-0000-0000-0000-000000000001",
    worker: "00000000-0000-0000-0000-000000000002",
    a: "00000000-0000-0000-0000-000000000003",
    b: "00000000-0000-0000-0000-000000000004",
  };
  const propertyA = "10000000-0000-0000-0000-000000000001",
    propertyB = "10000000-0000-0000-0000-000000000002";
  async function asUser(id, task, role = "authenticated") {
    await db.exec(`begin; set local role ${role};`);
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [
      id || "",
    ]);
    try {
      return await task();
    } finally {
      await db.exec("rollback");
    }
  }
  const insert = (
    property,
    author,
    kind = "その他メッセージ",
    body = "テスト連絡",
  ) =>
    db.query(
      "insert into public.property_messages(property_id,author_id,kind,body) values($1,$2,$3,$4) returning *",
      [property, author, kind, body],
    );
  try {
    await db.exec(`create role anon; create role authenticated;
   create schema auth; grant usage on schema auth to authenticated,anon;
   create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
   create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
   create schema storage; grant usage on schema storage to authenticated;
   create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
   create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
   alter table storage.objects enable row level security;
   create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;`);
    await db.exec(
      await readFile(
        new URL("../supabase/migrations/001_initial.sql", import.meta.url),
        "utf8",
      ),
    );
    await db.exec(migration);
    for (const [name, id] of Object.entries(users))
      await db.query(
        "insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)",
        [id, `${name}@example.com`, { name }],
      );
    await db.query("update public.profiles set role='admin' where id=$1", [
      users.admin,
    ]);
    await db.query("update public.profiles set role='worker' where id=$1", [
      users.worker,
    ]);
    await db.query(
      "insert into public.properties(id,name,address,customer_id) values($1,$2,$3,$4),($5,$6,$7,$8)",
      [
        propertyA,
        "物件A",
        "住所A",
        users.a,
        propertyB,
        "物件B",
        "住所B",
        users.b,
      ],
    );
    // 保存済みの両顧客の連絡を作り、閲覧分離を確認。
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [
      users.a,
    ]);
    await insert(propertyA, users.a, "お問い合わせ", "Aの質問");
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [
      users.b,
    ]);
    await insert(propertyB, users.b, "その他メッセージ", "Bの連絡");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
    await t.test("顧客は自分の物件のメッセージだけを読める", async () => {
      await asUser(users.a, async () => {
        const { rows } = await db.query(
          "select body from public.property_messages",
        );
        assert.deepEqual(
          rows.map((x) => x.body),
          ["Aの質問"],
        );
      });
      await asUser(users.b, async () => {
        const { rows } = await db.query(
          "select body from public.property_messages",
        );
        assert.deepEqual(
          rows.map((x) => x.body),
          ["Bの連絡"],
        );
      });
    });
    await t.test(
      "顧客はお問い合わせとその他メッセージを投稿できる",
      async () => {
        for (const kind of ["お問い合わせ", "その他メッセージ"])
          await asUser(users.a, async () => {
            const { rows } = await insert(propertyA, users.a, kind);
            assert.equal(rows[0].author_name, "a");
            assert.equal(rows[0].author_role, "customer");
          });
      },
    );
    await t.test("他人の物件への投稿・投稿者の偽装は拒否される", async () => {
      await assert.rejects(
        asUser(users.a, () => insert(propertyB, users.a)),
        /row-level security/,
      );
      await assert.rejects(
        asUser(users.a, () => insert(propertyA, users.worker)),
        /row-level security/,
      );
      await assert.rejects(
        asUser(users.a, () =>
          db.query(
            "insert into public.property_messages(property_id,author_id,author_role,kind,body) values($1,$2,'worker','その他メッセージ','偽装')",
            [propertyA, users.a],
          ),
        ),
        /permission denied/,
      );
    });
    await t.test(
      "作業者・管理者は両方の物件を読み、その他メッセージを投稿できる",
      async () => {
        for (const user of [users.worker, users.admin])
          await asUser(user, async () => {
            assert.equal(
              (await db.query("select * from public.property_messages")).rows
                .length,
              2,
            );
            await insert(propertyA, user);
            await insert(propertyB, user);
          });
        await assert.rejects(
          asUser(users.worker, () =>
            insert(propertyA, users.worker, "お問い合わせ"),
          ),
          /row-level security/,
        );
      },
    );
    await t.test(
      "物件指定なしの問い合わせと返信を顧客ごとに分離する",
      async () => {
        await db.exec(
          await readFile(
            new URL(
              "../supabase/migrations/20261209040319_customer_general_inquiries.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
        const insertInquiry = (body) =>
          db.query(
            "insert into public.general_inquiries(body) values($1) returning id, customer_id",
            [body],
          );
        const insertReply = (id) =>
          db.query(
            "insert into public.general_inquiry_replies(inquiry_id,body) values($1,'担当者からの返信') returning author_id",
            [id],
          );
        await asUser(users.a, async () => {
          const [inquiry] = (await insertInquiry("物件指定なし")).rows;
          assert.equal(inquiry.customer_id, users.a);
        });
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
          users.a,
        ]);
        const [inquiry] = (await insertInquiry("保存済みの問い合わせ")).rows;
        await assert.rejects(
          asUser(users.a, () => insertReply(inquiry.id)),
          /row-level security/,
        );
        await assert.rejects(
          asUser(users.a, () =>
            db.query(
              "insert into public.general_inquiries(customer_id,body) values($1,'偽装')",
              [users.b],
            ),
          ),
          /permission denied/,
        );
        await assert.rejects(
          asUser(users.a, () => insertInquiry(" \n　")),
          /check constraint/,
        );
        for (const staff of [users.admin, users.worker]) {
          await asUser(staff, async () => {
            assert.equal(
              (await db.query("select id from public.general_inquiries")).rows
                .length,
              1,
            );
            assert.equal(
              (await insertReply(inquiry.id)).rows[0].author_id,
              staff,
            );
          });
        }
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
          users.worker,
        ]);
        await insertReply(inquiry.id);
        for (const [user, count] of [
          [users.a, 1],
          [users.b, 0],
        ]) {
          await asUser(user, async () => {
            for (const table of [
              "general_inquiries",
              "general_inquiry_replies",
            ])
              assert.equal(
                (await db.query(`select id from public.${table}`)).rows.length,
                count,
              );
          });
        }
        await assert.rejects(
          asUser(users.worker, () => insertInquiry("職員による投稿")),
          /row-level security/,
        );
        await assert.rejects(
          asUser(
            null,
            () => db.query("select * from public.general_inquiry_replies"),
            "anon",
          ),
          /permission denied/,
        );
      },
    );
    await t.test("対応状況の更新と本文削除の権限を分離する", async () => {
      await db.exec(
        "create schema palette_private; grant usage on schema palette_private to authenticated;",
      );
      await db.exec(
        await readFile(
          new URL(
            "../supabase/migrations/20261209050212_customer_contact_handling.sql",
            import.meta.url,
          ),
          "utf8",
        ),
      );
      const {
        rows: [request],
      } = await db.query(
        "insert into public.work_requests(property_id,customer_id,kind,body) values($1,$2,'その他','依頼本文') returning id,status",
        [propertyA, users.a],
      );
      assert.equal(request.status, "受付待ち");

      const targets = [
        ["request", "work_requests", request.id, "status"],
        [
          "message",
          "property_messages",
          (
            await db.query(
              "select id from public.property_messages where property_id=$1",
              [propertyA],
            )
          ).rows[0].id,
          "handling_status",
        ],
        [
          "inquiry",
          "general_inquiries",
          (await db.query("select id from public.general_inquiries")).rows[0]
            .id,
          "handling_status",
        ],
        [
          "inquiry-reply",
          "general_inquiry_replies",
          (await db.query("select id from public.general_inquiry_replies"))
            .rows[0].id,
        ],
      ];
      const redact = (kind, id) =>
        db.query("select public.redact_customer_contact($1,$2)", [kind, id]);

      for (const [kind, table, id, field] of targets) {
        if (field) {
          const setStatus = (status) =>
            db.query(
              `update public.${table} set ${field}=$1 where id=$2 returning ${field}`,
              [status, id],
            );
          assert.equal(
            (await asUser(users.a, () => setStatus("完了"))).rows.length,
            0,
          );
          assert.equal(
            (await asUser(users.worker, () => setStatus("保留"))).rows[0][
              field
            ],
            "保留",
          );
          assert.equal(
            (await asUser(users.admin, () => setStatus("対応中"))).rows[0][
              field
            ],
            "対応中",
          );
          await assert.rejects(
            asUser(users.worker, () => setStatus("不明")),
            /check constraint/,
          );
        }
        for (const user of [users.a, users.worker]) {
          await assert.rejects(
            asUser(user, () => redact(kind, id)),
            /管理者権限/,
          );
        }
        await assert.rejects(
          asUser(null, () => redact(kind, id), "anon"),
          /permission denied/,
        );
        await assert.rejects(
          asUser(users.admin, () =>
            db.query(
              `update public.${table} set body='任意の書換え' where id=$1`,
              [id],
            ),
          ),
          /permission denied/,
        );

        const read = () =>
          db.query(`select * from public.${table} where id=$1`, [id]);
        const [original] = (await read()).rows;
        assert.ok(original.body && !original.redacted_at);
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
          users.admin,
        ]);
        await db.exec("set role authenticated");
        try {
          await redact(kind, id);
          const [masked] = (await read()).rows;
          assert.equal(masked.body, "削除されました");
          assert.ok(masked.redacted_at);
          await redact(kind, id);
          assert.deepEqual((await read()).rows[0], masked);
          const { body, redacted_at, ...preserved } = masked;
          assert.deepEqual(
            preserved,
            Object.fromEntries(
              Object.entries(original).filter(
                ([key]) => key !== "body" && key !== "redacted_at",
              ),
            ),
          );
        } finally {
          await db.exec("reset role");
        }
        assert.equal(
          (await asUser(users.a, read)).rows[0].body,
          "削除されました",
        );
        assert.equal((await asUser(users.b, read)).rows.length, 0);
      }
    });
    await t.test(
      "物件のお問い合わせへの返信を同じ物件の顧客投稿に限定する",
      async () => {
        await db.exec(
          await readFile(
            new URL(
              "../supabase/migrations/20261209052303_property_inquiry_replies.sql",
              import.meta.url,
            ),
            "utf8",
          ),
        );
        const {
          rows: [inquiry],
        } = await db.query(
          "select id from public.property_messages where property_id=$1 and kind='お問い合わせ'",
          [propertyA],
        );
        const {
          rows: [message],
        } = await db.query(
          "select id from public.property_messages where property_id=$1 and kind='その他メッセージ'",
          [propertyB],
        );
        const reply = (property, author, parent) =>
          db.query(
            "insert into public.property_messages(property_id,author_id,kind,body,reply_to_id) values($1,$2,'その他メッセージ','問い合わせへの返信',$3) returning id,reply_to_id",
            [property, author, parent],
          );

        for (const staff of [users.admin, users.worker]) {
          await asUser(staff, async () => {
            const [linked] = (await reply(propertyA, staff, inquiry.id)).rows;
            assert.equal(linked.reply_to_id, inquiry.id);
            assert.equal(
              (await insert(propertyA, staff)).rows[0].reply_to_id,
              null,
            );
            for (const [customer, count] of [
              [users.a, 1],
              [users.b, 0],
            ]) {
              await db.query(
                "select set_config('request.jwt.claim.sub',$1,true)",
                [customer],
              );
              assert.equal(
                (
                  await db.query(
                    "select id from public.property_messages where id=$1",
                    [linked.id],
                  )
                ).rows.length,
                count,
              );
            }
          });
        }
        await assert.rejects(
          asUser(users.a, () => reply(propertyA, users.a, inquiry.id)),
          { code: "42501" },
        );
        await assert.rejects(
          asUser(users.worker, () =>
            reply(propertyB, users.worker, inquiry.id),
          ),
          { code: "42501" },
        );
        await assert.rejects(
          asUser(users.admin, () => reply(propertyB, users.admin, message.id)),
          { code: "42501" },
        );
      },
    );
    await t.test("停止アカウントと未ログインからの操作を拒否する", async () => {
      await db.query("update public.profiles set active=false where id=$1", [
        users.a,
      ]);
      await asUser(users.a, async () =>
        assert.equal(
          (await db.query("select * from public.property_messages")).rows
            .length,
          0,
        ),
      );
      await assert.rejects(
        asUser(users.a, () => insert(propertyA, users.a)),
        /row-level security/,
      );
      await asUser(users.a, async () => {
        for (const table of ["general_inquiries", "general_inquiry_replies"])
          assert.equal(
            (await db.query(`select id from public.${table}`)).rows.length,
            0,
          );
      });
      await assert.rejects(
        asUser(
          null,
          () => db.query("select * from public.property_messages"),
          "anon",
        ),
        /permission denied/,
      );
    });
    await t.test(
      "本文が空白だけの投稿と既存メッセージの書換えを拒否する",
      async () => {
        await assert.rejects(
          asUser(users.worker, () =>
            insert(propertyA, users.worker, "その他メッセージ", "   "),
          ),
          /check constraint/,
        );
        await assert.rejects(
          asUser(users.worker, () =>
            db.query("update public.property_messages set body='書換え'"),
          ),
          /permission denied/,
        );
      },
    );
    await t.test(
      "追加SQLを再実行しても既存のメッセージを保持する",
      async () => {
        await db.exec(migration);
        assert.equal(
          (await db.query("select * from public.property_messages")).rows
            .length,
          2,
        );
      },
    );
  } finally {
    await db.close();
  }
});
