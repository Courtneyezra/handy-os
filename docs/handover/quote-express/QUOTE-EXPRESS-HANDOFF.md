> **History.** This file is kept as history from an earlier handover. Where it differs from [`AGENTS.md`](../../../AGENTS.md), [`STRATEGY.md`](../../../STRATEGY.md) or the desk rulebook ([`docs/desk-rulebook.md`](../../desk-rulebook.md)), those three win.

# Quote page: Express (baseline) — handover for build

Put this file at `docs/handover/QUOTE-EXPRESS-HANDOFF.md` in `handy-os`.
Prototype source: `prototype/31-express.dc.html` (one self-contained file; all states and copy live there).
Clickable prototype (owner only, share from the page): "Quote Flow v2" artifact on claude.ai. The canvas frame marked **EXPRESS · BASELINE** is the source of truth; "Old full flow" is kept only for comparison.

## 1. What we are building

One page from WhatsApp link to paid booking. The customer can book with one tap because every free choice is already set. Every other choice is one tap away and nothing that costs extra is pre-selected.

```
WhatsApp link
  └─ Skeleton loading (≈1.6s)      "Hi Priya," + request + "Alex is opening your quote"
      └─ Quote (scrolls)             price, welcome-gift promo, day strip, jobs, trust
          ├─ Sticky bar               £60 today · Wed 14 · Change      [ Book › ]
          │    └─ Change ⇒ bar grows   days · Priority · Let us pick · add-ons · how to pay   [ Book · £60 › ]
          └─ Book ⇒ wallet sheet       visit day (swappable) · line items · pay today  → Face ID
               └─ Booked screen
```

Day jobs and multi-day jobs use the same page; **Change** opens their own booking sheet instead of growing the bar.

## 2. Defaults on load (all free, all reversible)

| Choice | Default | Rule |
|---|---|---|
| Day (small visit) | Nearest "Alex is nearby" route day | From the area-day engine; marked "Your day" on the strip |
| Day (day job) | First available full day | |
| Days (multi-day) | First available run | |
| Payment | Reserve with deposit | Deposit £60 small / £100 day / 30% multi |
| Welcome gift | Best match for the jobs (e.g. bath reseal) | New customers only; "No thanks" removes it |
| Extras / cover | **None selected** | UK rule: no pre-ticked paid items (Consumer Contracts Regs 2013). Check with legal. |

## 3. Screens and components

### 3.1 Skeleton loading
- Same header as the quote, "Hi {first name}," and the request line from the chat, pill "Alex is opening your quote" (pulse).
- Shimmer placeholders: price block, handyman row, 3 job bars. Respect `prefers-reduced-motion`.
- Leaves as soon as the quote data is ready (target < 1.6s); never block on it.

### 3.2 Quote body (keep existing sections, these changes only)
- **One primary button on the page:** remove the mid-page "Choose your day" CTA.
- Header "Message us": outline icon, not solid.
- **Welcome gift promo card** (new customers): yellow gradient, slow shine sweep, tilted gift icon, ribbon "WELCOME GIFT", title "One extra job, free", "Worth up to £{max} · {handyman} does it on the same visit", 3 tiles with icons (radio group), "Book by {hold deadline} to keep it", "No thanks" ⇄ "Add it back".
- **Day strip** (6 days): tapping selects inline (no sheet). Selected = "Your day".
- **Jobs list:** cross-off hidden behind "Edit jobs" / "Done editing".
- "Anything else while Alex is there?" add-ons moved **out of the page** into the expanded bar.
- Bottom: "Ask a question on WhatsApp" text link stays.

### 3.3 Sticky bar (collapsed, ≈105px)
- Left: `£{pay today} today` (22px bold), `● {Day short}` + underlined **Change**.
- Right: yellow **Book ›** (52% width, 52px tall). This is the only yellow button on the page.
- Dark theme default (`rgba(15,23,42,.94)` + blur, rounded top, thin green top line). Light theme exists as an A/B option.
- **Gift celebration:** ~1.5s after the quote appears, yellow toast above the bar "Welcome gift added: free {gift}" (3s, once per visit, non-blocking).
- **Hesitation nudge:** after 20s without paying or opening options (or on scroll to bottom), amber pill above the bar: "Free {gift} held till {deadline}" / "Price held till {deadline}".

### 3.4 Expanded bar ("Change", small visits)
- Bar grows to ~760px over a dimmed quote; Done or tapping the dim area collapses it.
- Scroll area (CSS grid, `grid-auto-rows: max-content` — a flex column squashed the last section; keep this):
  1. "When suits you?" + Done
  2. Priority · within 48h (price)
  3. 2-week calendar, nearby days green "Nearby", pick up to 3 nearby days; standard day ⇒ Morning 8–12 / Afternoon 12–5
  4. Let us pick · any day, 14 days (price)
  5. Add to this visit · optional (catalogue add-ons, "+ Add" / "Added ✓")
  6. How would you like to pay? — two rows with simple icons: `£60 today` / `£120 after the job` (half-circle icon) and `£175 in full` / `Save £5` (check-circle icon)
- Button becomes `Book · £{pay today} ›`.

### 3.5 Wallet sheet (after Book)
Build with the payment provider's express element (e.g. Stripe Express Checkout Element), which shows only the wallet the device has. Map:

| Sheet row | Apple Pay / Google Pay field |
|---|---|
| Visit day (current choice) + alternatives | `shippingMethods` (label, detail, amount; Apple supports `dateComponentsRange`) — small visits only |
| 3 jobs, standard price / Flexible day saving / Priority / gift Free / add-ons | `lineItems` |
| Visit total, Due after the job | `lineItems` (pending) or deferred payment where supported |
| Pay {merchant} today | `total` = deposit or full |

Day options shown in the sheet (small visits):
- Current standard day as two rows: `{Day} · Morning` "Alex arrives 8am–12pm", `{Day} · Afternoon` "12–5pm".
- Nearby days: "Alex is nearby · he confirms the time" (no time slot; cheaper because it fits his route).
- Priority "Within 48 hours".
- Multi-pick or Let us pick: one row describing it.
Changing a row must re-price the sheet (shipping method change event). Day jobs / multi-day: no alternatives, show the chosen dates.
Requires Apple Pay domain verification. Card fallback = provider's card form (in the prototype, the Review & pay step).

### 3.6 Review & pay (card path / full flow only)
Visit card (date tile, handyman, jobs with ticks, gift tag), receipt card with dashed divider and "You're saving £x", minimal pay rows (as 3.4), trust row (Fixed price · 12-month guarantee · Secure payment), sticky footer shows **one** wallet button (or card), "Pay by card instead" ⇄ "Use Apple Pay instead".

### 3.7 Booked
Unchanged from the prototype: tick, "You're booked, {name}", paid line, handyman card, next steps, Add to calendar, Message on WhatsApp.

## 4. Pricing (whole pounds)
**The real pricing engine is the source of every price.** The figures below are the prototype's illustrations; keep the behaviours (nearby discount, Priority surcharge, let-us-pick discount, pay-in-full saving, deposit, busy-week adjustment, staged payments) where the engine supports them and flag gaps.

Small visit example, standard week: jobs £71 + £68 + £60 = **£199**. Priority +£38 (£237). Nearby/flex −£19 (£180). Let us pick −£28 (£171). Pay in full saves £5. Deposit £60.
Busy presets come from `priceTable(busy)`: busy +5%, very busy +15%, with Flex/Let-us-pick savings at 5%/10%.
Day job £420 (deposit £100, full saves £10, flexible week −£30). Multi-day £1,350 (30% to book, 40% day 1, rest at the end; flexible start −£75; full saves £25).
The presentation layer must never change a price: the prototype's price-check strip asserts the total is identical across variations — keep that as a test.

## 5. Variations (presentation only)
All variations start from Express. A `presentation` object picks lead, detail, tone, headline, concerns (max 2), payer, busy, highlight. Presets in the prototype: landlord (short, invoice to agent), mess-anxious, urgent, first-time, busy week; job sizes small / day / multi. `newCustomer=false` hides the gift and the celebration.

## 6. Analytics (needed for the A/B)
`quote_opened`, `skeleton_ms`, `gift_shown`, `gift_changed{id}`, `gift_removed`, `day_changed{source: strip|panel|wallet}`, `panel_opened`, `addon_toggled{id}`, `pay_option{deposit|full}`, `nudge_shown`, `book_tapped`, `wallet_shown{apple|google|card}`, `wallet_day_changed`, `paid{amount, mode}`, `booking_rescheduled` (later, joined by booking id).
Primary metric: quote opened → paid. Guardrail: reschedule rate when the day was the default vs chosen.

## 7. A/B tests ready to run
1. Express vs current live page.
2. Default day vs "Pick your day" required before Book.
3. Dark vs light sticky bar.
4. Gift promo card vs no gift (new customers).

## 8. Placeholders to fill before launch
`[PRICE]` gift "worth up to", `£[X]` add-on prices, `[RATING]` handyman rating, `[FEE]` (portal), hold deadline source (48h from quote sent), add-on/cover catalogue per segment.

## 9. Acceptance checks
- From WhatsApp link to wallet sheet in **one tap** with defaults; ≤3 taps with a different day.
- Only one yellow button visible at any scroll position.
- Expanded bar scrolls to "How would you like to pay?" on a 390×844 screen.
- Wallet sheet day change updates total, pay today and "due after the job".
- No paid item is ever pre-selected.
- `prefers-reduced-motion` disables shimmer, sweep and toast animations.
- Every variation preset completes loading → Book → paid with no errors (the prototype passes this for all 8).
