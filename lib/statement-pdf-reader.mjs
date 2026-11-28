// PDF'ten konumlu metin okur (pdfjs-dist). Yapay zekâ kullanılmaz; yalnızca PDF içindeki metin katmanı okunur.
const MAX_PAGES = 30;

export class PdfReadError extends Error {
  constructor(code, message) { super(message); this.name = "PdfReadError"; this.code = code; }
}

export async function readPdfPages(bytes, password) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  let doc;
  let task;
  const release = async () => { if (task && typeof task.destroy === "function") await task.destroy().catch(() => undefined); };
  try {
    task = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      password: password || undefined,
      useSystemFonts: true,
      isEvalSupported: false,
      disableFontFace: true,
      verbosity: 0
    });
    doc = await task.promise;
  } catch (error) {
    await release();
    if (error && error.name === "PasswordException") {
      throw new PdfReadError(password ? "PDF_PASSWORD_WRONG" : "PDF_PASSWORD", password ? "PDF şifresi yanlış." : "Bu PDF şifreli. Bankanın verdiği şifreyi gir.");
    }
    throw new PdfReadError("PDF_INVALID", "PDF dosyası açılamadı veya bozuk.");
  }
  if (doc.numPages > MAX_PAGES) {
    await release();
    throw new PdfReadError("PDF_TOO_LARGE", "PDF en fazla " + MAX_PAGES + " sayfa olabilir. Ekstreyi tarih aralıklarına bölerek yükle.");
  }
  const pages = [];
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items = [];
      for (const item of content.items) {
        if (!item || typeof item.str !== "string" || !item.transform) continue;
        items.push({ str: item.str, x: item.transform[4], y: viewport.height - item.transform[5], width: item.width || 0 });
      }
      pages.push({ page: n, items });
      page.cleanup();
    }
  } finally {
    await release();
  }
  return pages;
}

