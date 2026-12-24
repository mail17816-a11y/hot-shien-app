export const maxReportPhotos = 15;
export const maxReportPhotoBytes = 500_000;
export const reportPhotoTypes = ["image/jpeg", "image/png", "image/webp"];

export function validReportPhoto(file: File) {
  return (
    reportPhotoTypes.includes(file.type) &&
    file.size > 0 &&
    file.size <= maxReportPhotoBytes
  );
}

export async function resizeReportPhotos(files: File[]) {
  const resized: File[] = [];
  for (const file of files) {
    if (!reportPhotoTypes.includes(file.type)) {
      throw new Error(
        `${file.name} を処理できません。JPEG・PNG・WebPを選んでください。`,
      );
    }
    if (validReportPhoto(file)) {
      resized.push(file);
      continue;
    }
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("画像の縮小を開始できません。");
      let scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
      for (;;) {
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        let compressed: Blob | null = null;
        for (const quality of [0.88, 0.76, 0.64]) {
          compressed = await new Promise((resolve) =>
            canvas.toBlob(resolve, "image/jpeg", quality),
          );
          if (compressed && compressed.size <= maxReportPhotoBytes) break;
        }
        if (
          compressed &&
          compressed.size > 0 &&
          compressed.size <= maxReportPhotoBytes
        ) {
          resized.push(
            new File([compressed], file.name.replace(/\.[^.]+$/, "") + ".jpg", {
              type: "image/jpeg",
            }),
          );
          break;
        }
        if (Math.max(canvas.width, canvas.height) <= 160) {
          throw new Error(`${file.name} を500KB以下に縮小できませんでした。`);
        }
        scale *= 0.72;
      }
    } finally {
      bitmap.close();
    }
  }
  return resized;
}
