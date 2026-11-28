export class PdfReadError extends Error {
  code: "PDF_PASSWORD" | "PDF_PASSWORD_WRONG" | "PDF_INVALID" | "PDF_TOO_LARGE";
}
export function readPdfPages(bytes: Uint8Array | Buffer, password?: string): Promise<{ page: number; items: { str: string; x: number; y: number; width: number }[] }[]>;

