/**
 * The branded customer invoice as a PDF, with no browser and no Chromium.
 *
 * The layout is the one invoice template (navy #1B2A4A, amber #F5A623, the yellow strip, the
 * credential bar, the line table, the balance box, the navy footer). Standard PDF fonts stand in
 * for Poppins: this repository does not carry the font file, and the renderer must not need
 * anything that is not already in the process.
 *
 * The balance is paid through the payment provider, so the box carries that pay link. Account
 * numbers are not printed.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { BalanceInvoiceView } from './balance-view';
import { formatDate } from './dates';
import { formatPounds } from './pence';

/** How many days after presentation the balance falls due. The strip on the invoice says so. */
export const BALANCE_DUE_DAYS = 14;

const NAVY = rgb(0x1b / 255, 0x2a / 255, 0x4a / 255);
const AMBER = rgb(0xf5 / 255, 0xa6 / 255, 0x23 / 255);
const INK = rgb(0x11 / 255, 0x18 / 255, 0x27 / 255);
const MUTED = rgb(0x6b / 255, 0x72 / 255, 0x80 / 255);
const PAPER = rgb(0xf7 / 255, 0xf8 / 255, 0xfc / 255);
const CREAM = rgb(1, 0xf8 / 255, 0xec / 255);
const WHITE = rgb(1, 1, 1);

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 40;
/** The navy footer, plus a gap, so a line is never drawn through it. */
const BOTTOM = 58;

/**
 * Words the business has chosen to put on the invoice. Nothing is printed for a claim the business
 * has not set, so an unset business makes no unverified statement.
 */
export interface InvoicePdfClaims {
  badges?: readonly string[];
  footer?: readonly string[];
  /** The signed Handy no-charge put-right wording for a Handy booking. */
  guarantee?: string;
}

export interface InvoicePdfParty {
  tradingName: string;
  /** The registered name behind the trading name, when the business has recorded one. */
  legalEntity?: string | null;
  vatNumber: string | null;
  /** The business's own number and mailbox, when it has them. Never a handyman's. */
  phone: string | null;
  email: string | null;
  /** The customer's name, or empty when the record holds none. */
  customerName: string;
  /** The property the work was done at, one line per row. */
  addressLines: readonly string[];
}

export interface InvoicePdfInput {
  view: BalanceInvoiceView;
  party: InvoicePdfParty;
  /** The UK date the balance was presented, printed as the invoice date. */
  issuedOn: string;
  /** Fixed on the document so rendering it again produces the same bytes. */
  producedAt: Date;
  /** Omitted claims are not printed. */
  claims?: InvoicePdfClaims;
}

const percent = (bps: number): string => (bps % 100 === 0 ? `${bps / 100}%` : `${(bps / 100).toFixed(1)}%`);

/** How the invoice is numbered on the customer's paperwork. */
export const invoiceNumberLabel = (number: number): string => `INV-${String(number).padStart(4, '0')}`;

const describe = (line: BalanceInvoiceView['lines'][number]): string => {
  if (line.category === 'fast_track_fee') return 'Fast-track booking';
  if (line.category === 'fixed_price_cover_fee') return 'Fixed-price guarantee';
  if (line.category === 'evening_fee') return 'Evening visit';
  if (line.category === 'window_refund') return 'Two-hour arrival window (given up)';
  if (line.kind === 'fee') return 'Late date change';
  const work = line.category.replaceAll('_', ' ');
  return `${work.charAt(0).toUpperCase()}${work.slice(1)} (${line.kind})`;
};

interface Cursor {
  page: PDFPage;
  font: PDFFont;
  bold: PDFFont;
}

/**
 * Standard fonts encode WinAnsi only. A name or address can contain anything a person typed, and a
 * character the font cannot draw would throw inside the presentation transaction. Those characters
 * are replaced, so the invoice still presents.
 */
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

const text = (
  cursor: Cursor,
  value: string,
  x: number,
  y: number,
  size: number,
  options: { bold?: boolean; color?: ReturnType<typeof rgb> } = {},
) => {
  const font = options.bold ? cursor.bold : cursor.font;
  cursor.page.drawText(drawable(font, value), {
    x,
    y,
    size,
    font,
    color: options.color ?? INK,
  });
};

const widthOf = (cursor: Cursor, value: string, size: number, bold = false) => {
  const font = bold ? cursor.bold : cursor.font;
  return font.widthOfTextAtSize(drawable(font, value), size);
};

/**
 * Draw the invoice. `producedAt` is written into the document's dates, so the same view rendered
 * again is the same file.
 */
export async function renderBalanceInvoicePdf(input: InvoicePdfInput): Promise<Uint8Array> {
  const { view, party } = input;
  const claims = input.claims ?? {};
  const badges = (claims.badges ?? []).filter((badge) => badge.trim() !== '');
  const footer = (claims.footer ?? []).filter((line) => line.trim() !== '');
  const guarantee = claims.guarantee?.trim() ?? '';
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle(`Invoice ${invoiceNumberLabel(view.number)}`);
  doc.setAuthor(drawable(font, party.tradingName));
  doc.setCreator('Handy OS');
  doc.setProducer('Handy OS');
  doc.setCreationDate(input.producedAt);
  doc.setModificationDate(input.producedAt);
  const cursor: Cursor = { page: doc.addPage([PAGE_W, PAGE_H]), font, bold };
  const footered = new Set<PDFPage>();
  const label = invoiceNumberLabel(view.number);
  const due = view.dueOn ? formatDate(view.dueOn) : 'on completion';
  const issued = formatDate(input.issuedOn);
  const cols = [M, 330, 400, 470];
  let inTable = false;

  // The footer names who the customer is dealing with: the registered name, once it is recorded.
  const legalEntity = party.legalEntity?.trim();
  const issuer =
    legalEntity && legalEntity !== party.tradingName
      ? `${party.tradingName} is the trading name of ${legalEntity}`
      : party.tradingName;

  const paintFooter = () => {
    if (footered.has(cursor.page)) return;
    footered.add(cursor.page);
    cursor.page.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: 42, color: NAVY });
    text(cursor, issuer, M, 18, 10, { bold: true, color: WHITE });
    if (footer.length > 0) {
      text(cursor, footer.join('  |  '), M, 6, 8, { color: AMBER });
    }
    if (party.vatNumber) {
      const vat = `VAT ${party.vatNumber}`;
      text(cursor, vat, PAGE_W - M - widthOf(cursor, vat, 8), 16, 8, { color: WHITE });
    }
  };

  const tableHeader = (at: number): number => {
    cursor.page.drawRectangle({ x: M, y: at - 6, width: PAGE_W - 2 * M, height: 20, color: NAVY });
    for (const [heading, x] of [
      ['Description', cols[0]! + 8],
      ['Net', cols[1]!],
      ['VAT', cols[2]!],
      ['Amount', cols[3]!],
    ] as const) {
      text(cursor, heading, x, at, 9, { bold: true, color: WHITE });
    }
    return at - 24;
  };

  /** Start a new page when the next block would meet the footer. A page already at the top is used as it is. */
  const roomFor = (at: number, below: number): number => {
    if (at - below >= BOTTOM) return at;
    const top = PAGE_H - 48;
    if (at >= top - 1) return at;
    paintFooter();
    cursor.page = doc.addPage([PAGE_W, PAGE_H]);
    return inTable ? tableHeader(top) : top;
  };

  cursor.page.drawRectangle({ x: 0, y: PAGE_H - 46, width: PAGE_W, height: 46, color: NAVY });
  text(cursor, party.tradingName, M, PAGE_H - 28, 16, { bold: true, color: WHITE });
  const contact = [party.phone, party.email].filter((part) => part !== null).join('   ');
  if (contact) {
    text(cursor, contact, PAGE_W - M - widthOf(cursor, contact, 9, true), PAGE_H - 26, 9, {
      bold: true,
      color: WHITE,
    });
  }

  cursor.page.drawRectangle({ x: 0, y: PAGE_H - 68, width: PAGE_W, height: 22, color: AMBER });
  const strip = `INVOICE   ${label}   PAYMENT DUE WITHIN ${BALANCE_DUE_DAYS} DAYS`;
  text(cursor, strip, (PAGE_W - widthOf(cursor, strip, 9, true)) / 2, PAGE_H - 62, 9, {
    bold: true,
    color: NAVY,
  });

  let y = PAGE_H - 108;
  text(cursor, 'Invoice', M, y, 28, { bold: true, color: NAVY });
  y -= 26;
  text(cursor, label, M, y, 16, { bold: true, color: AMBER });
  y -= 18;
  const preparedFor = party.customerName ? `Prepared for ${party.customerName}   ` : '';
  text(cursor, `${preparedFor}${issued}`, M, y, 10, { color: MUTED });

  if (badges.length > 0) {
    y -= 28;
    cursor.page.drawRectangle({ x: 0, y: y - 6, width: PAGE_W, height: 22, color: NAVY });
    const badgeW = PAGE_W / badges.length;
    badges.forEach((badge, index) => {
      const size = 8;
      const x = index * badgeW + (badgeW - widthOf(cursor, badge, size, true)) / 2;
      text(cursor, badge, x, y, size, { bold: true, color: WHITE });
    });
    y -= 36;
  } else {
    y -= 28;
  }

  if (guarantee) {
    text(cursor, 'HANDY BOOKING PROMISE', M, y, 8, { bold: true, color: MUTED });
    text(cursor, guarantee, M, y - 13, 9);
    text(cursor, 'Your legal rights still apply.', M, y - 25, 9, { color: MUTED });
    y -= 44;
  }

  text(cursor, 'BILL TO', M, y, 8, { bold: true, color: MUTED });
  text(cursor, 'INVOICE DETAILS', PAGE_W - M - widthOf(cursor, 'INVOICE DETAILS', 8, true), y, 8, {
    bold: true,
    color: MUTED,
  });
  y -= 16;
  text(cursor, party.customerName, M, y, 11, { bold: true });
  const detail = [
    `Invoice No:  ${label}`,
    `Date:  ${issued}`,
    `Due:  ${due}`,
    `Status:  ${view.balancePence === 0 ? 'Paid' : 'Balance due'}`,
  ];
  detail.forEach((row, index) => {
    text(cursor, row, PAGE_W - M - widthOf(cursor, row, 10), y - index * 14, 10);
  });
  party.addressLines.forEach((line, index) => {
    text(cursor, line, M, y - 16 - index * 13, 10);
  });
  y -= 16 + Math.max(party.addressLines.length, detail.length) * 14;

  y -= 10;
  text(cursor, 'Work completed', M, y, 13, { bold: true, color: NAVY });
  cursor.page.drawRectangle({ x: M, y: y - 6, width: PAGE_W - 2 * M, height: 2, color: AMBER });

  y -= 28;
  inTable = true;
  y = tableHeader(y);
  view.lines.forEach((line, index) => {
    y = roomFor(y, 8);
    if (index % 2 === 0) {
      cursor.page.drawRectangle({ x: M, y: y - 5, width: PAGE_W - 2 * M, height: 18, color: PAPER });
    }
    text(cursor, describe(line), cols[0]! + 8, y, 9);
    text(cursor, formatPounds(line.netPence), cols[1]!, y, 9);
    text(
      cursor,
      line.vatPence === 0 ? '-' : `${percent(line.vatRateBps)}  ${formatPounds(line.vatPence)}`,
      cols[2]!,
      y,
      9,
    );
    text(cursor, formatPounds(line.grossPence), cols[3]!, y, 9);
    y -= 18;
  });
  for (const rate of view.byRate) {
    if (rate.vatPence === 0) continue;
    y = roomFor(y, 4);
    text(cursor, `VAT at ${percent(rate.vatRateBps)} on ${formatPounds(rate.grossPence)}`, M + 8, y, 8, {
      color: MUTED,
    });
    y -= 12;
  }

  inTable = false;
  y = roomFor(y - 8, 220);
  const totals: Array<[string, string, boolean]> = [
    ['Net', formatPounds(view.totalNetPence), false],
    ['VAT', formatPounds(view.totalVatPence), false],
    ['Total', formatPounds(view.totalGrossPence), false],
    ['Paid', `-${formatPounds(view.paidPence)}`, false],
    ['Balance due', formatPounds(view.balancePence), true],
  ];
  for (const [name, amount, emphasis] of totals) {
    y = roomFor(y, 6);
    if (emphasis) {
      cursor.page.drawRectangle({ x: 360, y: y - 6, width: PAGE_W - M - 360, height: 20, color: CREAM });
    }
    text(cursor, name, 372, y, emphasis ? 11 : 10, { bold: emphasis, color: emphasis ? NAVY : INK });
    const amountSize = emphasis ? 11 : 10;
    text(cursor, amount, PAGE_W - M - widthOf(cursor, amount, amountSize, emphasis), y, amountSize, {
      bold: emphasis,
      color: emphasis ? NAVY : INK,
    });
    y -= 16;
  }
  if (view.balanceVatPence > 0) {
    y = roomFor(y, 4);
    text(cursor, `VAT inside the balance: ${formatPounds(view.balanceVatPence)}`, 372, y, 8, {
      color: MUTED,
    });
    y -= 14;
  }

  if (view.balancePence > 0) {
    y = roomFor(y - 8, 64);
    cursor.page.drawRectangle({ x: M, y: y - 52, width: PAGE_W - 2 * M, height: 64, color: CREAM });
    cursor.page.drawRectangle({ x: M, y: y - 52, width: 4, height: 64, color: AMBER });
    text(cursor, 'Payment', M + 16, y, 12, { bold: true, color: NAVY });
    const pay = view.payUrl
      ? `Please pay the balance of ${formatPounds(view.balancePence)} by ${due}.`
      : `The balance of ${formatPounds(view.balancePence)} is due by ${due}.`;
    text(cursor, pay, M + 16, y - 16, 10, { color: NAVY });
    if (view.payUrl) text(cursor, view.payUrl, M + 16, y - 32, 9, { color: NAVY });
    y -= 70;
  }

  y = roomFor(y - 8, 12);
  const thanks = `Thank you for trusting ${party.tradingName} with the work.`;
  text(cursor, thanks, M, y, 9, { color: MUTED });
  paintFooter();

  return doc.save();
}
