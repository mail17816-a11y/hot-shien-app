import { useId, useState, type FormEvent } from "react";
import { yen, type BillingAction } from "./Billing";
import { currentServices, services, type ServiceCode } from "./billingServices";
import { tokyoDate } from "./plannedWork";
import PricingRates, { type PricingRate } from "./PricingRates";

export type ServiceRate = {
  id: string;
  service_code: ServiceCode;
  effective_from: string;
  amount_yen: number;
};

export default function ServiceRates({
  rates,
  pricingRates,
  busy,
  onAction,
}: {
  rates: ServiceRate[];
  pricingRates: PricingRate[];
  busy: boolean;
  onAction: BillingAction;
}) {
  const serviceLabel = useId();
  const [section, setSection] = useState<"base" | "surcharge" | "tax">("base");
  const [year, month] = tokyoDate().split("-").map(Number);
  const defaultMonth = new Date(Date.UTC(year, month - 2, 1))
    .toISOString()
    .slice(0, 7);

  async function saveRate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (
      await onAction("rate", {
        service_code: data.get("service_code"),
        effective_from: `${data.get("effective_from")}-01`,
        amount_yen: Number(data.get("amount_yen")),
      })
    )
      form.reset();
  }

  return (
    <>
      <div className="user-actions" aria-label="料金設定">
        <button
          type="button"
          aria-pressed={section === "base"}
          onClick={() => setSection("base")}
        >
          基本料金
        </button>
        <button
          type="button"
          aria-pressed={section === "surcharge"}
          onClick={() => setSection("surcharge")}
        >
          割増料金
        </button>
        <button
          type="button"
          aria-pressed={section === "tax"}
          onClick={() => setSection("tax")}
        >
          税率
        </button>
      </div>
      {section !== "base" ? (
        <PricingRates
          key={section}
          rates={pricingRates}
          month={tokyoDate().slice(0, 7)}
          busy={busy}
          onAction={onAction}
          tax={section === "tax"}
        />
      ) : (
        <>
          <section className="panel">
            <h2>共通料金を登録</h2>
            <p>請求の対象月に有効な料金が適用されます。</p>
            <form onSubmit={saveRate}>
              <fieldset disabled={busy}>
                <div className="row">
                  <label>
                    <span id={serviceLabel}>サービス</span>
                    <select name="service_code" aria-labelledby={serviceLabel}>
                      {currentServices.map(([code, service]) => (
                        <option key={code} value={code}>
                          {service.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    適用開始月
                    <input
                      type="month"
                      name="effective_from"
                      defaultValue={defaultMonth}
                      required
                    />
                  </label>
                  <label>
                    金額（円）
                    <input
                      type="number"
                      name="amount_yen"
                      min="0"
                      max="999999999"
                      step="1"
                      required
                    />
                  </label>
                </div>
                <button>共通料金を保存</button>
              </fieldset>
            </form>
          </section>
          <section className="panel">
            <h2>登録済みの料金</h2>
            {rates.length === 0 ? (
              <p className="empty">料金はまだ登録されていません。</p>
            ) : (
              <div className="inbox-scroll">
                <table className="invoice-table">
                  <thead>
                    <tr>
                      <th scope="col">サービス</th>
                      <th scope="col">適用開始月</th>
                      <th scope="col">金額</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rates.map((rate) => (
                      <tr key={rate.id}>
                        <th scope="row">{services[rate.service_code].label}</th>
                        <td>{rate.effective_from.slice(0, 7)}</td>
                        <td>{yen(rate.amount_yen)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}
