"use strict";
/**
 * Pamuk Eller · Yapay zekasız ekstre ayrıştırıcı (kural tabanlı)
 *
 * Girdi : PDF'ten konumlu metin parçaları ({ str, x, y, width }) — y yukarıdan aşağıya.
 * Çıktı : { ok, rows, metadata } — /api/statement ile aynı şekil, böylece İçe Aktar ekranı değişmeden çalışır.
 *
 * Yöntem:
 *  1) Metin parçaları satırlara ve hücrelere gruplanır (konum tabanlı).
 *  2) Tablo başlığı (Tarih / Açıklama / Borç / Alacak / Tutar / Bakiye / Taksit) bulunur ve sütunlar çıkarılır.
 *  3) Her işlem satırı sütunlara yerleştirilir; çok satırlı açıklamalar birleştirilir.
 *  4) Yön (gelir/gider) sırayla: Borç/Alacak sütunu → bakiye farkı doğrulaması → işaret → anahtar kelime.
 *  5) Ekstre özetiyle (toplam borç/alacak) karşılaştırılır; uyuşmazlık uyarıya dönüşür.
 * Hiçbir yapay zekâ servisi çağrılmaz.
 */

const { detectBankInText } = require("./bank-recognition.cjs");

const MAX_ROWS = 1000;

const MONTHS = {
  ocak: 1, subat: 2, mart: 3, nisan: 4, mayis: 5, haziran: 6, temmuz: 7, agustos: 8, eylul: 9, ekim: 10, kasim: 11, aralik: 12,
  oca: 1, sub: 2, mar: 3, nis: 4, may: 5, haz: 6, tem: 7, agu: 8, eyl: 9, eki: 10, kas: 11, ara: 12
};

function fold(value) {
  return String(value || "")
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i")
    .replace(/\s+/g, " ")
    .trim();
}

function round2(n) { return Math.round(n * 100) / 100; }

/* ------------------------------------------------------------------ */
/* Sayı ve tarih okuma                                                 */
/* ------------------------------------------------------------------ */

// Ondalık kısmı zorunlu (",56" / ".56"): tarih, taksit (3/6) ve referans numaralarıyla karışmaz.
const AMOUNT_RE = /^([+\-−]?)\(?([+\-−]?)(\d{1,3}(?:[.,]\d{3})+|\d+)[.,](\d{2})\)?\s*([+\-−]?)$/;

function parseAmountCell(raw) {
  let s = String(raw || "").replace(/\u00a0/g, " ").trim();
  s = s.replace(/^(?:TL|TRY|₺)\s*/i, "").replace(/\s*(?:TL|TRY|₺)$/i, "").trim();
  if (!s) return null;
  const m = s.match(AMOUNT_RE);
  if (!m) return null;
  const lead = m[1] || m[2];
  const tail = m[5];
  const parenthesized = /^\(.*\)$/.test(s);
  const intPart = m[3].replace(/[.,]/g, "");
  const value = Number(intPart + "." + m[4]);
  if (!Number.isFinite(value)) return null;
  const negative = lead === "-" || lead === "−" || tail === "-" || tail === "−" || parenthesized;
  const positive = lead === "+" || tail === "+";
  return { value: round2(value), sign: negative ? "-" : positive ? "+" : null };
}

function isCurrencyToken(text) { return /^(?:TL|TRY|₺)$/i.test(String(text || "").trim()); }

function isoDate(y, m, d) {
  if (!(y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const iso = String(y).padStart(4, "0") + "-" + String(m).padStart(2, "0") + "-" + String(d).padStart(2, "0");
  const check = new Date(iso + "T00:00:00Z");
  return Number.isFinite(check.getTime()) && check.toISOString().slice(0, 10) === iso ? iso : null;
}

// Tam tarih: 15.10.2026 · 15/10/2026 · 15-10-26 · 2026-10-15 · 15 Ekim 2026
function parseFullDate(raw) {
  const s = String(raw || "").trim();
  let m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (m) return isoDate(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2})$/);
  if (m) return isoDate(2000 + +m[3], +m[2], +m[1]);
  m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return isoDate(+m[1], +m[2], +m[3]);
  m = fold(s).match(/^(\d{1,2}) ([a-z]{3,8}) (\d{4})$/);
  if (m && MONTHS[m[2]]) return isoDate(+m[3], MONTHS[m[2]], +m[1]);
  return null;
}

// Yılsız tarih: 15.10 · 15/10 · 15 Eki
function parseShortDate(raw) {
  const s = String(raw || "").trim();
  let m = s.match(/^(\d{1,2})[./-](\d{1,2})$/);
  if (m) return { day: +m[1], month: +m[2] };
  m = fold(s).match(/^(\d{1,2}) ([a-z]{3,8})$/);
  if (m && MONTHS[m[2]]) return { day: +m[1], month: MONTHS[m[2]] };
  return null;
}

function resolveShortDate(short, ref) {
  if (!short || !ref) return null;
  const year = short.month > ref.month ? ref.year - 1 : ref.year;
  return isoDate(year, short.month, short.day);
}

/* ------------------------------------------------------------------ */
/* Satır ve hücre kurma                                                */
/* ------------------------------------------------------------------ */

function buildLines(pages) {
  const lines = [];
  pages.forEach((page, pageIndex) => {
    const items = (page.items || [])
      .filter(item => item && typeof item.str === "string" && item.str.trim() !== "" && Number.isFinite(item.x) && Number.isFinite(item.y))
      .map(item => ({ str: item.str.trim(), x: item.x, y: item.y, width: Number.isFinite(item.width) ? item.width : item.str.length * 4.5 }))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    const groups = [];
    for (const item of items) {
      const last = groups[groups.length - 1];
      if (last && Math.abs(item.y - last.y) <= 3) { last.items.push(item); last.y = (last.y * (last.items.length - 1) + item.y) / last.items.length; }
      else groups.push({ y: item.y, items: [item] });
    }
    for (const group of groups) {
      group.items.sort((a, b) => a.x - b.x);
      const cells = [];
      for (const item of group.items) {
        const prev = cells[cells.length - 1];
        const gap = prev ? item.x - prev.x1 : 999;
        if (prev && gap < 3.5) {
          prev.text += (gap > 1.2 ? " " : "") + item.str;
          prev.x1 = Math.max(prev.x1, item.x + item.width);
        } else cells.push({ x0: item.x, x1: item.x + item.width, text: item.str });
      }
      lines.push({ page: pageIndex, y: group.y, cells: splitCells(cells) });
    }
  });
  return lines.map(line => ({ ...line, text: line.cells.map(c => c.text).join(" ") }));
}

// Tek hücreye yapışmış "15.10.2026 MARKET" veya "120,00 3.400,00" gibi içerikleri ayırır.
function splitCells(cells) {
  const out = [];
  for (const cell of cells) {
    const text = cell.text;
    const lead = text.match(/^(\d{1,2}[./-]\d{1,2}[./-]\d{2,4})\s+(\S.*)$/);
    if (lead && parseFullDate(lead[1])) {
      const cut = cell.x0 + (cell.x1 - cell.x0) * (lead[1].length / text.length);
      out.push({ x0: cell.x0, x1: cut, text: lead[1] });
      out.push(...splitCells([{ x0: cut, x1: cell.x1, text: lead[2] }]));
      continue;
    }
    const tokens = text.split(/\s+/);
    if (tokens.length > 1 && tokens.every(t => parseAmountCell(t) || isCurrencyToken(t))) {
      let pos = 0;
      for (const token of tokens) {
        const a = cell.x0 + (cell.x1 - cell.x0) * (pos / text.length);
        pos += token.length + 1;
        const b = cell.x0 + (cell.x1 - cell.x0) * (Math.min(pos - 1, text.length) / text.length);
        out.push({ x0: a, x1: b, text: token });
      }
      continue;
    }
    out.push(cell);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Tablo başlığı                                                       */
/* ------------------------------------------------------------------ */

function headerRole(text) {
  const f = fold(text).replace(/\(.*?\)/g, "").trim();
  if (!f) return null;
  if (f.includes("valor")) return "valueDate";
  if (f.includes("tarih") || f === "date") return "date";
  if (f.includes("aciklama") || f.includes("isyeri") || f.includes("detay") || f === "islem" || f === "islemler" || f.includes("description")) return "description";
  if (/\bborc\b/.test(f) || f.includes("cikis") || f === "debit") return "debit";
  if (f.includes("alacak") || f.includes("giris") || f === "credit") return "credit";
  if (f.includes("bakiye") || f === "balance") return "balance";
  if (f.includes("taksit")) return "installment";
  if (f.includes("puan") || f.includes("bonus") || f.includes("chip") || f.includes("maxipuan")) return "points";
  if (f.includes("tutar") || f === "amount" || f.includes("islem tutari")) return "amount";
  if (f.includes("dekont") || f.includes("sube") || f.includes("kanal") || f.includes("fis no") || f.includes("referans")) return "other";
  return null;
}

function tryHeader(cells) {
  const columns = [];
  for (const cell of cells) {
    const role = headerRole(cell.text);
    if (role) columns.push({ role, label: cell.text, x0: cell.x0, x1: cell.x1, cx: (cell.x0 + cell.x1) / 2 });
  }
  const roles = new Set(columns.map(c => c.role));
  const hasMoney = roles.has("amount") || roles.has("debit") || roles.has("credit");
  if (!(roles.has("date") && hasMoney && (roles.has("description") || columns.length >= 3))) return null;
  // Aynı rol iki kez geçerse (ör. iki "Tutar") ilkini tut.
  const seen = new Set();
  return columns.filter(c => (c.role === "other" || c.role === "points" ? true : seen.has(c.role) ? false : (seen.add(c.role), true)));
}

// Başlık iki satıra bölünmüşse ("İşlem" / "Tarihi") üst üste binen hücreleri birleştirir.
function mergeStackedHeader(a, b) {
  const used = new Set();
  const merged = a.cells.map(cell => {
    const cx = (cell.x0 + cell.x1) / 2;
    const partnerIndex = b.cells.findIndex((p, i) => !used.has(i) && Math.abs((p.x0 + p.x1) / 2 - cx) < 24);
    if (partnerIndex < 0) return cell;
    used.add(partnerIndex);
    const partner = b.cells[partnerIndex];
    return { x0: Math.min(cell.x0, partner.x0), x1: Math.max(cell.x1, partner.x1), text: cell.text + " " + partner.text };
  });
  b.cells.forEach((cell, i) => { if (!used.has(i)) merged.push(cell); });
  return merged.sort((x, y) => x.x0 - y.x0);
}

function findHeader(lines, from) {
  for (let i = from; i < lines.length; i++) {
    const single = tryHeader(lines[i].cells);
    if (single) return { index: i, span: 1, columns: single };
    const next = lines[i + 1];
    if (next && next.page === lines[i].page && next.y - lines[i].y <= 16) {
      const stacked = tryHeader(mergeStackedHeader(lines[i], next));
      if (stacked) return { index: i, span: 2, columns: stacked };
    }
  }
  return null;
}

function assignNumeric(cell, columns) {
  const cx = (cell.x0 + cell.x1) / 2;
  let best = null;
  for (const col of columns) {
    if (!["amount", "debit", "credit", "balance", "points"].includes(col.role)) continue;
    const score = Math.min(Math.abs(cx - col.cx), Math.abs(cell.x1 - col.x1), Math.abs(cell.x0 - col.x0));
    if (!best || score < best.score) best = { col, score };
  }
  return best && best.score < 90 ? best.col : null;
}

function nearestColumn(cell, columns) {
  const cx = (cell.x0 + cell.x1) / 2;
  let best = null;
  for (const col of columns) {
    const score = Math.min(Math.abs(cx - col.cx), Math.abs(cell.x0 - col.x0), Math.abs(cell.x1 - col.x1));
    if (!best || score < best.score) best = { col, score };
  }
  return best ? best.col : null;
}

/* ------------------------------------------------------------------ */
/* Özet bilgiler (kesim tarihi, toplamlar, asgari ödeme…)              */
/* ------------------------------------------------------------------ */

function lastAmountIn(text) {
  const tokens = String(text || "").split(/\s+/).map(t => parseAmountCell(t)).filter(Boolean);
  return tokens.length ? tokens[tokens.length - 1] : null;
}

function datesIn(text) {
  const found = [];
  const re = /\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d{2}-\d{2}/g;
  let m;
  while ((m = re.exec(text))) { const d = parseFullDate(m[0]); if (d) found.push(d); }
  return found;
}

function extractSummary(lines) {
  const summary = { statementDate: null, dueDate: null, periodStart: null, periodEnd: null, minPayment: null, totalDebitLabel: null, totalCreditLabel: null, cardDebt: null, currency: null };
  for (const line of lines) {
    const f = fold(line.text);
    const dates = datesIn(line.text);
    if (/(hesap kesim|ekstre|kesim) tarihi/.test(f) && dates.length) summary.statementDate = summary.statementDate || dates[0];
    if (/son odeme tarihi/.test(f) && dates.length) summary.dueDate = summary.dueDate || dates[0];
    if (/(donem|tarih araligi|ekstre donemi|baslangic)/.test(f) && dates.length >= 2 && !summary.periodStart) {
      const sorted = [...dates].sort();
      summary.periodStart = sorted[0]; summary.periodEnd = sorted[sorted.length - 1];
    }
    const amount = lastAmountIn(line.text);
    if (amount) {
      if (/asgari odeme/.test(f) && summary.minPayment === null) summary.minPayment = amount.value;
      if (/(donem borcu|ekstre borcu|toplam odenecek|toplam borcunuz|guncel borc)/.test(f) && summary.cardDebt === null) summary.cardDebt = amount.value;
      if (/(toplam borc|borc toplami|toplam cikis|cikis toplami|toplam harcama)/.test(f) && !/donem borcu/.test(f) && summary.totalDebitLabel === null) summary.totalDebitLabel = amount.value;
      if (/(toplam alacak|alacak toplami|toplam giris|giris toplami)/.test(f) && summary.totalCreditLabel === null) summary.totalCreditLabel = amount.value;
    }
  }
  return summary;
}

/* ------------------------------------------------------------------ */
/* Hesap türü, para birimi                                             */
/* ------------------------------------------------------------------ */

function detectAccountType(fullFold, bankName) {
  const kart = /(kredi karti|kart ekstresi|asgari odeme|kullanilabilir limit|kart limiti|hesap kesim tarihi|donem borcu)/.test(fullFold);
  const hesap = /(\biban\b|hesap ekstresi|hesap hareket|vadesiz|hesap ozeti)/.test(fullFold);
  if (kart && !hesap) return "kredi_karti";
  if (hesap && !kart) return /katilim/.test(fullFold) || /Katılım|Kuveyt|Türkiye Finans|Albaraka/.test(bankName || "") ? "katilim" : "vadesiz";
  if (kart && hesap) return /asgari odeme/.test(fullFold) ? "kredi_karti" : "vadesiz";
  return "bilinmiyor";
}

function detectCurrency(fullText) {
  const hasTl = /(\bTL\b|\bTRY\b|₺)/.test(fullText);
  const other = fullText.match(/\b(USD|EUR|GBP)\b/);
  if (hasTl && !other) return "TRY";
  if (!hasTl && other) return other[1];
  return hasTl ? "TRY" : null;
}

/* ------------------------------------------------------------------ */
/* Yön (gelir/gider) belirleme                                         */
/* ------------------------------------------------------------------ */

const INCOME_WORDS = /(gelen havale|gelen eft|gelen fast|havale gelen|eft gelen|fast gelen|para yatirma|maas|faiz getirisi|temettu|iade|iptal|kira geliri|nakit yatirma|ordeme giris)/;
const EXPENSE_WORDS = /(giden|odeme|cekme|fatura|pos |alisveris|harcama|komisyon|masraf|kesinti|vergi|bsmv|ucret|eft gonderim|havale gonderim)/;

function keywordDirection(description) {
  const f = fold(description);
  if (INCOME_WORDS.test(f)) return "gelir";
  if (EXPENSE_WORDS.test(f)) return "gider";
  return null;
}

// Bakiye sütunu varsa: her işlemin bakiyeye etkisi yönü kesin olarak verir.
function verifyDirectionWithBalance(rows) {
  const chain = rows.map((r, i) => ({ r, i })).filter(x => Number.isFinite(x.r.balance));
  if (chain.length < 3) return { verified: 0, order: null };
  const match = (delta, amount) => Math.abs(Math.abs(delta) - amount) <= 0.011;
  let asc = 0, desc = 0, pairs = 0;
  for (let k = 1; k < chain.length; k++) {
    if (chain[k].i !== chain[k - 1].i + 1) continue;
    pairs++;
    if (match(chain[k].r.balance - chain[k - 1].r.balance, chain[k].r.amount)) asc++;
    if (match(chain[k - 1].r.balance - chain[k].r.balance, chain[k - 1].r.amount)) desc++;
  }
  if (!pairs) return { verified: 0, order: null };
  const order = asc >= desc ? "asc" : "desc";
  const hits = Math.max(asc, desc);
  if (hits / pairs < 0.6) return { verified: 0, order: null };
  let verified = 0;
  for (let k = 1; k < chain.length; k++) {
    if (chain[k].i !== chain[k - 1].i + 1) continue;
    const target = order === "asc" ? chain[k].r : chain[k - 1].r;
    const delta = order === "asc" ? chain[k].r.balance - chain[k - 1].r.balance : chain[k - 1].r.balance - chain[k].r.balance;
    if (match(delta, target.amount)) {
      const type = delta > 0 ? "gelir" : "gider";
      if (target.type !== type) target.directionFixed = true;
      target.type = type;
      target.verified = true;
      verified++;
    }
  }
  return { verified, order };
}

/* ------------------------------------------------------------------ */
/* Ana ayrıştırma                                                      */
/* ------------------------------------------------------------------ */

const SKIP_DESCRIPTION = /^(devir|onceki (donem|ekstre|bakiye)|acilis bakiye|kapanis bakiye|toplam|genel toplam|donem borcu|asgari|sayfa)/;
const FOOTER_LINE = /(sayfa \d|page \d|toplam|asgari|limit|www\.|bilgilendirme|musteri hizmetleri|mersis|ticaret sicil|faiz oran|devreden)/;
const CARD_REPAYMENT_WORDS = /(kart borcu|kredi karti odeme|kart odemesi|ekstre odemesi|hesaptan kart odeme|internet bankaciligi odeme|mobil bankacilik odeme|odeme alindi|tesekkur)/;
const CARD_PURCHASE_WORDS = /(fatura|elektrik|dogalgaz|su faturasi|akaryakit|motorin|benzin|market|migros|bim|a101|sok|trendyol|hepsiburada|amazon|netflix|spotify|telefon|gsm|turkcell|vodafone|turk telekom)/;

function isCardRepayment(description) {
  const f = fold(description);
  if (CARD_PURCHASE_WORDS.test(f)) return false;
  return CARD_REPAYMENT_WORDS.test(f);
}

function parseLinesWithHeader(lines, header, context, state) {
  const columns = header.columns;
  const dateCol = columns.find(c => c.role === "date");
  const descCol = columns.find(c => c.role === "description");
  let prev = null;
  for (let i = header.index + header.span; i < lines.length; i++) {
    const line = lines[i];
    if (line.page !== lines[header.index].page && findHeader([line], 0)) break;
    const parsed = parseRowLine(line, columns, dateCol, descCol, context, state);
    if (parsed.type === "row") { state.rows.push(parsed.row); prev = { row: parsed.row, y: line.y, page: line.page }; continue; }
    if (parsed.type === "date-no-amount") { state.skippedRows++; prev = null; continue; }
    if (parsed.type === "continuation" && prev && prev.page === line.page && line.y - prev.y < 24 && !FOOTER_LINE.test(fold(line.text))) {
      if (prev.row.description.length < 240) prev.row.description = (prev.row.description + " " + parsed.text).trim().slice(0, 240);
      prev.y = line.y;
      continue;
    }
    prev = parsed.type === "ignore" ? prev : null;
  }
}

function parseRowLine(line, columns, dateCol, descCol, context, state) {
  const cells = line.cells.filter(c => !isCurrencyToken(c.text));
  if (!cells.length) return { type: "ignore" };

  let date = null, dateCellIndex = -1, short = null;
  for (let k = 0; k < cells.length; k++) {
    const cell = cells[k];
    const full = parseFullDate(cell.text);
    const near = nearestColumn(cell, columns);
    if (full && near && (near.role === "date" || near.role === "valueDate" || k === 0)) {
      if (near.role === "valueDate") continue;
      date = full; dateCellIndex = k; break;
    }
    const sd = parseShortDate(cell.text);
    if (sd && near && near.role === "date") { short = sd; dateCellIndex = k; break; }
  }
  if (!date && short) date = resolveShortDate(short, context.refMonth);
  if (dateCellIndex < 0) {
    // Tarihsiz satır: yalnızca açıklama metni ise devam satırı olabilir.
    const hasAmount = cells.some(c => parseAmountCell(c.text));
    const text = cells.map(c => c.text).join(" ").trim();
    if (!hasAmount && text && (!descCol || cells[0].x0 >= descCol.x0 - 8)) return { type: "continuation", text };
    return { type: "ignore" };
  }

  const values = { amount: null, debit: null, credit: null, balance: null };
  const descriptionParts = [];
  let installment = null;
  for (let k = 0; k < cells.length; k++) {
    if (k === dateCellIndex) continue;
    const cell = cells[k];
    const amount = parseAmountCell(cell.text);
    if (amount) {
      const col = assignNumeric(cell, columns);
      if (col && col.role !== "points") { if (values[col.role] === null) values[col.role] = amount; }
      else if (!col) descriptionParts.push(cell.text);
      continue;
    }
    const inst = cell.text.match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/);
    if (inst && +inst[2] >= 2 && +inst[1] <= +inst[2]) {
      const near = nearestColumn(cell, columns);
      if (!near || near.role === "installment" || near.role !== "date") { installment = { current: +inst[1], total: +inst[2] }; continue; }
    }
    if (parseFullDate(cell.text)) continue; // valör gibi ikinci tarih
    descriptionParts.push(cell.text);
  }

  const description = descriptionParts.join(" ").replace(/\s+/g, " ").trim();
  if (SKIP_DESCRIPTION.test(fold(description))) return { type: "ignore" };

  const hasMoney = values.amount || values.debit || values.credit;
  if (!hasMoney || !date) return hasMoney || cells.length > 1 ? { type: "date-no-amount" } : { type: "ignore" };

  let type = null, amount = null, certain = true;
  const debit = values.debit && values.debit.value > 0 ? values.debit.value : null;
  const credit = values.credit && values.credit.value > 0 ? values.credit.value : null;
  if (debit && !credit) { type = "gider"; amount = debit; }
  else if (credit && !debit) { type = "gelir"; amount = credit; }
  else if (debit && credit) { amount = Math.max(debit, credit); type = debit > credit ? "gider" : "gelir"; certain = false; }
  else if (values.amount) {
    amount = values.amount.value;
    if (context.accountType === "kredi_karti") {
      if (values.amount.sign === "-") type = "gelir";
      else if (values.amount.sign === "+") type = "gider";
      else { type = keywordDirection(description); certain = false; }
    } else if (values.amount.sign === "-") type = "gider";
    else if (values.amount.sign === "+") type = "gelir";
    else { type = keywordDirection(description); certain = false; }
  }
  if (!amount || amount <= 0) return { type: "date-no-amount" };
  if (!type) { type = "gider"; state.uncertainDirection++; certain = false; }
  else if (!certain) state.uncertainDirection++;

  const row = { date: date, description: description || "Banka ekstresi işlemi", amount, type, balance: values.balance ? values.balance.value * (values.balance.sign === "-" ? -1 : 1) : NaN, certain };
  if (installment) row.installment = installment;
  return { type: "row", row };
}

function parseHeaderless(lines, context, state) {
  for (const line of lines) {
    const cells = line.cells.filter(c => !isCurrencyToken(c.text));
    if (!cells.length) continue;
    const full = parseFullDate(cells[0].text);
    const sd = full ? null : parseShortDate(cells[0].text);
    const date = full || (sd ? resolveShortDate(sd, context.refMonth) : null);
    if (!full && !sd) continue;
    const amounts = cells.slice(1).map(c => ({ c, a: parseAmountCell(c.text) })).filter(x => x.a);
    if (!date || !amounts.length) { state.skippedRows++; continue; }
    const description = cells.slice(1).filter(c => !parseAmountCell(c.text) && !parseFullDate(c.text)).map(c => c.text).join(" ").trim();
    if (SKIP_DESCRIPTION.test(fold(description))) continue;
    const primary = amounts.length >= 2 ? amounts[amounts.length - 2].a : amounts[0].a;
    const balance = amounts.length >= 2 ? amounts[amounts.length - 1].a : null;
    let type;
    if (context.accountType === "kredi_karti") type = primary.sign === "-" ? "gelir" : "gider";
    else type = primary.sign === "-" ? "gider" : primary.sign === "+" ? "gelir" : keywordDirection(description);
    let certain = Boolean(type);
    if (!type) { type = "gider"; state.uncertainDirection++; }
    state.rows.push({ date, description: description || "Banka ekstresi işlemi", amount: primary.value, type, balance: balance ? balance.value : NaN, certain });
  }
}

function parseStatement(pages) {
  const lines = buildLines(Array.isArray(pages) ? pages : []);
  if (!lines.length) return { ok: false, code: "NO_TEXT", error: "PDF içinde okunabilir metin bulunamadı. Taranmış veya görüntü olarak kaydedilmiş bir ekstre olabilir." };

  const fullText = lines.map(l => l.text).join("\n");
  const fullFold = fold(fullText);
  const headZone = lines.slice(0, 60).map(l => l.text).join(" ");
  const bankName = detectBankInText(headZone) || detectBankInText(fullText);
  const accountType = detectAccountType(fullFold, bankName);
  const summary = extractSummary(lines);

  let refMonth = null;
  const refDate = summary.statementDate || summary.periodEnd || summary.dueDate;
  if (refDate) refMonth = { year: +refDate.slice(0, 4), month: +refDate.slice(5, 7) };
  const context = { accountType, refMonth };
  const state = { rows: [], skippedRows: 0, uncertainDirection: 0 };

  let layout = "header";
  let columnsUsed = null;
  let cursor = 0;
  let header = findHeader(lines, cursor);
  if (header) {
    columnsUsed = header.columns;
    while (header) {
      // Bir sonraki başlığa (sonraki sayfa / sonraki tablo) kadar olan satırları ayrıştır.
      const next = findHeader(lines, header.index + header.span);
      const slice = next ? lines.slice(0, next.index) : lines;
      parseLinesWithHeader(slice, header, context, state);
      header = next;
    }
  } else {
    layout = "headerless";
    parseHeaderless(lines, context, state);
  }

  if (!state.rows.length) return { ok: false, code: "NO_ROWS", error: "Bu PDF'te tanıdığım bir işlem tablosu bulunamadı. Ekstre formatı farklı olabilir; yapay zekâ ile okumayı deneyebilirsin." };

  // Yön doğrulaması (bakiye farkı) — yalnız hesap ekstrelerinde.
  const balanceCheck = accountType === "kredi_karti" ? { verified: 0, order: null } : verifyDirectionWithBalance(state.rows);
  // Bakiye farkıyla doğrulanan satırlar artık belirsiz sayılmaz.
  const uncertainDirection = state.rows.filter(row => !row.certain && !row.verified).length;

  // Kart ödemeleri transfer niteliğindedir; gider/gelir olarak içeri alınmaz.
  let paymentTotal = 0, skippedPayments = 0;
  let rows = state.rows;
  if (accountType === "kredi_karti") {
    rows = state.rows.filter(row => {
      if (isCardRepayment(row.description)) { paymentTotal += row.amount; skippedPayments++; return false; }
      return true;
    });
  }

  const atLimit = rows.length >= MAX_ROWS;
  rows = rows.slice(0, MAX_ROWS);
  const outRows = rows.map(row => {
    const out = { date: row.date, description: row.description, amount: row.amount, type: row.type };
    if (row.installment) out.installment = row.installment;
    return out;
  });

  const extractedIncome = round2(outRows.filter(r => r.type === "gelir").reduce((s, r) => s + r.amount, 0));
  const extractedExpense = round2(outRows.filter(r => r.type === "gider").reduce((s, r) => s + r.amount, 0));
  const dates = outRows.map(r => r.date).sort();

  const isCard = accountType === "kredi_karti";
  const statementIncome = !isCard && summary.totalCreditLabel !== null ? summary.totalCreditLabel : null;
  const statementExpense = !isCard && summary.totalDebitLabel !== null ? summary.totalDebitLabel : null;

  const notes = [];
  if (layout === "headerless") notes.push("Tablo başlığı bulunamadı; satırlar tarih ve tutar desenine göre okundu. Tüm satırları dikkatle kontrol et.");
  if (balanceCheck.verified) notes.push(balanceCheck.verified + " işlemin yönü bakiye farkıyla kesin olarak doğrulandı.");
  if (uncertainDirection) notes.push(uncertainDirection + " işlemin gelir/gider yönü kesin belirlenemedi; ön izlemede kontrol et.");
  if (skippedPayments) notes.push(skippedPayments + " kart ödemesi satırı (toplam " + paymentTotal.toFixed(2) + ") transfer olduğu için aktarım dışı bırakıldı.");
  if (summary.cardDebt !== null && isCard) {
    const net = round2(extractedExpense - extractedIncome);
    if (Math.abs(net - summary.cardDebt) > 0.02) notes.push("Okunan net harcama (" + net.toFixed(2) + ") ile ekstredeki dönem borcu (" + summary.cardDebt.toFixed(2) + ") aynı değil; önceki dönem devri veya faiz olabilir.");
  }
  if (!bankName) notes.push("Banka adı belgeden tanınamadı.");

  const col = role => (columnsUsed ? (columnsUsed.find(c => c.role === role) || {}).label || null : null);

  return {
    ok: true,
    rows: outRows,
    metadata: {
      engine: "local-rules",
      layout,
      bankName: bankName || null,
      accountType,
      detectedColumns: { date: col("date"), description: col("description"), debit: col("debit"), credit: col("credit"), amount: col("amount"), balance: col("balance"), value_date: col("valueDate") },
      currency: detectCurrency(fullText),
      periodStart: summary.periodStart || dates[0] || null,
      periodEnd: summary.periodEnd || dates[dates.length - 1] || null,
      statementIncome,
      statementExpense,
      skippedRows: state.skippedRows,
      atLimit,
      extractedIncome,
      extractedExpense,
      directionVerified: balanceCheck.verified,
      directionUncertain: uncertainDirection,
      skippedPayments,
      statementDate: summary.statementDate,
      dueDate: summary.dueDate,
      minPayment: summary.minPayment,
      cardDebt: summary.cardDebt,
      notes
    }
  };
}

module.exports = { parseStatement, parseAmountCell, parseFullDate, parseShortDate, buildLines, findHeader, fold };

