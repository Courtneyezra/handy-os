// Reading back what the sweep saved. Error lines come from `railway logs --json`, one object per line
// with every field the app wrote; the Railway connection's log read would drop all but the message
// (railwayapp/cli, src/commands/mcp/handler.rs). Deployment lists and HTTP logs come from the
// connection, as text wrapped in the host's own lines.

const TIME = String.raw`\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z| UTC|[+-]\d\d:?\d\d)`;
const TEXT_LINE = new RegExp(String.raw`^\[(${TIME})\] ?(.*)$`);
const HTTP_LINE = /^([A-Z]+) (\S+) (\d{3}) (\d+)ms$/;
const DEPLOYMENT_LINE = new RegExp(
  String.raw`^([A-Za-z0-9-]+) \| (?:Other\(")?([A-Za-z_]+)(?:"\))? \| (${TIME}) \| (\S+)$`,
);

/** A time as either reader prints it, in ISO form; null when it is neither. */
export function isoTime(value) {
  const at = new Date(
    String(value)
      .replace(' UTC', 'Z')
      .replace(' ', 'T')
      .replace(/(\.\d{3})\d+/, '$1'),
  );
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The connection's answer without the host's fence and help lines around it. */
function answerText(raw) {
  const fenced =
    /^\[\[([a-z][a-z0-9-]*) fence=([0-9a-f]{16}) read=[^\]]*\]\]\n([\s\S]*?)\n\[\[\/\1 fence=\2\]\]$/m.exec(
      raw,
    );
  if (fenced) return fenced[3];
  // The last one: a log line may itself begin that way.
  const help = [...raw.matchAll(/^help\[\d+\]/gm)].at(-1)?.index;
  return raw.slice(0, help).replace(/\n+$/, '');
}

/**
 * A command that outlived its shell, or that printed the answer of an earlier one, exits as if it
 * had worked. Its text is not this read's answer.
 */
const notThisAnswer = (raw) => /^(?:running|earlier|error):/.test(raw);

function parseObject(line) {
  if (!line.startsWith('{')) return null;
  try {
    const value = JSON.parse(line);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** A line of a stack or of a printed object: it belongs to the line above it. */
const continues = (message) => /^(?:\s|[}\])]+[,;]?$|\^+$)/.test(message);

function entry(at, message, fields) {
  return { at, message, fields };
}

/** Joins a plain process's stack lines to the line that began them, so one crash is one record. */
function joined(entries) {
  const out = [];
  for (const next of entries) {
    const last = out.at(-1);
    if (last && !isStructured(last) && !isStructured(next) && continues(next.message))
      out[out.length - 1] = { ...last, message: `${last.message}\n${next.message}` };
    else out.push(next);
  }
  return out;
}

export const isStructured = (record) =>
  typeof record.fields.about === 'string' || typeof record.fields.route === 'string';

function programLogs(raw) {
  const entries = [];
  let stray = false;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const object = parseObject(line);
    if (!object || typeof object.timestamp !== 'string') {
      stray = true;
      continue;
    }
    const { timestamp, message, ...fields } = object;
    entries.push(entry(isoTime(timestamp), String(message || fields.msg || fields.error || ''), fields));
  }
  // The program prints nothing when nothing matched, so only lines it cannot have meant are a failure.
  return { ok: !stray, count: entries.length, entries: joined(entries) };
}

function httpLogs(raw) {
  if (notThisAnswer(raw)) return { ok: false, count: 0, entries: [] };
  const text = answerText(raw).trim();
  if (/^No Http logs found for deployment \S+$/.test(text)) return { ok: true, count: 0, entries: [] };
  const entries = [];
  let stray = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const found = TEXT_LINE.exec(line);
    const request = found && HTTP_LINE.exec(found[2]);
    if (request)
      entries.push(
        entry(isoTime(found[1]), found[2], {
          method: request[1],
          path: request[2],
          status: Number(request[3]),
        }),
      );
    else stray = true;
  }
  return { ok: entries.length > 0 && !stray, count: entries.length, entries };
}

/**
 * One saved read: its records, how many lines the reader returned (what the line limit counts), and
 * whether the file is an answer at all. Text that fits no shape is the reader's own, never a record:
 * grouped, it would be filed as an error of the app.
 */
export function parseRead(read, raw, exit) {
  const text = raw.replace(/\r\n/g, '\n');
  if (exit !== 0) return { ok: false, count: 0, entries: [] };
  return read.kind === 'http' ? httpLogs(text) : programLogs(text);
}

/** The connection's deployment list, newest first as it prints it. */
export function parseDeployments(raw, exit) {
  const text = raw.replace(/\r\n/g, '\n');
  if (exit !== 0 || notThisAnswer(text)) return null;
  const answer = answerText(text).trim();
  if (answer === 'No deployments found.') return [];
  const rows = [];
  for (const line of answer.split('\n')) {
    const found = DEPLOYMENT_LINE.exec(line.trim());
    const createdAt = found && isoTime(found[3]);
    if (!createdAt) return null;
    rows.push({
      id: found[1],
      status: found[2].toUpperCase(),
      createdAt,
      commit: /^[0-9a-f]{7,40}$/.test(found[4]) ? found[4] : null,
    });
  }
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
