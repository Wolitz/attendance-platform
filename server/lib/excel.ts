import { unzipSync, zipSync, strFromU8 } from 'fflate';
import readXlsx from 'read-excel-file/node';
import writeXlsx from 'write-excel-file/node';
import { bad } from '../ctx.ts';

export type Cell = string | number | boolean | Date | null;
export type Sheet = { name: string; rows: Cell[][] };

const MAX_UNZIPPED = 80 * 1024 * 1024;
const MAX_ENTRIES = 300;

/**
 * Unpacks the workbook under hard limits and rebuilds it uncompressed before the
 * reader sees it, so a zip bomb or an XML entity bomb never reaches the parser.
 */
function sanitize(file: Buffer): Buffer {
  if (file.length < 4 || file.readUInt32LE(0) !== 0x04034b50) throw bad('The file is not an .xlsx spreadsheet.');
  let total = 0, entries = 0;
  let parts: Record<string, Uint8Array>;
  try {
    parts = unzipSync(new Uint8Array(file), {
      filter: (f) => {
        total += f.originalSize;
        if (++entries > MAX_ENTRIES || total > MAX_UNZIPPED) throw bad('The spreadsheet is too large.');
        return /\.(xml|rels)$/i.test(f.name) && !f.name.includes('..');
      },
    });
  } catch (e) { if (e instanceof Error && e.message.startsWith('Tabela')) throw e; throw bad('The file is damaged or not an .xlsx spreadsheet.'); }
  for (const p of Object.values(parts)) if (/<!(DOCTYPE|ENTITY)/i.test(strFromU8(p.subarray(0, 4096), true))) throw bad('The spreadsheet contains XML that is not allowed.');
  return Buffer.from(zipSync(parts, { level: 0 }));
}

export async function readWorkbook(file: Buffer): Promise<Sheet[]> {
  const clean = sanitize(file);
  try {
    const sheets = (await readXlsx(clean)) as { sheet: string; data: Cell[][] }[];
    return sheets.map((s) => ({ name: s.sheet, rows: s.data }));
  } catch { throw bad('The spreadsheet cannot be read.'); }
}

export type Column = { title: string; width?: number };
export async function toXlsx(sheets: { name: string; columns: Column[]; rows: Cell[][] }[]): Promise<Buffer> {
  const out = sheets.map((s) => ({
    sheet: s.name, stickyRowsCount: 1, dateFormat: 'dd.mm.yyyy', columns: s.columns.map((c) => ({ width: c.width ?? 18 })),
    data: [
      s.columns.map((c) => ({ value: c.title, type: String as StringConstructor, fontWeight: 'bold' as const, backgroundColor: '#EFE6F1' })),
      // Every text cell is typed as text, so nothing a participant typed can run as a formula.
      ...s.rows.map((r) => r.map((v) => v === null || v === '' ? null
        : typeof v === 'number' ? { value: v, type: Number as NumberConstructor }
          : v instanceof Date ? { value: v, type: Date as DateConstructor, format: 'dd.mm.yyyy' }
            : { value: String(v), type: String as StringConstructor })),
    ],
  }));
  return writeXlsx(out as any).toBuffer();
}

export function toCsv(columns: Column[], rows: Cell[][]): string {
  const cell = (v: Cell) => {
    if (v === null) return '';
    let s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stops formula injection when opened in Excel
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // Semicolon and BOM: what Excel expects with Serbian, Croatian and Slovenian regional settings.
  return '﻿' + [columns.map((c) => c.title), ...rows].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
