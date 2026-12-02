import type { Report } from "./Timeline";

const reportKinds = {
  patrol: "定期巡回",
  light_work: "除草・清掃等",
  mail_photo: "郵便物画像報告",
  mail_forward: "郵便物転送",
  mail: "郵便物対応",
} as const;

export type PlannedWork = {
  contract_id: string;
  property_id: string;
  property_number: string;
  service_code: keyof typeof reportKinds;
  item: string;
};

export function tokyoDate() {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(
    new Date(),
  );
}

export function workScheduleRows(
  planned: PlannedWork[],
  reports: Report[],
  month: string,
  editableBy: string | null,
) {
  const reportsByWork = new Map<string, Report[]>();
  for (const report of reports) {
    if (!report.performed_on.startsWith(`${month}-`)) continue;
    if (
      report.publication_status === "draft" &&
      editableBy &&
      report.author_id !== editableBy
    )
      continue;
    const kind =
      report.kind === "除草・清掃" ? reportKinds.light_work : report.kind;
    const key = `${report.property_id}:${kind}`;
    const matches = reportsByWork.get(key) ?? [];
    matches.push(report);
    reportsByWork.set(key, matches);
  }

  return planned.map((plan) => {
    const kind = reportKinds[plan.service_code];
    const matches = reportsByWork.get(`${plan.property_id}:${kind}`) ?? [];
    const draft = matches.find(
      (report) => report.publication_status === "draft",
    );
    const published = matches.filter(
      (report) => report.publication_status === "published",
    );
    const completed = published.filter(
      (report) => report.work_status === "completed",
    );
    const recordedUnits = completed
      .map((report) => report.work_units)
      .filter((units): units is number => units != null);
    return {
      plan,
      kind,
      draft,
      status: completed.length
        ? "実施済み"
        : draft
          ? "下書き"
          : published.length
            ? "未実施"
            : "未報告",
      units: recordedUnits.length
        ? recordedUnits.reduce((total, units) => total + units, 0)
        : null,
      canStart: plan.service_code !== "mail",
    };
  });
}
