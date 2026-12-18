import { useState, type FormEvent } from "react";
import {
  InquiryReplies,
  InquiryTime,
  type GeneralInquiry,
  type InquiryReply,
} from "./GeneralInquiry";
import type { Message, Property, WorkRequest } from "./Timeline";
import { handlingStatus } from "./contactStatus";
import { QuoteDetails, type WorkQuote, type SaveWorkQuote } from "./WorkQuote";

export default function CustomerContact({
  properties,
  requests,
  quotes,
  onQuote,
  inquiries,
  replies,
  propertyInquiries,
  busy,
  onPost,
  onOpenInquiry,
}: {
  properties: Property[];
  requests: WorkRequest[];
  quotes: WorkQuote[];
  onQuote: SaveWorkQuote;
  inquiries: GeneralInquiry[];
  replies: InquiryReply[];
  propertyInquiries: Message[];
  busy: boolean;
  onPost: (kind: string, propertyId: string, body: string) => Promise<boolean>;
  onOpenInquiry: (message: Message) => void;
}) {
  const [kind, setKind] = useState("除草・清掃");
  const [propertyId, setPropertyId] = useState("");
  const optionalProperty = kind === "その他お問い合わせ";
  const quoteByRequest = new Map(
    quotes.map((quote) => [quote.request_id, quote]),
  );
  const propertyNumber = (id: string) =>
    properties.find((property) => property.id === id)?.property_number;
  const history = [
    ...inquiries.map((inquiry) => ({
      type: "general" as const,
      data: inquiry,
    })),
    ...propertyInquiries.map((inquiry) => ({
      type: "property" as const,
      data: inquiry,
    })),
  ].sort(
    (a, b) => Date.parse(b.data.created_at) - Date.parse(a.data.created_at),
  );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = String(new FormData(form).get("body") ?? "").trim();
    if (await onPost(kind, propertyId, body)) {
      form.reset();
      setKind("除草・清掃");
      setPropertyId("");
    }
  }

  return (
    <section>
      <div className="panel">
        <h2>ご連絡フォーム</h2>
        <form onSubmit={submit}>
          <p className="muted">
            追加作業をご希望の場合は、作業種別および物件番号をお知らせください。
          </p>
          <label>
            連絡種別
            <select
              value={kind}
              disabled={busy}
              onChange={(event) => setKind(event.target.value)}
            >
              <option>除草・清掃</option>
              <option>郵便物転送</option>
              <option>その他お問い合わせ</option>
            </select>
          </label>
          <label>
            {optionalProperty ? "対象の物件（任意）" : "対象の物件（必須）"}
            <select
              value={propertyId}
              disabled={busy}
              required={!optionalProperty}
              onChange={(event) => setPropertyId(event.target.value)}
            >
              <option value="">
                {optionalProperty ? "物件指定なし" : "物件を選択してください"}
              </option>
              {properties.map((property) => (
                <option key={property.id} value={property.id}>
                  {property.property_number}
                </option>
              ))}
            </select>
          </label>
          <label>
            内容
            <textarea
              name="body"
              rows={3}
              maxLength={5000}
              required
              disabled={busy}
            />
          </label>
          <button disabled={busy || (!optionalProperty && !propertyId)}>
            送信
          </button>
        </form>
      </div>
      <h2>依頼一覧</h2>
      {!requests.length && <div className="empty">ご依頼はありません。</div>}
      {requests.map((request) => {
        const quote = quoteByRequest.get(request.id);
        return (
          <article className="panel" key={request.id}>
            <div className="report-top">
              <span className="tag">{handlingStatus(request.status)}</span>
              <InquiryTime date={request.created_at} />
            </div>
            <h3>
              {request.kind} · {propertyNumber(request.property_id)}
            </h3>
            <p className="body">{request.body}</p>
            {quote && <QuoteDetails quote={quote} />}
            {quote && !quote.approved_at && !request.redacted_at && (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  if (
                    window.confirm(
                      `見積額 ${quote.amount_yen.toLocaleString("ja-JP")}円の追加作業を承認しますか？`,
                    )
                  )
                    void onQuote("approve", {
                      request_id: request.id,
                      revision: quote.revision,
                    });
                }}
              >
                この見積もりを承認する
              </button>
            )}
          </article>
        );
      })}
      <h2>お問い合わせ一覧</h2>
      {!history.length && (
        <div className="empty">お問い合わせはありません。</div>
      )}
      {history.map((entry) => (
        <article className="panel" key={entry.data.id}>
          <div className="report-top">
            <span className="tag">
              {entry.type === "general"
                ? "物件指定なし"
                : propertyNumber(entry.data.property_id)}
            </span>
            <InquiryTime date={entry.data.created_at} />
          </div>
          <p className="body">{entry.data.body}</p>
          {entry.type === "general" ? (
            <InquiryReplies
              replies={replies.filter(
                (reply) => reply.inquiry_id === entry.data.id,
              )}
            />
          ) : (
            <button className="quiet" onClick={() => onOpenInquiry(entry.data)}>
              コミュニケーションで確認
            </button>
          )}
        </article>
      ))}
    </section>
  );
}
