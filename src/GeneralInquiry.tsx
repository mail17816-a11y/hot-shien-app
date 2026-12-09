import { useState, type FormEvent } from "react";

export type GeneralInquiry = {
  id: string;
  customer_id: string;
  body: string;
  handling_status?: string;
  redacted_at?: string | null;
  created_at: string;
};

export type InquiryReply = {
  id: string;
  inquiry_id: string;
  body: string;
  redacted_at?: string | null;
  created_at: string;
};

const inquiryDate = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  dateStyle: "short",
  timeStyle: "short",
});

export function InquiryTime({ date }: { date: string }) {
  return <time dateTime={date}>{inquiryDate.format(new Date(date))}</time>;
}

export function InquiryReplies({
  replies,
  busy,
  onRedact,
}: {
  replies: Pick<InquiryReply, "id" | "body" | "created_at" | "redacted_at">[];
  busy?: boolean;
  onRedact?: (id: string) => void;
}) {
  return replies.map((reply) => (
    <div key={reply.id}>
      <small>
        担当者からの返信 ／ <InquiryTime date={reply.created_at} />
      </small>
      <p className="body">{reply.body}</p>
      {onRedact && !reply.redacted_at && (
        <button
          className="contact-redact-button"
          disabled={busy}
          onClick={() => onRedact(reply.id)}
        >
          返信本文を削除
        </button>
      )}
    </div>
  ));
}

export function InquiryReplyForm({
  busy,
  onReply,
}: {
  busy: boolean;
  onReply: (body: string) => Promise<boolean>;
}) {
  const [result, setResult] = useState<"saved" | "failed" | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = String(new FormData(form).get("reply") ?? "").trim();
    setResult(null);
    const saved = await onReply(body);
    if (saved) form.reset();
    setResult(saved ? "saved" : "failed");
  }

  return (
    <form onSubmit={submit}>
      <label>
        返信内容
        <textarea
          name="reply"
          rows={5}
          maxLength={5000}
          required
          disabled={busy}
        />
      </label>
      {result === "saved" && (
        <p className="success" role="status">
          返信を送信しました。
        </p>
      )}
      {result === "failed" && (
        <p className="error" role="alert">
          返信を送信できませんでした。
        </p>
      )}
      <button disabled={busy}>返信を送信</button>
    </form>
  );
}
