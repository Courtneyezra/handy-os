/**
 * A landlord's private link, as the app calls it: swapping its token for the session cookie, leaving
 * that session, and asking for a fresh link. Once swapped, their page is read like any other route.
 */
import {
  LandlordSendLinkAccepted,
  LandlordSessionView,
  LANDLORD_SEND_LINK_API_PATH,
  LANDLORD_SESSION_API_PATH,
  type ApiResponse,
} from '@handy-os/contracts';
import type { z } from 'zod';
import { createApiClient } from '../api/client';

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
  open(token: string): Promise<z.infer<typeof LandlordSessionView>>;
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

/**
 * The landlord's page as the private link's session reads it, or null where this browser holds none that
 * opens. What it read is handed to the page, so it is not asked for twice.
 */
export async function readLandlordSession(
  options: LandlordLinkClientOptions = {},
): Promise<ApiResponse<'myLandlord'> | null> {
  // No sign-in is given to the client, so only the link's cookie can answer this.
  return createApiClient(options)
    .get('myLandlord')
    .catch(() => null);
}

/** The homeowner's page as the private link's session reads it, or null where this browser holds none. */
export async function readPortalSession(
  options: LandlordLinkClientOptions = {},
): Promise<ApiResponse<'myPortal'> | null> {
  return createApiClient(options)
    .get('myPortal')
    .catch(() => null);
}

/**
 * What the private-link cookie holds for Your homes, read the one way both the production entry and the
 * browser journeys' entry open it: a landlord's session, else a homeowner's, else neither.
 */
export async function readHeldSessions(options: LandlordLinkClientOptions = {}) {
  const held = await readLandlordSession(options);
  const heldPortal = held ? null : await readPortalSession(options);
  return { held, heldPortal };
}
