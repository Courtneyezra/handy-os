# Desk: design rounds

Starts from the saved plan for one desk hub. Brief: the surface's row in `PRODUCT.md`; look: **staff** in `DESIGN.md`.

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

- Skill: Impeccable, in its Operate mode (a task surface: scanning, consistency and the real usage scene lead). Its detector found nothing in the 39 changed screen files.
- References: none searched. Mobbin needs a sign-in that was not available, so the directions drew on what inbox and dispatch consoles commonly do (a list beside a record, a sheet over the stage, a count on a tab). Nothing was copied from a named product.
- Library: our components and the desk's own tokens (`packages/ui`, `desk-today.css`); the new parts (the sheet, Settings, the vitals, the facts rows) are plain code on those tokens in `desk-hub.css`.
- Directions, and what was taken from each (all three drawn at 1280 wide on invented people, sample numbers labelled):
  - A, every folded area is a view, a list beside a record. Taken: Team and Landlords as views with the list beside the chosen record, and a handyman's facts as rows that each say their value. Not taken: one long form with one Save; each fact opens its own form in place instead, so a change to one cannot lose another.
  - B, folded pages open as a sheet on the stage and the rails stay. Taken: the sheet in the middle of Today with Close, Settings as a list beside the page it opens, Email as an Activity tab with its unread count, and the vitals in the top bar.
  - C, folded pages slide over Activity as a drawer, vitals as a strip under the bar. Taken: Payments due as a card on the pile, and the landlords grouped as Due a call and Everyone else. Not taken: the drawer, because it covers Activity while Ben works a card, and the strip, because it takes a row from the stage on every view.
- Photos and contrast: three takes with `pnpm photos`, each at 1280 and 390 wide. The first found the offers calendar unreadable in the dark colours (day numbers at 1.03:1, weekday headings at 3.79:1), the Settings and Payments sheets cut to a fixed height on a phone, near-white browser borders around grouped fields, squeezed filter buttons in the knowledge base, and Activity listing the payments and knowledge cards ahead of the customers'. All were fixed. The second take, in the dark colours, and the third, which adds six screens in the light colours, list no text under 4.5:1 on any desk screen at either width.
- Notes that came back: none yet; this entry goes up with the round's pictures.
- Critique of this attempt: the folded pages wear the desk's colours but keep their old insides. Payments, the knowledge base and the form that adds a handyman are still long stacked paragraphs and full-width fields inside the sheet, so they read as old pages in a new frame; only a handyman's details were redrawn as rows. The top bar is full at 1280 (four views, three numbers, Settings, New quote, the name and Sign out on one row), and on a phone the name takes two lines beside the first number. The vitals' empty state is wordy ("booked, no quotes sent"). A handyman's calendar stays dark when the desk is light. No reference set was searched and Stitch was not run, so the directions rest on the skill and our own components alone.
- What changed: Today became the desk's one screen. Its top bar holds four views (Cards, Pipeline, Team, Landlords), last week's vitals, Settings and New quote. All jobs, the morning brief, Activity, the quality queue, an item's page and the handymen pages are gone as pages, and their addresses land where the work now is. Email is an Activity tab, payments and the knowledge base raise a card on the pile only when something waits, erasing a person sits on the customer card, and the calendar with its offers opens from Settings. The pages that stayed out are the founder's, listed under The business in Settings.

Google Stitch was not run this round: no key for it was available, so it has not earned a place yet. Run the trial before round 2 or drop it from the README.
