# Where the customer's quote flow came from

The customer's quote flow in `apps/web/src/quote` follows the old app's quote experience: the
loading stage, then the welcome offer, then the contextual quote. That flow was proven to convert
in `handyservices-app`. The welcome gift's rules in `packages/quoting/src/welcome-gift.ts` follow
that app's server rules. The specification is the contextual quote port report of 9 October 2026.
The captain later added the offer screen and the welcome gift to V1 ("We will go with A",
22 October 2026). This file records what was taken from where, what was left behind, what changed
on the way, and the classification pass every source file went through.

|                   |                                                                  |
| ----------------- | ---------------------------------------------------------------- |
| Source repository | `handyservices-app`                                              |
| Source commit     | `0781c4c2` (the commit the reference copy was at when read)      |
| Ported            | 22 Oct 2026                                                      |
| Read-only         | nothing in the source repository or its data was touched         |
| How               | re-written against Handy OS's contract; no file was copied whole |

## What was ported

| From (`handyservices-app`)                                                                                           | To (this repository)                                                                   | How                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `client/src/components/quote/QuotePreparingScreen.tsx` (the orbit loader)                                            | `apps/web/src/quote/QuoteIntro.tsx`                                                    | the navy stage, the orbit resolving onto one face with a green check, the beats (3.2s, then 1.5s), the header sliding up as the offer rises in, the return-visit skip; re-written           |
| `client/src/components/quote/offer-templates/DarkHeroOffer.tsx` (gift mode)                                          | `apps/web/src/quote/QuoteIntro.tsx` (`WelcomeGift`)                                    | single-pick tiles, first picked, four shown then "See more", struck list price and FREE, the green pill and the decline link; the copy of the `welcome_gift_v1` offer                       |
| `PersonalizedQuotePage.tsx` live contextual branch: `ValueHero`                                                      | `apps/web/src/quote/QuotePage.tsx` (`Hero`)                                            | "Hi {first name}," then the headline in italics, the dark hero, and the price card raised over its edge                                                                                     |
| `UnifiedQuoteCard.tsx`: the dark card, `QuoteLineRow`, the gift row, the materials strip                             | `QuotePage.tsx` (`BookAndPay`, `Price`), `QuoteLines.tsx`                              | price column then booking column, stacked on a phone; yellow-tinted rows, category tile, all-in price, "Priced assuming", "Not included", the materials split, "Quality materials included" |
| `WhyNotCheaperSection.tsx`, "Buy cheap, buy twice", `ValueGuarantee`, `ValueSocialProof`, `HassleComparisonCard.tsx` | `QuotePage.tsx` (`WhyNotCheaper`, `BuyCheap`, `Guarantee`, `BusinessProof`, `Compare`) | the same order and layout, with copy that says only what Handy records (see below)                                                                                                          |
| `server/welcome-gift.ts`, `shared/pricing-settings.ts` (welcome gift rules)                                          | `packages/quoting/src/welcome-gift.ts`, `quote-agent-settings.ts`                      | first-time customer, a £200 floor, jobs of 45 minutes or less, no category already quoted, fail closed, checked again at checkout; every rule is the `quoting.welcome_gift` setting         |

The old app's colours are public design values (`#1D2D3D` navy, `#7DB00E` green, `#FACC15`
yellow). They live in `apps/web/src/quote/contextual.css`, because only this page uses them.

## Classification pass

Each source file was read for names, phone numbers, email addresses, postcodes, thread and quote
references, photos and credentials before anything was taken from it.

| Found in the source                                                                                 | Treatment                                                                                                      |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Default contractor identity ("Craig"), its avatar, banner and gallery images, the estimator's photo | not taken. The page shows the assigned handyman's first name and initial.                                      |
| Placeholder testimonials ("Mark D.", "James P.") with places, marked "Verified"                     | not taken. No review is shown until there is a verified one.                                                   |
| Hardcoded "4.9", "300+ reviews", "214 jobs", "500+ jobs", "£2M insured", "AXA", "DBS checked"       | not taken. Trust is shown only from the business's own settings (`trust` on the page).                         |
| "Ben's checking who's free near {outward postcode}"                                                 | replaced by "Opening your checked quote": the handyman was matched and checked his quote before the link went. |
| Wistia video ids, PostHog and A/B assignment, Google Maps static map                                | not taken                                                                                                      |
| The paid add-on menu ("add a small job, 25% off") and the pay-in-full and cash toggles              | not taken. No pricing for them exists in Handy OS, and the captain did not ask for them.                       |
| Handy logo image, product thumbnails                                                                | not taken. The page shows the business name as its wordmark, and neutral tiles where thumbnails were.          |

## What changed on the way

- **Copy tied to recorded terms.** "We return and fix it free" became "Not right? We put it right
  free", which is the recorded twelve-month review and put-right term. "Balance only when you're
  happy" became "the balance comes once the work is finished and you have seen the photos", which
  is what the job-done page enforces. The comparison table keeps its layout but makes no claim about
  other trades.
- **What the page shows comes from the API.** The page decides no price. The offer, its pool and its
  floor come from the API (`welcomeGift`). The checkout checks the pick again (`gift_unavailable`).
- **The gift on the ledger.** The gift is free to the customer and shows as a £0 line. When the
  booking is paid, its list price net of VAT is posted as sales and given back as a `welcome_gift`
  entry to the `welcome_gifts` expense account: a discount the business funds. The handyman is paid
  his normal rate for the gift on top of his quote pay. The default share is all of it, and that
  share is a setting.
