# @handy-os/web

The web app. Two dashboards are built, and both only read:

- **The handyman's list** (`/work`), for a phone: offers still open to him, jobs whose quote is his to
  check, jobs quoted, jobs booked. Each opens the **job sheet** (`/jobs/:jobId`): scope, tasks, the
  materials to bring, the photos, and, once the job is his, the customer and the address.
- **The desk's exceptions** (`/desk`): the one ranked queue of what needs a person, each item carrying
  what happened, why it stopped and what can be done. Beside it, every open job (`/desk/jobs`), to
  look at.

The customer's quote page, the founder's views, and every action (answering an offer, approving a
quote, deciding an exception) are later changes. `docs/personas.md` says who each screen is for.

## How it is put together

| Where          | What                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/session/` | The session seam: who is signed in at the provider. Clerk behind it; a stand-in for development            |
| `src/api/`     | The typed client: one read per route of `API_ROUTES` (@handy-os/contracts), each answer held to its schema |
| `src/shell/`   | The frame and the navigation                                                                               |
| `src/ui/`      | The design system's pieces                                                                                 |
| `src/screens/` | The screens. Thin: they lay out what a route answered and decide nothing                                   |

Three rules hold it together:

- **The web app reaches data only through the API.** It imports `@handy-os/contracts` and nothing that
  can reach a table (`boundaries.config.mjs`). The contract is the one place it and `apps/api` agree.
- **Navigation follows capability, never a role's name.** `GET /v1/me` says what the person may do, as
  `can` answered it. A screen is offered, and its address is a screen at all, only to someone who may
  ask the route it reads (`routeOpenTo`). The API refuses the route regardless; this only keeps a
  person from being shown a door that will not open.
- **Sign-in is identity only.** Clerk proves who signed in. Which party that login is, in which
  business, with which roles, is Handy OS's own record, written by invitation. A Clerk user nobody
  invited is told so and sees nothing.

## Where a lane plugs in

The screens are deliberately thin so the lanes that own the logic can add theirs without rebuilding
them.

- **Matching**: the offer card takes `actions` (accept, decline). The exceptions queue's `unassigned`
  items already read the offer chain.
- **Pricing**: the "to approve" list is every job of his not yet quoted; narrow it to jobs with a
  draft waiting, and put the approve-or-edit control in the card's `actions`. A quote outside its
  guardrails is an `outside_guardrails` item: hand `createApp` an `ExceptionSource` for it.
- **Desk**: a held item (a complaint, a refund) is a `held` item, by the same `ExceptionSource` seam.
- **Scoping**: `jobs.scope` is read for `summary` and `materials` (`readScope` in `apps/api`). Replace
  that read when the scope has its own shape.
- **Files**: a photo's `url` is null until the file store is wired; the sheet shows a placeholder.

## The design system

The identity is carried from the current app's admin: slate surfaces, one amber accent, Poppins.
No file was copied from the old repository: the identity is restated here as rules, and the pieces
are written for this app.

| Thing           | Rule                                                                                   |
| --------------- | -------------------------------------------------------------------------------------- |
| Surfaces        | `slate-950` page, `slate-900` cards and header, `slate-800` borders and raised chips   |
| Words           | white for what matters, `slate-200`/`300` for body, `slate-400`/`500` for secondary    |
| Accent          | `amber-400`, as a solid block: the active tab, the thing to do next, what needs a look |
| Something wrong | `red-500`, for a person's complaint or a read that failed. Never decoration            |
| Shape           | `rounded-3xl` cards, `rounded-full` pills and buttons                                  |
| Type            | Poppins; weight makes the hierarchy. Amber uppercase eyebrows name a block             |
| Touch           | Anything tappable is at least 44px high                                                |

A screen is built from the pieces in `src/ui/` (`Card`, `CardLink`, `Section`, `Badge`, `Button`,
`Fact`, `Eyebrow`, `PageTitle`, `Empty`, `Failed`, `Loading`, `Notice`), not from colours. A new look
is a new piece there, or a new variant of one.

## Running it

No keys, no network: the development API serves invented people from an in-memory database, and the
web app signs in as one of them.

```
pnpm --filter @handy-os/api dev     # the development API, on http://127.0.0.1:8787
pnpm --filter @handy-os/web dev     # the web app, on http://localhost:5173
```

The stand-in sign-in exists only on the development server. A built app with no Clerk key lets nobody
sign in; it never falls back to a default user.

| Variable                     | What it is                                                             |
| ---------------------------- | ---------------------------------------------------------------------- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk's publishable key. Set, the app signs in with Clerk              |
| `VITE_API_BASE_URL`          | The API's origin, when it is not the web app's own                     |
| `HANDY_API_ORIGIN`           | Development only: where the development server proxies the API's paths |

With Clerk, the app's origin must be one of the API's `CLERK_AUTHORIZED_PARTIES`, and an invitation's
link should land on the app: someone arriving with an invitation's ticket is shown the sign-up, and
everyone else the sign-in, which offers no way to sign up.

## Tests

`pnpm test` runs them with the rest. The screens are tested through the whole app (`src/test/harness.tsx`):
a fixed session, a fixed clock, and an API that is a table of answers, each checked against the
contract so a test cannot render a shape the API would never send.
