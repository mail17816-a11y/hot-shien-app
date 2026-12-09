import { useEffect, useRef, useState } from "react";
import { buildInbox, type InboxTarget } from "./feed";
import type { Profile, Property, WorkRequest, Message } from "./Timeline";
import {
  InquiryReplies,
  InquiryReplyForm,
  InquiryTime,
  type GeneralInquiry,
  type InquiryReply,
} from "./GeneralInquiry";

export default function RequestInbox({
  requests,
  messages,
  properties,
  people,
  busy,
  messagesReady,
  inquiries,
  inquiryReplies,
  onInquiryReply,
  onStatus,
  onOpen,
}: {
  requests: WorkRequest[];
  messages: Message[];
  properties: Property[];
  people: Profile[];
  busy: boolean;
  messagesReady: boolean;
  inquiries: GeneralInquiry[];
  inquiryReplies: InquiryReply[];
  onInquiryReply: (id: string, body: string) => Promise<boolean>;
  onStatus: (id: string, status: string) => Promise<void>;
  onOpen: (target: InboxTarget) => void;
}) {
  const [propertyId, setPropertyId] = useState("");
  const [category, setCategory] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [openInquiryId, setOpenInquiryId] = useState("");
  const replyDialog = useRef<HTMLDialogElement>(null);
  const openInquiry = inquiries.find((inquiry) => inquiry.id === openInquiryId);
  const openReplies = inquiryReplies.filter(
    (reply) => reply.inquiry_id === openInquiryId,
  );
  const customerNumbers = new Map(
    people.map((person) => [person.id, person.customer_number]),
  );
  const customerQuery = customerSearch.trim().toLowerCase();

  useEffect(() => {
    const dialog = replyDialog.current;
    if (openInquiryId && !dialog?.open) dialog?.showModal();
  }, [openInquiryId]);

  const entries = [
    ...buildInbox(requests, messages),
    ...inquiries.map((inquiry) => ({
      type: "inquiry" as const,
      data: inquiry,
    })),
  ]
    .map((entry) => ({
      entry,
      customerNumber: customerNumbers.get(
        entry.type === "message"
          ? entry.data.author_id
          : entry.data.customer_id,
      ),
    }))
    .filter(({ entry, customerNumber }) => {
      const target = entry.type === "inquiry" ? "none" : entry.data.property_id;
      const kind =
        entry.type === "request"
          ? "request"
          : entry.type === "inquiry"
            ? "お問い合わせ"
            : entry.data.kind;
      return (
        (!customerQuery ||
          customerNumber?.toLowerCase().includes(customerQuery)) &&
        (!propertyId || target === propertyId) &&
        (!category || kind === category)
      );
    })
    .sort(
      (a, b) =>
        Date.parse(b.entry.data.created_at) -
        Date.parse(a.entry.data.created_at),
    );
  const formatDate = (date: string) =>
    new Intl.DateTimeFormat("ja-JP", {
      timeZone: "Asia/Tokyo",
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(date));
  return (
    <section className="reception">
      <div className="section-title">
        <div>
          <h2>顧客からの連絡一覧</h2>
          <small>
            作業依頼・お問い合わせ・メッセージを新しい順に表示します。
          </small>
        </div>
        <span>{entries.length}件</span>
      </div>
      <div className="row inbox-filters">
        <label>
          顧客番号で絞り込む
          <input
            type="search"
            value={customerSearch}
            onChange={(event) => setCustomerSearch(event.target.value)}
          />
        </label>
        <label>
          物件で絞り込む
          <select
            value={propertyId}
            onChange={(event) => setPropertyId(event.target.value)}
          >
            <option value="">指定の有無を問わない</option>
            <option value="none">物件指定なし</option>
            {properties.map((property) => (
              <option value={property.id} key={property.id}>
                {property.property_number}
              </option>
            ))}
          </select>
        </label>
        <label>
          種類で絞り込む
          <select
            value={category}
            onChange={(event) => setCategory(event.target.value)}
          >
            <option value="">すべての種類</option>
            <option value="request">作業依頼</option>
            <option value="お問い合わせ">お問い合わせ</option>
            <option value="その他メッセージ">その他メッセージ</option>
          </select>
        </label>
      </div>
      {!messagesReady && (
        <p className="muted">
          メッセージ機能は準備中です。現在は作業依頼を表示しています。
        </p>
      )}
      {!entries.length ? (
        <div className="empty" role="status">
          {customerQuery || propertyId || category
            ? "条件に一致する連絡はありません。"
            : "顧客からの作業依頼・お問い合わせ・メッセージはありません。"}
        </div>
      ) : (
        <div className="inbox-scroll">
          <table className="inbox-table">
            <caption className="sr-only">
              顧客からの作業依頼・お問い合わせ・メッセージ
            </caption>
            <thead>
              <tr>
                <th scope="col">日時</th>
                <th scope="col">顧客番号</th>
                <th scope="col">物件番号</th>
                <th scope="col">種類</th>
                <th scope="col">内容</th>
                <th scope="col">対応状況</th>
                <th scope="col">確認・返信</th>
              </tr>
            </thead>
            <tbody>
              {entries.map(({ entry, customerNumber }) => {
                const customerName = customerNumber || "顧客";
                if (entry.type === "inquiry") {
                  const inquiry = entry.data;
                  const hasReplies = inquiryReplies.some(
                    (reply) => reply.inquiry_id === inquiry.id,
                  );
                  return (
                    <tr key={`inquiry:${inquiry.id}`}>
                      <td>
                        <time dateTime={inquiry.created_at}>
                          {formatDate(inquiry.created_at)}
                        </time>
                      </td>
                      <td>{customerName}</td>
                      <td>物件指定なし</td>
                      <td>その他お問い合わせ</td>
                      <td>
                        <p className="inbox-body" title={inquiry.body}>
                          {inquiry.body}
                        </p>
                      </td>
                      <td>{hasReplies ? "返信済み" : "未返信"}</td>
                      <td>
                        <button
                          className="quiet"
                          aria-haspopup="dialog"
                          aria-label={`${customerName}・${formatDate(inquiry.created_at)}のお問い合わせを確認・返信`}
                          onClick={() => setOpenInquiryId(inquiry.id)}
                        >
                          確認・返信
                        </button>
                      </td>
                    </tr>
                  );
                }
                const row = entry.data;
                const property = properties.find(
                  (property) => property.id === row.property_id,
                );
                return (
                  <tr key={`${entry.type}:${row.id}`}>
                    <td>
                      <time dateTime={row.created_at}>
                        {formatDate(row.created_at)}
                      </time>
                    </td>
                    <td>{customerName}</td>
                    <td>{property?.property_number || "物件"}</td>
                    <td>
                      {entry.type === "request"
                        ? `作業依頼 · ${row.kind}`
                        : row.kind}
                    </td>
                    <td>
                      <p className="inbox-body" title={row.body}>
                        {row.body}
                      </p>
                    </td>
                    <td>
                      {entry.type === "request" ? (
                        <select
                          aria-label={`${customerName}・${property?.property_number || "物件"}・${formatDate(row.created_at)}の対応状況`}
                          value={entry.data.status}
                          disabled={busy}
                          onChange={(event) =>
                            onStatus(row.id, event.target.value)
                          }
                        >
                          {["受付待ち", "受付済み", "作業中", "完了"].map(
                            (status) => (
                              <option key={status}>{status}</option>
                            ),
                          )}
                        </select>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <button
                        className="quiet"
                        onClick={() =>
                          onOpen({
                            type: entry.type,
                            id: row.id,
                            propertyId: row.property_id,
                          })
                        }
                        aria-label={`${property?.property_number || "物件"}・${row.kind}・${formatDate(row.created_at)}の投稿を開く`}
                      >
                        開く
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <dialog
        ref={replyDialog}
        className="report-preview-dialog inbox-reply-dialog"
        aria-labelledby="inbox-reply-title"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => setOpenInquiryId("")}
      >
        {openInquiry && (
          <>
            <div className="section-title">
              <h2 id="inbox-reply-title">お問い合わせの確認・返信</h2>
              <button
                className="quiet"
                disabled={busy}
                onClick={() => replyDialog.current?.close()}
              >
                閉じる
              </button>
            </div>
            <p className="muted">
              {customerNumbers.get(openInquiry.customer_id) || "顧客"} ／
              物件指定なし ／ <InquiryTime date={openInquiry.created_at} />
            </p>
            <section>
              <h3>問い合わせ本文</h3>
              <p className="body">{openInquiry.body}</p>
            </section>
            <section>
              <h3>返信履歴</h3>
              {openReplies.length > 0 ? (
                <InquiryReplies replies={openReplies} />
              ) : (
                <p className="muted">返信はまだありません。</p>
              )}
            </section>
            <InquiryReplyForm
              key={openInquiry.id}
              busy={busy}
              onReply={(body) => onInquiryReply(openInquiry.id, body)}
            />
          </>
        )}
      </dialog>
    </section>
  );
}
