# Landlord and tenant pages: design rounds

`/my-homes` and its pages, and the tenant's pick-a-day page. Brief: the surface's row in `PRODUCT.md`; look: **customer** in `DESIGN.md`.

Add one entry per round, newest first:

```
## Round <n> (<date>)

- Skill:
- References:
- Library:
- Directions, and what was taken from each:
- Photos and contrast:
- Notes that came back:
- Critique of this attempt:
- What changed:
```

## Round 1 (11 Dec 2026)

- Skill: Impeccable, in its Operate mode (a task surface: scanning, consistency and the real usage scene lead). Its detector found nothing in the changed screen files.
- References: Refero's styles, searched for property management. Four styles were read: a home-rental marketplace, a hotel operations product, a furniture catalogue and a contracts product. Taken: one action colour kept for the action on a quiet page, with every other button plain; white cards on a pale ground with no shadow; pill buttons and soft round cards; section titles near 22px over small body text. Mobbin and Google Stitch were not used: neither was signed in for this round, and the owner chose to go on with free references. Nothing was copied from a named product.
- Library: our components and tokens (`packages/ui`). The frame is the new `CustomerPage`, the look is the `hs-look-customer` class, and the landlord's own parts (the tabs, the rows, the slides, the tenant's day and its booking bar) are plain code on those tokens in `src/landlord.css`. The two per-page style sheets are gone.
- Directions, and what was taken from each (drawn at 1280 and 390 wide on invented people, sample numbers labelled):
  - A, one column under one bar. The tabs sit in the dark bar on a wide screen and at the foot of a phone; Home reads from the top as what needs you, what is coming, what was sorted. Built whole.
  - B, a side menu and two columns, the nearest to the page as it stood. Not taken: the second column set "Coming up" beside a price waiting for a yes, so two things asked for the first look, and the menu spent a sixth of a laptop's width on four links. Its dark band behind the greeting on a phone was not taken either: the greeting stands on the page's ground, where it can be read.
  - C, home by home. Not taken as the first page: a landlord with one price to approve would have to find which home holds it. Taken: on Homes, each home's row says its own state in words and chips (what is open, a paper due).
- Photos and contrast: photographed at 1280 and 390 (`pnpm photos -g landlord-pages`), looked at, fixed and photographed again, four times.
  - Contrast: every text on the landlord's pages, the tenant's link and the visit report is at 4.5:1 or over. The one line listed is on the price link, which is the quote page ("Prices include VAT", 2.45:1), and is left for that surface's round.
  - The first pictures showed, and the next ones no longer do: a gap under each link that sits inside a card; the home file's note fields cut short on a laptop; an amber button from a part shared with the desk, as a second coloured button; a bare file picker and checkbox; a plan home's postcode on a line of its own; "Empty" said twice for a home with no tenant and nothing open; a wish's three choices stacked full-width on a laptop; a home's page asking for its first visit's day in two forms, one under the other, and saying so twice in each; a paper's "Due soon" chip cut short beside a long line on a phone; a stray dot before the paper a rental database answer came from, and an empty line between that answer and its question.
  - Two faults were in the photographs and not the pages. The phone's tab bar, held at the foot of the screen, was drawn across the words of a long page: those pictures are now taken on a screen as tall as the page. And no picture showed what the page is for, a price waiting for a yes, because no fixture leaves one: the command now gives the fixture landlord with a plan an invented week (two prices, a visit to pick a day for, a paper running out) and presses a time on the tenant's link to show its booking bar.
- Notes that came back: none yet. This entry was written before the first look.
- Critique of this attempt:
  - On a laptop the page is one 560px column between wide empty margins. It reads easily and uses under half the screen; direction B's second column was the other answer.
  - A home's own page is long. The home file's nine places, each with a note, are eighteen fields most landlords fill once, and they are not folded away.
  - Home is plain when nothing waits: one line, "Nothing needs you right now", and no picture. Calm was the aim; it may read as bare.
  - Each wish offers three buttons of nearly equal weight.
  - Not matched to the quote page: its price sits in a dark panel. Here a price is dark text on a white card, so that two prices on one screen are not two dark panels.
  - The tenant's link, the visit report and the landlord's invented week are photographed from reads the photo command writes and checks against the API's contract, not from rows a fixture wrote.
- What changed: the landlord's pages, the tenant's pick-a-day link and the visit report are in the customer look. One dark bar carries the tabs on a wide screen (they sit at the foot of a phone) and an account menu; the page is one column of white cards with one yellow button on a screen and green for what is chosen. The greeting on a phone, which was dark words on the dark bar and could not be seen, stands on the page's ground. No amber is left on these pages.
