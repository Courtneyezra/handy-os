/**
 * No dash used as punctuation in anything the desk writes to a customer. The house rule
 * (brand-voice/whatsapp-comms.md): "NO em dashes, and no hyphens used as punctuation. Use a comma,
 * a full stop, or a new message." The composer is told so, and this rewrites whatever still carries
 * one, because a model told once still writes "NG9 2AB - got that".
 *
 * A spaced hyphen, repeated hyphens (spaced or unspaced), an em dash or an en dash between
 * two words becomes a comma; one that follows punctuation already there is dropped, as is one
 * that ends a line. A hyphenated word
 * ("follow-up"), a range between digits ("9–5" becomes "9-5") and a hyphen opening a line are
 * not punctuation and stay. HTTP and HTTPS URL spans are preserved exactly.
 *
 * Only words the desk wrote pass through here: a person's own words on Ben's board are sent as
 * typed (`render`'s `asTyped`), and Ben's signed words inside a reply are kept as he wrote them
 * (`keep`, `render`'s `verbatim`; answer 205).
 */

/** A spaced hyphen, repeated hyphens (spaced or unspaced), or any em or en dash. */
const RE_DASH = /[ \t]*-{2,}[ \t]*|[ \t]+-(?=[ \t]|$)[ \t]*|[ \t]*[–—]+[ \t]*/g;

function lineWithoutDashes(line: string): string {
  return line.replace(/(\d)–(?=\d)/g, '$1-').replace(RE_DASH, (dash, offset: number, whole: string) => {
    const before = whole.slice(0, offset);
    const after = whole.slice(offset + dash.length);
    if (!before.trim()) return /[–—]|--/.test(dash) ? '' : dash;
    if (!after.trim()) return '';
    if (/[.,;:!?]$/.test(before) || /^[.,;:!?)]/.test(after)) return /^[.,;:!?)]/.test(after) ? '' : ' ';
    return ', ';
  });
}

/**
 * The text with every dash used as punctuation rewritten as a comma, except inside HTTP/HTTPS URLs
 * and `keep`: words Ben signed (a fixed line, a reviewed knowledge-base row), which go exactly as
 * he wrote them (answer 205).
 * Each kept stretch stands in the text as one token while the rest is rewritten, so a dash beside it
 * is read the way it would be beside any other word.
 */
export function withoutDashPunctuation(text: string, keep: readonly string[] = []): string {
  const kept = Array.from(
    new Set([
      ...keep.map((k) => k.trim()).filter((k) => k && text.includes(k)),
      ...(text.match(/https?:\/\/[^\s<>"']+/gi) ?? []),
    ]),
  ).sort((a, b) => b.length - a.length);
  let marked = text;
  kept.forEach((k, i) => {
    marked = marked.split(k).join(`${KEPT_OPEN}${i}${KEPT_CLOSE}`);
  });
  const rewritten = marked.split('\n').map(lineWithoutDashes).join('\n');
  return kept.length ? rewritten.replace(RE_KEPT, (_, i: string) => kept[Number(i)]!) : rewritten;
}

/** A kept stretch's token: private-use characters no customer text carries, around its index. */
const KEPT_OPEN = '\uE000';
const KEPT_CLOSE = '\uE001';
const RE_KEPT = /\uE000(\d+)\uE001/g;

/** True when the text carries a dash used as punctuation. */
export function hasDashPunctuation(text: string): boolean {
  return withoutDashPunctuation(text) !== text;
}

/** A line the composer opened with a bullet: "- a photo", "• the postcode", "* how old is it?". */
const RE_BULLET_LINE = /^[ \t]*(?:[-*•·▪–—])[ \t]+(?=\S)/;

/**
 * A bulleted list the desk wrote, turned into the sentence a person would text: the markers go,
 * the items are joined by commas, and the last item ends its sentence when more words follow, so
 * "- the rough size of the cupboard\nCheers" (a capital: a new sentence) never folds into "the cupboard Cheers". Run before a
 * channel folds a paragraph's lines into one, which would otherwise leave "me: - a photo - the
 * size" with a hyphen used as punctuation. A numbered list is left to the renderer.
 */
export function bulletsAsProse(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let prevBullet = false;
  lines.forEach((line, i) => {
    const bullet = RE_BULLET_LINE.test(line);
    if (!bullet) {
      out.push(line);
      prevBullet = false;
      return;
    }
    let item = line.replace(RE_BULLET_LINE, '').trimEnd();
    if (prevBullet && !/[.,;:!?]$/.test(out[out.length - 1]!)) out[out.length - 1] += ',';
    const next = lines[i + 1];
    if (next !== undefined && /^\s*[A-Z]/.test(next) && !RE_BULLET_LINE.test(next) && !/[.;:!?]$/.test(item))
      item += '.';
    out.push(item);
    prevBullet = true;
  });
  return out.join('\n');
}
