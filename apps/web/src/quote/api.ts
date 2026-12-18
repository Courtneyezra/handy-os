/**
 * The quote page's reads and its commands, as the web app calls them.
 *
 * Nobody is signed in on this page: the token in its address is the whole credential, so a request
 * carries no session and names no business (the token does). Every answer is held to the contract
 * before the page sees it (`QuotePageView`, `QuoteCheckoutStarted` in @handy-os/contracts).
 */
import {
  API_ROUTES,
  DateChangeHold,
  ApiError,
  MyPortalView,
  PortalBookedAgain,
  quotePagePath,
  QUOTE_PAGE_ROUTES,
  QuoteAddressPicked,
  QuoteAddressSuggestions,
  QuoteCheckoutStarted,
  QuoteNeedsConfirmation,
  QuoteChoicePrice,
  QuotePicksView,
  type QuoteEarlierAnswer,
  QuoteMessageUsSent,
  QuotePageView,
  QuoteWalletCheckoutStarted,
  type CustomerCompletionRequest,
  type PortalBookAgainRequest,
  type QuoteAddressPickRequest,
  type QuoteApproveRequest,
  type QuoteAddressSearchRequest,
  type QuoteBookInstantRequest,
  type QuotePageInteraction,
  type QuoteChoicePriceRequest,
  type QuoteCheckoutRequest,
  type QuoteConcernRequest,
  type QuoteExtraWorkAnswer,
  type QuoteAccessRequest,
  type QuoteExtrasRequest,
  type QuoteServiceAddressRequest,
  type QuoteWidenWindowRequest,
} from '@handy-os/contracts';

/** A request the API refused, or an answer that was not what the contract promises. */
export class QuoteFailure extends Error {
  constructor(
    /** The HTTP status; 0 when there was no usable answer at all. */
    readonly status: number,
    /** The API's word for the refusal: `not_found`, `slot_unavailable`, `quote_expired`. */
    readonly code: string,
  ) {
    super(`the quote page's API answered ${status} ${code}`);
    this.name = 'QuoteFailure';
  }
}

export interface QuoteClient {
  /** The customer has the page open: the first call starts the price lock. */
  open(): Promise<QuotePageView>;
  /** The quote as it stands. Starts nothing. */
  view(): Promise<QuotePageView>;
  /** Hold the date and start the one payment. */
  checkout(request: QuoteCheckoutRequest): Promise<QuoteCheckoutStarted>;
  /** Ask for the expired quote again, at its refreshed price. */
  refresh(): Promise<QuotePageView>;
  /** Cancel the payment in progress, to choose again. */
  cancel(): Promise<QuotePageView>;
  /** Accept the extra work the handyman found on site: the one the page showed. */
  acceptExtraWork(answer: QuoteExtraWorkAnswer): Promise<QuotePageView>;
  /** Decline the extra work the handyman found on site: the one the page showed. */
  declineExtraWork(answer: QuoteExtraWorkAnswer): Promise<QuotePageView>;
  /** Say a paid job is not right. Opens one complaint for the office. */
  concern(request: QuoteConcernRequest): Promise<QuotePageView>;
  confirmCompletion?(request: CustomerCompletionRequest): Promise<QuotePageView>;
  /** Book a day for a paid job that has none. */
  pickDay?(request: { day: string; slot: 'am' | 'pm' | 'full_day' }): Promise<QuotePageView>;
  holdDateChange?(request: { day: string; slot: 'am' | 'pm' | 'full_day' }): Promise<DateChangeHold>;
  confirmDateChange?(request: { changeId: string; acceptedFeePence: number }): Promise<QuotePageView>;
  /** What the lines kept come to at a date tier. Holds nothing. */
  price?(request: QuoteChoicePriceRequest): Promise<QuoteChoicePrice>;
  /** Ask the business to message the customer on WhatsApp, from its own number. */
  messageUs?(): Promise<QuoteMessageUsSent>;
  /** Hold the date and start a payment in the device wallet: the answer carries the provider's secret. */
  checkoutWallet?(request: QuoteCheckoutRequest): Promise<QuoteWalletCheckoutStarted>;
  /** Report something the customer did on the page. Never awaited by the page, and never its problem. */
  interaction?(interaction: QuotePageInteraction): Promise<void>;
  /** Give the job's full service address, after paying or where no full postcode is held. Answers the page as it then stands. */
  serviceAddress?(address: QuoteServiceAddressRequest): Promise<QuotePageView>;
  /** Say how to get in and where to park, on a paid job whose page asks. Answers the page as it then stands. */
  access?(request: QuoteAccessRequest): Promise<QuotePageView>;
  /** Keep a paid job in Handy Home: a private link goes to the number it was booked with. */
  keepInPortal?(): Promise<QuotePageView>;
  /**
   * What Your homes would book again for this link's job, asked as the signed-in account: null unless
   * the browser holds a Your homes session whose job this link is and which may be booked again. The
   * link alone never offers it.
   */
  bookAgainOffer?(): Promise<BookAgainOffer | null>;
  /** Book that job again in one tap, as the same session. */
  bookAgain?(jobId: string, request: PortalBookAgainRequest): Promise<PortalBookedAgain>;
  /** Add extras to a booked job, until the day before the visit. Answers the page as it then stands. */
  addExtras?(request: QuoteExtrasRequest): Promise<QuotePageView>;
  /** Addresses near the job matching what is being typed. Records nothing. */
  addressSearch?(request: QuoteAddressSearchRequest): Promise<QuoteAddressSuggestions>;
  /** One suggested address in the form's parts. Records nothing. */
  addressPick?(request: QuoteAddressPickRequest): Promise<QuoteAddressPicked>;
  /** Look for dates in a wider window. Answers the page as it then stands. */
  widenWindow?(request: QuoteWidenWindowRequest): Promise<QuotePageView>;
  /** The customer-picks model: Handy's price or guide, and what is booked. Starts nothing. */
  picks?(declined?: readonly string[]): Promise<QuotePicksView>;
  /** Book Handy's price as the first available handyman: the day is held and the one payment starts. */
  bookInstant?(request: Omit<QuoteBookInstantRequest, 'wallet'>): Promise<QuoteCheckoutStarted>;
  /** The same, paid in the device wallet. */
  bookInstantWallet?(request: Omit<QuoteBookInstantRequest, 'wallet'>): Promise<QuoteWalletCheckoutStarted>;
  /** A landlord approves a tenant's repair, or their own job on a day they pick or leave to their tenant, charged to the card on their plan. */
  approveSavedCard?(request: QuoteApproveRequest): Promise<QuotePageView>;
  /** Yes or no to an earlier time asked about. Answers the picks view as it then stands. */
  answerEarlier?(request: QuoteEarlierAnswer): Promise<QuotePicksView>;
}

/** The tap Your homes offers for the job a quote link names. */
export interface BookAgainOffer {
  jobId: string;
  handyman: string | null;
  started: boolean;
}

export interface QuoteClientOptions {
  token: string;
  /** The API's origin; the web app's own when not given. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** What a contract schema does for this client: hold an answer to its shape. */
interface Shape<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** An answer the page does not read. */
const ANY_ANSWER: Shape<unknown> = { safeParse: (value) => ({ success: true, data: value }) };

/**
 * The open the boot script in index.html started before any of the app's scripts arrived, so the
 * hero's address was known (and its download begun) while the bundle was still loading. Taken
 * once, by the client for that same token and API, and never again: a later open asks afresh.
 */
interface EarlyOpen {
  token: string;
  base: string;
  response: Promise<Response>;
}
declare global {
  interface Window {
    __handyQuoteOpen?: EarlyOpen;
  }
}

export function takeEarlyOpen(token: string, baseUrl: string): Promise<Response> | undefined {
  if (typeof window === 'undefined') return undefined;
  const early = window.__handyQuoteOpen;
  if (!early || early.token !== token || early.base !== baseUrl) return undefined;
  delete window.__handyQuoteOpen;
  return early.response;
}

export function createQuoteClient({
  token,
  baseUrl = '',
  fetch: request = fetch,
}: QuoteClientOptions): QuoteClient {
  const ask = async <T>(
    route: keyof typeof QUOTE_PAGE_ROUTES,
    answer: Shape<T>,
    init: RequestInit = {},
    query = '',
    sent?: Promise<Response>,
  ): Promise<T> => {
    const path = QUOTE_PAGE_ROUTES[route].replace(':token', encodeURIComponent(token)) + query;
    let response: Response;
    try {
      response = await (sent ??
        request(`${baseUrl}${path}`, {
          ...init,
          headers: {
            accept: 'application/json',
            ...(init.body ? { 'content-type': 'application/json' } : {}),
          },
        }));
    } catch {
      throw new QuoteFailure(0, 'unreachable');
    }
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const refusal = ApiError.safeParse(body);
      throw new QuoteFailure(response.status, refusal.success ? refusal.data.error : 'error');
    }
    if ((route === 'price' || route === 'checkout') && QuoteNeedsConfirmation.safeParse(body).success)
      throw new QuoteFailure(200, 'needs_confirmation');
    const parsed = answer.safeParse(body);
    if (!parsed.success) throw new QuoteFailure(0, 'unexpected_answer');
    return parsed.data;
  };

  return {
    confirmCompletion: (body) =>
      ask('completion', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    pickDay: (body) => ask('pickDay', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    holdDateChange: (body) =>
      ask('holdDateChange', DateChangeHold, { method: 'POST', body: JSON.stringify(body) }),
    confirmDateChange: (body) =>
      ask('confirmDateChange', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    open: () => ask('open', QuotePageView, { method: 'POST' }, '', takeEarlyOpen(token, baseUrl)),
    view: () => ask('view', QuotePageView),
    checkout: (body) => ask('checkout', QuoteCheckoutStarted, { method: 'POST', body: JSON.stringify(body) }),
    refresh: () => ask('refresh', QuotePageView, { method: 'POST' }),
    cancel: () => ask('cancel', QuotePageView, { method: 'POST' }),
    acceptExtraWork: (body) =>
      ask('acceptExtraWork', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    declineExtraWork: (body) =>
      ask('declineExtraWork', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    concern: (body) => ask('concern', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    price: (body) => ask('price', QuoteChoicePrice, { method: 'POST', body: JSON.stringify(body) }),
    messageUs: () => ask('messageUs', QuoteMessageUsSent, { method: 'POST' }),
    checkoutWallet: (body) =>
      ask('checkout', QuoteWalletCheckoutStarted, {
        method: 'POST',
        body: JSON.stringify({ ...body, wallet: true }),
      }),
    serviceAddress: (body) =>
      ask('serviceAddress', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    access: (body) => ask('access', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    keepInPortal: () => ask('portal', QuotePageView, { method: 'POST' }),
    // The Your homes session cookie is scoped to the account's own routes, so these two go there, never
    // to the link's routes: a link holder who is not that account is refused by the account.
    bookAgainOffer: async () => {
      let response: Response;
      try {
        response = await request(`${baseUrl}${API_ROUTES.myPortal.path}`, {
          credentials: 'include',
          headers: { accept: 'application/json' },
        });
      } catch {
        return null;
      }
      if (!response.ok) return null;
      const view = MyPortalView.safeParse(await response.json().catch(() => null));
      if (!view.success) return null;
      const job = view.data.jobs.find((candidate) => candidate.quotePath === quotePagePath(token));
      return job?.bookAgain
        ? { jobId: job.jobId, handyman: job.bookAgain.handyman, started: job.bookAgain.started }
        : null;
    },
    bookAgain: async (jobId, body) => {
      let response: Response;
      try {
        response = await request(
          `${baseUrl}${API_ROUTES.myPortalBookAgain.path.replace(':jobId', encodeURIComponent(jobId))}`,
          {
            method: 'POST',
            credentials: 'include',
            headers: { accept: 'application/json', 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
        );
      } catch {
        throw new QuoteFailure(0, 'unreachable');
      }
      const answer: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const refusal = ApiError.safeParse(answer);
        throw new QuoteFailure(response.status, refusal.success ? refusal.data.error : 'error');
      }
      const parsed = PortalBookedAgain.safeParse(answer);
      if (!parsed.success) throw new QuoteFailure(0, 'unexpected_answer');
      return parsed.data;
    },
    addExtras: (body) => ask('extras', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    addressSearch: (body) =>
      ask('addressSearch', QuoteAddressSuggestions, { method: 'POST', body: JSON.stringify(body) }),
    addressPick: (body) =>
      ask('addressPick', QuoteAddressPicked, { method: 'POST', body: JSON.stringify(body) }),
    widenWindow: (body) => ask('widenWindow', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    // With jobs crossed off, every price is what booking it with those jobs dropped would charge.
    picks: (declined = []) =>
      ask(
        'picks',
        QuotePicksView,
        {},
        declined.length ? `?declined=${encodeURIComponent(declined.join(','))}` : '',
      ),
    answerEarlier: (body) => ask('earlier', QuotePicksView, { method: 'POST', body: JSON.stringify(body) }),
    bookInstant: (body) =>
      ask('bookInstant', QuoteCheckoutStarted, { method: 'POST', body: JSON.stringify(body) }),
    bookInstantWallet: (body) =>
      ask('bookInstant', QuoteWalletCheckoutStarted, {
        method: 'POST',
        body: JSON.stringify({ ...body, wallet: true }),
      }),
    approveSavedCard: (body) =>
      ask('approveSavedCard', QuotePageView, { method: 'POST', body: JSON.stringify(body) }),
    interaction: async (body) => {
      await ask('interaction', ANY_ANSWER, { method: 'POST', body: JSON.stringify(body), keepalive: true });
    },
  };
}
