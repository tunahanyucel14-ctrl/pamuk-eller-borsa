const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { parseStatement, parseAmountCell, parseFullDate, parseShortDate } = require("../lib/statement-local-parser.cjs");

// Tamamen sentetik PDF'ler: gerçek müşteri verisi yoktur. Standart PDF yazı tipi Türkçe ş/ğ/ı karakterlerini
// taşımadığından PDF testlerinde ASCII başlıklar kullanılır; Türkçe karakterler ayrı birim testlerinde sınanır.
async function makePdf(build) {
  const { PDFDocument, StandardFonts } = require("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  const put = (text, x, y, right = false) => {
    const w = font.widthOfTextAtSize(text, 8);
    page.drawText(text, { x: right ? x - w : x, y: 842 - y, size: 8, font });
  };
  build(put);
  return doc.save();
}

async function readPages(bytes) {
  const mod = await import(pathToFileURL(path.join(__dirname, "../lib/statement-pdf-reader.mjs")).href);
  return mod.readPdfPages(bytes);
}

test("tutar okuma: Türkçe biçimler, işaretler ve yanlış eşleşmeler", () => {
  assert.deepEqual(parseAmountCell("1.234,56"), { value: 1234.56, sign: null });
  assert.deepEqual(parseAmountCell("-1.234,56"), { value: 1234.56, sign: "-" });
  assert.deepEqual(parseAmountCell("1.234,56-"), { value: 1234.56, sign: "-" });
  assert.deepEqual(parseAmountCell("(120,00)"), { value: 120, sign: "-" });
  assert.deepEqual(parseAmountCell("+75,50 TL"), { value: 75.5, sign: "+" });
  assert.deepEqual(parseAmountCell("₺2.000.000,00"), { value: 2000000, sign: null });
  assert.equal(parseAmountCell("3/6"), null);
  assert.equal(parseAmountCell("15.10.2026"), null);
  assert.equal(parseAmountCell("1234"), null);
  assert.equal(parseAmountCell("TR12 0001"), null);
});

test("tarih okuma: tam, kısa ve Türkçe ay adlı biçimler", () => {
  assert.equal(parseFullDate("15.10.2026"), "2026-10-15");
  assert.equal(parseFullDate("05/03/26"), "2026-03-05");
  assert.equal(parseFullDate("2026-10-15"), "2026-10-15");
  assert.equal(parseFullDate("15 Ekim 2026"), "2026-10-15");
  assert.equal(parseFullDate("31.02.2026"), null);
  assert.deepEqual(parseShortDate("15.10"), { day: 15, month: 10 });
  assert.deepEqual(parseShortDate("3 Kas"), { day: 3, month: 11 });
});

test("vadesiz hesap: Borç/Alacak sütunları, çok satırlı açıklama ve toplam doğrulaması", async () => {
  const bytes = await makePdf(put => {
    put("T.C. ZIRAAT BANKASI A.S.", 40, 40);
    put("HESAP EKSTRESI", 40, 54);
    put("IBAN TR00 0000 0000 0000 0000 0000 00", 40, 68);
    put("Donem: 01.10.2026 - 31.10.2026", 40, 82);
    put("Tarih", 40, 110); put("Aciklama", 110, 110); put("Borc", 400, 110, true); put("Alacak", 470, 110, true); put("Bakiye", 550, 110, true);
    put("02.10.2026", 40, 126); put("MIGROS MARKET", 110, 126); put("350,25", 400, 126, true); put("9.649,75", 550, 126, true);
    put("05.10.2026", 40, 140); put("GELEN HAVALE ALI VELI", 110, 140); put("5.000,00", 470, 140, true); put("14.649,75", 550, 140, true);
    put("AYLIK KIRA ODEMESI", 110, 154);
    put("08.10.2026", 40, 168); put("ELEKTRIK FATURASI", 110, 168); put("899,75", 400, 168, true); put("13.750,00", 550, 168, true);
    put("Toplam Borc", 300, 200); put("1.250,00", 400, 200, true);
    put("Toplam Alacak", 300, 214); put("5.000,00", 470, 214, true);
  });
  const result = parseStatement(await readPages(bytes));
  assert.equal(result.ok, true);
  assert.equal(result.metadata.bankName, "Ziraat Bankası");
  assert.equal(result.metadata.accountType, "vadesiz");
  assert.equal(result.metadata.periodStart, "2026-10-01");
  assert.equal(result.metadata.periodEnd, "2026-10-31");
  assert.equal(result.rows.length, 3);
  assert.deepEqual(result.rows.map(r => [r.date, r.type, r.amount]), [
    ["2026-10-02", "gider", 350.25],
    ["2026-10-05", "gelir", 5000],
    ["2026-10-08", "gider", 899.75]
  ]);
  assert.equal(result.rows[0].description, "MIGROS MARKET");
  assert.equal(result.rows[1].description, "GELEN HAVALE ALI VELI AYLIK KIRA ODEMESI");
  assert.equal(result.metadata.statementExpense, 1250);
  assert.equal(result.metadata.statementIncome, 5000);
  assert.equal(result.metadata.extractedExpense, 1250.0);
  assert.equal(result.metadata.extractedIncome, 5000);
  assert.equal(result.metadata.detectedColumns.debit, "Borc");
});

test("vadesiz hesap: işaretsiz tek Tutar sütununda yön bakiye farkından doğrulanır (yeniden eskiye sıra)", async () => {
  const bytes = await makePdf(put => {
    put("Garanti BBVA", 40, 40);
    put("Hesap Hareketleri", 40, 54);
    put("Tarih", 40, 100); put("Aciklama", 110, 100); put("Tutar", 440, 100, true); put("Bakiye", 540, 100, true);
    put("20.10.2026", 40, 116); put("MAAS ODEMESI EKIM", 110, 116); put("30.000,00", 440, 116, true); put("31.500,00", 540, 116, true);
    put("18.10.2026", 40, 130); put("KART OZEL SATIN ALMA", 110, 130); put("750,00", 440, 130, true); put("1.500,00", 540, 130, true);
    put("15.10.2026", 40, 144); put("ATM NAKIT CEKME", 110, 144); put("250,00", 440, 144, true); put("2.250,00", 540, 144, true);
    put("12.10.2026", 40, 158); put("YATIRILAN PARA", 110, 158); put("500,00", 440, 158, true); put("2.500,00", 540, 158, true);
    put("10.10.2026", 40, 172); put("EFT GONDERIM", 110, 172); put("1.000,00", 440, 172, true); put("2.000,00", 540, 172, true);
  });
  const result = parseStatement(await readPages(bytes));
  assert.equal(result.ok, true);
  assert.equal(result.metadata.bankName, "Garanti BBVA");
  assert.deepEqual(result.rows.map(r => r.type), ["gelir", "gider", "gider", "gelir", "gider"]);
  assert.ok(result.metadata.directionVerified >= 4);
  // Zincirin ucundaki (en eski) satırın öncesi ekstrede olmadığı için bakiye farkıyla doğrulanamaz; dürüstçe belirsiz sayılır.
  assert.equal(result.metadata.directionUncertain, 1);
});

test("kredi kartı: yılsız tarih, taksit, iade ve ödeme satırı ayrımı", async () => {
  const bytes = await makePdf(put => {
    put("Akbank Axess Kredi Karti Ekstresi", 40, 40);
    put("Hesap Kesim Tarihi", 40, 60); put("15.10.2026", 200, 60);
    put("Son Odeme Tarihi", 40, 74); put("25.10.2026", 200, 74);
    put("Asgari Odeme Tutari", 40, 88); put("450,00", 200, 88, true);
    put("Donem Borcu", 40, 102); put("2.870,00", 200, 102, true);
    put("Islem Tarihi", 40, 130); put("Aciklama", 100, 130); put("Taksit", 360, 130); put("Tutar", 470, 130, true); put("Puan", 540, 130, true);
    put("03.10", 40, 146); put("TRENDYOL ISTANBUL", 100, 146); put("3/6", 360, 146); put("1.200,00", 470, 146, true); put("12,00", 540, 146, true);
    put("07.10", 40, 160); put("MIGROS ANKARA", 100, 160); put("1.500,50", 470, 160, true);
    put("09.10", 40, 174); put("HEPSIBURADA IADE", 100, 174); put("-130,50", 470, 174, true);
    put("12.10", 40, 188); put("INTERNET BANKACILIGI ODEME", 100, 188); put("-5.000,00", 470, 188, true);
    put("14.10", 40, 202); put("SHELL AKARYAKIT", 100, 202); put("300,00", 470, 202, true);
    put("16.10", 40, 216); put("HEPSIBURADA IADE", 100, 216); put("45,00", 470, 216, true);
    put("17.10", 40, 230); put("ELEKTRIK FATURASI ODEME", 100, 230); put("210,00", 470, 230, true);
    put("18.10", 40, 244); put("KREDI KARTI ODEME", 100, 244); put("400,00", 470, 244, true);
  });
  const result = parseStatement(await readPages(bytes));
  assert.equal(result.ok, true);
  assert.equal(result.metadata.accountType, "kredi_karti");
  assert.equal(result.metadata.bankName, "Akbank");
  assert.equal(result.metadata.dueDate, "2026-10-25");
  assert.equal(result.metadata.minPayment, 450);
  assert.equal(result.metadata.cardDebt, 2870);
  assert.equal(result.metadata.skippedPayments, 2);
  assert.deepEqual(result.rows.map(r => [r.date, r.type, r.amount]), [
    ["2026-10-03", "gider", 1200],
    ["2026-10-07", "gider", 1500.5],
    ["2026-10-09", "gelir", 130.5],
    ["2026-10-14", "gider", 300],
    ["2026-10-16", "gelir", 45],
    ["2026-10-17", "gider", 210]
  ]);
  assert.deepEqual(result.rows[0].installment, { current: 3, total: 6 });
  assert.equal(result.metadata.extractedExpense, 3210.5);
  assert.equal(result.metadata.extractedIncome, 175.5);
  assert.ok(result.metadata.notes.some(n => n.includes("transfer")));
});

test("yıl ay geçişi: Aralık işlemi Ocak ekstresinde önceki yıla yazılır", () => {
  const page = { items: [
    { str: "Kredi Karti Ekstresi", x: 40, y: 40, width: 80 },
    { str: "Hesap Kesim Tarihi", x: 40, y: 60, width: 80 }, { str: "15.01.2027", x: 200, y: 60, width: 40 },
    { str: "Tarih", x: 40, y: 100, width: 20 }, { str: "Aciklama", x: 100, y: 100, width: 40 }, { str: "Tutar", x: 450, y: 100, width: 25 },
    { str: "28.12", x: 40, y: 116, width: 25 }, { str: "KIRTASIYE", x: 100, y: 116, width: 50 }, { str: "99,90", x: 430, y: 116, width: 25 }
  ] };
  const result = parseStatement([page]);
  assert.equal(result.ok, true);
  assert.equal(result.rows[0].date, "2026-12-28");
});

test("Türkçe karakterli başlıklar ve yığılmış çift satırlı başlık tanınır", () => {
  const page = { items: [
    { str: "T. Vakıflar Bankası T.A.O.", x: 40, y: 30, width: 100 },
    { str: "Hesap Ekstresi", x: 40, y: 44, width: 60 },
    { str: "İşlem", x: 40, y: 90, width: 25 }, { str: "Tarihi", x: 40, y: 99, width: 25 },
    { str: "Açıklama", x: 120, y: 95, width: 45 }, { str: "Borç", x: 380, y: 95, width: 20 }, { str: "Alacak", x: 450, y: 95, width: 30 },
    { str: "02.11.2026", x: 40, y: 116, width: 45 }, { str: "ÇAY OCAĞI ÖDEMESİ", x: 120, y: 116, width: 90 }, { str: "45,00", x: 375, y: 116, width: 25 },
    { str: "03.11.2026", x: 40, y: 130, width: 45 }, { str: "MAAŞ", x: 120, y: 130, width: 30 }, { str: "10.000,00", x: 440, y: 130, width: 40 }
  ] };
  const result = parseStatement([page]);
  assert.equal(result.ok, true);
  assert.equal(result.metadata.bankName, "VakıfBank");
  assert.deepEqual(result.rows.map(r => [r.type, r.amount]), [["gider", 45], ["gelir", 10000]]);
});

test("başlıksız metin: tarih ve tutar desenine göre okunur, uyarı verilir", () => {
  const page = { items: [
    { str: "Hesap Ekstresi IBAN", x: 40, y: 40, width: 90 },
    { str: "01.10.2026", x: 40, y: 80, width: 45 }, { str: "MARKET ALISVERIS", x: 100, y: 80, width: 80 }, { str: "-125,00", x: 400, y: 80, width: 30 }, { str: "875,00", x: 480, y: 80, width: 30 },
    { str: "02.10.2026", x: 40, y: 94, width: 45 }, { str: "FAIZ GETIRISI", x: 100, y: 94, width: 60 }, { str: "+10,00", x: 400, y: 94, width: 30 }, { str: "885,00", x: 480, y: 94, width: 30 }
  ] };
  const result = parseStatement([page]);
  assert.equal(result.ok, true);
  assert.equal(result.metadata.layout, "headerless");
  assert.deepEqual(result.rows.map(r => [r.type, r.amount]), [["gider", 125], ["gelir", 10]]);
  assert.ok(result.metadata.notes.some(n => n.includes("başlığı bulunamadı")));
});

test("metni olmayan PDF ve tanınmayan düzen açık hata kodu döndürür", () => {
  assert.equal(parseStatement([{ items: [] }]).code, "NO_TEXT");
  const none = parseStatement([{ items: [{ str: "Merhaba dunya", x: 10, y: 10, width: 50 }] }]);
  assert.equal(none.ok, false);
  assert.equal(none.code, "NO_ROWS");
});

test("alt toplam ve devir satırları işlem sayılmaz", () => {
  const page = { items: [
    { str: "Tarih", x: 40, y: 100, width: 20 }, { str: "Aciklama", x: 100, y: 100, width: 40 }, { str: "Tutar", x: 450, y: 100, width: 25 },
    { str: "01.10.2026", x: 40, y: 116, width: 45 }, { str: "DEVIR", x: 100, y: 116, width: 30 }, { str: "500,00", x: 430, y: 116, width: 25 },
    { str: "02.10.2026", x: 40, y: 130, width: 45 }, { str: "KAHVE", x: 100, y: 130, width: 30 }, { str: "-60,00", x: 430, y: 130, width: 25 }
  ] };
  const result = parseStatement([page]);
  assert.equal(result.ok, true);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].description, "KAHVE");
});

