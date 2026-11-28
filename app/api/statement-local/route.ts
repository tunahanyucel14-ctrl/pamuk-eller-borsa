import { NextResponse } from "next/server";
import { parseStatement } from "../../../lib/statement-local-parser.cjs";
import { readPdfPages, PdfReadError } from "../../../lib/statement-pdf-reader.mjs";
import { readLimitedJson } from "../../../lib/read-limited-json.cjs";

// Yapay zekasız ekstre okuma: PDF metin katmanı + kural tabanlı ayrıştırıcı. Hiçbir harici yapay zekâ servisi çağrılmaz.
export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_FILE_BYTES = 6 * 1024 * 1024;

function validPdf(bytes: Buffer) {
  return bytes.length >= 8 && bytes.subarray(0, 5).toString("ascii") === "%PDF-";
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<Buffer | null> {
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, total);
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  }
}

export async function POST(request: Request) {
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (!token || token.length > 4096) return NextResponse.json({ error: "Giriş yapman gerekiyor." }, { status: 401 });
  if (Number(request.headers.get("content-length") || 0) > 16_000) return NextResponse.json({ error: "İstek çok büyük." }, { status: 413 });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "https://tdwoqankjznioxnupsvn.supabase.co";
  const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "sb_publishable_wFIqSF7Jg2pW2Wu_n_od9g_DrHCTtRj";
  const auth = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: supabaseKey, Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!auth?.ok) return NextResponse.json({ error: "Oturum doğrulanamadı." }, { status: 401 });
  const user = await auth.json().catch(() => null) as { id?: string } | null;
  if (!user?.id) return NextResponse.json({ error: "Kullanıcı doğrulanamadı." }, { status: 401 });

  const parsedBody = await readLimitedJson<unknown>(request, 16_000);
  if (!parsedBody.ok) return NextResponse.json({ error: parsedBody.reason === "too_large" ? "İstek çok büyük." : "İstek gövdesi geçersiz." }, { status: parsedBody.reason === "too_large" ? 413 : 400 });
  const payload = parsedBody.value as { files?: unknown; password?: unknown } | null;
  const files = payload && Array.isArray(payload.files) ? payload.files : [];
  const password = typeof payload?.password === "string" && payload.password.length <= 128 ? payload.password : undefined;
  if (files.length !== 1) return NextResponse.json({ error: "Yerel okuma için tek bir PDF dosyası gerekir." }, { status: 400 });

  const item = files[0] as { path?: unknown; mimeType?: unknown } | null;
  const path = item && typeof item.path === "string" ? item.path : "";
  if (!path || path.length > 320 || !path.startsWith(user.id + "/") || path.includes("..") || path.includes("\\") ||
    !/^([0-9a-f-]{36})\/[0-9]{10,}-[A-Za-z0-9._-]{1,200}$/i.test(path) || item?.mimeType !== "application/pdf") {
    return NextResponse.json({ error: "Dosya yolu veya biçimi geçersiz." }, { status: 400 });
  }

  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  let stage = "dosya doğrulama";
  try {
    const stored = await fetch(`${supabaseUrl}/storage/v1/object/authenticated/receipts/${encodedPath}`, {
      headers: { apikey: supabaseKey, Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(12000),
    }).catch(() => null);
    if (!stored?.ok) return NextResponse.json({ error: "Dosyaya güvenli depolama alanından ulaşılamadı." }, { status: 400 });
    const bytes = await readLimitedBody(stored, MAX_FILE_BYTES);
    if (!bytes || !bytes.length || !validPdf(bytes)) return NextResponse.json({ error: "Dosya içeriği geçersiz veya 6 MB sınırını aşıyor." }, { status: 400 });

    stage = "PDF metin okuma";
    const pages = await readPdfPages(new Uint8Array(bytes), password);

    stage = "ekstre ayrıştırma";
    const result = parseStatement(pages);
    if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: 422 });
    return NextResponse.json({ rows: result.rows, metadata: result.metadata });
  } catch (error) {
    if (error instanceof PdfReadError) return NextResponse.json({ error: error.message, code: error.code }, { status: 422 });
    console.error("[statement-local] processing failed", { stage, errorName: error instanceof Error ? error.name : "UnknownError" });
    return NextResponse.json({ error: "Ekstre işlenirken " + stage + " aşamasında hata oluştu.", code: "STATEMENT_LOCAL" }, { status: 422 });
  } finally {
    await fetch(`${supabaseUrl}/storage/v1/object/receipts/${encodedPath}`, { method: "DELETE", headers: { apikey: supabaseKey, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  }
}

