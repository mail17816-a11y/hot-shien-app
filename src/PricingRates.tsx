import type { FormEvent } from "react";
import type { BillingAction } from "./Billing";

const surcharges = {
  summer_7: { label: "7月の除草・清掃等", value: 150 },
  summer_8: { label: "8月の除草・清掃等", value: 200 },
  summer_9: { label: "9月の除草・清掃等", value: 150 },
  designated: { label: "顧客による指定日作業", value: 200 },
};

export type PricingRate = {
  code: keyof typeof surcharges | "tax";
  effective_from: string;
  basis_points: number;
};

export default function PricingRates({
  rates,
  month,
  busy,
  onAction,
  tax,
}: {
  rates: PricingRate[];
  month: string;
  busy: boolean;
  onAction: BillingAction;
  tax: boolean;
}) {
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    await onAction("pricing_rate", {
      code: tax ? "tax" : data.get("code"),
      effective_from: data.get("month") + "-01",
      basis_points: Math.round(Number(data.get("percent")) * 100),
    });
  }

  return (
    <section className="panel">
      <h2>{tax ? "消費税率" : "割増料金"}</h2>
      {!tax && (
        <p>
          割増が重なる場合は倍率を掛け合わせます。150%は通常料金の1.5倍です。
        </p>
      )}
      <form onSubmit={save}>
        <fieldset disabled={busy}>
          <div className="row">
            {!tax && (
              <label>
                割増の種類
                <select name="code">
                  {Object.entries(surcharges).map(([code, rate]) => (
                    <option key={code} value={code}>
                      {rate.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              適用開始月
              <input name="month" type="month" defaultValue={month} required />
            </label>
            <label>
              {tax ? "税率（%）" : "通常料金に対する割合（%）"}
              <input
                name="percent"
                type="number"
                min={tax ? 0 : 100}
                max={tax ? 100 : 1000}
                step={tax ? 0.01 : 1}
                required
              />
            </label>
          </div>
          <button>{tax ? "税率を保存" : "割増料金を保存"}</button>
        </fieldset>
      </form>
      <ul>
        {rates
          .filter((rate) => (rate.code === "tax") === tax)
          .map((rate) => (
            <li key={rate.code + rate.effective_from}>
              {rate.effective_from.slice(0, 7)}から{" "}
              {rate.code === "tax" ? "消費税" : surcharges[rate.code].label}{" "}
              {rate.basis_points / 100}%
            </li>
          ))}
      </ul>
    </section>
  );
}
