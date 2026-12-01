import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import IdentifierField, {
  useIdentifierSuggestion,
  type RegistrationResult,
} from "./IdentifierField";
import type { Profile } from "./Timeline";
export type UserOperation =
  | {
      action: "create";
      login_id: string;
      password: string;
      role: Profile["role"];
    }
  | {
      action: "update";
      user_id: string;
      role: Profile["role"];
      active: boolean;
    }
  | { action: "password"; user_id: string; password: string }
  | { action: "delete"; user_id: string; confirmation: string };
const labels = { admin: "管理者", worker: "作業者", customer: "顧客" };
export default function UserManagement({
  users,
  currentUserId,
  busy,
  saveError,
  onSave,
  onSuggest,
  onContracts,
}: {
  users: Profile[];
  currentUserId: string;
  busy: boolean;
  saveError?: string;
  onSave: (operation: UserOperation) => Promise<RegistrationResult>;
  onSuggest: () => Promise<string>;
  onContracts?: (id: string) => void;
}) {
  const loginId = useIdentifierSuggestion(onSuggest);
  const [selected, setSelected] = useState<Profile | null>(null),
    [mode, setMode] = useState<"edit" | "delete">("edit"),
    [showDeleted, setShowDeleted] = useState(true),
    [search, setSearch] = useState("");
  const [passwordUser, setPasswordUser] = useState<Profile | null>(null);
  const [passwordFailed, setPasswordFailed] = useState(false);
  const passwordDialog = useRef<HTMLDialogElement>(null);
  const passwordTitle = useId();
  useLayoutEffect(() => {
    const dialog = passwordDialog.current;
    if (passwordUser && !dialog?.open) dialog?.showModal();
    if (!passwordUser && dialog?.open) dialog.close();
  }, [passwordUser]);
  const visibleUsers = users.filter(
    (user) =>
      (showDeleted || !user.deleted_at) &&
      [
        user.login_id,
        user.customer_number,
        labels[user.role],
        user.deleted_at ? "削除済み" : user.active ? "利用中" : "停止中",
      ].some((value) =>
        value?.toLowerCase().includes(search.trim().toLowerCase()),
      ),
  );
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loginId.pending) return;
    const form = event.currentTarget,
      data = new FormData(form);
    const result = await onSave({
      action: "create",
      login_id: String(data.get("login_id")),
      password: String(data.get("password")),
      role: String(data.get("role")) as Profile["role"],
    });
    if (result === "duplicate") await loginId.handleDuplicate();
    else if (result) {
      form.reset();
      loginId.clear();
    }
  }
  async function edit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const data = new FormData(event.currentTarget);
    let operation: UserOperation;
    if (mode === "edit")
      operation = {
        action: "update",
        user_id: selected.id,
        role: String(data.get("role")) as Profile["role"],
        active: data.get("active") === "true",
      };
    else
      operation = {
        action: "delete",
        user_id: selected.id,
        confirmation: String(data.get("confirmation")),
      };
    if ((await onSave(operation)) === true) setSelected(null);
  }
  async function resetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!passwordUser || busy) return;
    const data = new FormData(event.currentTarget);
    setPasswordFailed(false);
    const result = await onSave({
      action: "password",
      user_id: passwordUser.id,
      password: String(data.get("password")),
    });
    if (result === true) setPasswordUser(null);
    else setPasswordFailed(true);
  }
  return (
    <section className="user-management">
      <h2>ユーザー管理</h2>
      <p className="muted">
        氏名・住所は登録しません。ログインIDは変更・再利用できません。
      </p>
      <details className="panel">
        <summary>新しいユーザーを登録</summary>
        <form onSubmit={create}>
          <fieldset disabled={busy}>
            <div className="row">
              <IdentifierField kind="user" busy={busy} suggestion={loginId} />
              <label>
                役割
                <select name="role" defaultValue="customer">
                  {Object.entries(labels).map(([role, label]) => (
                    <option value={role} key={role}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              初期パスワード
              <input
                name="password"
                type="password"
                minLength={12}
                maxLength={128}
                autoComplete="new-password"
                required
              />
            </label>
            <small>
              12～128文字。電話・書面で本人確認して案内してください。パスワードは一覧には表示しません。
            </small>
            <button disabled={loginId.pending}>ユーザーを登録</button>
          </fieldset>
        </form>
      </details>
      <label>
        ユーザーを検索
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="ログインID・顧客番号・役割・状態"
        />
      </label>
      <p role="status">
        {visibleUsers.length}件 / 全{users.length}件
      </p>
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={showDeleted}
          onChange={(event) => setShowDeleted(event.target.checked)}
        />
        削除済みも表示する
      </label>
      <div className="inbox-scroll">
        <table className="inbox-table user-table">
          <caption className="sr-only">ユーザー一覧</caption>
          <thead>
            <tr>
              <th scope="col">ログインID</th>
              <th scope="col">顧客番号</th>
              <th scope="col">役割</th>
              <th scope="col">状態</th>
              <th scope="col">操作</th>
            </tr>
          </thead>
          <tbody>
            {visibleUsers.map((user) => (
              <tr key={user.id}>
                <td>
                  {user.login_id}
                  {user.id === currentUserId && <small>ログイン中</small>}
                </td>
                <td>{user.customer_number || "—"}</td>
                <td>{labels[user.role]}</td>
                <td>
                  {user.deleted_at
                    ? "削除済み"
                    : user.active
                      ? "利用中"
                      : "停止中"}
                </td>
                <td>
                  <div className="user-actions user-row-actions">
                    {user.role === "customer" &&
                      user.active &&
                      !user.deleted_at &&
                      onContracts && (
                        <button
                          className="quiet"
                          type="button"
                          disabled={busy}
                          onClick={() => onContracts(user.id)}
                        >
                          契約・請求
                        </button>
                      )}
                    {(["edit", "password", "delete"] as const).map((action) => (
                      <button
                        type="button"
                        className="quiet"
                        key={action}
                        aria-haspopup={
                          action === "password" ? "dialog" : undefined
                        }
                        disabled={
                          busy ||
                          user.id === currentUserId ||
                          Boolean(user.deleted_at)
                        }
                        onClick={() => {
                          if (action === "password") {
                            setSelected(null);
                            setPasswordFailed(false);
                            setPasswordUser(user);
                          } else {
                            setSelected(user);
                            setMode(action);
                          }
                        }}
                      >
                        {action === "edit"
                          ? "編集"
                          : action === "password"
                            ? "パスワード再設定"
                            : "削除"}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!visibleUsers.length && (
        <p role="status">
          {search.trim()
            ? "該当するユーザーはいません。"
            : "表示するユーザーはいません。"}
        </p>
      )}
      {selected && (
        <section
          className="panel user-editor"
          key={`${selected.id}:${mode}`}
          aria-label={`${selected.login_id}の${mode === "edit" ? "編集" : "削除確認"}`}
        >
          <h3>
            {selected.login_id}：
            {mode === "edit" ? "ユーザー情報の編集" : "ユーザー削除"}
          </h3>
          <form onSubmit={edit}>
            <fieldset disabled={busy}>
              {mode === "edit" ? (
                <>
                  <label>
                    役割
                    <select name="role" defaultValue={selected.role}>
                      {Object.entries(labels).map(([role, label]) => (
                        <option value={role} key={role}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    利用状態
                    <select
                      name="active"
                      defaultValue={String(selected.active)}
                    >
                      <option value="true">利用中</option>
                      <option value="false">停止中</option>
                    </select>
                  </label>
                  <small>
                    契約物件が紐付いた顧客は、役割を変更できません。
                  </small>
                </>
              ) : (
                <>
                  <p>
                    このユーザーをログイン不可にします。物件・作業報告・依頼などの履歴と登録IDは保持され、削除済みIDは再利用できません。この画面から復元はできません。
                  </p>
                  <label>
                    確認のためログインID「{selected.login_id}」を入力
                    <input name="confirmation" autoComplete="off" required />
                  </label>
                </>
              )}
              <div className="user-actions">
                <button>
                  {mode === "delete" ? "削除してログインを停止" : "変更を保存"}
                </button>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => setSelected(null)}
                >
                  キャンセル
                </button>
              </div>
            </fieldset>
          </form>
        </section>
      )}
      <dialog
        ref={passwordDialog}
        className="password-dialog"
        aria-labelledby={passwordTitle}
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) setPasswordUser(null);
        }}
      >
        {passwordUser && (
          <form onSubmit={resetPassword}>
            <h3 id={passwordTitle}>
              {passwordUser.login_id} のパスワード再設定
            </h3>
            <p>
              電話・書面での本人確認後に設定してください。以前のログイン状態は無効になります。
            </p>
            {passwordFailed && (
              <p className="error" role="alert">
                {saveError ||
                  "パスワードを再設定できませんでした。再度お試しください。"}
              </p>
            )}
            <fieldset disabled={busy}>
              <label>
                新しいパスワード
                <input
                  name="password"
                  type="password"
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                  required
                />
              </label>
              <div className="user-actions">
                <button>パスワードを再設定</button>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => setPasswordUser(null)}
                >
                  キャンセル
                </button>
              </div>
            </fieldset>
          </form>
        )}
      </dialog>
    </section>
  );
}
