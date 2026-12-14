# Customer quote page: exact port of the old contextual quote

> Since 5 Nov 2026 a quote link opens the Express page
> ([docs/handover/quote-express](../handover/quote-express/README.md)), or the price-first page built
> on it. The port described here is still in the app: it is the earlier-page arm of the page test,
> and it is what shows a quote that is paid, expired or being revised. Its sections under the price
> are the Express page's too.

The Handy OS customer quote page (`apps/web/src/quote`) is a port of the old system's contextual quote
(handyservices-app `PersonalizedQuotePage`'s live contextual branch, `UnifiedQuoteCard`,
`QuotePreparingScreen`, `DarkHeroOffer` in welcome-gift mode, `WhyNotCheaperSection`,
`ContractorProfile`, `ValueGuarantee`, `ValueSocialProof`, `HassleComparisonCard`, `PaidBookingHero`),
with its markup and Tailwind classes, plus two additions: the date tiers, Flex among them, in the place
and style of the old card's "Flexible — first day we're nearby" choice; and, on a quote priced without
any photo or video, the description-only price panel in the price column (see the
[customer quote guide](../../apps/web/README.md)). The quote
wears the skin of the handyman who accepted the job (ruling 45).

## How the comparison was made

Both pages were rendered locally with the same invented job (Alex, a £240–£280 tap-and-shelves quote,
handyman Sam) at 390×844 and 1440×900 and captured section by section. The old client ran from its own
source with every API call answered by an invented fixture. Before capture, every old image was replaced by
a grey "image slot", outside media (the old page embeds a customer testimonial video) was blanked, and the
old source's personal names were replaced, so no person, photo, number, address or quote reference from the
old system appears here. Old prices differ from new ones only because the two fixtures price the same job
through different engines (the new one adds a Flex tier).

## Parity checklist

| Old section                                                                | Ported                      | Notes                                                                                                                                                                                             |
| -------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading stage (orbit, wordmark, trust strip)                               | Yes                         | The orbit's seats are empty: no roster of other faces. The line says "Opening your checked quote…", never "checking who's free". Trust strip shows only the business's settings.                  |
| Handyman reveal                                                            | Yes                         | The accepting handyman's photo when set, else his initial. No invented rating or job count.                                                                                                       |
| Welcome gift                                                               | Yes                         | Same tiles, struck-through price, FREE, "See N more", claim and decline. "While {name}'s there" instead of "While he's there".                                                                    |
| Sticky contact header                                                      | Yes                         | The business's name and WhatsApp. No call button and no named estimator (see differences).                                                                                                        |
| Value hero                                                                 | Yes                         | Greeting, italic outcome headline, "Checked by" the accepting handyman. Photo slot behind it stays dark.                                                                                          |
| Price card in the hero seam, draining border and round seal                | Yes                         | Seal reads PRICE LOCKED over the quote's real price hold.                                                                                                                                         |
| Price, all-in line, cover pill, included-as-standard strip                 | Yes                         | Cover pill shows the insurance the business set, not a hardcoded insurer. VAT line kept.                                                                                                          |
| Priced job rows, labour/materials split, "Priced assuming", "Not included" | Yes                         | Cross-off saves a job for another visit (the customer's line decline); the last job stays.                                                                                                        |
| Quality materials strip                                                    | Yes                         | Names and quantities only; neutral thumbnail.                                                                                                                                                     |
| Welcome gift row, gift still yours                                         | Yes                         |                                                                                                                                                                                                   |
| "Add a small job" ghost slot                                               | Yes, as "Add to your visit" | Holds Handy OS's priced service options.                                                                                                                                                          |
| Total row, saved-jobs note                                                 | Yes                         |                                                                                                                                                                                                   |
| When suits you?, scarcity cue, date grid, AM/PM split, Show more dates     | Yes                         | Cue counts real diary days in the next week.                                                                                                                                                      |
| **Flex (new)**                                                             | Added                       | Pick a Day, Flex, Relax and Priority as the old Flexible tiles; Flex multi-picks dates in the grid; Priority's days carry the old PRIORITY badge. Prices, days and payment amounts are the API's. |
| **Priced without photos (new)**                                            | Added                       | Description-only price panel; behavior is owned by the [customer quote guide](../../apps/web/README.md).                                                                                          |
| Card brands, Complete your booking, pay button                             | Yes                         | Pays through the provider's page (redirect), not an inline card form.                                                                                                                             |
| Sticky Approve-and-pay bar                                                 | Yes                         | Same layout; scrolls to the date or to Complete your booking.                                                                                                                                     |
| A cheap handyman is a gamble                                               | Replaced                    | Its headline and closing line open and close the Handy Guarantee section, straight after the price.                                                                                               |
| Meet your handyman                                                         | Yes                         | Accepting handyman's skin: name, photo, introduction, business badges.                                                                                                                            |
| Buy cheap, buy twice                                                       | Yes                         | Without the placeholder testimonial.                                                                                                                                                              |
| Guarantee band                                                             | Replaced                    | Folded into the Handy Guarantee section; its image slot shows the handyman's guarantee scene when set.                                                                                            |
| Proof                                                                      | Partly                      | Header with the business's rating only.                                                                                                                                                           |
| Comparison                                                                 | Partly                      | Handy column only.                                                                                                                                                                                |
| Footer                                                                     | Yes                         | Adds the VAT position.                                                                                                                                                                            |
| Paid hub (You're booked)                                                   | Yes                         | Followed by Handy OS's tracker, date change and agreed price.                                                                                                                                     |

## Accepted differences

The decision-maker accepted the honesty exclusions and deferred items below. Inline card forms, quote PDF, the old add-on menu, tenant upsell, address step and cash on the day are deferred. Hard-coded ratings, job counts, galleries, verified reviews, testimonial video, the Others column and unclassified stock photos are excluded. Screenshot pairs below predate the restored payment choice and paid-card actions.

1. **Sticky header:** the old header shows the estimator's photo and name and a WhatsApp call button. Handy
   OS shows the business's name and initial and messages the business's WhatsApp; the sticky header
   has no call button. The paid card uses the configured business call number when present (item 13).
2. **Hero and guarantee imagery:** the old stock job photos are not classified for reuse, so the hero's photo
   slot is dark and the guarantee's image slot appears only when the handyman's photo is set.
3. **Price seal** reads PRICE LOCKED (the old DATES LOCKED): Handy OS holds the price, not dates.
4. **Payment choice:** deposit then balance or pay in full, priced by [the money package](../../packages/money/README.md#the-rules) for every tier and selection. Cash on the day is deferred.
5. **Payment surface:** this legacy arm uses hosted Checkout. The
   [customer quote guide](../../apps/web/README.md#the-customers-quote-page) owns the Express wallet path.
6. **Download quote PDF:** no customer quote PDF exists in Handy OS.
7. **Cover pill and "You're covered for £2M, underwritten by AXA":** shown with the insurance the business
   has set, and only while it is in date. AXA's mark is drawn on the pill and the cover card only when
   the insurer named is AXA. The mark (`apps/web/src/quote/AxaMark.tsx`) is copied from the old
   system's `AxaInsuredBadge`: the file was read for classification and only the logo's shapes and
   colours were taken, which identify no person, so nothing was removed from them. The logo is AXA's
   trademark.
8. **Hardcoded rating, job count, gallery, verified review and testimonial video:** the old hardcoded
   ones are not shown. The page shows only the reviews, videos and work pictures the business sets on
   its desk, and proof shows the business's own rating line.
9. **Comparison "Others ✗" column:** dropped; the page claims nothing about other traders.
10. **"You pay when it's done / balance only when you're happy"** restated using [the money guide](../../packages/money/README.md#the-rules)
    and [the balance-invoice rule](../../packages/money/README.md#the-balance-invoice): the chosen
    payment books the date; any remaining balance comes after the photos.
11. **Paid add-on menu (25% off small jobs), tenant-liaison upsell, post-pay day picker and address step:**
    no Handy OS equivalent; "Add to your visit" carries Handy OS's own priced service options.
12. **Handyman intro fallback:** with no introduction set, the profile says "{name} has checked your quote
    and will do the work."

13. **Paid card actions:** Add to calendar downloads an .ics for a confirmed date, Call us uses the business's configured call number and is hidden when unset, and the cancellation-policy link states: free cancellation until 48 hours before, then deposit kept; free rescheduling until 24 hours before, then £15.

## Screenshot pairs

| Section                            | Old 390                                          | New 390                                          | Old 1440                                          | New 1440                                          |
| ---------------------------------- | ------------------------------------------------ | ------------------------------------------------ | ------------------------------------------------- | ------------------------------------------------- |
| Loading stage                      | ![old](shots/00a-loading-390-old.jpeg)           | ![new](shots/00a-loading-390-new.jpeg)           | ![old](shots/00a-loading-1440-old.jpeg)           | ![new](shots/00a-loading-1440-new.jpeg)           |
| Handyman reveal                    | ![old](shots/00b-reveal-390-old.jpeg)            | ![new](shots/00b-reveal-390-new.jpeg)            | ![old](shots/00b-reveal-1440-old.jpeg)            | ![new](shots/00b-reveal-1440-new.jpeg)            |
| Welcome gift                       | ![old](shots/00c-welcome-gift-390-old.jpeg)      | ![new](shots/00c-welcome-gift-390-new.jpeg)      | ![old](shots/00c-welcome-gift-1440-old.jpeg)      | ![new](shots/00c-welcome-gift-1440-new.jpeg)      |
| Header and value hero              | ![old](shots/01-hero-390-old.jpeg)               | ![new](shots/01-hero-390-new.jpeg)               | ![old](shots/01-hero-1440-old.jpeg)               | ![new](shots/01-hero-1440-new.jpeg)               |
| Price card and price seal          | ![old](shots/02-price-card-390-old.jpeg)         | ![new](shots/02-price-card-390-new.jpeg)         | ![old](shots/02-price-card-1440-old.jpeg)         | ![new](shots/02-price-card-1440-new.jpeg)         |
| Priced jobs, conditions, materials | ![old](shots/03-jobs-390-old.jpeg)               | ![new](shots/03-jobs-390-new.jpeg)               | ![old](shots/03-jobs-1440-old.jpeg)               | ![new](shots/03-jobs-1440-new.jpeg)               |
| When suits you? (Flex added)       | ![old](shots/04-when-suits-you-390-old.jpeg)     | ![new](shots/04-when-suits-you-390-new.jpeg)     | ![old](shots/04-when-suits-you-1440-old.jpeg)     | ![new](shots/04-when-suits-you-1440-new.jpeg)     |
| A cheap handyman is a gamble       | ![old](shots/05-why-not-cheaper-390-old.jpeg)    | ![new](shots/05-why-not-cheaper-390-new.jpeg)    | ![old](shots/05-why-not-cheaper-1440-old.jpeg)    | ![new](shots/05-why-not-cheaper-1440-new.jpeg)    |
| Meet your handyman (skin)          | ![old](shots/06-meet-your-handyman-390-old.jpeg) | ![new](shots/06-meet-your-handyman-390-new.jpeg) | ![old](shots/06-meet-your-handyman-1440-old.jpeg) | ![new](shots/06-meet-your-handyman-1440-new.jpeg) |
| Buy cheap, buy twice               | ![old](shots/07-buy-cheap-390-old.jpeg)          | ![new](shots/07-buy-cheap-390-new.jpeg)          | ![old](shots/07-buy-cheap-1440-old.jpeg)          | ![new](shots/07-buy-cheap-1440-new.jpeg)          |
| Guarantee band                     | ![old](shots/08-guarantee-390-old.jpeg)          | ![new](shots/08-guarantee-390-new.jpeg)          | ![old](shots/08-guarantee-1440-old.jpeg)          | ![new](shots/08-guarantee-1440-new.jpeg)          |
| Proof                              | ![old](shots/09-proof-390-old.jpeg)              | ![new](shots/09-proof-390-new.jpeg)              | ![old](shots/09-proof-1440-old.jpeg)              | ![new](shots/09-proof-1440-new.jpeg)              |
| Comparison                         | ![old](shots/10-comparison-390-old.jpeg)         | ![new](shots/10-comparison-390-new.jpeg)         | ![old](shots/10-comparison-1440-old.jpeg)         | ![new](shots/10-comparison-1440-new.jpeg)         |
| Footer                             | ![old](shots/11-footer-390-old.jpeg)             | ![new](shots/11-footer-390-new.jpeg)             | ![old](shots/11-footer-1440-old.jpeg)             | ![new](shots/11-footer-1440-new.jpeg)             |
| Paid hub                           | ![old](shots/12-paid-hub-390-old.jpeg)           | ![new](shots/12-paid-hub-390-new.jpeg)           | ![old](shots/12-paid-hub-1440-old.jpeg)           | ![new](shots/12-paid-hub-1440-new.jpeg)           |
