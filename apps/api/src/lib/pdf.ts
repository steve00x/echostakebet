// A small PDF writer for text-and-lines documents (statements, receipts).
// A4 pages, Helvetica / Helvetica-Bold, coordinates in points from the top-left.
const W = 595.28;
const H = 841.89;

// Helvetica advance widths (per 1000 units) for the characters we right-align;
// others use an average. Good enough for neat number columns.
const WIDTHS: Record<string, number> = {
  ' ': 278, ',': 278, '.': 278, '-': 333, '+': 584, ':': 278, '/': 278, '(': 333, ')': 333, '%': 889,
  '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556, '8': 556, '9': 556,
  K: 667, E: 667, S: 667, A: 667, B: 667, C: 722, D: 722, I: 278, L: 556, M: 833, N: 722, O: 778, P: 667, T: 611,
  a: 556, b: 556, c: 500, d: 556, e: 556, f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556,
  o: 556, p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500, z: 500,
};
const BOLD_EXTRA: Record<string, number> = { K: 55, i: 56, l: 56, j: 56, t: 55, f: 55, r: 56, ' ': 0 };

export type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const n = (v: number) => (Math.round(v * 100) / 100).toString();

/** Keeps to the Latin-1 range Helvetica can draw; escapes PDF string syntax. */
function esc(s: string): string {
  return s
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
    .replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const ch of s) w += (WIDTHS[ch] ?? 556) + (bold ? (BOLD_EXTRA[ch] ?? 0) : 0);
  return (w / 1000) * size;
}

export class PdfDoc {
  readonly width = W;
  readonly height = H;
  private pages: string[][] = [];

  get pageCount() {
    return this.pages.length;
  }

  addPage(): void {
    this.pages.push([]);
  }

  private get ops(): string[] {
    if (!this.pages.length) this.addPage();
    return this.pages[this.pages.length - 1]!;
  }

  /** Draws text; y is the baseline, measured from the top. */
  text(x: number, y: number, s: string, o: { size?: number; bold?: boolean; color?: string; align?: 'left' | 'right' | 'center'; page?: number } = {}): void {
    const size = o.size ?? 10;
    const w = o.align && o.align !== 'left' ? textWidth(s, size, o.bold) : 0;
    const left = o.align === 'right' ? x - w : o.align === 'center' ? x - w / 2 : x;
    const [r, g, b] = hex(o.color ?? '#1a1526');
    const ops = o.page != null ? this.pages[o.page]! : this.ops;
    ops.push(`BT /${o.bold ? 'F2' : 'F1'} ${n(size)} Tf ${n(r)} ${n(g)} ${n(b)} rg ${n(left)} ${n(H - y)} Td (${esc(s)}) Tj ET`);
  }

  line(x1: number, y1: number, x2: number, y2: number, o: { color?: string; width?: number } = {}): void {
    const [r, g, b] = hex(o.color ?? '#d9d4e3');
    this.ops.push(`${n(r)} ${n(g)} ${n(b)} RG ${n(o.width ?? 0.6)} w ${n(x1)} ${n(H - y1)} m ${n(x2)} ${n(H - y2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number, fill: string): void {
    const [r, g, b] = hex(fill);
    this.ops.push(`${n(r)} ${n(g)} ${n(b)} rg ${n(x)} ${n(H - y - h)} ${n(w)} ${n(h)} re f`);
  }

  toBuffer(meta: { title?: string; author?: string } = {}): Buffer {
    if (!this.pages.length) this.addPage();
    const objs: string[] = [];
    const add = (s: string) => objs.push(s);
    // 1 catalog, 2 pages, 3-4 fonts, 5 info, then page + content pairs.
    const pageIds = this.pages.map((_, i) => 6 + i * 2);
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${this.pages.length} >>`);
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    add(`<< /Title (${esc(meta.title ?? '')}) /Author (${esc(meta.author ?? '')}) /Producer (EchoStake) >>`);
    this.pages.forEach((ops, i) => {
      const content = ops.join('\n');
      add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(W)} ${n(H)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageIds[i]! + 1} 0 R >>`);
      add(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`);
    });
    let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
    const offsets: number[] = [];
    objs.forEach((o, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}
