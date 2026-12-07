/**
 * The landlord's form, as the page calls it. Nobody is signed in: the token in the address is the
 * credential, and each answer is held to its contract before the page prints it.
 */
import {
  HomeAddedView,
  HomeListView,
  LandlordFormView,
  LANDLORD_FORM_API_PATH,
  VisitDoneView,
  type AddHomeRequest,
  type LandlordBookVisitRequest,
} from '@handy-os/contracts';
import type { z } from 'zod';

/** A read or post the API refused, or an answer that was not what the contract promises. */
export class LandlordFormFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`the landlord form's API answered ${status} ${code}`);
    this.name = 'LandlordFormFailure';
  }
}

export interface LandlordFormClient {
  read(): Promise<LandlordFormView>;
  addHome(home: AddHomeRequest): Promise<HomeAddedView>;
  addList(text: string): Promise<HomeListView>;
  bookVisit(request: LandlordBookVisitRequest): Promise<unknown>;
}

export interface LandlordFormClientOptions {
  token: string;
  /** The API's origin; the web app's own when not given. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

export function createLandlordFormClient({
  token,
  baseUrl = '',
  fetch: request = fetch,
}: LandlordFormClientOptions): LandlordFormClient {
  const root = `${baseUrl}${LANDLORD_FORM_API_PATH}/${token}`;
  const call = async <T>(schema: z.ZodType<T>, path: string, body?: unknown): Promise<T> => {
    let response: Response;
    try {
      response = await request(`${root}${path}`, {
        headers: {
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      });
    } catch {
      throw new LandlordFormFailure(0, 'unreachable');
    }
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok)
      throw new LandlordFormFailure(
        response.status,
        (payload as { error?: string } | null)?.error ?? 'error',
      );
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new LandlordFormFailure(0, 'unreadable');
    return parsed.data;
  };
  return {
    read: () => call(LandlordFormView, ''),
    addHome: (home) => call(HomeAddedView, '/homes', home),
    addList: (text) => call(HomeListView, '/list', { text }),
    bookVisit: (request) => call(VisitDoneView, '/visits', request),
  };
}
