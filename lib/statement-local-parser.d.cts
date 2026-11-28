export type LocalStatementRow = { date: string; description: string; amount: number; type: "gelir" | "gider"; installment?: { current: number; total: number } };
export type LocalStatementMetadata = {
  engine: "local-rules";
  layout: "header" | "headerless";
  bankName: string | null;
  accountType: "kredi_karti" | "vadesiz" | "vadeli" | "katilim" | "bilinmiyor";
  detectedColumns: { date: string | null; description: string | null; debit: string | null; credit: string | null; amount: string | null; balance: string | null; value_date: string | null };
  currency: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  statementIncome: number | null;
  statementExpense: number | null;
  skippedRows: number;
  atLimit: boolean;
  extractedIncome: number;
  extractedExpense: number;
  directionVerified: number;
  directionUncertain: number;
  skippedPayments: number;
  statementDate: string | null;
  dueDate: string | null;
  minPayment: number | null;
  cardDebt: number | null;
  notes: string[];
};
export type LocalStatementResult =
  | { ok: true; rows: LocalStatementRow[]; metadata: LocalStatementMetadata }
  | { ok: false; code: "NO_TEXT" | "NO_ROWS"; error: string };
export type PdfPageItems = { items: { str: string; x: number; y: number; width: number }[] };
export function parseStatement(pages: PdfPageItems[]): LocalStatementResult;
export function parseAmountCell(raw: string): { value: number; sign: "+" | "-" | null } | null;
export function parseFullDate(raw: string): string | null;
export function parseShortDate(raw: string): { day: number; month: number } | null;

