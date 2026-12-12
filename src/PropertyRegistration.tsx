import type { FormEvent } from "react";
import type { RegistrationResult } from "./IdentifierField";
import type { Profile } from "./Timeline";

export default function PropertyRegistration({
  people,
  busy,
  onSave,
}: {
  people: Profile[];
  busy: boolean;
  onSave: (customerId: string, number: string) => Promise<RegistrationResult>;
}) {
  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const result = await onSave(
      String(fields.get("customer")),
      String(fields.get("property_number")),
    );
    if (result === true) form.reset();
  }

  return (
    <details className="panel property-registration">
      <summary>新しい物件を登録</summary>
      <form onSubmit={register}>
        <p className="muted">
          氏名・住所はローカル台帳で管理します。台帳に対応する物件番号を指定してください。
        </p>
        <label>
          物件番号
          <input
            name="property_number"
            maxLength={64}
            autoCapitalize="none"
            spellCheck={false}
            required
          />
        </label>
        <label>
          契約者の顧客番号
          <select name="customer" required>
            <option value="">顧客を選択</option>
            {people
              .filter((p) => p.role === "customer" && p.active && !p.deleted_at)
              .map((p) => (
                <option value={p.id} key={p.id}>
                  {p.customer_number || p.login_id}
                </option>
              ))}
          </select>
        </label>
        <button disabled={busy}>物件を登録</button>
      </form>
    </details>
  );
}
