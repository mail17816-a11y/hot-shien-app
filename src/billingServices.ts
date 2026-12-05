export const services = {
  system: { label: "システム利用料", reportKind: null },
  patrol: { label: "巡回点検", reportKind: "定期巡回" },
  light_work: { label: "除草・清掃等", reportKind: "除草・清掃等" },
  mail_photo: { label: "郵便物画像報告", reportKind: "郵便物画像報告" },
  mail_forward: { label: "郵便物転送", reportKind: "郵便物転送" },
  mail: { label: "郵便物対応（旧区分）", reportKind: "郵便物対応" },
} as const;
export type ServiceCode = keyof typeof services;
export const currentServices = Object.entries(services).filter(
  ([code]) => code !== "mail",
);
