/**
 * Handy Home's private link, as the app calls it: swapping its token for the session cookie, leaving
 * that session, and asking for a fresh link. It is its own client, apart from the landlords' private
 * link, because it is its own session. Once swapped, the page is read like any other route.
 */
import {
  HandyHomeSendLinkAccepted,
  HandyHomeSessionView,
  HANDY_HOME_SEND_LINK_API_PATH,
  HANDY_HOME_SESSION_API_PATH,
  type ApiResponse,
} from '@handy-os/contracts';
import type { z } from 'zod';
import { createApiClient } from '../api/client';

/** A post the API refused, or an answer that was not what the contract promises. */
export class HandyHomeLinkFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Handy Home's link API answered ${status} ${code}`);
    this.name = 'HandyHomeLinkFailure';
  }
}

export interface HandyHomeLinkClient {
  open(token: string): Promise<unknown>;
  close(): Promise<unknown>;
  sendLink(mobile: string): Promise<unknown>;
}

export interface HandyHomeLinkClientOptions {
  /** The API's origin; the web app's own when not given. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

export function createHandyHomeLinkClient({
  baseUrl = '',
  fetch: request = fetch,
}: HandyHomeLinkClientOptions = {}): HandyHomeLinkClient {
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
      throw new HandyHomeLinkFailure(0, 'unreachable');
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok)
      throw new HandyHomeLinkFailure(
        response.status,
        (payload as { error?: string } | null)?.error ?? 'error',
      );
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new HandyHomeLinkFailure(0, 'unreadable');
    return parsed.data;
  };
  return {
    open: (token) => call(HandyHomeSessionView, 'POST', HANDY_HOME_SESSION_API_PATH, { token }),
    close: () => call(HandyHomeSessionView, 'DELETE', HANDY_HOME_SESSION_API_PATH),
    sendLink: (mobile) => call(HandyHomeSendLinkAccepted, 'POST', HANDY_HOME_SEND_LINK_API_PATH, { mobile }),
  };
}

/**
 * The homeowner's page as the private link's session reads it, or null where this browser holds none that
 * opens. What it read is handed to the page, so it is not asked for twice.
 */
export async function readHandyHomeSession(
  options: HandyHomeLinkClientOptions = {},
): Promise<ApiResponse<'myPortal'> | null> {
  // No sign-in is given to the client, so only the link's cookie can answer this.
  return createApiClient(options)
    .get('myPortal')
    .catch(() => null);
}
