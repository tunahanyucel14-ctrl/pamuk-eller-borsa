const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const route = fs.readFileSync(path.join(root, "app/api/statement-local/route.ts"), "utf8");
const page = fs.readFileSync(path.join(root, "app/panel/aktarim/page.tsx"), "utf8");
const config = fs.readFileSync(path.join(root, "next.config.ts"), "utf8");

test("yerel ekstre rotası yapay zekâ servisi çağırmaz", () => {
  assert.doesNotMatch(route, /ai-gateway|postAiRequest|openai|qwen/i);
  assert.match(route, /readPdfPages/);
  assert.match(route, /parseStatement/);
});

test("yerel ekstre rotası oturum, dosya sahipliği ve geçici dosya temizliğini korur", () => {
  assert.match(route, /auth\/v1\/user/);
  assert.match(route, /path\.startsWith\(user\.id \+ "\/"\)/);
  assert.match(route, /object\/authenticated\/receipts/);
  assert.match(route, /finally\s*\{[\s\S]*method: "DELETE"/);
  assert.match(route, /readLimitedBody/);
  assert.doesNotMatch(route, /console\.(log|error)\([^)]*password/i);
});

test("aktarım ekranı PDF'i önce yerel okur, yapay zekâya yalnız kullanıcı onayıyla geçer ve önizlemeden önce kaydetmez", () => {
  assert.match(page, /\/api\/statement-local/);
  assert.match(page, /runStatement\(selected,pdfCount===1\?"local":"ai",""\)/);
  assert.match(page, /onClick=\{\(\)=>void runStatement\(\[aiOffer\],"ai",""\)\}/);
  assert.match(page, /PDF_PASSWORD/);
  assert.match(page, /setRows\(extracted\.map/);
  assert.match(page, /async function importRows/);
});

test("pdfjs sunucuda dış paket olarak çalışır ve worker dosyası dağıtıma eklenir", () => {
  assert.match(config, /serverExternalPackages:\s*\["pdfjs-dist"\]/);
  assert.match(config, /pdf\.worker\.mjs/);
});

