# Founder pages: design rounds

The week, settings, bookings and the scoreboard. Brief: the surface's row in `PRODUCT.md`; look: **staff** in `DESIGN.md`.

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

## Round 2 (12 Dec 2026): the nine other screens

- Skill: Impeccable, in its Operate mode, as in round 1.
- References: free ones only, because the captain chose to go on without Mobbin Pro and Google Stitch. The two live demos of round 1 (Plausible's and Baremetrics') were kept as the reference set; the pages here are forms, ruled lists and a figure grid, which the demos only touch at the figure grid.
- Library: round 1's frame and parts (`FounderShell`, `founder.css`) and our own components. No new component. The nine pages are drawn by their existing markup under one more class, `fp-tool`, which the bar's page column carries on any address outside the founder's four.
- Directions, and what was taken from each:
  - A, change only the frame: every page moves under the founder's bar and the shared parts that round 1 restyled do the rest. Taken as the base; the first photo take showed it was enough for Config, Feed, Evals and Stuck work.
  - B, redraw each page's markup. Not taken: it changes components that other screens share, and the first take showed only four faults.
  - C, one rule for the group, set in `fp-tool`: sections set off by a rule, a button as wide as its words, a list of cases as ruled rows, the metrics as one cell for each figure. Taken for the faults A left.
- Photos and contrast: the nine at 1280 and 390 wide, dark and light, taken by GitHub's photo run (the load queue refused a local run). First take: contrast listed three texts on the light Metrics page (a hot figure's amber on the light ground, its grey note, and a Target line on a grey block) and the pictures showed the Metrics figures laid over a grey ground, the Review rows as centred outlined buttons, and buttons stretched across the Quote page. After the fixes the lists name no text under 4.5:1 at either width, and the pictures show each repaired.
- Notes that came back: none yet.
- Critique of this attempt: the Quote page editor and Config are still long stacks of fields and templates; they are legible but not designed. The Review rows are plain text lines with no state mark. The Autonomy page's many small groups repeat the same sentence. Words that were already there stand. The pages have no colour switch of their own.
- What changed: the CIS return, the quote page editor, the Feed page, Config, Evals, Autonomy, Review, Metrics and Stuck work now open under the founder's bar, in the staff look, dark or light as chosen in the desk's Settings, and the photo command takes all nine in the light colours too. The design document's note on the figure size now says the founder's pages draw theirs on the staff scale.

## Round 1 (11 Dec 2026)

- Skill: Impeccable, in its Operate mode (a task surface: scanning, consistency and the real usage scene lead). Its detector found nothing in the changed screen files.
- References: free ones only. Mobbin Pro and Google Stitch were chosen for these rounds, but neither could be reached in this one (no sign-in for Mobbin, no key for Stitch), and the captain chose to go on without them. Two public live demos of small-business dashboards were looked at instead, Plausible's and Baremetrics'. They were opened after the directions were drawn, so they checked the chosen direction and did not start it. Plausible's: one band of figures told apart by lines, the period control at the head of the page, and breakdowns as paired lists with the name on the left and the number on the right. Baremetrics': figures on the left and a ruled breakdown list on the right. Not taken from either: a chart over time, bars behind table rows, a card with a chart for every figure, an icon rail. Nothing was copied.
- Library: our components (`Kpi`, `Funnel`, `KeyValue`, `Meter`, `TabBar`, `Chip`, `Button`) and the desk's tokens and frame (`desk-today.css`). What these pages add (the bar's Desk and More, the split page, the figure band, the ruled rows and the tables) is plain code on those tokens in `apps/web/src/screens/founder.css`.
- Directions, and what was taken from each (seven structures were listed and three dealt from them, all drawn at 1280 wide on invented jobs, sample numbers labelled):
  - A, a page split by question: what happened on the left, what stands outside the figures on the right, settings as rows beside their group. Taken: the split page, the period switch beside the title, one band of figures divided by lines, the biggest drop named in ember, and refunds past the limit as the one card that stands.
  - B, a ledger: every figure a ruled row, the jobs behind it opening in place. Taken: label-and-value rows on a rule with the number in mono on the right, jobs opening in place under their figure, full-size tables for Who books and the Scoreboard, and Settings as rows beside a group's name. Not taken: the week as one table, because the funnel's shape is lost in rows.
  - C, the desk's three panels with the figures in the middle. Not taken: it reads as a queue to work, which this surface must never be (`PRODUCT.md`), it hides the funnel, and it takes three screens on a phone.
- Photos and contrast: the screens were first drawn from their own test data with the real style sheets, at 1280 and 390 wide, dark and light. That also showed states the photo command does not reach: a figure opened to its jobs, a setting open, its change form, a change waiting for a co-sign, the measuring agent after a run, and the More menu. Those takes found the page's ground ending at the first screen on a computer, a figure's value out of line with its neighbours when one name took two lines, the last column of the five- and six-column tables cut off on a phone, a table with no rows showing only its header, the More menu running off the right edge of a phone, two buttons touching, and one button stretched across the page. All were fixed. Then two takes with `pnpm photos`, each at 1280 and 390 wide, with the four pages in the dark and the light colours. The first found a page's note breaking before its last word, which was fixed. Neither take lists any text under 4.5:1 on a founder screen at either width.
- Notes that came back: none yet; this entry goes up with the round's pictures.
- Critique of this attempt: only four of the founder's thirteen screens were redrawn. The CIS return, the quote page editor, the Feed page and the six builder's tools keep the earlier frame, so opening one from More changes the whole look and coming back changes it again. The colours are switched only from the desk's Settings; these pages have no switch of their own. On a phone the refunds card and the two job lists come after every figure, so what is the founder's own to decide is the last thing on the page. The figures compare only with the period before: there is no trend, and the references' chart over time was left out without anything in its place. The forms that change a setting were restyled only through shared rules and are still long stacks of fields. The Scoreboard's six-column table only just fits a phone. Words that were already there stand ("Show the 1 jobs in that drop", "Show refund limit for ben", dates as 2026-10-07 on Who books and in the measuring agent's lines). The references were looked at after the directions, and neither chosen tool was used, so the directions rest on the skill and our own components.
- What changed: the week, Who books, Settings and the Scoreboard moved from the earlier slate and amber frame into the staff look, dark or light as chosen in the desk's Settings, under one bar of their own: the four pages as tabs, a way to the desk, and every other page the person may open under More. The week became a split page with the period switch beside its title. Who books and the Scoreboard became ledgers. Settings became rows beside their group's name, each opening in place. A table with no rows says so. No figure, wording or control changed what it does.
