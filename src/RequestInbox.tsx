import { useEffect, useRef, useState } from "react";
import { buildInbox, type InboxTarget } from "./feed";
import {
  handlingStatus,
  handlingStatuses,
  type ContactKind,
} from "./contactStatus";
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
  onRedact,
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
  onStatus: (kind: ContactKind, id: string, status: string) => Promise<void>;
  onRedact?: (
    kind: ContactKind | "inquiry-reply",
    id: string,
  ) => Promise<boolean>;
  onOpen: (target: InboxTarget) => void;
}) {
  const [propertyId, setPropertyId] = useState("");
  const [category, setCategory] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const [openInquiryId, setOpenInquiryId] = useState("");
  const [redactFailed, setRedactFailed] = useState(false);
  const replyDialog = useRef<HTMLDialogElement>(null);
  const openInquiry = inquiries.find((inquiry) => inquiry.id === openInquiryId);
  const openReplies = inquiryReplies.filter(
    (reply) => reply.inquiry_id === openInquiryId,
  );
  const repliedInquiryIds = new Set(
    inquiryReplies.map((reply) => reply.inquiry_id),
  );
  const customerNumbers = new Map(
    people.map((person) => [person.id, person.customer_number]),
  );
  const customerQuery = customerSearch.trim().toLowerCase();

  useEffect(() => {
    const dialog = replyDialog.current;
    if (openInquiryId && !dialog?.open) dialog?.showModal();
  }, [openInquiryId]);

  async function redact(kind: ContactKind | "inquiry-reply", id: string) {
    if (
      !onRedact ||
      !window.confirm(
        "本文を削除すると「削除されました」と表示されます。削除しますか？",
      )
    )
      return;
    setRedactFailed(false);
    const saved = await onRedact(kind, id);
    if (!saved && openInquiryId) setRedactFailed(true);
  }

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
          <table className="inbox-table contact-inbox-table">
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
                <th scope="col">返信状況</th>
                <th scope="col">対応状況</th>
                <th scope="col">確認・返信</th>
              </tr>
            </thead>
            <tbody>
              {entries.map(({ entry, customerNumber }) => {
                const customerName = customerNumber || "顧客";
                const row = entry.data;
                const propertyNumber =
                  entry.type === "inquiry"
                    ? "物件指定なし"
                    : properties.find(
                        (property) => property.id === entry.data.property_id,
                      )?.property_number || "物件";
                const kindLabel =
                  entry.type === "inquiry"
                    ? "その他お問い合わせ"
                    : entry.type === "request"
                      ? `作業依頼 · ${entry.data.kind}`
                      : entry.data.kind;
                const rowLabel = `${customerName}・${propertyNumber}・${formatDate(row.created_at)}`;
                const status =
                  entry.type === "request"
                    ? entry.data.status
                    : entry.data.handling_status;
                return (
                  <tr key={`${entry.type}:${row.id}`}>
                    <td>
                      <time dateTime={row.created_at}>
                        {formatDate(row.created_at)}
                      </time>
                    </td>
                    <td>{customerName}</td>
                    <td>{propertyNumber}</td>
                    <td>{kindLabel}</td>
                    <td>
                      <p className="inbox-body" title={row.body}>
                        {row.body}
                      </p>
                    </td>
                    <td>
                      {entry.type === "inquiry"
                        ? repliedInquiryIds.has(row.id)
                          ? "返信済み"
                          : "未返信"
                        : "—"}
                    </td>
                    <td>
                      <select
                        aria-label={`${rowLabel}の対応状況`}
                        value={handlingStatus(status)}
                        disabled={busy}
                        onChange={(event) =>
                          onStatus(entry.type, row.id, event.target.value)
                        }
                      >
                        {handlingStatuses.map((value) => (
                          <option key={value}>{value}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      <div className="contact-inbox-actions">
                        {entry.type === "inquiry" ? (
                          <button
                            className="quiet"
                            aria-haspopup="dialog"
                            aria-label={`${rowLabel}のお問い合わせを確認・返信`}
                            onClick={() => setOpenInquiryId(row.id)}
                          >
                            確認・返信
                          </button>
                        ) : (
                          <>
                            <button
                              className="quiet"
                              onClick={() =>
                                onOpen({
                                  type: entry.type,
                                  id: row.id,
                                  propertyId: entry.data.property_id,
                                })
                              }
                              aria-label={`${rowLabel}の${kindLabel}を開く`}
                            >
                              開く
                            </button>
                            {onRedact && !row.redacted_at && (
                              <button
                                className="quiet"
                                disabled={busy}
                                onClick={() => redact(entry.type, row.id)}
                                aria-label={`${rowLabel}の${kindLabel}の本文を削除`}
                              >
                                本文を削除
                              </button>
                            )}
                          </>
                        )}
                      </div>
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
        onClose={() => {
          setOpenInquiryId("");
          setRedactFailed(false);
        }}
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
              {onRedact && !openInquiry.redacted_at && (
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={() => redact("inquiry", openInquiry.id)}
                >
                  問い合わせ本文を削除
                </button>
              )}
            </section>
            <section>
              <h3>返信履歴</h3>
              {openReplies.length > 0 ? (
                <InquiryReplies
                  replies={openReplies}
                  busy={busy}
                  onRedact={
                    onRedact ? (id) => redact("inquiry-reply", id) : undefined
                  }
                />
              ) : (
                <p className="muted">返信はまだありません。</p>
              )}
            </section>
            {redactFailed && (
              <p className="error" role="alert">
                本文を削除できませんでした。
              </p>
            )}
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
