Handy OS has two surfaces with one voice. The quote-link experience follows [the contextual port](../quote-page-port/README.md). Other customer pages (including the web form) wear the **Handy Services** brand: a `navy` top bar, `amber` price, cream notes, on `page-customer`. The handyman app, Ben's desk and the founder view generally use **slate and amber** (ruling 95): a `slate-900` top bar on `slate-50`, with `amber-400` for what matters. Poppins runs across both, so a screen that moves from the van to the desk does not change voice.

## Content fundamentals

- Plain words, short sentences, one idea on a control. She never adds up the price, guesses whether materials are included, or hunts for who is coming. He never reads a paragraph to accept a job.
- Labels name the outcome: "Book Thu 8 Oct · pay £61 deposit", "Accept job", "Approve and send to Priya", "Refund £60", "Ask Ben for more time".
- Say the consequence next to the choice: "Then it goes to the next handyman. Saying no costs you nothing." "Balance £183 when the work is done."
- For money on handyman screens, follow the [settled pay and materials decision](../../packages/money/README.md#handyman-pay-and-materials) and [the money guide](../../packages/money/README.md#the-balance-invoice).
- The customer sees who is coming by first name, with a photo when set or an initial. Trust claims come only from recorded business settings; see [the quote port](../quote-page-port/README.md).
- Area, not address, until the job is booked ("Beeston NG9 · 2.1 miles from you").
- For customer-message voice, bubbles and holding lines, follow the [product guide's message rules](../desk-rulebook.md#notification-and-message-tone).
- Middle dot ` · ` separates facts on one line. Times as "10:30 to 11:00". Money to the penny once it is on a quote. No emoji.

## Visual foundations

**Surfaces.** Build every screen as `Screen` → `TopBar` → `Body` → cards → optional `TabBar`. The offer (S4) and the job in progress (S8) are `dark` (`slate-900`, cards `slate-800`); the job sheet, messages, Ben's queue and the founder view are `internal` (light). Quote check uses the treatment described in [the web app guide](../../apps/web/README.md).

**Colour, customer.** Text `slate-900` on white cards; headings and the top bar `navy`; the price `amber` on `navy` only. The main action is `Button variant="hy"` (amber, navy label); secondary actions `line` or `navy`. Day-of questions go in `Card tone="note"` (cream, amber edge). `amber` is never text on white.

**Colour, internal.** The main action is `Button variant="amber"` (`amber-400`, slate-900 label); a decision on a light card is `dark`; secondary is `ghost`. His pay, clocks and meters are `amber-400`. Eyebrows inside white cards are `amber-700`. Status chips: red Complaint, amber Unassigned / Quote out of range / Offer, green Accepted / within limit, slate Quality check, dark message presets.

**Type.** Poppins 400–800. `body` 13px/1.42 everywhere; `big` 18/700 titles; `eyebrow` 10px uppercase +0.13em; `tiny` 11px secondary lines in `slate-500`; `button` 14/700 (12 small, 18 on the day); `stepper` 20/800; `kpi` 26/800; `head-price` 30/800; `amount` 44/800.

**Shape and space.** Cards `radius-card` 22px with a 1px `slate-200` edge and `space-screen` 14px padding, `space-gap` 12px apart. Inset items (slots, photos, the Ask-Ben card) `radius-inset` 14px. Buttons, chips, fields and meters are full pills (`radius-pill`). The price block is `radius-price` 24px, KPI tiles `radius-kpi` 20px. No shadows on product UI.

**Emphasis.** A thing that needs a decision gets a 2px amber edge (`Card tone="decision"`, `amber-400`); a task at its limit `tone="limit"` (`amber-500`). Ben's queue cards carry a 6px coloured left edge by kind, with the chip saying the kind in words.

**Layout and responsiveness.** Phone first at `frame-phone`; every screen also works on tablet and desktop. `Screen` is a CSS size container, so a layout answers to the width it is given (a window, a panel, an iframe), not to the device.
- `layout="column"` (default): customer pages and the handyman app. Under `bp-column` (600px) it is the phone layout. From 600px the top bar stays full-bleed and its content, the cards and the buttons sit in one centred column of `column-max` (560px).
- `layout="wide"`: Ben's desk and the founder view. From `bp-wide` (900px) cards flow into columns of at least `card-min` (340px), capped at `frame-laptop`: two columns around 900px, four at 1440px. Same cards, same order (rank 1 is top left), never a second way to do the same thing. The tab bar moves under the top bar. `Card span` and KPI rows run full width.
- Inside cards, grids size themselves: date slots go 2 → 4 across, KPIs 2 → 4.
- The handyman's main action is full width in the column; Decline is always there and never primary.

## Accessibility

- Text at least 4.5:1, large text and control edges at least 3:1 (WCAG 2.2 AA). Touch targets at least `touch-target` 44px; the stepper keys are exactly that, the on-the-day button far larger.
- Nothing that matters is colour alone: chips and edges always come with a word.
- The offer clock reads "24 minutes 18 seconds left" and does not animate.
- Every control shows a 3px focus ring: `navy` on light grounds, `amber-400` on dark (an addition: the prototype draws none).
- Photos have alt text; a decorative mark does not.
- Known misses in the prototype's palette, kept as drawn: `slate-300` ghost border (1.5:1), `slot-line` slot border (1.5:1) and `bad-line` red-button border (1.9:1) are under 3:1 for control edges; `slate-500` on `page-customer` is 4.48:1 and on `slate-100` 4.34:1, so keep muted text on white.

## Logo and iconography

The wordmark is "Handy" + "Services" in amber, Poppins ExtraBold 15px (`Wordmark`), as drawn on the prototype; no logo file is in this system. The prototype uses almost no icons: a checkmark in `CheckItem`, a send arrow in the compose row, and − / + on the stepper. Prefer words over icons; do not add an icon set until one is chosen.

## Not in this system

The prototype's review-board chrome (journey maps, picks, notes), the WhatsApp thread mock-up (S1, WhatsApp's own interface) and the slider variant for time, which was not chosen.
