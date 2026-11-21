/**
 * The API, as the web app calls it: one typed call per route of the contract.
 *
 * Every request carries the session's credential and names the business, and every answer is held
 * to the route's schema before a screen sees it (`API_ROUTES` in @handy-os/contracts). The web app
 * reaches the business's data no other way.
 */
import {
  API_ROUTES,
  ApiError,
  BUSINESS_HEADER,
  type ApiResponse,
  type ApiRoute,
  type ApiRouteKey,
} from '@handy-os/contracts';
import type { SignedIn } from '../session/session';

/** A request the API refused, or an answer that was not what the contract promises. */
export class ApiFailure extends Error {
  constructor(
    /** The HTTP status; 0 when there was no usable answer at all. */
    readonly status: number,
    /** The API's word for the refusal: `unauthenticated`, `forbidden`, `not_found`. */
    readonly code: string,
    /** Why, where the API says: a refused answer to an offer is `taken`, `expired` or `closed`. */
    readonly reason?: string,
  ) {
    super(`the API answered ${status} ${code}`);
    this.name = 'ApiFailure';
  }
}

export interface ApiClient {
  /** `query` is sent only for the names the route's contract says it reads. */
  get<K extends ApiRouteKey>(
    key: K,
    params?: Readonly<Record<string, string>>,
    query?: Readonly<Record<string, string>>,
  ): Promise<ApiResponse<K>>;
  post<K extends ApiRouteKey>(
    key: K,
    params: Readonly<Record<string, string>>,
    body: unknown,
  ): Promise<ApiResponse<K>>;
  /**
   * POST to a path the contract does not yet name, and hold the answer to a schema. A stand-in for the
   * customer-picks routes until `picks-claims` lands them in the contract.
   */
  send<T>(path: string, body: unknown, answer: { parse(value: unknown): T }): Promise<T>;
  /**
   * PUT bytes to a signed upload URL. The URL is the credential: no session header is sent.
   */
  put(url: string, body: Blob, headers: Readonly<Record<string, string>>): Promise<void>;
}

export interface ApiClientOptions {
  session: Pick<SignedIn, 'businessId' | 'getToken'>;
  /** The API's origin; the web app's own when not given. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** A route's path with its parameters filled in. */
export function pathOf(key: ApiRouteKey, params: Readonly<Record<string, string>> = {}): string {
  return API_ROUTES[key].path.replace(/:([a-zA-Z]+)/g, (_, name: string) => {
    const value = params[name];
    if (!value) throw new TypeError(`route ${key} needs a ${name}`);
    return encodeURIComponent(value);
  });
}

/** A route's query string: the parameters its contract names, and no others. Empty when there are none. */
export function queryOf(key: ApiRouteKey, query: Readonly<Record<string, string>> = {}): string {
  const search = new URLSearchParams();
  for (const name of (API_ROUTES[key] as ApiRoute).query ?? []) {
    const value = query[name];
    if (value !== undefined) search.set(name, value);
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export function createApiClient({
  session,
  baseUrl = '',
  fetch: request = fetch,
}: ApiClientOptions): ApiClient {
  async function call<K extends ApiRouteKey>(
    key: K,
    params: Readonly<Record<string, string>> | undefined,
    init?: { method: 'POST'; body: string },
    query?: Readonly<Record<string, string>>,
  ): Promise<ApiResponse<K>> {
    const token = await session.getToken();
    // A login that names no business, or has no credential, is nobody: the API would say the same.
    if (!token || !session.businessId) throw new ApiFailure(401, 'unauthenticated');

    let response: Response;
    try {
      response = await request(`${baseUrl}${pathOf(key, params)}${queryOf(key, query)}`, {
        ...(init ? { method: init.method, body: init.body } : {}),
        headers: {
          authorization: `Bearer ${token}`,
          [BUSINESS_HEADER]: session.businessId,
          accept: 'application/json',
          ...(init ? { 'content-type': 'application/json' } : {}),
        },
      });
    } catch {
      throw new ApiFailure(0, 'unreachable');
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const refusal = ApiError.safeParse(body);
      throw new ApiFailure(
        response.status,
        refusal.success ? refusal.data.error : 'error',
        refusal.success ? refusal.data.reason : undefined,
      );
    }
    const answer = API_ROUTES[key].response.safeParse(body);
    if (!answer.success) throw new ApiFailure(0, 'unexpected_answer');
    return answer.data as ApiResponse<K>;
  }

  return {
    get: (key, params, query) => call(key, params, undefined, query),
    post: (key, params, body) => call(key, params, { method: 'POST', body: JSON.stringify(body) }),
    async send(path, body, answer) {
      const token = await session.getToken();
      if (!token || !session.businessId) throw new ApiFailure(401, 'unauthenticated');
      let response: Response;
      try {
        response = await request(`${baseUrl}${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
          headers: {
            authorization: `Bearer ${token}`,
            [BUSINESS_HEADER]: session.businessId,
            accept: 'application/json',
            'content-type': 'application/json',
          },
        });
      } catch {
        throw new ApiFailure(0, 'unreachable');
      }
      const json: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const refusal = ApiError.safeParse(json);
        throw new ApiFailure(
          response.status,
          refusal.success ? refusal.data.error : 'error',
          refusal.success ? refusal.data.reason : undefined,
        );
      }
      try {
        return answer.parse(json);
      } catch {
        throw new ApiFailure(0, 'unexpected_answer');
      }
    },
    async put(url, body, headers) {
      let response: Response;
      try {
        response = await request(url, { method: 'PUT', body, headers: { ...headers } });
      } catch {
        throw new ApiFailure(0, 'unreachable');
      }
      if (!response.ok) throw new ApiFailure(response.status, 'not_uploaded');
    },
  };
}
