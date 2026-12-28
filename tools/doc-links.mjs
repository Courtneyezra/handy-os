/**
 * Finds the links in the repository's markdown, and the citations of a markdown file's anchor in its
 * code comments, that point at a file or heading which does not exist. A moved rule keeps its meaning
 * only while every link to it resolves, so tools/doc-links.test.ts fails `pnpm test` on any dead one.
 *
 * A link is a markdown link or image. A citation is a path to a markdown file with a hash and an
 * anchor, which may sit in a sentence or a code comment. External URLs are not checked. An anchor is
 * the GitHub heading slug of its target file (ATX or underlined heading, or an explicit `id` or
 * `name`), counted with GitHub's `-1`, `-2` suffix for a repeated heading.
 */
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', '.turbo', 'dist', 'coverage', '.infinitary-artifacts']);

/** The filenames the walk reads: markdown for links, and source for citations in its comments. */
export function listFiles(root, dir = root, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(root, at, out);
    else if (/\.(md|ts|tsx|mjs|js)$/.test(entry.name)) out.push(at);
  }
  return out;
}

/** GitHub's heading slug: lowercase, punctuation dropped, spaces to hyphens. */
export function slugify(heading) {
  return heading
    .replace(/<[^>]*>/g, '')
    .replace(/[`*_~[\]]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** Every anchor a markdown file offers: its heading slugs (repeats numbered) and explicit ids. */
export function anchorsOf(markdown) {
  const seen = new Map();
  const anchors = new Set();
  let inFence = false;
  let prev = '';
  for (const line of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    const underline = /^(=+|-+)\s*$/.test(line) && prev.trim() !== '' && !/^\s*([-*+]|\d+\.)\s/.test(prev);
    const title = heading ? heading[1] : underline ? prev : null;
    if (title !== null) {
      const base = slugify(title);
      const count = seen.get(base) ?? 0;
      anchors.add(count === 0 ? base : `${base}-${count}`);
      seen.set(base, count + 1);
    }
    prev = line;
    for (const m of line.matchAll(/(?:\bid|\bname)="([^"]+)"/g)) anchors.add(m[1]);
  }
  return anchors;
}

const LINK = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const CITATION = /(?<![\w./-])((?:\.{1,2}\/|[\w-]+\/)*[\w.-]+\.md)#([\w-]+)/g;

/** The link targets a file holds: its markdown links, and every citation of a markdown anchor. */
export function linksIn(file, text) {
  const links = [];
  if (file.endsWith('.md')) {
    for (const m of text.matchAll(LINK)) links.push({ target: m[1], line: lineOf(text, m.index) });
  }
  for (const m of text.matchAll(CITATION))
    links.push({ target: `${m[1]}#${m[2]}`, line: lineOf(text, m.index) });
  // A markdown link to a heading is also a citation: report it once.
  const seen = new Set();
  return links.filter(({ target, line }) => {
    const key = `${line}|${target}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** Each link in the repository that points at a missing file or a missing anchor. */
export function brokenLinks(root) {
  const broken = [];
  const anchorCache = new Map();
  const anchorsFor = (file) => {
    if (!anchorCache.has(file)) {
      anchorCache.set(file, anchorsOf(fs.readFileSync(file, 'utf8')));
    }
    return anchorCache.get(file);
  };

  for (const file of listFiles(root)) {
    // Its fixtures are dead links on purpose: they are what the check's own test proves it can find.
    if (path.relative(root, file) === 'tools/doc-links.test.ts') continue;
    const text = fs.readFileSync(file, 'utf8');
    for (const { target, line } of linksIn(file, text)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
      const [rawPath, anchor] = target.split('#');
      const targetPath = rawPath.split('?')[0];
      const resolved = targetPath === '' ? file : path.resolve(path.dirname(file), decodeURI(targetPath));
      const where = `${path.relative(root, file)}:${line}`;
      if (!fs.existsSync(resolved)) {
        broken.push(`${where} -> ${target} (no such file)`);
        continue;
      }
      if (anchor === undefined || anchor === '') continue;
      if (!resolved.endsWith('.md')) continue;
      if (!anchorsFor(resolved).has(anchor)) broken.push(`${where} -> ${target} (no such anchor)`);
    }
  }
  return broken;
}
