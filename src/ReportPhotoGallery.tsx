import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import CustomerReportPhoto from "./CustomerReportPhoto";

export type ReportPhoto = string | File;

export function ReportPhotoImage({
  source,
  alt,
  onOpen,
}: {
  source: ReportPhoto;
  alt: string;
  onOpen?: () => void;
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (typeof source === "string") return;
    const next = URL.createObjectURL(source);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [source]);
  if (typeof source === "string")
    return (
      <CustomerReportPhoto
        key={source}
        path={source}
        alt={alt}
        onOpen={onOpen}
        plain={!onOpen}
      />
    );
  if (!url) return null;
  const img = <img src={url} alt={alt} loading={onOpen ? "lazy" : "eager"} />;
  return onOpen ? (
    <button type="button" className="report-thumbnail" onClick={onOpen}>
      {img}
    </button>
  ) : (
    img
  );
}

export function ReportModal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const current = dialog.current;
    current?.showModal();
    return () => current?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="report-preview-dialog report-media-dialog"
      aria-labelledby={heading}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <div className="section-title">
        <h2 id={heading}>{title}</h2>
        <button type="button" className="quiet" onClick={onClose}>
          閉じる
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function PhotoSlides({
  photos,
  initial = 0,
}: {
  photos: ReportPhoto[];
  initial?: number;
}) {
  const [index, setIndex] = useState(initial);
  const start = useRef<number | null>(null);
  const slides = useRef<HTMLDivElement>(null);
  const current = Math.min(index, photos.length - 1);
  useEffect(() => {
    const frame = requestAnimationFrame(() => slides.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  function move(delta: number) {
    setIndex(Math.min(photos.length - 1, Math.max(0, current + delta)));
  }
  if (!photos.length) return null;
  return (
    <div
      ref={slides}
      className="report-photo-slides"
      aria-label="写真のスライド表示"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        move(event.key === "ArrowRight" ? 1 : -1);
      }}
    >
      <div
        className="report-slide-image"
        onTouchStart={(event) => {
          start.current = event.touches[0].clientX;
        }}
        onTouchCancel={() => {
          start.current = null;
        }}
        onTouchEnd={(event) => {
          if (start.current === null) return;
          const delta = event.changedTouches[0].clientX - start.current;
          start.current = null;
          if (Math.abs(delta) > 45) move(delta < 0 ? 1 : -1);
        }}
      >
        <ReportPhotoImage
          key={current}
          source={photos[current]}
          alt={`写真 ${current + 1}`}
        />
      </div>
      <div className="report-slide-actions">
        <button
          type="button"
          className="quiet"
          disabled={current === 0}
          onClick={() => move(-1)}
        >
          ← 前の写真
        </button>
        <span aria-live="polite">
          {current + 1} / {photos.length}
        </span>
        <button
          type="button"
          className="quiet"
          disabled={current === photos.length - 1}
          onClick={() => move(1)}
        >
          次の写真 →
        </button>
      </div>
    </div>
  );
}

export function ReportPhotoGallery({
  photos,
  title = "報告写真",
}: {
  photos: ReportPhoto[];
  title?: string;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  if (!photos.length) return null;
  return (
    <>
      <div className="photos report-photo-thumbnails">
        {photos.map((source, index) => (
          <ReportPhotoImage
            key={typeof source === "string" ? source : index}
            source={source}
            alt={`${title} ${index + 1}`}
            onOpen={() => setSelected(index)}
          />
        ))}
      </div>
      {selected !== null && (
        <ReportModal title={title} onClose={() => setSelected(null)}>
          <PhotoSlides photos={photos} initial={selected} />
        </ReportModal>
      )}
    </>
  );
}
