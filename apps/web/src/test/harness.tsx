/**
 * What the screens' tests stand on: the app mounted over a fixed session, a clock fixed unless the
 * test moves it, an in-memory address bar, and an API that is a table of answers. No provider, no keys, no network.
 */
import '@testing-library/jest-dom/vitest';
import {
  API_ROUTES,
  type ApiResponse,
  type ApiRoute,
  type ApiRouteKey,
  type DeskHandyman,
} from '@handy-os/contracts';
import { cleanup, configure, render } from '@testing-library/react';
import { afterEach, onTestFinished } from 'vitest';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { App } from '../app';
import { ClockProvider } from '../lib/clock';
import { fakeSignedIn, FakeSession } from '../session/fake';
import type { Session } from '../session/session';
import { emptyDeskHome, NOW } from './fixtures';

// A screen waits on its first answer; under the whole suite's load that can take longer than the
// library's one-second default.
configure({ asyncUtilTimeout: 10_000 });

// jsdom has no native modal implementation. The browser journey exercises focus containment.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
    this.querySelector<HTMLElement>('[autofocus]')?.focus();
  };
}

afterEach(cleanup);

/** The rest of this test is read at a phone's width; jsdom otherwise reads as a computer. */
export function asPhone() {
  const had = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query === '(max-width: 899.98px)',
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  onTestFinished(() => {
    window.matchMedia = had;
  });
}

/** A refusal, as the API words one. */
export const refusal = (status: number, error: string, reason?: string) =>
  new Response(JSON.stringify(reason ? { error, reason } : { error }), { status });

/** What the API answers, by path: a body the contract promises, or a refusal. An unlisted path is a 404. */
export type Answers = Record<string, unknown>;

/** The answer to a route, checked against the contract so a test cannot render a shape the API would never send. */
export function answer<K extends ApiRouteKey>(
  key: K,
  body: ApiResponse<K>,
  params: Record<string, string> = {},
): Answers {
  const route: ApiRoute = API_ROUTES[key];
  route.response.parse(body);
  const path = route.path.replace(/:([a-zA-Z]+)/g, (_, name: string) =>
    encodeURIComponent(params[name] ?? ''),
  );
  const method = route.method ?? 'GET';
  return { [method === 'GET' ? path : `${method} ${path}`]: body };
}

export interface Call {
  path: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
}

export function fakeApi(answers: Answers): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    const method = init?.method ?? 'GET';
    const rawBody = init?.body;
    const raw =
      rawBody == null
        ? undefined
        : typeof rawBody === 'string'
          ? (JSON.parse(rawBody) as unknown)
          : rawBody instanceof Blob
            ? { byteLength: rawBody.size, type: rawBody.type }
            : undefined;
    // The header's Services chip reads on every desk page; the tests list what a screen asks for.
    if (path !== API_ROUTES.deskServices.path)
      calls.push({
        path,
        method,
        headers: { ...(init?.headers as Record<string, string>) },
        ...(raw === undefined ? {} : { body: raw }),
      });
    const found = await (answers[method === 'GET' ? path : `${method} ${path}`] ?? answers[path]);
    if (found instanceof Response) return found.clone();
    // A PUT is the signed upload, not an API route. An unlisted one succeeds empty.
    if (found === undefined && method === 'PUT') return new Response(null, { status: 204 });
    if (found === undefined) return refusal(404, 'not_found');
    return new Response(JSON.stringify(found), { status: 200 });
  }) as typeof fetch;
  return { fetch: fakeFetch, calls };
}

/** Open a desk test at its card: see `atFor`. */
export const DESK_CARD = 'desk:card';

export function renderApp({
  session = fakeSignedIn(),
  answers = {},
  at = '/',
  clock = () => NOW,
}: { session?: Session; answers?: Answers; at?: string; clock?: () => Date } = {}) {
  const location = memoryLocation({ path: at === DESK_CARD ? atFor(answers) : at, record: true });
  const api = fakeApi(answers);
  const view = render(
    <ClockProvider value={clock}>
      <FakeSession session={session}>
        <Router hook={location.hook}>
          <App api={{ fetch: api.fetch }} />
        </Router>
      </FakeSession>
    </ClockProvider>,
  );
  return { ...view, calls: api.calls, path: () => location.history?.at(-1) };
}

/**
 * Where a desk test opens: the one card in full when the queue holds exactly one, else the overview.
 * The overview opens a slim card in place; the full card is the card's own route.
 */
export function atFor(answers: Answers = {}): string {
  const queue = answers[API_ROUTES.deskExceptions.path] as { items?: Array<{ id: string }> } | undefined;
  const items = queue && 'items' in queue ? (queue.items ?? []) : [];
  return items.length === 1 ? `/desk/item/${encodeURIComponent(items[0]!.id)}` : '/desk';
}

/**
 * What the desk's Team view reads around these handymen, as the API answers it: everyone whose work
 * is on is on the team with a quiet record, and Today holds nothing else.
 */
export function teamAround(people: readonly DeskHandyman[]): Answers {
  const working = people.filter((person) => person.active);
  return Object.assign(
    {},
    answer('deskHome', emptyDeskHome()),
    answer('deskExceptions', { items: [] }),
    answer('settingProposals', { proposals: [] }),
    answer('deskTeamList', {
      at: NOW.toISOString(),
      handymen: working.map((person) => ({
        partyId: person.partyId,
        name: person.name,
        doing: 'free_today' as const,
        bookedPercent: null,
        approvedAt: person.approvedAt,
        insuredUntil: person.insuredUntil,
      })),
      unpicked: [],
    }),
    ...working.flatMap(({ partyId, name, skills }) => [
      answer(
        'deskTeamRecord',
        {
          partyId,
          name,
          skills,
          district: null,
          numbers: {
            days: 30 as const,
            jobsDone: 0,
            pickedUp: 0,
            toldAbout: 0,
            givenBack: 0,
            happy: 0,
            answered: 0,
            payPence: 0,
          },
        },
        { partyId },
      ),
      answer('deskTeamNow', { needsYou: [], withHim: [] }, { partyId }),
    ]),
  );
}
