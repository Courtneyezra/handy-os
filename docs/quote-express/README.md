# Quote Express: the build record

What was built from [the Quote Express handover](../handover/quote-express/README.md), check by
check, and where it departs from it. The page is described in
[the web guide](../../apps/web/README.md#the-customers-quote-page); its server side in
[the API guide](../../apps/api/README.md#the-express-pages-server-side).

## Screens at 390×844

Taken from the page itself, running against the browser lane's fixture API (`tools/e2e`), with its
invented customers and handymen. The wallet sheet is the phone's own interface and cannot be
captured: the screens show the page up to the Book tap and after it.

| Screen                                      | State                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| [01](shots/01-skeleton-loading.jpg)         | The skeleton while the quote loads                                             |
| [02](shots/02-quote-with-sticky-bar.jpg)    | The quote with the sticky bar: paid today, the day, Change, Book               |
| [02b](shots/02b-quote-day-strip.jpg)        | The day strip on a quote with date tiers: the nearest nearby day is "Your day" |
| [03](shots/03-gift-promo-card.jpg)          | The welcome gift promo card                                                    |
| [04](shots/04-gift-celebration-toast.jpg)   | The gift's toast on a first visit                                              |
| [05](shots/05-hesitation-nudge.jpg)         | The hesitation nudge                                                           |
| [06](shots/06-change-expanded-bar.jpg)      | Change: the bar grown into days, Priority, "let us pick" and add-ons           |
| [07](shots/07-expanded-bar-how-to-pay.jpg)  | The grown bar scrolled to "How would you like to pay?"                         |
| [11](shots/11-review-and-pay-card-path.jpg) | Review and pay: the card path                                                  |
| [13](shots/13-booked.jpg)                   | Booked                                                                         |

The numbers follow the handover's own screens; 08 to 10 and 12 there are the wallet sheet.

## The acceptance checks (handover section 9)

| Check                                                                                                | Held by                                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| From the link to the wallet sheet in one tap with defaults; three taps or fewer with a different day | `ExpressPage.test.tsx`, "one tap to pay": the wallet's button opens the sheet on arrival with nothing tapped, and after Change and a day. The same count on the card path in the iPhone lane's first-time customer journey |
| Only one yellow button visible at any scroll position                                                | `ExpressPage.test.tsx`, "only one yellow button": one on the quote, in the grown bar and on the review sheet, none beside a wallet button. The iPhone lane checks its colour                                               |
| The grown bar scrolls to "How would you like to pay?" at 390×844                                     | `tools/e2e/iphone.spec.ts`, "customer approves two of three lines…": at exactly 390×844 the whole section sits between the top of the bar and the Book button                                                              |
| A wallet sheet day change updates the total, pay today and "due after the job"                       | `walletSheet.test.ts` and `ExpressPage.test.tsx`, "the visit day in the wallet sheet"; `stripeWallet.test.ts` holds that Stripe's element is given the new amount and rows                                                 |
| No paid item is ever pre-selected                                                                    | `choice.test.ts`, "the visit chosen on arrival" (never Priority, even when marked popular; never a route-banded day) and `ExpressPage.test.tsx`, "pre-selects no paid item"                                                |
| `prefers-reduced-motion` disables the shimmer, sweep and toast animations                            | `ExpressPage.test.tsx`, "reduced motion": every animation and transition `express.css` declares is switched off in its reduced-motion block                                                                                |
| Every variation preset completes loading → Book → paid with no errors                                | `ExpressPage.test.tsx`, "every variation completes": each preset, and each with every page variation in the parity test                                                                                                    |

The handover's section 4 rule, that presentation never changes a price, is the parity test in
`ExpressPage.test.tsx` (the total, the deposit, the balance, the receipt and the checkout request
identical under six presets and four variations) and, from the server's side, "never changes a
price" in `apps/api/src/quote-express.test.ts`.

## Analytics (section 6)

The [API guide](../../apps/api/README.md#the-express-pages-server-side) owns interaction storage,
version attribution and deduplication. The event meanings from section 6 are:

| Event                | When                                                                          | Detail                                            |
| -------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------- |
| `quote_opened`       | The quote is on screen, in either arm of the page test                        |                                                   |
| `skeleton_ms`        | With it                                                                       | How long the skeleton showed                      |
| `gift_shown`         | The gift card is on the page                                                  |                                                   |
| `gift_changed`       | A gift tile is tapped                                                         | `id`, checked against the gifts on offer          |
| `gift_removed`       | "No thanks"                                                                   |                                                   |
| `day_changed`        | A day or visit is chosen                                                      | `source`: `strip`, `panel` or `wallet`            |
| `panel_opened`       | Change                                                                        |                                                   |
| `addon_toggled`      | An add-on is added or removed                                                 | `id`                                              |
| `pay_option`         | Deposit or in full is chosen                                                  | `deposit` or `full`                               |
| `nudge_shown`        | The hesitation nudge appears                                                  |                                                   |
| `book_tapped`        | Book, or the wallet's button                                                  |                                                   |
| `wallet_shown`       | A payment sheet opens                                                         | `apple`, `google`, or `card` for the review sheet |
| `wallet_day_changed` | The visit is changed inside the wallet sheet                                  |                                                   |
| `paid`               | The payment lands. Written by the API's webhook, never accepted from the page | `amount`, and `deposit` or `full`                 |

`booking_rescheduled` is not recorded here: the handover reads it later from the booking's own
events, joined by booking id.

## A/B tests (section 7)

Each is a switch in the `quoting.quote_page` setting, off by default, so every link sees the
baseline until one is switched on through the one settings writer. There is no settings screen for
it yet.

| Test                                       | Switch                   | Baseline                | Other arm                 |
| ------------------------------------------ | ------------------------ | ----------------------- | ------------------------- |
| Express vs the page that was live          | `experiments.page`       | Express                 | The live page, unchanged  |
| Default day vs "pick your day" before Book | `experiments.defaultDay` | A day chosen on arrival | No day: Book asks for one |
| Dark vs light sticky bar                   | `experiments.barTheme`   | Dark                    | Light                     |
| Gift promo card vs no gift                 | `experiments.giftCard`   | The card                | No gift offered or booked |

## Placeholders (section 8)

| Placeholder                         | Where it comes from                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `[PRICE]`, the gift's "worth up to" | The dearest of the gifts on offer, from the API (`welcomeGift`), set by the business's own price list |
| `[RATING]`                          | The `invoice.review_summary` setting, as `trust.rating`. Shown only when set                          |
| `£[X]` and `+[PRICE]` add-on prices | The four add-ons the server prices, from `quoting.service_options`. The others are not built          |
| Hold deadline                       | The quote's own price lock, `priceLockedUntil`                                                        |
| `[FEE]`, per-segment catalogues     | Not built                                                                                             |

## Where it departs from the handover

Beyond the decisions listed in [the handover's README](../handover/quote-express/README.md):

- **The Book button.** Where the phone has a wallet, the button in the bar is the wallet's own
  ("Book with Apple Pay"), because only the provider's button may open the wallet sheet. The yellow
  Book button is the card path's. "Card and more options" sits beside the wallet's.
- **The skeleton's greeting.** The handover shows the customer's name and request on the skeleton.
  Both are part of the answer the skeleton waits for and nothing of them is kept in the browser, so
  it greets plainly ("Hello,") until the quote arrives.
- **Priority.** It is booked on a day, with the customer's ticked request to start inside the
  cancellation period. It is never an option inside the wallet sheet, where that tick cannot be
  shown.
- **The gift's deadline.** The card says the price is held until the lock ends. It does not say
  "book by … to keep it": the gift does not lapse with the price.
- **The booked screen.** Booking and payment recovery states follow
  [the web guide](../../apps/web/README.md#the-customers-quote-page). Confirmation names no receipt
  channel: a customer may have come by email.
- **Job steps and "from your photo".** A quote line carries no step list and no source, so the page
  shows what it has: the line, its materials, what it assumes and what it leaves out.
- **Desktop.** The price card and the bar keep to a phone-width column on a wide screen.
- **Wallet rows.** The sheet's rows add up to what is taken today, with "Due after the job" as the
  last row for a deposit. Stripe's element has no separate "pending" row. To be read on a phone
  before wallets are switched on.

## Before wallets are switched on

The founder's Stripe steps are in
[the deploy guide](../deploy.md#wallet-payments-on-the-quote-page): enable the wallets, register
the page's domains (sandbox and live), subscribe the webhook to the PaymentIntent events, set
`STRIPE_PUBLISHABLE_KEY`, and try a payment on a real phone on staging. Until the key is set the
page takes cards exactly as before.
