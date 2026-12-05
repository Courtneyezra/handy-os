// What the error sweep takes out of a log line before anything but this script reads it. Log text is
// written partly by customers, and the sweep's output reaches a model and a task record, so every
// rule here errs towards removing too much. A person's name written bare in a sentence cannot be
// told from any other word: docs/error-sweep.md says so.

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

// Every path whose next segment opens something to whoever holds it: quote, invoice, handyman
// invitation, landlord and signed file links. Such a token need not hold a digit, so only its path
// gives it away.
const CREDENTIAL_PATH =
  /((?:\/public\/v1\/quotes|\/public\/v1\/invoices|\/public\/v1\/landlord|\/quote|\/q|\/join|\/landlord|\/object-uploads|\/object-reads)\/)(?!:)[^/?#\s"'`]+/g;

// Printable ASCII, so an address or a number hidden by a request path's encoding is still seen.
const PERCENT = /%([2-7][0-9A-F])/gi;

const EMAIL = /[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;

// A package at a version, as a library's warning writes it: pg@9.0. No mail domain ends in digits.
// A dotted or capitalised name before the @ reads as a person's, and four numbers as a machine's
// address, so those stay masked.
const PACKAGE_VERSION = /^[a-z][a-z0-9-]*@\d{1,3}(?:\.\d{1,3}){1,2}$/;

/** A quoted value is kept only when it reads as a name in code: a column, a table, a job type. */
const CODE_NAME = /^[a-z_$][A-Za-z0-9_.:/$-]*$/;

function maskQuoted(text) {
  return (
    text
      .replace(/"((?:\\.|[^"\\\n])*)"/g, (all, inner) => (CODE_NAME.test(inner) ? all : '"[quoted]"'))
      // An apostrophe followed by a letter is inside the words, as in a surname.
      .replace(/(?<![A-Za-z0-9])'((?:\\.|[^\\\n])*?)'(?![A-Za-z0-9])/g, (all, inner) =>
        CODE_NAME.test(inner) ? all : "'[quoted]'",
      )
      .replace(/`([^`\n]*)`/g, (all, inner) => (CODE_NAME.test(inner) ? all : '`[quoted]`'))
  );
}

function maskDigits(text) {
  return (
    text
      // A UK or international number as people write one. The seconds of a clock time are not one.
      .replace(/(?<!\d)(?<!\d\d:)(?:\+\s?\d|\(?0|44)(?:[\s().-]{0,3}\d){7,}(?!\d)/g, '[phone]')
      // Any other long run of digits: a number without its prefix, an account or a card.
      .replace(/\d(?:[ -]?\d){12,}|\d{10,}/g, '[number]')
  );
}

export function mask(value) {
  let text = String(value)
    // The query layer appends the values a failed query carried; they can be a person's words.
    .replace(/\bparams:[\s\S]*/, 'params: [removed]')
    // Before decoding too: an encoded slash or space inside a link token would end it early.
    .replace(CREDENTIAL_PATH, '$1:token')
    .replace(PERCENT, (_all, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\b(?:postgres(?:ql)?|rediss?|mysql|mongodb(?:\+srv)?|amqps?):\/\/\S+/gi, '[database-url]')
    .replace(/\/\/[^/\s:@"']+:[^/\s@"']+@/g, '//[credentials]@')
    .replace(CREDENTIAL_PATH, '$1:token')
    .replace(/(\/[^\s?"'`]*)\?[^\s"'`]+/g, '$1?[query]')
    .replace(EMAIL, (found) => (PACKAGE_VERSION.test(found) ? found : '[email]'))
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [secret]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[secret]')
    .replace(/\b(?:sk|pk|rk|whsec)_[A-Za-z0-9_]{8,}/g, '[secret]')
    .replace(
      /\b([A-Za-z_-]*(?:token|secret|password|passwd|api[_-]?key|authorization|signature))(["']?\s*[=:]\s*["']?)(?=[A-Za-z0-9+/_.~-]*\d)[A-Za-z0-9+/_.~=-]{6,}/gi,
      '$1$2[secret]',
    );

  // Ids are kept for the person fixing the error, and held aside so no number rule bites into one.
  const ids = [];
  text = text.replace(UUID, (id) => `\uE000${ids.push(id) - 1}\uE000`);
  text = text
    // A link token or key on its own: long, with both letters and digits.
    .replace(/(?<![A-Za-z0-9_-])(?=[A-Za-z_-]*\d)(?=[\d_-]*[A-Za-z])[A-Za-z0-9_-]{32,}/g, '[token]')
    // Postgres names the row it refused by the values in it.
    .replace(/(Key \([^)\n]*\))=\(.*?\)(?=[ .]|$)/gm, '$1=([value])')
    .replace(/(Failing row contains) \(.*\)/g, '$1 ([value])')
    .replace(/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, '[ip]')
    .replace(/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, '[ip]');
  text = maskDigits(maskQuoted(text)).replace(/\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/gi, '[postcode]');
  return text.replace(/\uE000(\d+)\uE000/g, (_all, at) => ids[Number(at)]);
}

/**
 * A masked message with everything that differs between two sightings of one error taken out: ids,
 * long hex, numbers, dates, times, quoted values and how many such items a comma list names.
 */
export function normalForm(masked) {
  return (
    masked
      .replace(UUID, '<id>')
      .replace(/"(?:\\.|[^"\\\n])*"/g, '<quoted>')
      .replace(/(?<![A-Za-z0-9])'(?:\\.|[^'\\\n])*'(?![A-Za-z0-9])/g, '<quoted>')
      .replace(/`[^`\n]*`/g, '<quoted>')
      .replace(
        /\b\d{4}-\d\d-\d\d(?:[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z| UTC|[+-]\d\d:?\d\d)?)?\b/g,
        '<time>',
      )
      .replace(/\b\d\d:\d\d(?::\d\d(?:\.\d+)?)?\b/g, '<time>')
      .replace(/\b[a-z]{2,8}_(?=[A-Za-z]*\d)[A-Za-z0-9]{8,}\b/g, '<id>')
      // Hex and decimal ids take one mark: the same slot holds either from one sighting to the next.
      .replace(/\b(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{7,}\b/gi, '<n>')
      .replace(/\[(?:phone|number)\]/g, '<n>')
      .replace(/\b(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{16,}\b/g, '<id>')
      .replace(/\d+(?:\.\d+)?/g, '<n>')
      .replace(/\s+/g, ' ')
      // A list names as many things as there happened to be. Only items that held something taken
      // out above are one item over again; a list of words stays as written.
      .replace(
        /(?<![^\s([{])([^\s,()[\]{}]*(?:<(?:id|n|time|quoted)>|\[[a-z-]+\])[^\s,()[\]{}]*)(?:, ?\1)+(?![^\s,()[\]{};.:]|[.:]\S)/g,
        '$1',
      )
      .trim()
  );
}
