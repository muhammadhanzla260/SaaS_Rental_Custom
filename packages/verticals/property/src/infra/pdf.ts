/**
 * A small PDF writer for statements, reports and 1099 summaries: US Letter, Helvetica, headings, text
 * and tables that break across pages, with page numbers. No dependency; the output is plain PDF 1.4
 * that every viewer and printer reads.
 */

export type PdfColumn = { label: string; width: number; align?: 'left' | 'right' };
export type PdfBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'text'; lines: string[]; size?: number; bold?: boolean }
  | { kind: 'table'; columns: PdfColumn[]; rows: string[][]; total?: string[] }
  | { kind: 'pairs'; pairs: [string, string][] }
  | { kind: 'space'; height?: number };
export type PdfDoc = { title: string; subtitle?: string[]; blocks: PdfBlock[]; footer?: string };

const W = 612;
const H = 792;
const M = 48;

// Helvetica widths (per 1000 em) for ASCII 32..126, from the standard font metrics.
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** Characters outside plain ASCII that Windows-1252 (the PDF's encoding) has. */
const WIN: Record<string, number> = { '€': 0x80, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '…': 0x85, '·': 0xb7, '©': 0xa9, '§': 0xa7, '°': 0xb0, '½': 0xbd, 'é': 0xe9, 'ñ': 0xf1, 'á': 0xe1, 'ó': 0xf3, 'í': 0xed, 'ú': 0xfa };

/**
 * Text in Windows-1252: Latin-1 letters (José, Peña, Étoile) as they are; other accented letters as
 * their base letter; emoji and other symbols the font cannot draw are left out (QA AM-G-04).
 */
function encode(s: string): string {
  let out = '';
  for (const ch of s.normalize('NFC')) {
    const c = ch.codePointAt(0)!;
    let b = c >= 32 && c < 127 ? c : c >= 0xa0 && c <= 0xff ? c : WIN[ch] ?? (ch === '\t' ? 32 : undefined);
    if (b === undefined) {
      const base = ch.normalize('NFD').codePointAt(0)!;
      if (base >= 32 && base < 127) b = base;
      else if (c > 0xffff || /\p{Extended_Pictographic}|\p{M}|[‍️]/u.test(ch)) continue;
      else b = 63;
    }
    const x = String.fromCharCode(b);
    out += x === '(' || x === ')' || x === '\\' ? '\\' + x : x;
  }
  return out;
}

export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += c >= 32 && c < 127 ? WIDTHS[c - 32]! : 556;
  }
  return (w / 1000) * size * (bold ? 1.06 : 1);
}

/** Cut text to fit a width, ending in "…". */
function fit(s: string, width: number, size: number, bold = false) {
  if (textWidth(s, size, bold) <= width) return s;
  let t = s;
  while (t.length > 1 && textWidth(t + '…', size, bold) > width) t = t.slice(0, -1);
  return t + '…';
}

/** Break text into lines that fit a width. */
function wrap(s: string, width: number, size: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= width || !line) line = next;
      else { out.push(line); line = word; }
    }
    out.push(line);
  }
  return out;
}

export function renderPdf(doc: PdfDoc): Buffer {
  const pages: string[][] = [];
  let ops: string[] = [];
  let y = H - M;
  const text = (s: string, x: number, yy: number, size: number, bold = false) => ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${yy.toFixed(2)} Td (${encode(s)}) Tj ET`);
  const rule = (yy: number, weight = 0.5) => ops.push(`${weight} w ${M} ${yy.toFixed(2)} m ${W - M} ${yy.toFixed(2)} l S`);
  const newPage = () => {
    if (ops.length) pages.push(ops);
    ops = [];
    y = H - M;
    if (pages.length) { text(fit(doc.title, W - 2 * M, 9, true), M, y, 9, true); y -= 18; }
  };
  const need = (h: number) => { if (y - h < M + 24) newPage(); };
  newPage();

  for (const line of wrap(doc.title, W - 2 * M, 18, true)) { text(line, M, y - 14, 18, true); y -= 24; }
  for (const s of doc.subtitle ?? []) { text(fit(s, W - 2 * M, 10), M, y - 8, 10); y -= 14; }
  y -= 6;
  rule(y, 1);
  y -= 16;

  for (const b of doc.blocks) {
    if (b.kind === 'space') { y -= b.height ?? 10; continue; }
    if (b.kind === 'heading') {
      need(40);
      y -= 6;
      text(fit(b.text, W - 2 * M, 12, true), M, y - 10, 12, true);
      y -= 20;
      continue;
    }
    if (b.kind === 'text') {
      const size = b.size ?? 10;
      for (const l of b.lines.flatMap((x) => wrap(x, W - 2 * M, size, b.bold))) { need(size + 4); text(l, M, y - size, size, b.bold); y -= size + 4; }
      y -= 4;
      continue;
    }
    if (b.kind === 'pairs') {
      for (const [k, v] of b.pairs) {
        need(16);
        text(fit(k, 220, 10), M, y - 10, 10);
        text(v, W - M - textWidth(v, 10, true), y - 10, 10, true);
        y -= 15;
      }
      y -= 4;
      continue;
    }
    // A table, scaled to the page width, with its header repeated on each page.
    const total = b.columns.reduce((s, c) => s + c.width, 0);
    const scale = (W - 2 * M) / total;
    const xs: number[] = [];
    let x = M;
    for (const c of b.columns) { xs.push(x); x += c.width * scale; }
    const size = 8.5;
    const row = (cells: string[], bold: boolean) => {
      cells.forEach((cell, i) => {
        const c = b.columns[i]!;
        const w = c.width * scale - 6;
        const v = fit(cell ?? '', w, size, bold);
        text(v, c.align === 'right' ? xs[i]! + w - textWidth(v, size, bold) : xs[i]!, y - size, size, bold);
      });
      y -= size + 5;
    };
    const header = () => { need(30); row(b.columns.map((c) => c.label), true); rule(y + 2); y -= 3; };
    header();
    if (!b.rows.length) { text('Nothing to show.', M, y - size, size); y -= size + 5; }
    for (const r of b.rows) {
      if (y - (size + 5) < M + 24) { newPage(); header(); }
      row(r, false);
    }
    if (b.total) { need(20); rule(y + 2); y -= 3; row(b.total, true); }
    y -= 10;
  }
  pages.push(ops);

  // Assemble: catalog, pages, two fonts, then a page and content stream per page.
  const n = pages.length;
  const objs: string[] = [];
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ');
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  pages.forEach((p, i) => {
    const foot = `${doc.footer ? encode(doc.footer) + '   ' : ''}Page ${i + 1} of ${n}`;
    const stream = [...p, `BT /F1 8 Tf ${M} ${M - 20} Td (${foot}) Tj ET`].join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
