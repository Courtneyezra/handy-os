# Handyman app: design rounds

The Feed, Work, Messages, the day, Me and a job's page. Brief: the surface's row in `PRODUCT.md`; look: **staff** in `DESIGN.md`.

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

- Skill: Impeccable, in its Operate mode (a phone task surface: a glance with his hands full, one step at a time). Its detector lists one advisory in the changed files, the drifting plan behind a job that has no picture; it was there before the round and is kept, because it tells him no picture is still on its way.
- References: free ones only. Mobbin Pro and Google Stitch were not used: neither could be reached from where the round ran, and the choice was to carry on without them. Refero's styles returned nothing for field-service, scheduling or delivery-driver apps, and recent.design is a feed with no search for them. What was looked at instead is two public app-store listings, of a field-service job app and of a driver app. Taken as patterns, not copied: what he earns is the largest thing on a job he can take, the kind of job is a small label above it, and a screen has one filled action.
- Library: our components and the staff tokens (`packages/ui`). No new component: the round is the look of the existing ones on his dark surface.
- Directions, and what was taken from each (all three drawn at 390 wide on the Feed card, Work and Today, with the tests' invented people and sample amounts):
  - A, a straight port: the same bones in the desk's tokens, a card around everything, a filled segment for the current tab. Taken: every layout, and the shape of the job card and its sheet, so nothing he has learned moves. Not taken: cards everywhere, which leaves nothing in front.
  - B, one card in front: lists are flat rows with a line between them, each tab has one lead card with the desk's shadow (his week, his pay), tabs are the desk's quiet ones, ember marks only what waits on him, ice cyan only the one main button, a booked time, the focus ring and links. Taken as the base.
  - C, words and numbers: no brand bar, a tab bar of words, underlined tabs, mono rows like a timetable, no thumbnails. Taken: the mono for times, amounts and counts, and a quieter brand bar. Not taken: the words-only tab bar (an icon is found faster at a glance), dropping thumbnails (he knows a job by its picture), underlined tabs (they are not the desk's) and mono for status words (it is for measured things).
- Photos and contrast: while building, each screen and state was photographed at 390 wide from the tests' final screens drawn with the real stylesheets, six passes, and what looked off was fixed: the calendar's open and booked halves both came out cyan (open is now the idle grey), a pressed evening had pale words on a pale fill, every link in the tab bar turned cyan, the visit's three actions overflowed their row, the claim slide carried two filled blocks, and a chip in a column stretched to a bar. `pnpm photos` then ran on the pushed branch, all eight screens at 1280 and 390: no text is under 4.5:1 at either width, and none is left over a gradient where the check cannot measure it (before the round it could not measure seven at each width, on the week's pay card and a photo's placeholder). The seed puts the customer's message or Handy's answer last by chance, so Messages was photographed twice, once with a reply waiting and once with none. A full-page photograph draws the fixed tab bar across the middle of a long screen, which hides the visit's three buttons at 390; that is the photograph, not the screen.
- Notes that came back: none yet; this entry goes up with the round's pictures.
- Critique of this attempt: it is a change of look more than of layout. Today's timeline still wraps a date and time into three lines beside a later stop. The materials row on a job still spaces a name between its tick box and its quantity. Statements still print dates as numbers. The calendar is a wall of idle grey when most days are open, which is true but heavy. The job card over a picture was tuned by eye, since the contrast check cannot read text over a picture. A job's page names Booked on a grey chip where Today names it in ice cyan, and Today's pay figure is not in the mono face. On a wide screen the brand bar sits in from the column's edge. Old rules for screens that no longer exist (the offer screen, the handyman's quote) were recoloured and left in the stylesheet. No reference showed a whole job flow, so the directions rest on the skill, the desk and two listings.
- What changed: the handyman app wears the staff look, always dark: the desk's grounds and ink, Space Grotesk at 500, JetBrains Mono for times, amounts and counts, and the desk's buttons, fields, chips and tabs. The filled amber button, the green pay figure and the pills are gone. A job on the Feed says in ember that it waits on him and in ice cyan that it is booked for him. Directions, Call and Message on a job are three equal buttons, a folded part shows that it opens, a chip is as wide as its words, and a card's heading no longer outsizes the page's. His cold start and the installed app open on the same ground.
