# 05 Desk, agents at work

Input: the owner's ask to mock the one Desk so it shows who is doing the work and what is running,
outreach included; the research card's Operate and Oversee views and its run list; the Headline band
kit (`packages/ui/src/band.tsx`, `band.css`, `tokens.css`); and the skill names in
`packages/contracts/src/skills.ts`, read for their names only.

Output: `output/fable-desk-agents-at-work.html`, Fable's playable Desk: Operate (what needs Ben,
ranked) and Oversee (the one Handy agent, its named skills, the four seats for people, the runs with
their statuses, and each run's detail with the outreach funnel, decision history, receipts, drafts
and pause control), with an Ask the desk bar, at computer and phone width and at three moments of
the day. `output/fable-desk-preview.fragment.html` is the same page as a card fragment (one style
block, one root element, one script); only its font paths differ. Fonts sit in `output/fonts/`
(Poppins, from `@fontsource/poppins`). Invented people, Nottingham streets and sample numbers
throughout.

Artifact: https://claude.ai/artifact/WJYjBq6WHf8kBkmhMTNJ9e

Check: the page opens, every Screen, Size and Moment button redraws the frame, a run opens from the
list, a filter narrows it, a suggested question answers with links, and nothing is cut off.

## Astra

[Open the playable Astra Desk](output/astra-desk.html). Switch between Before reply, Call requested and After call. Oversee opens the selected skill, its decisions and receipts. Operate shows the requested call. Ask the desk reads only these invented examples. Phone switches to a single pane. Nothing connects to a service.

The [preview fragment](output/astra-desk-card.html) is for a card host that resolves font paths from the project root. The full page links the same Poppins files from stage 04 by relative path. The page and the card use no network services.
