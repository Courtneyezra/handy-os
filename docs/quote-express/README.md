# Quote Express: the build record

What was built from [the Quote Express handover](../handover/quote-express/README.md), check by
check, and where it departs from it. The page is described in
[the web guide](../../apps/web/README.md#the-customers-quote-page); its server side in
[the API guide](../../apps/api/README.md#the-express-pages-server-side).

## The ready-to-pay sheet

Since the approved checkout plan, **Book** and **Change** open one sheet, **Book your visit**
(`CheckoutSheet.tsx`), in place of the grown bar and Review and pay. The founder's quote page setting
turns it off, which brings the two panels back; the rows and departures below that name them describe
that setting. [The web guide](../../apps/web/README.md#the-customers-quote-page) describes the sheet,
and `CheckoutSheet.test.tsx` holds it. The screens below that show the grown bar and Review and pay
are of the two panels.

## Screens at 390×844

Taken from the page itself, running against the browser lane's fixture API (`tools/e2e`), with its
invented customers and handymen. The wallet sheet is the phone's own interface and cannot be
captured: the screens show the page up to the Book tap and after it.

| Screen                                      | State                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| [01](shots/01-skeleton-loading.jpg)         | The loading screen: the Handy mark over the outline of the quote               |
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

| Check                                                                                                                                                                                                                                           | Held by                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| From the link to the wallet sheet in one tap with defaults; three taps or fewer with a different day. **Changed by the founder:** Book, then the wallet on Review and pay (two taps); with a different day, the strip, Book, the wallet (three) | `ExpressPage.test.tsx`, "two taps to pay" and "reaches the wallet sheet in three taps with a different day: strip, Book, wallet". `CheckoutSheet.test.tsx` holds the sheet's two taps. The card path in the iPhone lane's first-time customer journey                                                                    |
| Only one yellow button visible at any scroll position                                                                                                                                                                                           | `ExpressPage.test.tsx`, "only one yellow button": one on the quote, in the grown bar and on the review sheet; on the sheet with a wallet the card is the quieter outline button beneath it. `CheckoutSheet.test.tsx` holds that the sheet's footer is the wallet or one yellow button. The iPhone lane checks its colour |
| The grown bar scrolls to "How would you like to pay?" at 390×844. **Now the sheet:** how to pay scrolls clear of its footer                                                                                                                     | `tools/e2e/iphone.spec.ts`, "customer approves two of three lines…": at exactly 390×844 the whole section sits above the sheet's footer, with its button on screen. No browser journey holds the grown bar's own scroll                                                                                                  |
| A wallet sheet day change updates the total, pay today and "due after the job". **Withdrawn by the founder:** the wallet charges exactly what Review and pay shows and asks for no shipping address, so no visit day is offered in it           | `ExpressPage.test.tsx`, "the visit day in the wallet sheet": never offered, even with `walletVisitDays` on. `walletSheet.test.ts` and `stripeWallet.test.ts` still hold the dormant mechanism                                                                                                                            |
| No paid item is ever pre-selected                                                                                                                                                                                                               | `choice.test.ts`, "the visit chosen on arrival" (never Priority, even when marked popular; never a route-banded day) `ExpressPage.test.tsx`, "pre-selects no paid item", and `CheckoutSheet.test.tsx`, "nothing dearer chosen"                                                                                           |
| `prefers-reduced-motion` disables the shimmer, sweep and toast animations                                                                                                                                                                       | `tools/e2e/iphone.spec.ts`, "Express respects reduced motion across loading, choices and waiting for booking", which also holds the booking sheet's short fade                                                                                                                                                           |
| Every variation preset completes loading → Book → paid with no errors                                                                                                                                                                           | `ExpressPage.test.tsx`, "every variation completes": each preset, and each with every page variation in the parity test                                                                                                                                                                                                  |

The handover's section 4 rule, that presentation never changes a price, is the parity test in
`ExpressPage.test.tsx` (the total, the deposit, the balance, the receipt and the checkout request
identical under six presets and four variations) and, from the server's side, "never changes a
price" in `apps/api/src/quote-express.test.ts`.

## Analytics (section 6)

The [API guide](../../apps/api/README.md#the-express-pages-server-side) owns interaction storage,
version attribution and deduplication. The event meanings from section 6 are:

| Event                | When                                                                                     | Detail                                               |
| -------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `quote_opened`       | The quote has loaded, in either arm of the page test (on a first open, during the recap) |                                                      |
| `skeleton_ms`        | With it                                                                                  | How long the skeleton showed before the quote loaded |
| `gift_shown`         | The gift card is on the page                                                             |                                                      |
| `gift_changed`       | A gift tile is tapped                                                                    | `id`, checked against the gifts on offer             |
| `gift_removed`       | "No thanks"                                                                              |                                                      |
| `day_changed`        | A day or visit is chosen                                                                 | `source`: `strip`, `panel`, `card` or `wallet`       |
| `panel_opened`       | Change on the bar; in the sheet, the day choices opening                                 |                                                      |
| `addon_toggled`      | An add-on is added or removed                                                            | `id`                                                 |
| `pay_option`         | Deposit or in full is chosen                                                             | `deposit` or `full`                                  |
| `nudge_shown`        | The hesitation nudge appears                                                             |                                                      |
| `book_tapped`        | Book on a sticky bar, a named handyman’s too; the old page’s pay button                  |                                                      |
| `wallet_shown`       | The wallet's button is shown, ready, on the sheet or Review and pay                      | `apple` or `google`. `card` is no longer sent        |
| `wallet_day_changed` | Not sent while the wallet offers no visit day                                            |                                                      |
| `paid`               | The payment lands. Written by the API's webhook, never accepted from the page            | `amount`, and `deposit` or `full`                    |
| `way_chosen`         | A checkout opens. Written by the API, never accepted from the page                       | `way` and `checkoutId`                               |

### From Book to payment

These are not in the handover. They are kept for whichever page the link is shown, so a tap on Book
that ends without a payment leaves its cause. Each kind is kept the first time for a quote version:
the record says what has happened on a quote, not how many times.

| Event                   | When                                                                                                             | Detail                                                                                                                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `book_blocked`          | Book, the sheet's footer or the wallet button could not go on                                                    | `reason`: `no_days`, `day`, `window`, `pricing`, `card` (`early_start` only from a page opened before checkout stopped asking) |
| `review_shown`          | The sheet, or Review and pay, opens                                                                              | `handyman` when it is a named handyman’s offer                                                                                 |
| `review_left`           | It is closed, or Change is tapped on Review and pay                                                              | `via`: `close` or `change`; `handyman` for a named offer                                                                       |
| `address_asked`         | The service address is asked for                                                                                 |                                                                                                                                |
| `address_invalid`       | The page sends a field of it back                                                                                | `field`, never what was typed                                                                                                  |
| `address_saved`         | It is saved                                                                                                      |                                                                                                                                |
| `pay_tapped`            | Pay by card, or the wallet button                                                                                | `method`: `card` or `wallet`; `handyman` for a named offer                                                                     |
| `wallet_cancelled`      | The wallet sheet is closed without paying                                                                        |                                                                                                                                |
| `payment_waiting`       | The page shows a payment already in progress                                                                     |                                                                                                                                |
| `payment_resumed`       | Finish paying                                                                                                    |                                                                                                                                |
| `payment_cancel_tapped` | Cancel on that payment                                                                                           |                                                                                                                                |
| `payment_returned`      | The customer is back from the card page by the address it sends a payer to; not proof that the money landed      |                                                                                                                                |
| `payment_left`          | The customer is back from the card page by its back link, without paying                                         |                                                                                                                                |
| `payment_unconfirmed`   | The page stops waiting for the payment to be confirmed                                                           |                                                                                                                                |
| `page_error`            | A failure only the page can see: no answer, one not the API’s, a price that moved, or the wallet or card failing | `at`: the step; `reason`: a closed word                                                                                        |
| `refused`               | A route on the way to paying answers no, or fails. Written by the API                                            | `at`: the step; `reason`: the refusal’s code or the failure                                                                    |
| `card_declined`         | The provider says a card attempt was declined. Written by the webhook                                            | `reason`: a closed word                                                                                                        |

Not recorded: a report from a page that is offline, which is dropped, and a return from the card
page by the browser’s own back button, which comes back to the quote without either address.

`booking_rescheduled` is not recorded here: the handover reads it later from the booking's own
events, joined by booking id.

## A/B tests (section 7)

Each is a switch in the `quoting.quote_page` setting, off by default, so every link sees the
baseline until one is switched on through the one settings writer. The founder's Who books screen
switches each one, after a preview, and shows how each arm booked, counting only the links first
opened while the test ran. A link's page tests, and its reply style, screen and follow-up variant when
it is shown them, are kept on `quote_opened`; the way booked (Let us pick, Pick a day or Priority) is
kept on `way_chosen`, read from the choice the checkout opened with and joined to the paid checkout.

| Test                                       | Switch                   | Baseline                                         | Other arm                                          |
| ------------------------------------------ | ------------------------ | ------------------------------------------------ | -------------------------------------------------- |
| Express vs the page that was live          | `experiments.page`       | Express                                          | The live page, unchanged                           |
| Default day vs "pick your day" before Book | `experiments.defaultDay` | A day chosen on arrival, unless a way is advised | No day, unless a way is advised: Book asks for one |
| Dark vs light sticky bar                   | `experiments.barTheme`   | Dark                                             | Light                                              |
| Gift promo card vs no gift                 | `experiments.giftCard`   | The card                                         | No gift offered or booked                          |

### The measuring agent

A running test splits links evenly until the measuring agent moves the split. Once a week (Monday,
six in the morning UTC, the `measuring_agent.weekly` job) it reads the links first opened in the four
weeks before the last three days, by the desk's reading of whose property it is, and for each running
test that is not locked sets how many of every hundred links each variant is shown to. It learns across
the groups together: a group with few links follows what every group booked, one with many follows its
own, and each variant is chosen by Thompson sampling (`planSplit` in `@handy-os/domain`).

What bounds it, each held by a test:

- it moves a split between variants already approved; it writes no words and no price, and holds no
  price capability. The bounds on a price that follows the customer are a later piece, and until it
  lands nothing in the agent reaches a price;
- the standard variant keeps at least 20% of links, a variant not stopped at least 10%, and one run
  moves a variant by at most 20 points, unless it stops one;
- a variant opened at least 50 times that books below the standard with 95% confidence is stopped (0%), and a stop holds until the founder undoes it;
- below 100 opened links in all it moves nothing and says so;
- a link keeps the variant it was first opened under, so a split moves only links not yet opened.

Its mode is `shift` or `propose` (reports the move, sets none). Each run is a version of
`quoting.measuring_agent`, written as `agent:quote_measuring`, holding what it read, so the setting's history
is the agent's log. The Who books screen shows the last run, the split in force and the log, and the
founder can lock a test or undo the agent's changes to it, one per press and newest first (which locks it too).

## Placeholders (section 8)

| Placeholder                         | Where it comes from                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `[PRICE]`, the gift's "worth up to" | The dearest of the gifts on offer, from the API (`welcomeGift`), set by the business's own price list |
| `[RATING]`                          | The `quoting.reviews` setting (the business's Google rating and reviews). Shown only when set         |
| `£[X]` and `+[PRICE]` add-on prices | The five add-ons the server prices, from `quoting.service_options`. The others are not built          |
| Hold deadline                       | The quote's own price lock, `priceLockedUntil`                                                        |
| `[FEE]`, per-segment catalogues     | Not built                                                                                             |

## Where it departs from the handover

Beyond the decisions listed in [the handover's README](../handover/quote-express/README.md):

- **One ready-to-pay sheet (the approved checkout plan).** Sections 3.4 to 3.6 become one sheet,
  with the day and the deposit already chosen, the day choices opening in place, Priority in its own
  row, one suggested extra, and a footer that is the wallet's button or takes the card in the page.
  Its trust row, shared with Review and pay, names the guarantee the Handy Guarantee.
- **Three ways to book on the price card (the approved quote page plan, piece 3).** Where the
  founder's `ways` setting is `three_ways` (the default; `one_book` brings back the page as it was)
  and the quote can book at least two of them, the price card shows Let us pick, Pick a day (with its date
  strip) and Priority, each at the API's price, and Book names the way. Pick a day is marked
  Recommended, unless the customer needs the soonest day (Priority, which costs more) or is
  comparing prices (Let us pick): that way is then marked and chosen on arrival, while it can be
  booked. The extras on offer sit above Book, so the sheet no longer offers them. The
  card no longer lists the steps after booking (founder, 9 Dec 2026).
  A Pick a day tier with no day in the window is no way to tap, so the card leaves it out (the
  later dates stay one press away on Change, in the sheet); with no way selected, Book says plain
  Book. Where Priority is the only visit free, Book names it and shows its own deposit before the
  press, and the sheet opens with it chosen; a bookable Today row stays its own choice.
  The way booked is recorded by the API on `way_chosen`. No price is worked out on the page.
- **Review and pay for everyone (founder, 16 Nov 2026).** A repair is not an impulse buy, so
  sections 3.3 to 3.6 change: the sticky bar always shows the yellow Book button, wallet or not; the
  wallet's own button no longer replaces it, and "Card and more options" is gone. Book opens Review
  and pay (section 3.6) for every customer. At its foot the wallet's button comes first where the
  phone has one, the card beneath it as an outline button; with no wallet, the card is the yellow
  button. The one-tap wallet sheet from the bar (section 9's first check) becomes two taps.
- **How Review and pay opens (founder).** The sheet slides up from the bottom and stops short of the
  top, while the page behind it shrinks, rounds its corners and dims; closing it, by its ×, Escape,
  Change or a tap on the page above it, plays the same way back. With reduced motion it fades in and
  out briefly and nothing slides or shrinks.
- **The service address comes after payment.** A full postcode is enough to pay. The booked page
  then asks for the address first (`AddressStep.tsx`): line 1, optional line 2, town and postcode,
  with a wallet payment's billing address offered as one suggestion, saved only on a tap and only
  when it is in the quoted area. Only a job with no full postcode (`serviceAddress.needed` on an open
  quote) is still asked on Review and pay, where the foot's one button saves it before any way to pay.
- **Address search.** Where the API has a Google Maps key (`serviceAddress.search`), the address form
  opens on a search near the job's postcode (`AddressSearch.tsx`), asked through the quote page's own
  API with the words "Google Maps" beside the suggestions. A pick fills the fields for the customer
  to check, and only what they save is recorded. Enter address by hand is always offered, and a
  search that fails or finds nothing leaves the typed fields.
- **No visit day in the wallet sheet.** The wallet charges exactly what the sheet shows and asks for
  no shipping address: its visit-day options need one, so they are off whatever `walletVisitDays`
  says, and `wallet_day_changed` is not sent. It does ask for the card's billing address, for the
  suggestion above.
- **Accepted-payment marks.** Under the price, the cards taken are shown as marks, flat and
  untappable, from `CardBrands.tsx` (Visa, Mastercard, American Express and Apple Pay, the drawings
  the old page used). Not yet to each brand's rules: the Apple Pay and card drawings are Simple
  Icons paths, not the brands' official artwork, and there is no Google Pay mark. Both need the
  official artwork from Apple's and Google's brand pages before wallets are switched on.
- **The loading screen (founder, 3 Dec 2026).** Section 3.1's header, greeting, request line and
  pill are gone: the screen shows the Handy mark waving in a turning ring over the outline of the
  quote, which builds line by line, and says nothing. The quote fades in when it arrives. Reduced
  motion stops all of it, which stands in for the shimmer section 9 names.
  **Recap on a first open (founder, 7 Dec 2026).** On a link's first open, on the Express page, with
  no payment under way, the card holds a recap of the real work instead of the outline for about 2
  seconds: a title, where the customer's time frame stood, and steps read from the quote's record. It
  never names AI, who priced the quote or anyone still looking. Later opens keep the outline.
- **The Handy mark in the header (founder, 3 Dec 2026).** With no handyman holding the job, the
  header shows the Handy mark where the business's initial was. Screens 02 onward were taken before
  it.
- **A shorter guarantee (founder, 3 Dec 2026).** The Express page's guarantee band says "Tell us
  within 12 months and we put it right at no charge.", centred. The statement that legal rights
  still apply stays under **Read more** beside the price.
- **The Handy Guarantee.** A badge under the headline and one guarantee section straight after the
  price replace that band and "A cheap handyman is a gamble", whose headline and closing line the
  section keeps. The [web guide](../../apps/web/README.md) owns what it shows. Screens showing the
  earlier bands were taken before it.

## Before wallets are switched on

The founder's Stripe steps are in
[the deploy guide](../deploy.md#wallet-payments-on-the-quote-page): enable the wallets, register
the page's domains (sandbox and live), subscribe the webhook to the PaymentIntent events, set
`STRIPE_PUBLISHABLE_KEY`, and try a payment on a real phone on staging. Until the key is set the
page takes cards exactly as before.
