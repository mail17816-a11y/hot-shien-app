import { csvFields } from "./propertyCsv.ts";
import type { Profile, Property } from "./Timeline";

const columns =
  "record_type,status,customer_number,property_number,assignment,effective_from,patrol,mail_photo,mail_forward,light_work_units";
export const ledgerCsvMaxBytes = 5 * 1024 * 1024;

type WorkPlan = {
  start: string;
  months: {
    patrol: boolean;
    photo: boolean;
    forward: boolean;
    units: number;
  }[];
};

type LedgerRow = {
  line: number;
  type: "customer" | "property";
  status: "active" | "deleted";
  customer: string;
  property: string;
  assignment: "" | "linked" | "unassigned";
  plan: WorkPlan | null;
};

export function parseLedgerComparison(text: string): LedgerRow[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  if (csvFields(lines[0] ?? "", 10)?.join(",") !== columns)
    throw new Error(
      "Patch-workの「顧客・物件の全件照合CSVを出力」で保存したファイルを選んでください。",
    );

  return lines.slice(1).flatMap((text, index) => {
    if (!text.trim()) return [];
    const line = index + 2;
    const invalid = () =>
      new Error(
        line + "行目の項目が不正です。Patch-workから出力し直してください。",
      );
    const fields = csvFields(text, 10);
    if (!fields) throw invalid();
    const [
      type,
      status,
      rawCustomer,
      rawProperty,
      assignment,
      start,
      patrol,
      photo,
      forward,
      units,
    ] = fields;
    const customer = rawCustomer.toUpperCase();
    const property = rawProperty.toUpperCase();
    if (
      (type !== "customer" && type !== "property") ||
      (status !== "active" && status !== "deleted") ||
      (customer && !/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(customer)) ||
      (property && !/^[A-Z0-9][A-Z0-9_-]{0,63}$/.test(property))
    )
      throw invalid();
    const planValues = [start, patrol, photo, forward, units];
    if (
      type === "customer" &&
      (property || assignment || planValues.some(Boolean))
    )
      throw invalid();
    if (
      type === "property" &&
      assignment !== "linked" &&
      assignment !== "unassigned"
    )
      throw invalid();
    if (assignment === "unassigned" && customer) throw invalid();

    let plan: WorkPlan | null = null;
    if (planValues.some(Boolean)) {
      const quantities = units.split("|");
      if (
        (start && !/^[1-9][0-9]{3}-(0[1-9]|1[0-2])$/.test(start)) ||
        ![patrol, photo, forward].every((value) => /^[01]{12}$/.test(value)) ||
        quantities.length !== 12 ||
        quantities.some(
          (value) => !/^\d{1,10}$/.test(value) || Number(value) > 2147483647,
        )
      )
        throw invalid();
      plan = {
        start,
        months: quantities.map((value, index) => ({
          patrol: patrol[index] === "1",
          photo: photo[index] === "1",
          forward: forward[index] === "1",
          units: Number(value),
        })),
      };
    }
    return [
      {
        line,
        type,
        status,
        customer,
        property,
        assignment: assignment as LedgerRow["assignment"],
        plan,
      },
    ];
  });
}

export const comparisonLabels = {
  ledgerOnly: "台帳のみ",
  webOnly: "Webのみ",
  ownerMismatch: "紐づけの不一致",
  unassigned: "顧客未割当",
  stateMismatch: "登録状態が異なる",
  invalid: "番号を要確認",
  matched: "一致",
} as const;
type Finding = keyof typeof comparisonLabels;

export function compareLedger(
  ledger: LedgerRow[],
  people: Profile[],
  properties: Property[],
) {
  const profileById = new Map(people.map((profile) => [profile.id, profile]));
  const key = (type: LedgerRow["type"], number: string) => type + ":" + number;
  const web = new Map<
    string,
    {
      type: LedgerRow["type"];
      number: string;
      customer: string;
      state: string;
    }
  >([
    ...people
      .filter(
        (profile) => profile.role === "customer" && profile.customer_number,
      )
      .map(
        (profile) =>
          [
            key("customer", profile.customer_number!),
            {
              type: "customer" as const,
              number: profile.customer_number!,
              customer: "",
              state: profile.deleted_at
                ? "削除済み"
                : profile.active
                  ? "利用中"
                  : "停止中",
            },
          ] as const,
      ),
    ...properties.map(
      (property) =>
        [
          key("property", property.property_number),
          {
            type: "property" as const,
            number: property.property_number,
            customer:
              profileById.get(property.customer_id)?.customer_number ?? "",
            state: "利用中",
          },
        ] as const,
    ),
  ]);
  const numberOf = (row: LedgerRow) =>
    row.type === "customer" ? row.customer : row.property;
  const counts = new Map<string, number>();
  for (const row of ledger) {
    const number = numberOf(row);
    if (number) {
      const id = key(row.type, number);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  const results = ledger.map((row) => {
    const number = numberOf(row);
    const id = key(row.type, number);
    const current = web.get(id);
    const localState = row.status === "deleted" ? "削除済み" : "利用中";
    const findings: Finding[] = [];
    if (
      !number ||
      counts.get(id) !== 1 ||
      (row.assignment === "linked" &&
        (!row.customer || counts.get(key("customer", row.customer)) !== 1))
    ) {
      findings.push("invalid");
    } else if (!current) {
      findings.push("ledgerOnly");
    } else {
      if (
        row.type === "property" &&
        row.assignment === "linked" &&
        row.customer !== current.customer
      )
        findings.push("ownerMismatch");
      if (localState !== current.state) findings.push("stateMismatch");
    }
    if (row.assignment === "unassigned") findings.push("unassigned");
    if (!findings.length) findings.push("matched");
    return {
      key: "ledger:" + row.line,
      line: row.line,
      type: row.type,
      number,
      localState,
      webState: current?.state ?? "",
      localCustomer: row.type === "property" ? row.customer : "",
      webCustomer: current?.customer ?? "",
      plan: row.plan,
      findings,
    };
  });
  for (const [id, row] of web) {
    if (counts.has(id)) continue;
    results.push({
      key: id,
      line: 0,
      type: row.type,
      number: row.number,
      localState: "",
      webState: row.state,
      localCustomer: "",
      webCustomer: row.customer,
      plan: null,
      findings: ["webOnly"],
    });
  }
  return results;
}
