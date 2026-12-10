/**
 * A landlord's private link, as the app calls it: swapping its token for the session cookie, leaving
 * that session, and asking for a fresh link. Once swapped, their page is read like any other route.
 */
import {
  API_ROUTES,
  LandlordSendLinkAccepted,
  LandlordSessionView,
  LANDLORD_SEND_LINK_API_PATH,
  LANDLORD_SESSION_API_PATH,
} from '@handy-os/contracts';
import type { z } from 'zod';

/** A post the API refused, or an answer that was not what the contract promises. */
export class LandlordLinkFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`the landlord link's API answered ${status} ${code}`);
    this.name = 'LandlordLinkFailure';
  }
}

export interface LandlordLinkClient {
  open(token: string): Promise<unknown>;
  close(): Promise<unknown>;
  sendLink(mobile: string): Promise<unknown>;
}

export interface LandlordLinkClientOptions {
  /** The API's origin; the web app's own when not given. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

export function createLandlordLinkClient({
  baseUrl = '',
  fetch: request = fetch,
}: LandlordLinkClientOptions = {}): LandlordLinkClient {
  const call = async <T>(
    schema: z.ZodType<T>,
    method: 'POST' | 'DELETE',
    path: string,
    body?: unknown,
  ): Promise<T> => {
    let response: Response;
    try {
      response = await request(`${baseUrl}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new LandlordLinkFailure(0, 'unreachable');
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok)
      throw new LandlordLinkFailure(
        response.status,
        (payload as { error?: string } | null)?.error ?? 'error',
      );
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new LandlordLinkFailure(0, 'unreadable');
    return parsed.data;
  };
  return {
    open: (token) => call(LandlordSessionView, 'POST', LANDLORD_SESSION_API_PATH, { token }),
    close: () => call(LandlordSessionView, 'DELETE', LANDLORD_SESSION_API_PATH),
    sendLink: (mobile) => call(LandlordSendLinkAccepted, 'POST', LANDLORD_SEND_LINK_API_PATH, { mobile }),
  };
}

/** Whether this browser holds a private link's session that still opens. */
export async function hasLandlordSession({
  baseUrl = '',
  fetch: request = fetch,
}: LandlordLinkClientOptions = {}): Promise<boolean> {
  try {
    // No credential is named, so only the link's cookie can answer this.
    return (await request(`${baseUrl}${API_ROUTES.myLandlord.path}`)).ok;
  } catch {
    return false;
  }
}
