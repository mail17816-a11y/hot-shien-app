import test from "node:test";
import assert from "node:assert/strict";
import { workScheduleRows } from "../src/plannedWork.ts";

test("matches only the target property, month and kind, and keeps other staff drafts private", () => {
  const plans = [
    "light_work",
    "patrol",
    "mail_photo",
    "mail_forward",
    "mail",
  ].map((service_code) => ({
    contract_id: service_code,
    property_id: "p1",
    property_number: "P1",
    service_code,
    item: service_code,
  }));
  const report = {
    property_id: "p1",
    kind: "除草・清掃等",
    performed_on: "2026-12-02",
    publication_status: "published",
    work_status: "completed",
    author_id: "other",
  };
  const reports = [
    { ...report, id: "completed", kind: "除草・清掃", work_units: 3 },
    { ...report, id: "completed-2", work_units: 2 },
    { ...report, id: "november", performed_on: "2026-11-30", work_units: 5 },
    { ...report, id: "other-property", property_id: "p2", work_units: 5 },
    {
      ...report,
      id: "own-draft",
      kind: "定期巡回",
      publication_status: "draft",
      author_id: "worker",
    },
    {
      ...report,
      id: "not-performed",
      kind: "郵便物画像報告",
      work_status: "not_performed",
    },
    {
      ...report,
      id: "other-draft",
      kind: "郵便物転送",
      publication_status: "draft",
    },
  ];
  const rows = workScheduleRows(plans, reports, "2026-12", "worker");
  assert.deepEqual(
    rows.map(({ status, units, draft, canStart }) => [
      status,
      units,
      draft?.id,
      canStart,
    ]),
    [
      ["実施済み", 5, undefined, true],
      ["下書き", null, "own-draft", true],
      ["未実施", null, undefined, true],
      ["未報告", null, undefined, true],
      ["未報告", null, undefined, false],
    ],
  );
  assert.equal(
    workScheduleRows(plans, reports, "2026-12", null)[3].draft.id,
    "other-draft",
  );
});
