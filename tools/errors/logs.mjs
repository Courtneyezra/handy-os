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

// Node writes a warning at once, however many lines its message has, and the host files each line
// as a record of its own. Only the first warning of a process ends with the line saying how to
// trace it, so time has to bound the others.
const WARNING = /^\(node:\d+\) /;
const WARNING_END = /^\(Use `[^`\n]*` to show where the warning was created\)$/;
// The longest pause between two lines of one such write.
const ONE_WRITE_MS = 50;
// An error printed on the heels of a warning is not part of it.
const ERROR_START = /^(?:Uncaught |Unhandled )?\[?[a-z]*(?:error|exception)\b/i;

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

export const isStructured = (record) =>
  typeof record.fields.about === 'string' || typeof record.fields.route === 'string';

/** An empty line with nothing but its level. One that carries any other field may be reporting something. */
const isBlank = (record) =>
  !record.message.trim() && Object.keys(record.fields).every((key) => key === 'level');

const partOfWarning = (record, lastAt) =>
  !isStructured(record) &&
  Math.abs(Date.parse(record.at) - Date.parse(lastAt)) <= ONE_WRITE_MS &&
  !WARNING.test(record.message) &&
  !ERROR_START.test(record.message);

/**
 * One deployment's lines in the order they were written, with a plain process's stack and the rest
 * of a warning joined to the line that began them, so one crash or warning is one record.
 */
export function joinLines(entries) {
  const out = [];
  // When the last line of a warning still being written arrived.
  let warningAt = null;
  const append = (next) => {
    const last = out.at(-1);
    out[out.length - 1] = { ...last, message: `${last.message}\n${next.message}` };
  };
  for (const next of entries) {
    const last = out.at(-1);
    if (warningAt && partOfWarning(next, warningAt)) {
      append(next);
      warningAt = WARNING_END.test(next.message) ? null : next.at;
    } else if (isStructured(next)) {
      out.push(next);
      warningAt = null;
    } else if (isBlank(next)) continue;
    else if (last && !isStructured(last) && continues(next.message)) append(next);
    else {
      out.push(next);
      warningAt = WARNING.test(next.message) ? next.at : null;
    }
  }
  return out;
}

/**
 * The part of a plain record's text that names it. A stack differs by how it was reached, so the
 * line that began it is enough. A warning is named by its whole message, so a stray line joined to
 * one shows as a new error; its trace hint and frames are left out, as only some sightings have them.
 */
export function namingText(message) {
  const lines = message.split('\n');
  if (!WARNING.test(message)) return lines[0];
  return lines.filter((line) => !WARNING_END.test(line) && !/^\s+at /.test(line)).join('\n');
}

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
  return { ok: !stray, count: entries.length, entries };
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
