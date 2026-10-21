import { createSign } from 'node:crypto';
import { refuseProductionHost } from '@handy-os/contracts';
import { pence } from '../pence';
import type { ProviderStatus, TransferRequest } from '../provider';
import type { BankTransfer, PayoutProvider } from './provider';

/**
 * Revolut Business as the bank behind `sendPayout` (TECHNICAL-DECISIONS 17). The weekly run asks
 * for one transfer per payout; this client makes it a `POST /pay` from the business's own account
 * to the handyman's counterparty, under the run's idempotency key as Revolut's `request_id`.
 *
 * What Revolut's API is, as read from its documentation on 21 Oct 2026:
 * - `POST /auth/token` with `grant_type=refresh_token` and a client assertion: an RS256 JWT signed
 *   with the API certificate's private key, `iss` the redirect domain, `sub` the client id, `aud`
 *   `https://revolut.com`. An access token lives forty minutes; the refresh token does not expire.
 * - `POST /pay` with `request_id`, `account_id`, `receiver.counterparty_id`, `amount` (major units),
 *   `currency`, `reference`. Retrying a `request_id` within two weeks creates no duplicate, and may
 *   instead be refused as a duplicate; either way the transaction is found again by
 *   `GET /transactions?request_id=`.
 * - `GET /transaction/{id}` answers `state` in `created | pending | completed | declined | failed |
 *   reverted`, `reason_code` on a decline or failure, `completed_at` once completed.
 *
 * A transfer moves no money in the books: the run records what this reports through
 * `markPayoutPaid` and `markPayoutFailed`. Nothing here reads the environment; `provider.ts` does.
 */

export const REVOLUT_PRODUCTION_BASE = 'https://b2b.revolut.com/api/1.0';
export const REVOLUT_SANDBOX_BASE = 'https://sandbox-b2b.revolut.com/api/1.0';
const AUDIENCE = 'https://revolut.com';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
/** Refresh a little before Revolut's forty minutes so a run never sends with a token about to die. */
const TOKEN_REFRESH_MARGIN_SECONDS = 120;
/** A UK transfer usually completes within seconds; wait this long for a definite answer before reporting it in flight. */
const SETTLE_WAIT_MS = [500, 1000, 2000, 3000];
/** `request_id` lookups must name a start within 14 days; a run's key is minted the same day. */
const LOOKUP_WINDOW_MS = 13 * 24 * 60 * 60 * 1000;

export interface RevolutOptions {
  /** `ClientID` from the API certificate. */
  clientId: string;
  /** The PEM private key of that certificate. */
  privateKey: string;
  /** The OAuth redirect URI's domain, without `https://`: the assertion's `iss`. */
  issuer: string;
  /** The refresh token the consent flow returned. */
  refreshToken: string;
  /** The business account the payouts leave from. */
  accountId: string;
  /** Production by default. The sandbox base is refused on the production host. */
  baseUrl?: string;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Waits between settlement polls, for tests to shorten. */
  settleWaitsMs?: readonly number[];
  env?: Record<string, string | undefined>;
}

export class RevolutApiError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`Revolut ${operation} answered ${status}${body ? `: ${body.slice(0, 200)}` : ''}`);
    this.name = 'RevolutApiError';
  }
}

type RevolutState = 'created' | 'pending' | 'completed' | 'declined' | 'failed' | 'reverted';
interface RevolutTransaction {
  id: string;
  state: RevolutState;
  reason_code?: string;
  completed_at?: string;
  legs?: Array<{ amount?: number; currency?: string }>;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/** The client assertion: a short-lived RS256 JWT the certificate's key signs. */
export function clientAssertion(
  options: Pick<RevolutOptions, 'clientId' | 'privateKey' | 'issuer'>,
  now: Date,
): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64url(
    JSON.stringify({
      iss: options.issuer,
      sub: options.clientId,
      aud: AUDIENCE,
      exp: Math.floor(now.getTime() / 1000) + 60 * 5,
    }),
  );
  const signature = createSign('RSA-SHA256')
    .update(`${header}.${payload}`)
    .sign(options.privateKey)
    .toString('base64url');
  return `${header}.${payload}.${signature}`;
}

function statusOf(state: RevolutState): ProviderStatus {
  switch (state) {
    case 'completed':
      return 'succeeded';
    case 'declined':
    case 'failed':
      return 'failed';
    case 'reverted':
      return 'cancelled';
    default:
      return 'pending';
  }
}

/** Revolut's reason code as the exception record wants a word: lowercase, letters, digits and underscores. */
export function failureWord(reasonCode: string | undefined, state: RevolutState): string | null {
  if (state !== 'declined' && state !== 'failed') return null;
  const word = (reasonCode ?? state)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return /^[a-z][a-z0-9_]*$/.test(word) ? word : state;
}

function transferOf(transaction: RevolutTransaction, askedPence: number): BankTransfer {
  const leg = transaction.legs?.find((l) => typeof l.amount === 'number');
  const amountPence = pence(
    leg?.amount != null ? Math.round(Math.abs(leg.amount) * 100) : askedPence,
    'Revolut transfer amount',
  );
  return {
    reference: transaction.id,
    status: statusOf(transaction.state),
    amountPence,
    failure: failureWord(transaction.reason_code, transaction.state),
    succeededAt:
      transaction.state === 'completed' && transaction.completed_at
        ? new Date(transaction.completed_at)
        : null,
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createRevolutPayoutProvider(options: RevolutOptions): PayoutProvider {
  for (const key of ['clientId', 'privateKey', 'issuer', 'refreshToken', 'accountId'] as const)
    if (!options[key].trim()) throw new RangeError(`the Revolut client needs its ${key}`);
  const baseUrl = (options.baseUrl ?? REVOLUT_PRODUCTION_BASE).replace(/\/+$/, '');
  if (baseUrl !== REVOLUT_PRODUCTION_BASE)
    refuseProductionHost('the Revolut sandbox', options.env ?? process.env);
  const call = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const settleWaits = options.settleWaitsMs ?? SETTLE_WAIT_MS;

  let token: { value: string; expiresAt: number } | null = null;
  const accessToken = async (): Promise<string> => {
    const at = now();
    if (token && token.expiresAt - TOKEN_REFRESH_MARGIN_SECONDS * 1000 > at.getTime()) return token.value;
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: options.refreshToken,
      client_id: options.clientId,
      client_assertion_type: ASSERTION_TYPE,
      client_assertion: clientAssertion(options, at),
    });
    const response = await call(`${baseUrl}/auth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const text = await response.text();
    if (!response.ok) throw new RevolutApiError('auth/token', response.status, text);
    const json = JSON.parse(text) as { access_token: string; expires_in: number };
    token = { value: json.access_token, expiresAt: at.getTime() + json.expires_in * 1000 };
    return token.value;
  };

  const api = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> => {
    const response = await call(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${await accessToken()}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    if (!response.ok) throw new RevolutApiError(`${method} ${path}`, response.status, text);
    return text ? JSON.parse(text) : null;
  };

  const byRequestId = async (requestId: string): Promise<RevolutTransaction | null> => {
    const from = new Date(now().getTime() - LOOKUP_WINDOW_MS).toISOString();
    const query = new URLSearchParams({ request_id: requestId, from, type: 'transfer' });
    const found = (await api('GET', `/transactions?${query}`)) as RevolutTransaction[] | null;
    return found?.[0] ?? null;
  };

  const settled = async (transaction: RevolutTransaction): Promise<RevolutTransaction> => {
    let current = transaction;
    for (const wait of settleWaits) {
      if (current.state !== 'created' && current.state !== 'pending') break;
      await sleep(wait);
      current = (await api('GET', `/transaction/${encodeURIComponent(current.id)}`)) as RevolutTransaction;
    }
    return current;
  };

  return {
    name: 'revolut',
    async sendPayout(request: TransferRequest): Promise<BankTransfer> {
      if (pence(request.amountPence, 'Revolut transfer amount') === 0)
        throw new RangeError('a transfer must be positive');
      if (request.currency !== 'GBP') throw new RangeError('Revolut payouts are sent in GBP');
      let created: RevolutTransaction;
      try {
        created = (await api('POST', '/pay', {
          request_id: request.idempotencyKey,
          account_id: options.accountId,
          receiver: { counterparty_id: request.recipient },
          amount: request.amountPence / 100,
          currency: 'GBP',
          reference: `Handy payout ${request.payoutId.slice(0, 8)}`,
        })) as RevolutTransaction;
      } catch (error) {
        // The same key again, after an answer that never arrived: Revolut keeps the first transfer
        // and may refuse the repeat as a duplicate. Find the first one rather than guess.
        if (!(error instanceof RevolutApiError && error.status === 400)) throw error;
        const earlier = await byRequestId(request.idempotencyKey);
        if (!earlier) throw error;
        created = earlier;
      }
      return transferOf(await settled(created), request.amountPence);
    },
    async getPayout(reference: string): Promise<BankTransfer | null> {
      try {
        const transaction = (await api(
          'GET',
          `/transaction/${encodeURIComponent(reference)}`,
        )) as RevolutTransaction | null;
        return transaction ? transferOf(transaction, 0) : null;
      } catch (error) {
        if (error instanceof RevolutApiError && error.status === 404) return null;
        throw error;
      }
    },
  };
}
