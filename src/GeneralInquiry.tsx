import type { FormEvent } from "react";

export type GeneralInquiry = {
  id: string;
  customer_id: string;
  body: string;
  created_at: string;
};

export type InquiryReply = {
  id: string;
  inquiry_id: string;
  body: string;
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

export function InquiryReplies({ replies }: { replies: InquiryReply[] }) {
  return replies.map((reply) => (
    <div key={reply.id}>
      <small>
        担当者からの返信 ／ <InquiryTime date={reply.created_at} />
      </small>
      <p className="body">{reply.body}</p>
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
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const body = String(new FormData(form).get("reply") ?? "").trim();
    if (await onReply(body)) form.reset();
  }

  return (
    <form onSubmit={submit}>
      <label>
        返信内容
        <textarea
          name="reply"
          rows={3}
          maxLength={5000}
          required
          disabled={busy}
        />
      </label>
      <button disabled={busy}>返信を送信</button>
    </form>
  );
}
