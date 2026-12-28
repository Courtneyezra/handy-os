> **History.** This file is kept as history from an earlier handover. Where it differs from [`AGENTS.md`](../../../AGENTS.md), [`STRATEGY.md`](../../../STRATEGY.md) or the desk rulebook ([`docs/desk-rulebook.md`](../../desk-rulebook.md)), those three win.

# Quote Express: the design handover

The brief for rebuilding the customer's quote page as the Express baseline. These are copies of the
captain's design files. They are not edited to fit the code.

| File | What it is |
| --- | --- |
| `QUOTE-EXPRESS-HANDOFF.md` | The specification, sections 1 to 9: defaults, screens, pricing, variations, analytics, A/B tests, placeholders and the acceptance checks |
| `prototype/31-express.dc.html` | The prototype's source: the frame "EXPRESS · BASELINE" of the design canvas, version `1793868040-641f`. Every state, its copy and its sample pricing logic are in the `<x-dc>` markup and the `Component` class. It needs the canvas runtime (`support.js`, not copied) to run; read it as a document |
| `screens/01` to `13` | Key states at 390×844, exported from the prototype |

## Where they came from

Supplied by the captain on 5 Nov 2026: the handoff and the screens as one archive, the prototype
downloaded from the design canvas. The handoff asks to be placed at
`docs/handover/QUOTE-EXPRESS-HANDOFF.md`; it is kept here with its prototype and screens.

## Classification pass

Read on 5 Nov 2026 for names, phone numbers, email addresses, postcodes, quote and thread
references, photos and credentials, before anything was copied.

- People: "Priya" (the customer) and "Alex" (the handyman) are the prototype's invented samples.
- Phone numbers, full postcodes, references, credentials: none.
- Photos: none. The screens are drawings of the prototype; a job's photo is a patterned box.
- Email addresses: one. The landlord invoice field's placeholder was `accounts@` a `.co.uk` domain
  that somebody could register. It was changed to `accounts@agency.invalid` in the copy, the only
  byte changed, because a test address in this repository is under `.invalid`.
- Prices: every figure is the prototype's illustration, not a real quote.

## Where the build departs from the handoff

Decisions accepted by the captain on 5 Nov 2026 win where the handoff says otherwise:

- **Prices are the server's.** Section 4's figures are samples. The page shows what the pricing
  engine answers and never works a price out.
- **Small visits only.** Day jobs, multi-day jobs and staged payments (sections 2 and 4) wait for
  pricing and payment rules that do not exist yet.
- **Add-ons are the four the server prices.** The quick jobs at `£[X]`, the other add-ons and the
  covers (section 8) stay out until each has a rule behind it.
- **Visit day as wallet shipping methods** (section 3.5) is behind the `walletVisitDays` switch of
  the `quoting.quote_page` setting, off by default: the wallet shows shipping options only when it
  also asks for a delivery address.
- **Slot times.** The handoff says morning 8 to 12 and afternoon 12 to 5. The page uses the
  server's (`SLOT_LABELS`: 9am to 1pm, 2pm to 6pm). Flagged for the captain.
- **The hold deadline** is the quote's own price lock (`priceLockedUntil`), which runs from the
  first open, not 48 hours from when the quote was sent.
