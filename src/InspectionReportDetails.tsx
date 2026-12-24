import CustomerReportPhoto from "./CustomerReportPhoto";
import { useState } from "react";
import {
  PhotoSlides,
  ReportModal,
  ReportPhotoGallery,
  type ReportPhoto,
} from "./ReportPhotoGallery";
import type { Report } from "./Timeline";
import { correctionDate } from "./ExpenseCorrectionHistory";
import {
  resultLabel,
  type InspectionItem,
  type InspectionSubject,
  type InspectionResult,
  type ReportRevision,
} from "./inspections";
export function InspectionReportDetails({
  report,
  subjects,
  items,
  results,
  newPhotos = {},
}: {
  report: Pick<
    Report,
    | "publication_status"
    | "started_at"
    | "finished_at"
    | "work_status"
    | "work_units"
    | "work_request_id"
    | "customer_designated_day"
    | "not_performed_reason"
    | "inspection_version"
  >;
  subjects: InspectionSubject[];
  items: InspectionItem[];
  results: InspectionResult[];
  newPhotos?: Record<string, File[]>;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const grouped = new Map(results.map((row) => [row.item_id, row]));
  const selection = selected ? grouped.get(selected) : undefined;
  const selectedItem = items.find((item) => item.id === selected);
  const selectedSubject = subjects.find(
    (subject) => subject.id === selectedItem?.subject_id,
  );
  return (
    <div className="inspection-report">
      {report.publication_status === "draft" && (
        <p className="tag">下書き・顧客には非表示</p>
      )}
      {report.started_at && report.finished_at && (
        <small>
          点検日時：{correctionDate(report.started_at)} ～{" "}
          {correctionDate(report.finished_at)}
        </small>
      )}
      {report.work_status === "not_performed" && (
        <p>
          <strong>作業未実施</strong>：{report.not_performed_reason}
        </p>
      )}
      {report.work_units != null && <p>実績単位数 {report.work_units} 単位</p>}
      {report.work_request_id && <p>承認済みの追加作業</p>}
      {report.customer_designated_day && <p>顧客による指定日作業</p>}
      {report.inspection_version != null && (
        <details>
          <summary>点検結果（{results.length}項目）</summary>
          <table className="inspection-summary-table">
            <thead>
              <tr>
                <th scope="col">部位</th>
                <th scope="col">点検項目・結果</th>
              </tr>
            </thead>
            <tbody>
              {subjects.map((subject) => {
                const checks = items.filter(
                  (item) =>
                    item.subject_id === subject.id && grouped.has(item.id),
                );
                if (!checks.length) return null;
                return (
                  <tr key={subject.id}>
                    <th scope="row">
                      {subject.category}：{subject.label}
                    </th>
                    <td>
                      <div className="inspection-summary-grid">
                        {checks.map((item) => {
                          const row = grouped.get(item.id)!;
                          const count =
                            (row.related_photo_paths?.length ?? 0) +
                            (newPhotos[item.id]?.length ?? 0);
                          const attention =
                            row.status === "checked" &&
                            (row.result === "present" ||
                              (item.result_kind === "severity" &&
                                ["little", "many", "very_many"].includes(
                                  row.result ?? "",
                                )));
                          const detail =
                            attention ||
                            !!row.memo ||
                            !!row.reason ||
                            count > 0;
                          const content = (
                            <>
                              <strong>{item.label}</strong>
                              <span>
                                {resultLabel(
                                  row.status === "checked"
                                    ? row.result
                                    : row.status,
                                )}
                              </span>
                              {(count > 0 || row.memo || row.reason) && (
                                <small>
                                  {[
                                    row.memo && "メモ",
                                    row.reason && "理由",
                                    count > 0 && `画像 ${count}枚`,
                                  ]
                                    .filter(Boolean)
                                    .join("・")}
                                </small>
                              )}
                            </>
                          );
                          const className = attention
                            ? "inspection-summary-item inspection-attention"
                            : "inspection-summary-item";
                          return detail ? (
                            <button
                              key={item.id}
                              type="button"
                              className={className}
                              onClick={() => setSelected(item.id)}
                            >
                              {content}
                            </button>
                          ) : (
                            <div key={item.id} className={className}>
                              {content}
                            </div>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </details>
      )}
      {selection && selectedItem && (
        <ReportModal
          title={`${selectedSubject?.label ?? ""}：${selectedItem.label}`}
          onClose={() => setSelected(null)}
        >
          <p>
            結果：
            {resultLabel(
              selection.status === "checked"
                ? selection.result
                : selection.status,
            )}
          </p>
          {selection.reason && <p className="body">理由：{selection.reason}</p>}
          <p className="body">
            {selection.memo ? `メモ：${selection.memo}` : "メモはありません。"}
          </p>
          <PhotoSlides
            photos={
              [
                ...(selection.related_photo_paths ?? []),
                ...(newPhotos[selectedItem.id] ?? []),
              ] as ReportPhoto[]
            }
          />
        </ReportModal>
      )}
    </div>
  );
}
const labels: Record<string, string> = {
  kind: "作業種別",
  body: "報告内容",
  performed_on: "作業日",
  photo_paths: "写真",
  publication_status: "公開状態",
  work_status: "実施状態",
  work_units: "実績単位数",
  work_request_id: "追加作業の依頼",
  customer_designated_day: "顧客による指定日作業",
  not_performed_reason: "作業未実施の理由",
  started_at: "開始日時",
  finished_at: "終了日時",
};
function RevisionValue({
  field,
  value,
  urls,
  authenticatedPhotos,
}: {
  field: string;
  value: unknown;
  urls?: Record<string, string>;
  authenticatedPhotos: boolean;
}) {
  if (field === "photo_paths")
    return (
      <div className="photos">
        {Array.isArray(value) && value.length
          ? value.map((path, index) =>
              authenticatedPhotos ? (
                <CustomerReportPhoto
                  key={String(path)}
                  path={String(path)}
                  alt={`履歴の写真 ${index + 1}`}
                />
              ) : urls?.[String(path)] ? (
                <a
                  key={String(path)}
                  href={urls[String(path)]}
                  target="_blank"
                  rel="noreferrer"
                >
                  <img
                    src={urls[String(path)]}
                    alt={`履歴の写真 ${index + 1}`}
                    loading="lazy"
                  />
                </a>
              ) : (
                <span key={String(path)}>
                  写真{index + 1}（取得できません）
                </span>
              ),
            )
          : "なし"}
      </div>
    );
  if (field.startsWith("check:") && value && typeof value === "object") {
    const row = value as InspectionResult;
    return (
      <>
        <p className="body">
          {resultLabel(row.status === "checked" ? row.result : row.status)}
          {row.reason ? `／理由：${row.reason}` : ""}
          {row.memo ? `／メモ：${row.memo}` : ""}
        </p>
        <ReportPhotoGallery
          photos={row.related_photo_paths ?? []}
          title="履歴の関連画像"
        />
      </>
    );
  }
  if (
    (field === "started_at" || field === "finished_at") &&
    typeof value === "string"
  )
    return <p>{correctionDate(value)}</p>;
  if (field === "customer_designated_day")
    return <p>{value === true ? "指定日あり" : "指定日なし"}</p>;
  if (field === "work_request_id")
    return <p>{value ? "承認済みの依頼に紐づけ済み" : "紐づけなし"}</p>;
  return <p className="body">{resultLabel(value)}</p>;
}
export function ReportRevisionHistory({
  revisions,
  authenticatedPhotos = false,
  subjects,
  items,
}: {
  revisions: ReportRevision[];
  authenticatedPhotos?: boolean;
  subjects: InspectionSubject[];
  items: InspectionItem[];
}) {
  if (!revisions.length) return null;
  return (
    <details className="correction-history report-revisions">
      <summary>報告の編集履歴（{revisions.length}件）</summary>
      {[...revisions]
        .sort((a, b) => b.revision - a.revision)
        .map((row) => (
          <article key={row.id}>
            <time dateTime={row.created_at}>
              {correctionDate(row.created_at)}
            </time>
            <small>
              {row.actor_role === "admin" ? "管理者" : "作業者"}による編集
            </small>
            <p className="body">編集理由：{row.reason}</p>
            {Object.keys(row.after_values).map((field) => {
              const item = items.find((i) => i.id === field.slice(6));
              const subject = subjects.find((s) => s.id === item?.subject_id);
              return (
                <details className="revision-field" key={field}>
                  <summary>
                    {labels[field] ||
                      (item
                        ? `${subject?.label || ""}・${item.label}`
                        : "点検項目")}
                  </summary>
                  <strong>変更前</strong>
                  <RevisionValue
                    field={field}
                    value={row.before_values[field]}
                    urls={row.photo_urls}
                    authenticatedPhotos={authenticatedPhotos}
                  />
                  <strong>変更後</strong>
                  <RevisionValue
                    field={field}
                    value={row.after_values[field]}
                    urls={row.photo_urls}
                    authenticatedPhotos={authenticatedPhotos}
                  />
                </details>
              );
            })}
          </article>
        ))}
    </details>
  );
}
