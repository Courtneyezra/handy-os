/**
 * What is left on the two prepaid accounts besides OpenRouter's: Twilio's Balance.json and Deepgram's
 * project balances. Plain `fetch`, handed in for tests. Each read has its own timeout, so a hung
 * provider cannot stop the watch that waits on it (./../service-balance.ts).
 */
import type { TwilioConfig } from './twilio';

/** An amount in the currency the provider reports, as a number. */
export interface ServiceBalance {
  amount: number;
  /** Upper-case ISO code, as `USD`. */
  currency: string;
}

/** A balance read that did not give an amount. `code` is the provider's own error code when it gave one. */
export class BalanceReadError extends Error {
  constructor(
    message: string,
    readonly code: number | null = null,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'BalanceReadError';
  }
}

const READ_TIMEOUT_MS = 20_000;

async function getJson(
  service: string,
  url: string,
  headers: Record<string, string>,
  config: { fetch?: typeof fetch; timeoutMs?: number },
): Promise<{ status: number; ok: boolean; body: Record<string, unknown> | null }> {
  let response: Response;
  try {
    response = await (config.fetch ?? globalThis.fetch)(url, {
      headers: { accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(config.timeoutMs ?? READ_TIMEOUT_MS),
    });
  } catch (error) {
    throw new BalanceReadError(
      `${service} could not be reached: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: response.status, ok: response.ok, body };
}

const amountOf = (value: unknown): number | null => {
  const amount = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof amount === 'number' && Number.isFinite(amount) ? amount : null;
};

/** Twilio's `GET /Accounts/{sid}/Balance.json`: `{"balance": "20.51", "currency": "USD"}`. */
export async function readTwilioBalance(
  config: Pick<TwilioConfig, 'accountSid' | 'authToken' | 'fetch' | 'timeoutMs' | 'apiUrl'>,
): Promise<ServiceBalance> {
  const base = (config.apiUrl ?? 'https://api.twilio.com').replace(/\/$/, '');
  const authorization = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`;
  const { status, ok, body } = await getJson(
    'Twilio',
    `${base}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}/Balance.json`,
    { authorization },
    config,
  );
  if (!ok)
    throw new BalanceReadError(
      `Twilio refused the balance read (${status}): ${typeof body?.message === 'string' ? body.message : 'no reason given'}`,
      typeof body?.code === 'number' ? body.code : null,
      status,
    );
  const amount = amountOf(body?.balance);
  if (amount === null || typeof body?.currency !== 'string' || !body.currency)
    throw new BalanceReadError('Twilio answered the balance read with no balance and currency');
  return { amount, currency: body.currency.toUpperCase() };
}

/**
 * Deepgram: the key's first project from `GET /v1/projects`, then `GET /v1/projects/{id}/balances`,
 * which lists one entry per grant of credit. They are added up; a key that may not read billing is
 * refused, and that refusal is thrown, never read as zero.
 */
export async function readDeepgramBalance(config: {
  apiKey: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  apiUrl?: string;
}): Promise<ServiceBalance> {
  const base = (config.apiUrl ?? 'https://api.deepgram.com').replace(/\/$/, '');
  const headers = { authorization: `Token ${config.apiKey}` };
  const refused = (status: number, what: string) =>
    new BalanceReadError(`Deepgram refused the ${what} read (${status})`, null, status);
  const projects = await getJson('Deepgram', `${base}/v1/projects`, headers, config);
  if (!projects.ok) throw refused(projects.status, 'project');
  const list = projects.body?.projects;
  const projectId =
    Array.isArray(list) && list[0] && typeof list[0] === 'object'
      ? (list[0] as { project_id?: unknown }).project_id
      : undefined;
  if (typeof projectId !== 'string' || !projectId)
    throw new BalanceReadError('Deepgram named no project for this key');
  const balances = await getJson(
    'Deepgram',
    `${base}/v1/projects/${encodeURIComponent(projectId)}/balances`,
    headers,
    config,
  );
  if (!balances.ok) throw refused(balances.status, 'balance');
  const entries = balances.body?.balances;
  // An empty list is not told apart from zero: it is reported, never an urgent "out", until a live
  // read of an exhausted account shows what Deepgram answers.
  if (!Array.isArray(entries) || entries.length === 0)
    throw new BalanceReadError('Deepgram answered the balance read with no balances');
  let total = 0;
  for (const entry of entries as Array<{ amount?: unknown; units?: unknown }>) {
    const amount = amountOf(entry?.amount);
    if (amount === null) throw new BalanceReadError('Deepgram gave a balance with no amount');
    if (typeof entry.units === 'string' && entry.units.toLowerCase() !== 'usd')
      throw new BalanceReadError(`Deepgram gave a balance in ${entry.units}, not dollars`);
    total += amount;
  }
  return { amount: total, currency: 'USD' };
}
