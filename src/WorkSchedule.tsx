import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import type { Report } from "./Timeline";
import { tokyoDate, workScheduleRows, type PlannedWork } from "./plannedWork";

export default function WorkSchedule({
  month,
  onMonth,
  refresh,
  reports,
  editableBy,
  busy,
  onStart,
  onEdit,
}: {
  month: string;
  onMonth: (month: string) => void;
  refresh: number;
  reports: Report[];
  editableBy: string | null;
  busy: boolean;
  onStart: (propertyId: string, kind: string, date: string) => void;
  onEdit: (report: Report) => void;
}) {
  const [loaded, setLoaded] = useState<{
    month: string;
    refresh: number;
    plans: PlannedWork[];
    error?: string;
  }>();

  useEffect(() => {
    if (!month || !supabase) return;
    const controller = new AbortController();
    const db = supabase;
    async function load() {
      const plans: PlannedWork[] = [];
      const pageSize = 500;
      for (let offset = 0; ; offset += pageSize) {
        const { data, error } = await db
          .rpc("staff_work_schedule", { p_month: `${month}-01` })
          .order("property_number")
          .order("service_code")
          .order("contract_id")
          .range(offset, offset + pageSize - 1)
          .abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (error) {
          setLoaded({
            month,
            refresh,
            plans: [],
            error:
              "作業予定を取得できませんでした。「更新」で再取得してください。",
          });
          return;
        }
        plans.push(...(data as PlannedWork[]));
        if (data.length < pageSize) {
          setLoaded({ month, refresh, plans });
          return;
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [month, refresh]);

  const current =
    loaded?.month === month && loaded.refresh === refresh ? loaded : undefined;
  const rows = workScheduleRows(
    current?.plans ?? [],
    reports,
    month,
    editableBy,
  );
  const today = tokyoDate();

  return (
    <section className="panel">
      <label>
        対象月
        <input
          type="month"
          value={month}
          onChange={(event) => onMonth(event.target.value)}
        />
      </label>
      <p className="muted">
        「契約・顧客別請求」で登録した月別の提供予定を表示します。
      </p>
      {!month ? (
        <p role="status">対象月を選んでください。</p>
      ) : !current ? (
        <p role="status">作業予定を読み込んでいます。</p>
      ) : current.error ? (
        <p role="alert" className="error">
          {current.error}
        </p>
      ) : !rows.length ? (
        <p role="status">この月の作業予定はありません。</p>
      ) : (
        <div className="inbox-scroll">
          <table className="invoice-table">
            <caption className="sr-only">月別の作業予定</caption>
            <thead>
              <tr>
                <th scope="col">物件番号</th>
                <th scope="col">予定作業</th>
                <th scope="col">報告状況</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ plan, kind, draft, status, units, canStart }) => (
                <tr key={plan.contract_id}>
                  <td>{plan.property_number}</td>
                  <td>{plan.item}</td>
                  <td>
                    {status}
                    {units != null && (
                      <small>実績 {units.toLocaleString("ja-JP")} 単位</small>
                    )}
                  </td>
                  <td>
                    {draft ? (
                      <button
                        className="quiet"
                        type="button"
                        disabled={busy}
                        onClick={() => onEdit(draft)}
                      >
                        下書きを開く
                      </button>
                    ) : canStart ? (
                      <button
                        className="quiet"
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          onStart(
                            plan.property_id,
                            kind,
                            today.startsWith(`${month}-`) ? today : "",
                          )
                        }
                      >
                        報告を作成
                      </button>
                    ) : (
                      "旧区分"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
