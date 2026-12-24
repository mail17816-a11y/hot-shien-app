import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";

export default function CustomerReportPhoto({
  path,
  alt,
  onOpen,
  plain,
}: {
  path: string;
  alt: string;
  onOpen?: () => void;
  plain?: boolean;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [photo, setPhoto] = useState<string | null | undefined>();

  useEffect(() => {
    const placeholder = anchor.current;
    if (!placeholder || !supabase) return;
    const bucket = supabase.storage.from("report-photos");
    const controller = new AbortController();
    let objectUrl: string | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        void (async () => {
          try {
            const { data } = await bucket.download(
              path,
              {},
              {
                signal: controller.signal,
                cache: "no-store",
              },
            );
            if (controller.signal.aborted) return;
            if (data) objectUrl = URL.createObjectURL(data);
            setPhoto(objectUrl ?? null);
          } catch {
            if (!controller.signal.aborted) setPhoto(null);
          }
        })();
      },
      { rootMargin: "120px" },
    );
    observer.observe(placeholder);
    return () => {
      observer.disconnect();
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path]);

  return (
    <span ref={anchor} className="customer-report-photo">
      {photo ? (
        onOpen ? (
          <button type="button" className="report-thumbnail" onClick={onOpen}>
            <img src={photo} alt={alt} />
          </button>
        ) : plain ? (
          <img src={photo} alt={alt} />
        ) : (
          <a href={photo} target="_blank" rel="noreferrer">
            <img src={photo} alt={alt} />
          </a>
        )
      ) : (
        <small>
          {alt}（{photo === null ? "取得できません" : "読み込み待ち"}）
        </small>
      )}
    </span>
  );
}
