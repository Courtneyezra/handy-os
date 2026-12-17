# Design rounds

The screens are rebuilt one surface at a time, in rounds. Nothing is expected to be right in one go:
each round makes two or three directions, is looked at, and gets notes that start the next. One log per
surface records every round. (The rest of `docs/design-system/` is the earlier package, copied
unchanged; these logs are not part of it.)

| Surface | Log | Look | References to search |
| --- | --- | --- | --- |
| Desk | [desk.md](desk.md) | staff | inbox and dispatch consoles |
| Landlord and tenant pages | [landlord-pages.md](landlord-pages.md) | customer | property management |
| Quote page | [quote-page.md](quote-page.md) | customer | booking and checkout |
| Handyman app | [handyman-app.md](handyman-app.md) | staff | field-service job and shift apps |
| Founder pages | [founder-pages.md](founder-pages.md) | staff | small-business dashboards |

## One round

1. Brief it with the prompt below.
2. Use one design skill (Impeccable, or Taste: `design-taste-frontend` and `redesign-existing-projects`),
   one reference set (Mobbin, recent.design or Refero's styles) and our components. `transitions-dev`
   for motion, `no-ai-slop` for the words.
3. Make two or three directions on invented data and write down what was taken from each source.
   Study patterns; never copy a protected design.
4. Photograph with `pnpm photos`, check the contrast list, fix, and photograph again.
5. Show the pictures with what could not be matched. About three numbered notes come back, with a
   written critique of the last attempt; they start the next round.
6. Nothing merges until the captain's click.

Design rounds run on Claude Fable 5.2; a small fix from a note runs on Opus 5.5 or Sonnet 5.5. The desk
round also tries Google Stitch for sketching: it is given the brief and `DESIGN.md`, only invented people,
and its code is never merged.

## The prompt

```
Surface: <name>. People: <who>. They must never see: <rules from PRODUCT.md>.
Each screen's job: <one line per route>.
Read first: DESIGN.md, look <staff or customer>; PRODUCT.md; this surface's round log.
Use one skill: <Impeccable or Taste>. One reference set: <which, searched for what>.
One library: our components; rebuild any missing part in plain code.
Make two or three directions with invented data; label sample numbers as sample.
Write down what you took from the skill, the references and the library.
Photograph each screen at 1280 and 390 wide, check contrast, fix what looks off.
Then show me the pictures and say what you could not match.
```
