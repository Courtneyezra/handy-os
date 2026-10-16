/** Evaluation files only. Never imported by an application. */
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import dataset from '../../data/hos-braintrust-connect/dataset-draft.json';

export const DATASET_HASH = '6574c4517b0db3b487b6a7ff00c23ccf50e429debbf4541e3bc4ce89330340a9';
if (hashDatasetSource() !== DATASET_HASH)
  throw new Error('Candidate source hash changed; review/version it before publishing');
function hashDatasetSource(): string {
  return createHash('sha256')
    .update(readFileSync(new URL('../../data/hos-braintrust-connect/dataset-draft.json', import.meta.url)))
    .digest('hex');
}
export const CANDIDATES = dataset.cases;
export type Candidate = (typeof CANDIDATES)[number];
export const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export const valueHash = (value: unknown): string => hash(JSON.stringify(canonical(value)));

/** Only load the named provider keys. A staging database/transport credential never enters this runner. */
export function loadEvalCredentials(path: string, names: string[]): void {
  if ((statSync(path).mode & 0o777) !== 0o600) throw new Error('Credential file must have mode 0600');
  const env = parseEnv(readFileSync(path, 'utf8'));
  for (const name of names) if (env[name]) process.env[name] = env[name];
}

export function redact(value: unknown): unknown {
  const secrets = Object.entries(process.env)
    .filter(([key, val]) => /KEY|TOKEN|SECRET|PASSWORD|AUTHORIZATION/i.test(key) && val && val.length >= 8)
    .map(([, val]) => val!);
  return JSON.parse(
    JSON.stringify(value, (key, val: unknown) => {
      if (/^(authorization|x-api-key|api[_-]?key|password|access_token|secret|headers)$/i.test(key))
        return '[redacted]';
      if (typeof val !== 'string') return val;
      let text = val;
      for (const secret of secrets) text = text.replaceAll(secret, '[redacted]');
      return text
        .replace(/Bearer\s+[^\s"'<>]+/gi, 'Bearer [redacted]')
        .replace(/\b(?:sk-(?:ant-|or-)?[\w-]{12,}|bt_[\w-]{12,})\b/g, '[redacted]')
        .replace(/([?&](?:key|token|api_key|access_token)=)[^\s&"']+/gi, '$1[redacted]');
    }),
  );
}
export function saveEvidence(path: string, value: unknown): void {
  writeFileSync(path, JSON.stringify(redact(value), null, 2) + '\n');
}

export interface PublishBundle {
  schema_version: 'hos-synthetic-publish-v1';
  origin: 'handy-os-local-synthetic';
  dataset_sha256: string;
  run_id: string;
  kind: 'smoke' | 'baseline';
  run: Record<string, unknown>;
  cases: { id: string; output: unknown; metadata: Record<string, unknown> }[];
}

/** Defence in depth over an explicitly synthetic harness envelope, never a transcript exporter. */
export function validateBundle(value: unknown): asserts value is PublishBundle {
  const b = value as PublishBundle;
  if (
    !b ||
    b.schema_version !== 'hos-synthetic-publish-v1' ||
    b.origin !== 'handy-os-local-synthetic' ||
    b.dataset_sha256 !== DATASET_HASH ||
    !/^[\w.-]{1,120}$/.test(b.run_id) ||
    !['smoke', 'baseline'].includes(b.kind) ||
    !Array.isArray(b.cases) ||
    !b.cases.length ||
    new Set(b.cases.map((c) => c.id)).size !== b.cases.length ||
    b.cases.some(
      (c) =>
        !CANDIDATES.some((d) => d.id === c.id) ||
        c.metadata.synthetic_only !== true ||
        !['scripted', 'real', 'hybrid', 'unexecuted'].includes(String(c.metadata.models)) ||
        c.metadata.transport !== 'local_capture' ||
        c.metadata.review_status !== 'awaiting_human_review',
    )
  )
    throw new Error('Refusing unknown, non-synthetic or reviewed-as-gold evidence');
  const text = JSON.stringify(b);
  for (const email of text.match(/[\w.+-]+@[\w.-]+/g) ?? [])
    if (!email.endsWith('.invalid')) throw new Error('Refusing a non-synthetic email address');
  for (const phone of text.match(/\+\d{10,15}/g) ?? [])
    if (!/^\+44(?:7700900\d{3}|1632960\d{3})$/.test(phone))
      throw new Error('Refusing a non-drama phone number');
}
