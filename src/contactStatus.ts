export const handlingStatuses = ["未対応", "対応中", "保留", "完了"] as const;

export type ContactKind = "request" | "message" | "inquiry";

export function handlingStatus(value?: string) {
  switch (value) {
    case "受付済み":
    case "作業中":
    case "対応中":
      return "対応中";
    case "保留":
    case "完了":
      return value;
    default:
      return "未対応";
  }
}
