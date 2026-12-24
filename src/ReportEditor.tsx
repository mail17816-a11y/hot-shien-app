import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type { Report, Property, WorkRequest } from "./Timeline";
import { ExpenseInputs, type Expense } from "./Expenses";
import { InspectionReportDetails } from "./InspectionReportDetails";
import {
  ReportModal,
  ReportPhotoGallery,
  ReportPhotoImage,
} from "./ReportPhotoGallery";
import {
  maxReportPhotos,
  reportPhotoTypes,
  resizeReportPhotos,
} from "./reportPhotos";
import {
  resultOptions,
  isLightWork,
  maxReportWorkUnits,
  type InspectionItem,
  type InspectionSubject,
  type InspectionResult,
  type ReportSave,
} from "./inspections";
import type { WorkQuote } from "./WorkQuote";

type PendingReport = {
  data: ReportSave;
  files: File[];
  relatedFiles: Record<string, File[]>;
  expenses: Pick<Expense, "item" | "amount_yen">[];
};

const localTime = (value?: string | null) =>
  value
    ? new Intl.DateTimeFormat("sv-SE", {
        timeZone: "Asia/Tokyo",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(value))
    : "";
export default function ReportEditor({
  report,
  property,
  extraWork = [],
  initialKind,
  initialDate,
  subjects,
  items,
  results,
  busy,
  savedExpenses = [],
  onChange,
  onSave,
  onClose,
}: {
  report?: Report;
  property?: Property;
  extraWork?: { request: WorkRequest; quote: WorkQuote }[];
  initialKind?: string;
  initialDate?: string;
  subjects: InspectionSubject[];
  items: InspectionItem[];
  results: InspectionResult[];
  busy: boolean;
  savedExpenses?: Expense[];
  onChange: () => void;
  onSave: (
    data: ReportSave,
    files: File[],
    expenses: { item: string; amount_yen: number }[],
    relatedFiles: Record<string, File[]>,
  ) => Promise<boolean>;
  onClose: () => void;
}) {
  const [kind, setKind] = useState(report?.kind || initialKind || "定期巡回");
  const [work, setWork] = useState(report?.work_status || "completed");
  const inspection = report
    ? report.inspection_version != null
    : kind === "定期巡回";
  const templateVersion = Math.max(
    0,
    ...subjects.map((subject) => subject.template_version),
  );
  const assigned = report
    ? items.filter((i) => results.some((r) => r.item_id === i.id))
    : items.filter((item) =>
        subjects.some(
          (subject) =>
            subject.id === item.subject_id &&
            subject.template_version === templateVersion,
        ),
      );
  const [checks, setChecks] = useState<Record<string, InspectionResult>>({});
  const [kept, setKept] = useState(report?.photo_paths || []);
  const [files, setFiles] = useState<File[]>([]);
  const [relatedFiles, setRelatedFiles] = useState<Record<string, File[]>>({});
  const [relatedEditor, setRelatedEditor] = useState<{
    item: InspectionItem;
    paths: string[];
    files: File[];
  } | null>(null);
  const [processingPhotos, setProcessingPhotos] = useState(false);
  const resizing = useRef(false);
  const [photoError, setPhotoError] = useState("");
  const [workUnits, setWorkUnits] = useState(
    report?.work_units?.toString() ?? "",
  );
  const [preview, setPreview] = useState<PendingReport | null>(null);
  const [formError, setFormError] = useState("");
  const previewDialog = useRef<HTMLDialogElement>(null);
  const previewTitle = useId();
  useLayoutEffect(() => {
    const dialog = previewDialog.current;
    if (preview && !dialog?.open) dialog?.showModal();
    if (!preview && dialog?.open) dialog.close();
  }, [preview]);
  const canInspect = assigned.length > 0;
  const wholeWorkSkipped = work === "not_performed";
  function checkFor(id: string): InspectionResult {
    return (
      checks[id] ??
      results.find((row) => row.item_id === id) ?? {
        item_id: id,
        status: "unconfirmed",
        result: null,
        reason: "",
        memo: "",
      }
    );
  }
  function change(id: string, patch: Partial<InspectionResult>) {
    setChecks((old) => ({
      ...old,
      [id]: { ...checkFor(id), ...old[id], ...patch },
    }));
  }
  function effectiveCheck(id: string): InspectionResult {
    const row = checkFor(id);
    return wholeWorkSkipped && row.status !== "not_applicable"
      ? { ...row, status: "not_performed", result: null, reason: "" }
      : row;
  }
  async function choosePhotos(input: HTMLInputElement, related: boolean) {
    if (resizing.current) return;
    const selected = Array.from(input.files ?? []);
    input.value = "";
    if (!selected.length) return;
    setPhotoError("");
    if (!related && kept.length + selected.length > maxReportPhotos) {
      setPhotoError(`報告全体の写真は合計${maxReportPhotos}枚までです。`);
      return;
    }
    resizing.current = true;
    setProcessingPhotos(true);
    try {
      const next = await resizeReportPhotos(selected);
      if (related)
        setRelatedEditor(
          (old) => old && { ...old, files: [...old.files, ...next] },
        );
      else {
        setFiles(next);
        onChange();
      }
    } catch (error) {
      setPhotoError(
        error instanceof Error ? error.message : "画像を縮小できませんでした。",
      );
    } finally {
      resizing.current = false;
      setProcessingPhotos(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (resizing.current) return;
    setFormError("");
    const form = event.currentTarget,
      data = new FormData(form),
      day = String(data.get("date"));
    const wantsPreview =
      (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
      "preview";
    const reason = String(data.get("reason") || "").trim();
    const unperformed = String(data.get("not_performed_reason") || "").trim();
    const selectedResults = inspection
      ? assigned.map((item) => effectiveCheck(item.id))
      : [];
    if (kept.length + files.length > maxReportPhotos) {
      setFormError(`報告全体の写真は合計${maxReportPhotos}枚までです。`);
      return;
    }
    const costs = data.getAll("expense_item").map((item, i) => ({
      item: String(item).trim(),
      amount_yen: Number(data.getAll("expense_amount")[i]),
    }));
    const pending: PendingReport = {
      data: {
        id: report?.id,
        revision: report?.revision,
        property_id: property?.id || "",
        kind,
        body: String(data.get("body")).trim(),
        performed_on: day,
        work_request_id: String(data.get("work_request_id") || "") || null,
        customer_designated_day: data.has("customer_designated_day"),
        publication_status: wantsPreview ? "published" : "draft",
        work_status: work,
        work_units:
          isLightWork(kind) && work === "completed" ? Number(workUnits) : null,
        not_performed_reason: unperformed,
        started_at: data.get("start_time")
          ? `${day}T${data.get("start_time")}:00+09:00`
          : null,
        finished_at: data.get("end_time")
          ? `${day}T${data.get("end_time")}:00+09:00`
          : null,
        results: selectedResults,
        photo_paths: kept,
        reason,
      },
      files,
      relatedFiles: inspection ? relatedFiles : {},
      expenses: costs,
    };
    if (wantsPreview) {
      if (
        inspection &&
        work === "completed" &&
        (!pending.data.started_at ||
          !pending.data.finished_at ||
          selectedResults.some((row) => row.status === "unconfirmed"))
      ) {
        setFormError(
          "公開するには、開始・終了時刻を入力し、未確認の点検項目を確認してください。",
        );
        return;
      }
      setPreview(pending);
    } else {
      await save(pending);
    }
  }
  async function save(pending: PendingReport) {
    if (busy) return;
    const saved = await onSave(
      pending.data,
      pending.files,
      pending.expenses,
      pending.relatedFiles,
    );
    if (saved) onClose();
  }
  return (
    <section className="panel report-editor">
      <h2>{report ? "報告を編集" : "新しい作業記録"}</h2>
      <p>
        {property?.property_number || "物件を選択してください"}
        {report?.publication_status === "published"
          ? "：公開済み報告の訂正は顧客にも通知されます。"
          : "：下書きは顧客には表示されません。"}
      </p>
      <form onSubmit={submit} onChange={onChange}>
        <fieldset disabled={busy || !property}>
          <div className="row">
            <label>
              作業種別
              <select
                name="kind"
                value={kind}
                disabled={Boolean(report)}
                onChange={(e) => setKind(e.target.value)}
              >
                {(report
                  ? [report.kind]
                  : ["定期巡回", "除草・清掃等", "郵便物画像報告", "郵便物転送"]
                ).map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </label>
            <label>
              作業日
              <input
                name="date"
                type="date"
                defaultValue={
                  report?.performed_on ??
                  initialDate ??
                  new Intl.DateTimeFormat("sv-SE", {
                    timeZone: "Asia/Tokyo",
                  }).format(new Date())
                }
                required
              />
            </label>
          </div>
          {(extraWork.length > 0 || report?.work_request_id) && (
            <label>
              追加作業の依頼
              <select
                key={kind}
                name="work_request_id"
                defaultValue={report?.work_request_id ?? ""}
              >
                <option value="">依頼に紐づけない</option>
                {report?.work_request_id &&
                  !extraWork.some(
                    ({ request }) => request.id === report.work_request_id,
                  ) && (
                    <option value={report.work_request_id}>
                      現在の紐づけを維持
                    </option>
                  )}
                {extraWork
                  .filter(
                    ({ request }) =>
                      request.id === report?.work_request_id ||
                      (request.kind === "除草・清掃"
                        ? isLightWork(kind)
                        : request.kind === kind),
                  )
                  .map(({ request, quote }) => (
                    <option value={request.id} key={request.id}>
                      {request.kind} · {quote.scope.slice(0, 45)} · 上限{" "}
                      {quote.max_units} ·{" "}
                      {quote.amount_yen.toLocaleString("ja-JP")}円
                    </option>
                  ))}
              </select>
            </label>
          )}
          <label className="checkbox-label">
            <input
              type="checkbox"
              name="customer_designated_day"
              defaultChecked={report?.customer_designated_day}
            />
            顧客が作業日を指定した
          </label>
          <div className="row">
            <label>
              開始時刻（日本時間）
              <input
                type="time"
                name="start_time"
                defaultValue={localTime(report?.started_at)}
              />
            </label>
            <label>
              終了時刻（日本時間）
              <input
                type="time"
                name="end_time"
                defaultValue={localTime(report?.finished_at)}
              />
            </label>
          </div>
          <label>
            今回の作業
            <select
              value={work}
              onChange={(e) => setWork(e.target.value as typeof work)}
            >
              <option value="completed">
                実施済み（一部未実施も記録できます）
              </option>
              <option value="not_performed">作業全体を未実施</option>
            </select>
          </label>
          {work === "not_performed" && (
            <label>
              作業未実施の理由
              <textarea
                name="not_performed_reason"
                required
                maxLength={2000}
                defaultValue={report?.not_performed_reason}
              />
            </label>
          )}
          {isLightWork(kind) && work === "completed" && (
            <label>
              実績単位数
              <input
                type="number"
                min={1}
                max={maxReportWorkUnits}
                step={1}
                value={workUnits}
                onChange={(event) => setWorkUnits(event.target.value)}
                required
              />
            </label>
          )}
          <label>
            報告内容・その他特記事項
            <textarea
              aria-label="報告内容・その他特記事項"
              name="body"
              rows={4}
              maxLength={5000}
              required
              defaultValue={report?.body}
            />
          </label>
          {inspection && !canInspect && (
            <p className="error">
              点検項目を読み込めませんでした。画面を更新してください。
            </p>
          )}
          {inspection && canInspect && (
            <p className="hint">
              設備がないなど該当しない項目は「点検対象外」を選びます。
            </p>
          )}
          {inspection &&
            subjects
              .filter((s) => assigned.some((i) => i.subject_id === s.id))
              .map((subject) => (
                <details className="inspection-group" key={subject.id} open>
                  <summary>
                    {subject.category}：{subject.label}
                  </summary>
                  {assigned
                    .filter((i) => i.subject_id === subject.id)
                    .map((item) => {
                      const row = effectiveCheck(item.id);
                      const states = [
                        ...(!wholeWorkSkipped
                          ? [
                              ["unconfirmed", "未確認"],
                              ...resultOptions[item.result_kind],
                            ]
                          : []),
                        ["not_performed", "今回未実施"],
                        ["not_applicable", "点検対象外"],
                      ];
                      return (
                        <div className="inspection-check" key={item.id}>
                          <fieldset
                            className="inspection-options"
                            aria-label={`${subject.label}・${item.label}`}
                          >
                            <legend>{item.label}</legend>
                            <div className="inspection-option-list">
                              {states.map(([value, label]) => (
                                <label
                                  className="inspection-option"
                                  key={value}
                                >
                                  <input
                                    type="radio"
                                    name={`inspection-${item.id}`}
                                    value={value}
                                    checked={
                                      (row.status === "checked"
                                        ? row.result
                                        : row.status) === value
                                    }
                                    onChange={() =>
                                      change(
                                        item.id,
                                        value === "unconfirmed" ||
                                          value === "not_applicable" ||
                                          value === "not_performed"
                                          ? {
                                              status: value,
                                              result: null,
                                              reason:
                                                value === "not_performed"
                                                  ? row.reason
                                                  : "",
                                            }
                                          : {
                                              status: "checked",
                                              result: value,
                                              reason: "",
                                            },
                                      )
                                    }
                                  />
                                  <span>{label}</span>
                                </label>
                              ))}
                            </div>
                          </fieldset>
                          {row.status === "not_performed" &&
                            !wholeWorkSkipped && (
                              <label>
                                この項目の未実施理由
                                <textarea
                                  required
                                  maxLength={2000}
                                  value={row.reason}
                                  onChange={(e) =>
                                    change(item.id, { reason: e.target.value })
                                  }
                                />
                              </label>
                            )}
                          <label>
                            メモ
                            <textarea
                              rows={1}
                              maxLength={2000}
                              value={row.memo}
                              onChange={(e) =>
                                change(item.id, { memo: e.target.value })
                              }
                            />
                          </label>
                          <button
                            type="button"
                            className="quiet"
                            disabled={processingPhotos}
                            onClick={() => {
                              setPhotoError("");
                              setRelatedEditor({
                                item,
                                paths: row.related_photo_paths ?? [],
                                files: relatedFiles[item.id] ?? [],
                              });
                            }}
                          >
                            {(row.related_photo_paths?.length ?? 0) +
                              (relatedFiles[item.id]?.length ?? 0) >
                            0
                              ? `関連画像（${(row.related_photo_paths?.length ?? 0) + (relatedFiles[item.id]?.length ?? 0)}枚）`
                              : "関連画像を登録"}
                          </button>
                        </div>
                      );
                    })}
                </details>
              ))}
          {report && report.photo_paths.length > 0 && (
            <div>
              <h3>登録済み写真</h3>
              <p>チェックを外した写真も編集履歴には残ります。</p>
              {report.photo_paths.map((path, i) => (
                <label className="checkbox-label" key={path}>
                  <input
                    type="checkbox"
                    checked={kept.includes(path)}
                    onChange={(e) =>
                      setKept((old) =>
                        e.target.checked
                          ? [...old, path]
                          : old.filter((v) => v !== path),
                      )
                    }
                  />
                  {report.urls?.[i] && (
                    <img
                      className="photo-thumbnail"
                      src={report.urls[i]}
                      alt={`登録済み写真 ${i + 1}`}
                    />
                  )}
                  写真{i + 1}を残す
                </label>
              ))}
            </div>
          )}
          <label>
            写真を追加（合計15枚まで・1枚500KB以下へ自動縮小）
            <input
              type="file"
              accept={reportPhotoTypes.join(",")}
              multiple
              disabled={processingPhotos}
              onChange={(event) =>
                void choosePhotos(event.currentTarget, false)
              }
            />
          </label>
          {processingPhotos && !relatedEditor && (
            <p role="status">画像を縮小しています。</p>
          )}
          {photoError && !relatedEditor && (
            <p role="alert" className="error">
              {photoError}
            </p>
          )}
          {files.length > 0 && (
            <div className="user-actions">
              <span>追加する写真 {files.length}枚</span>
              <button
                type="button"
                className="quiet"
                disabled={processingPhotos}
                onClick={() => {
                  setFiles([]);
                  onChange();
                }}
              >
                選択を取り消す
              </button>
            </div>
          )}
          {!report ? (
            <ExpenseInputs />
          ) : (
            <p className="muted">実費の訂正は管理者の実費管理から行います。</p>
          )}
          {report && (
            <label>
              {report.publication_status === "published"
                ? "編集理由（顧客にも表示されます）"
                : "編集理由"}
              <textarea name="reason" rows={2} required maxLength={2000} />
            </label>
          )}
          {formError && (
            <p className="error" role="alert">
              {formError}
            </p>
          )}
          <div className="user-actions report-editor-actions">
            {report?.publication_status !== "published" && (
              <button
                name="publication_status"
                value="draft"
                disabled={
                  busy || processingPhotos || (inspection && !canInspect)
                }
              >
                下書きを保存
              </button>
            )}
            <button
              name="publication_status"
              value="preview"
              disabled={busy || processingPhotos || (inspection && !canInspect)}
            >
              {report?.publication_status === "published"
                ? "訂正内容をプレビュー"
                : "公開前プレビュー"}
            </button>
            <button type="button" className="quiet" onClick={onClose}>
              編集を閉じる
            </button>
          </div>
        </fieldset>
      </form>
      {relatedEditor && (
        <ReportModal
          title={`${relatedEditor.item.label}の関連画像`}
          onClose={() => {
            if (!resizing.current) {
              setRelatedEditor(null);
              setPhotoError("");
            }
          }}
        >
          <label>
            関連画像を追加（1枚500KB以下へ自動縮小）
            <input
              type="file"
              accept={reportPhotoTypes.join(",")}
              multiple
              disabled={processingPhotos}
              onChange={(event) => void choosePhotos(event.currentTarget, true)}
            />
          </label>
          {processingPhotos && <p role="status">画像を縮小しています。</p>}
          {photoError && (
            <p role="alert" className="error">
              {photoError}
            </p>
          )}
          <div className="photos related-photo-editor">
            {[...relatedEditor.paths, ...relatedEditor.files].map(
              (source, index) => (
                <div
                  key={
                    typeof source === "string"
                      ? source
                      : `${index}:${source.name}`
                  }
                >
                  <ReportPhotoImage
                    source={source}
                    alt={`関連画像 ${index + 1}`}
                  />
                  <button
                    type="button"
                    className="quiet"
                    disabled={processingPhotos}
                    aria-label={`関連画像 ${index + 1} を取り外す`}
                    onClick={() =>
                      setRelatedEditor(
                        (old) =>
                          old &&
                          (typeof source === "string"
                            ? {
                                ...old,
                                paths: old.paths.filter(
                                  (path) => path !== source,
                                ),
                              }
                            : {
                                ...old,
                                files: old.files.filter(
                                  (file) => file !== source,
                                ),
                              }),
                      )
                    }
                  >
                    取り外す
                  </button>
                </div>
              ),
            )}
          </div>
          <button
            type="button"
            disabled={processingPhotos}
            onClick={() => {
              change(relatedEditor.item.id, {
                related_photo_paths: relatedEditor.paths,
              });
              setRelatedFiles((old) => ({
                ...old,
                [relatedEditor.item.id]: relatedEditor.files,
              }));
              onChange();
              setRelatedEditor(null);
              setPhotoError("");
            }}
          >
            反映
          </button>
        </ReportModal>
      )}
      <dialog
        ref={previewDialog}
        className="report-preview-dialog"
        aria-labelledby={previewTitle}
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) setPreview(null);
        }}
      >
        {preview && (
          <>
            <h2 id={previewTitle}>顧客に表示される内容</h2>
            <p>
              {property?.property_number} ／ {preview.data.kind} ／{" "}
              {preview.data.performed_on}
            </p>
            <p className="body">{preview.data.body}</p>
            <InspectionReportDetails
              report={{
                ...preview.data,
                inspection_version: inspection
                  ? (report?.inspection_version ?? templateVersion)
                  : null,
              }}
              subjects={subjects}
              items={items}
              results={preview.data.results}
              newPhotos={preview.relatedFiles}
            />
            <h3>
              写真（{preview.data.photo_paths.length + preview.files.length}枚）
            </h3>
            <ReportPhotoGallery
              photos={[...preview.data.photo_paths, ...preview.files]}
            />
            <h3>実費</h3>
            {(report ? savedExpenses : preview.expenses).length ? (
              <ul>
                {(report ? savedExpenses : preview.expenses).map(
                  (expense, i) => (
                    <li key={i}>
                      {expense.item} ／{" "}
                      {expense.amount_yen.toLocaleString("ja-JP")}円
                    </li>
                  ),
                )}
              </ul>
            ) : (
              <p>なし</p>
            )}
            {report?.publication_status === "published" && (
              <p className="body">編集理由　{preview.data.reason}</p>
            )}
            <div className="user-actions">
              <button
                type="button"
                className="quiet"
                onClick={() => setPreview(null)}
              >
                入力に戻る
              </button>
              <button
                type="button"
                onClick={() => {
                  setPreview(null);
                  void save(preview);
                }}
              >
                {report?.publication_status === "published"
                  ? "訂正を保存"
                  : "顧客に公開"}
              </button>
            </div>
          </>
        )}
      </dialog>
    </section>
  );
}
