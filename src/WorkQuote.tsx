import { useEffect, useRef, useState, type FormEvent } from "react";
import { InquiryTime } from "./GeneralInquiry";
import type { WorkRequest } from "./Timeline";

export type WorkQuote = {
  request_id: string;
  scope: string;
  max_units: number;
  amount_yen: number;
  revision: number;
  approved_at: string | null;
  approval_method: "web" | "phone" | "email" | "in_person" | "other" | null;
};
export type SaveWorkQuote = (
  action: "quote" | "approve" | "record",
  data: Record<string, unknown>,
) => Promise<boolean>;

const methods = {
  web: "Web",
  phone: "電話",
  email: "メール",
  in_person: "対面",
  other: "その他",
};

export function isExtraWork(request: WorkRequest) {
  return request.kind === "除草・清掃" || request.kind === "郵便物転送";
}

export function QuoteDetails({ quote }: { quote: WorkQuote }) {
  return (
    <div>
      <dl>
        <dt>作業範囲</dt>
        <dd className="body">{quote.scope}</dd>
        <dt>作業上限</dt>
        <dd>{quote.max_units.toLocaleString("ja-JP")}</dd>
        <dt>見積額</dt>
        <dd>{quote.amount_yen.toLocaleString("ja-JP")}円</dd>
      </dl>
      {quote.approved_at && quote.approval_method ? (
        <p>
          承認済み · {methods[quote.approval_method]} ·{" "}
          <InquiryTime date={quote.approved_at} />
        </p>
      ) : (
        <p>顧客の承認待ち</p>
      )}
    </div>
  );
}

export default function QuoteDialog({
  request,
  quote,
  propertyNumber,
  busy,
  onSave,
  onClose,
}: {
  request: WorkRequest;
  quote: WorkQuote | undefined;
  propertyNumber: string;
  busy: boolean;
  onSave: SaveWorkQuote;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);
  const identity = { request_id: request.id, revision: quote?.revision ?? 0 };
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const saved = await onSave("quote", {
      ...identity,
      scope: data.get("scope"),
      amount_yen: Number(data.get("amount_yen")),
      max_units: Number(data.get("max_units")),
    });
    setFeedback(
      saved
        ? "見積もりを保存しました。"
        : "見積もりを保存できませんでした。最新の依頼と入力内容を確認してください。",
    );
  }
  async function record(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const saved = await onSave("record", {
      ...identity,
      method: data.get("method"),
      approved_at: data.get("approved_at") + ":00+09:00",
    });
    setFeedback(
      saved
        ? "承認を記録しました。"
        : "承認を記録できませんでした。見積もりと承認日時を確認してください。",
    );
  }
  return (
    <dialog
      ref={dialog}
      className="report-preview-dialog inbox-reply-dialog"
      onClose={onClose}
      aria-labelledby="work-quote-title"
    >
      <h2 id="work-quote-title">追加作業の見積もり・承認</h2>
      <p>
        {propertyNumber} · {request.kind}
      </p>
      <p className="body">{request.body}</p>
      {quote && <QuoteDetails quote={quote} />}
      {!quote?.approved_at && !request.redacted_at && (
        <>
          <form onSubmit={save} key={quote?.revision ?? 0}>
            <label>
              作業範囲
              <textarea
                name="scope"
                maxLength={1000}
                defaultValue={quote?.scope}
                required
              />
            </label>
            <label>
              作業上限（{request.kind === "郵便物転送" ? "回" : "単位"}）
              <input
                name="max_units"
                type="number"
                min={1}
                max={2147483647}
                step={1}
                defaultValue={quote?.max_units ?? 1}
                required
              />
            </label>
            <label>
              見積額（円）
              <input
                name="amount_yen"
                type="number"
                min={0}
                max={999999999}
                step={1}
                defaultValue={quote?.amount_yen}
                required
              />
            </label>
            <p className="muted">
              実施済みの報告を公開すると、承認された見積額が請求対象になります。
            </p>
            <button disabled={busy}>見積もりを保存</button>
          </form>
          {quote && (
            <form onSubmit={record}>
              <h3>Web以外で得た承認</h3>
              <label>
                承認方法
                <select name="method" required>
                  <option value="">方法を選択</option>
                  {Object.entries(methods)
                    .filter(([key]) => key !== "web")
                    .map(([key, label]) => (
                      <option key={key} value={key}>
                        {label}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                承認日時（日本時間）
                <input type="datetime-local" name="approved_at" required />
              </label>
              <button disabled={busy}>承認を記録</button>
            </form>
          )}
        </>
      )}
      {feedback && <p role="status">{feedback}</p>}
      <button
        type="button"
        className="quiet"
        onClick={() => dialog.current?.close()}
      >
        閉じる
      </button>
    </dialog>
  );
}
