# @handy-os/web

The web app. Two dashboards are built, Ben works his queue from one of them, the handyman has his
suggested day, and the customer's quote page books, pays and answers extra work:

- **The handyman's list** (`/work`), for a phone: offers still open to him, jobs with a draft quote
  waiting for him to check, jobs quoted, jobs booked. Each opens the **job sheet** (`/jobs/:jobId`): scope, tasks, the
  materials to bring, the photos, and, while the job is his and open, the customer and the address.
- **The handyman's suggested day** (`/day`): his jobs in visit order, the drive between them, and his
  pay against the aim. It shows; it does not book, and the customer price is not on it.
- **The desk's exceptions** (`/desk`): the one ranked queue of what needs a person, each item carrying
  what happened, why it stopped and what can be done, and the actions that close it (resolve, assign a
  handyman, offer it round again, take it to the founder or back), each sent to the API. A message
  held because she has more than one live job and it names none (`which_job`) shows her words and the
  jobs on its card. Ben puts it on one still live from there, or marks it Done once he has answered
  her himself, which leaves it on no job. Beside it, every open job (`/desk/jobs`), to look at.
- **The customer's quote** (`/quote/:token`), for whoever holds the link. No one signs in. It shows the
  approved quote, the assigned handyman's name, the dates his diary can offer, and takes one payment:
  the deposit, or the whole price. Once booked, extra work the handyman found on site is shown there
  for the customer to accept or decline, and after they accept it the page shows the job as it now
  stands, its new total, and that total less what is paid as due when the job is done. The founder's
  views, and every other action (answering an offer, approving a quote) are later changes.
  `docs/personas.md` says who each screen is for.

## How it is put together

| Where          | What                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/session/` | The session seam: who is signed in at the provider. Clerk behind it                                        |
| `src/api/`     | The typed client: one call per route of `API_ROUTES` (@handy-os/contracts), each answer held to its schema |
| `src/shell/`   | The frame and the navigation                                                                               |
| `src/ui/`      | The design system's pieces                                                                                 |
| `src/screens/` | The screens. Thin: they lay out what a route answered and decide nothing                                   |
| `src/quote/`   | The customer's quote page, as its own small app: no session, no shell                                      |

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
- **Pricing**: the "to approve" list holds only jobs with a draft quote waiting for him, and no draft
  exists yet, so it is empty: hand `createApp` a `DraftQuoteSource` that names them, and put the
  approve-or-edit control in the card's `actions`.
- **Exceptions**: a lane puts a card on Ben's queue by raising it (`raiseException` in
  `@handy-os/desk`); the screen reads the open rows and needs no change for a new one.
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

## Configuration

A build with no Clerk key lets nobody sign in; it never falls back to a default user.

| Variable                     | What it is                                                |
| ---------------------------- | --------------------------------------------------------- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk's publishable key. Set, the app signs in with Clerk |
| `VITE_API_BASE_URL`          | The API's origin, when it is not the web app's own        |

With Clerk, the app's origin must be one of the API's `CLERK_AUTHORIZED_PARTIES`, and an invitation's
link should land on the app: someone arriving with an invitation's ticket is shown the sign-up, and
everyone else the sign-in, which offers no way to sign up.

## Tests

`pnpm test` runs them with the rest. The screens are tested through the whole app (`src/test/harness.tsx`):
a fixed session, a fixed clock, and an API that is a table of answers, each checked against the
contract so a test cannot render a shape the API would never send. The quote page is tested on its own
(`src/quote/`): the same rule, and no session, because the link is the credential.
