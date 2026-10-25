/**
 * One product page fetched server-side, the way a link a customer sent may be fetched and no other:
 *
 *   scheme      http or https only, on the default ports, with no user name or password in it.
 *   address     every address the host resolves to must be public (`address.ts`), checked in the
 *               connection's own lookup, so the address checked is the address connected to and a
 *               second resolution cannot point it somewhere else. A host that is an address
 *               literal is checked as written.
 *   redirects   followed by hand, at most `MAX_REDIRECTS`, each new location checked as the first.
 *   limits      one deadline for the whole fetch, redirects included, and a cap on the bytes read,
 *               counted after decompression.
 *   nothing of ours goes with it: no cookie is sent or kept, no credential, no referrer.
 *
 * Only a page of HTML or text is read; anything else is refused with its type. Nothing here
 * decides what the page says (`page.ts`) or keeps it: the words are the retailer's, handed back for
 * the turn and never stored.
 */
import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { isPublicAddress } from './address';

export const MAX_REDIRECTS = 3;
export const FETCH_TIMEOUT_MS = 8_000;
export const MAX_PAGE_BYTES = 2_000_000;
const USER_AGENT = 'Mozilla/5.0 (compatible; HandyServicesDesk/1.0; product page reader)';
const READABLE = /^(?:text\/html|application\/xhtml\+xml|text\/plain)$/i;

export type PageFetch =
  { ok: true; url: string; contentType: string; body: string } | { ok: false; reason: string };

export interface FetchDeps {
  /** Every address a host name resolves to. Unset, the system resolver. */
  resolve?: (hostname: string) => Promise<string[]>;
  /** Whether an address may be connected to. Unset, only public ones (`isPublicAddress`). */
  isPublic?: (address: string) => boolean;
  timeoutMs?: number;
  maxBytes?: number;
  /** Tests only: the port connected to in place of the link's own, for a server on a free port. */
  port?: number;
}

type Rules = Required<Omit<FetchDeps, 'port'>> & Pick<FetchDeps, 'port'>;

const systemResolve = (hostname: string) =>
  new Promise<string[]>((resolve, reject) =>
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) =>
      error ? reject(error) : resolve(addresses.map((a) => a.address)),
    ),
  );

/** Why a link may not be fetched as written, or null when it may. */
export function linkRefusal(
  raw: string,
  isPublic: (address: string) => boolean = isPublicAddress,
): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'that is not a web address';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'only http and https links are read';
  if (url.username || url.password) return 'a link with a user name or password in it is not read';
  if (url.port && !['80', '443'].includes(url.port)) return 'only links on the standard web ports are read';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) return 'the link has no host';
  if (isIP(host) && !isPublic(host)) return 'the link points at a private or local address';
  if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host))
    return 'the link points at a private or local address';
  return null;
}

class Refused extends Error {}

/** The connection's own lookup: every address the host has must be public, or none is connected to. */
function guardedLookup(deps: Required<Pick<FetchDeps, 'resolve' | 'isPublic'>>): LookupFunction {
  return (hostname, options, callback) => {
    deps.resolve(hostname).then(
      (addresses) => {
        if (!addresses.length) return callback(new Refused('the host has no address'), '', 4);
        if (addresses.some((a) => !deps.isPublic(a)))
          return callback(new Refused('the link points at a private or local address'), '', 4);
        const entries = addresses.map((address) => ({ address, family: isIP(address) }));
        const wanted = typeof options === 'object' && options?.family ? options.family : 0;
        const usable = wanted ? entries.filter((e) => e.family === wanted) : entries;
        if (!usable.length) return callback(new Refused('the host has no usable address'), '', 4);
        if (typeof options === 'object' && options?.all)
          return (callback as never as (e: null, a: typeof usable) => void)(null, usable);
        callback(null, usable[0]!.address, usable[0]!.family);
      },
      (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), '', 4),
    );
  };
}

function decoded(res: IncomingMessage): Readable {
  const encoding = String(res.headers['content-encoding'] ?? '')
    .toLowerCase()
    .trim();
  if (encoding === 'gzip' || encoding === 'x-gzip') return res.pipe(createGunzip());
  if (encoding === 'deflate') return res.pipe(createInflate());
  if (encoding === 'br') return res.pipe(createBrotliDecompress());
  return res;
}

function charsetOf(contentType: string): string {
  const named = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  try {
    return named ? new TextDecoder(named).encoding : 'utf-8';
  } catch {
    return 'utf-8';
  }
}

type Hop = { status: number; location: string | null; contentType: string; body: Buffer | null };

function oneHop(url: URL, deps: Rules, signal: AbortSignal): Promise<Hop> {
  return new Promise<Hop>((resolve, reject) => {
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(
      url,
      {
        method: 'GET',
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5',
          'Accept-Language': 'en-GB,en;q=0.8',
          'Accept-Encoding': 'gzip, deflate, br',
        },
        lookup: guardedLookup(deps),
        signal,
        agent: false,
        ...(deps.port ? { port: deps.port } : {}),
      },
      (res) => {
        let stream: Readable = res;
        let settled = false;
        const fail = (error: unknown) => {
          if (settled) return;
          settled = true;
          stream.destroy();
          res.destroy();
          req.destroy();
          reject(error);
        };
        res.on('error', fail);
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '')
          .split(';')[0]!
          .trim();
        const full = String(res.headers['content-type'] ?? '');
        if (status >= 300 && status < 400) {
          settled = true;
          res.destroy();
          const location = res.headers.location;
          return resolve({
            status,
            location: typeof location === 'string' ? location : null,
            contentType,
            body: null,
          });
        }
        if (status < 200 || status >= 300 || !READABLE.test(contentType)) {
          settled = true;
          res.destroy();
          return resolve({ status, location: null, contentType: full || contentType, body: null });
        }
        const chunks: Buffer[] = [];
        let size = 0;
        stream = decoded(res);
        stream.on('data', (chunk: Buffer) => {
          if (settled) return;
          size += chunk.length;
          if (size > deps.maxBytes) {
            fail(new Refused(`the page is larger than ${Math.round(deps.maxBytes / 1000)} kB`));
            return;
          }
          chunks.push(chunk);
        });
        stream.on('error', fail);
        stream.on('end', () => {
          if (settled) return;
          settled = true;
          resolve({ status, location: null, contentType: full, body: Buffer.concat(chunks) });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** Fetch a page a customer linked to, under every rule above. Never throws: a refusal says why. */
export async function fetchPublicPage(raw: string, given: FetchDeps = {}): Promise<PageFetch> {
  const deps: Rules = {
    resolve: given.resolve ?? systemResolve,
    isPublic: given.isPublic ?? isPublicAddress,
    timeoutMs: given.timeoutMs ?? FETCH_TIMEOUT_MS,
    maxBytes: given.maxBytes ?? MAX_PAGE_BYTES,
    ...(given.port ? { port: given.port } : {}),
  };
  const signal = AbortSignal.timeout(deps.timeoutMs);
  let current = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const refusal = linkRefusal(current, deps.isPublic);
    if (refusal)
      return { ok: false, reason: hop ? `it redirected to a link that is not read: ${refusal}` : refusal };
    const url = new URL(current);
    url.hash = '';
    let res: Hop;
    try {
      res = await oneHop(url, deps, signal);
    } catch (error) {
      if (error instanceof Refused) return { ok: false, reason: error.message };
      if (signal.aborted)
        return { ok: false, reason: `the page did not load within ${deps.timeoutMs / 1000} seconds` };
      const code = (error as { code?: unknown } | null)?.code;
      return {
        ok: false,
        reason: `the page could not be reached${typeof code === 'string' ? ` (${code})` : ''}`,
      };
    }
    if (res.status >= 300 && res.status < 400) {
      if (!res.location)
        return { ok: false, reason: `the page redirected (${res.status}) without saying where` };
      current = new URL(res.location, url).toString();
      continue;
    }
    if (res.status < 200 || res.status >= 300)
      return { ok: false, reason: `the retailer answered ${res.status}` };
    if (!res.body)
      return {
        ok: false,
        reason: `the link is ${res.contentType || 'not a web page'}, not a page that can be read`,
      };
    return {
      ok: true,
      url: url.toString(),
      contentType: res.contentType,
      body: new TextDecoder(charsetOf(res.contentType)).decode(res.body),
    };
  }
  return { ok: false, reason: `the page redirected more than ${MAX_REDIRECTS} times` };
}
