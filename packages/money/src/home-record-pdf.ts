/**
 * A home's record as a PDF: the rental database's questions Handy can answer for it, each with its
 * answer or what is still missing. Standard PDF fonts only, so nothing is needed beyond the process.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';

export interface HomeRecordPdfRow {
  question: string;
  /** Null while the record cannot answer yet. */
  answer: string | null;
  source: string | null;
  missing: string | null;
}

export interface HomeRecordPdfInput {
  business: string;
  address: string;
  /** The day the record was read, as it is printed. */
  producedOn: string;
  rows: readonly HomeRecordPdfRow[];
}

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 48;

/** Standard fonts draw WinAnsi only; a character they cannot draw is replaced so the file still renders. */
const drawable = (font: PDFFont, value: string): string => {
  let out = '';
  for (const char of value) {
    try {
      font.encodeText(char);
      out += char;
    } catch {
      out += '?';
    }
  }
  return out;
};

const wrap = (font: PDFFont, value: string, size: number, width: number): string[] => {
  const lines: string[] = [];
  let line = '';
  for (const word of drawable(font, value).split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
};

export async function renderHomeRecordPdf(input: HomeRecordPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Home record');
  doc.setProducer('Handy Services');
  doc.setCreationDate(new Date(`${input.producedOn}T00:00:00Z`));
  doc.setModificationDate(new Date(`${input.producedOn}T00:00:00Z`));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.07, 0.09, 0.15);
  const muted = rgb(0.42, 0.45, 0.5);
  let page = doc.addPage([PAGE_W, PAGE_H]);
  let y = PAGE_H - M;
  const draw = (value: string, size: number, options: { bold?: boolean; muted?: boolean } = {}) => {
    for (const line of wrap(options.bold ? bold : font, value, size, PAGE_W - 2 * M)) {
      if (y < M + size) {
        page = doc.addPage([PAGE_W, PAGE_H]);
        y = PAGE_H - M;
      }
      page.drawText(line, {
        x: M,
        y,
        size,
        font: options.bold ? bold : font,
        color: options.muted ? muted : ink,
      });
      y -= size * 1.35;
    }
  };
  draw(`${input.business}: home record`, 18, { bold: true });
  draw(input.address, 12);
  draw(
    `Read on ${input.producedOn}. Answers for the rental database, from what the landlord has told us and filed.`,
    9,
    { muted: true },
  );
  y -= 10;
  for (const row of input.rows) {
    draw(row.question, 10, { muted: true });
    draw(row.answer ?? `Not yet answered. ${row.missing ?? ''}`.trim(), 12, { bold: row.answer !== null });
    if (row.answer !== null && row.source) draw(`From: ${row.source}`, 9, { muted: true });
    y -= 8;
  }
  draw(
    'Rent, occupants, ownership, furnishing and the other facts only the landlord holds are not kept by Handy and are answered by the landlord on the service.',
    9,
    { muted: true },
  );
  return doc.save();
}
