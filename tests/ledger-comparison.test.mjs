import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareLedger,
  parseLedgerComparison,
} from "../src/ledgerComparison.ts";

const header =
  "record_type,status,customer_number,property_number,assignment,effective_from,patrol,mail_photo,mail_forward,light_work_units";

test("全件照合で顧客・物件の差分と未割当物件の通常予定を表示する", () => {
  const ledger = parseLedgerComparison(
    [
      header,
      "customer,active,UA,,,,,,,",
      "customer,active,UB,,,,,,,",
      "customer,deleted,UD,,,,,,,",
      "customer,active,,,,,,,,",
      "property,active,UA,P1,linked,,,,,",
      "property,active,,P2,unassigned,,100000000000,010000000000,010000000000,0|3|0|0|0|0|0|0|0|0|0|0",
      "property,active,UB,P3,linked,,,,,",
      "property,active,UA,PDUP,linked,,,,,",
      "property,active,UA,pdup,linked,,,,,",
    ].join("\r\n"),
  );
  const people = [
    { id: "a", role: "customer", active: true, customer_number: "UA" },
    { id: "c", role: "customer", active: true, customer_number: "UC" },
    { id: "d", role: "customer", active: false, customer_number: "UD" },
    { id: "operator", role: "admin", active: true, customer_number: "OP" },
  ];
  const properties = [
    { property_number: "P1", customer_id: "c" },
    { property_number: "P4", customer_id: "a" },
    { property_number: "PDUP", customer_id: "a" },
  ];
  const results = compareLedger(ledger, people, properties);
  const findings = (number) =>
    results.find((row) => row.number === number).findings;
  assert.deepEqual(findings("UB"), ["ledgerOnly"]);
  assert.deepEqual(findings("UC"), ["webOnly"]);
  assert.deepEqual(findings("UD"), ["stateMismatch"]);
  assert.deepEqual(findings("P1"), ["ownerMismatch"]);
  assert.deepEqual(findings("P2"), ["ledgerOnly", "unassigned"]);
  assert.deepEqual(findings("P3"), ["ledgerOnly"]);
  assert.deepEqual(findings("P4"), ["webOnly"]);
  assert.deepEqual(findings("PDUP"), ["invalid"]);
  assert.equal(results.filter((row) => row.number === "PDUP").length, 2);
  assert.deepEqual(results.find((row) => row.number === "P2").plan.months[1], {
    patrol: false,
    photo: true,
    forward: true,
    units: 3,
  });
  assert.equal(
    results.some((row) => row.number === "OP"),
    false,
  );
  assert.deepEqual(findings(""), ["invalid"]);
  assert.throws(
    () => parseLedgerComparison("customer_number,property_number\nUA,P1"),
    /全件照合CSV/,
  );
  assert.throws(
    () =>
      parseLedgerComparison(
        header +
          "\nproperty,active,UA,P1,linked,2027-13,100000000000,010000000000,010000000000,0|3|0|0|0|0|0|0|0|0|0|0",
      ),
    /2行目/,
  );
});
