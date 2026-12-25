# Stage 03: generative UI

Mock-ups for upgrading the Desk, the handyman app and the website around a closed catalogue of
screen blocks inside the Headline band (plan HAO-1654, direction d:d-x64jf3). Invented people and
sample numbers throughout.

Gallery artifact: https://claude.ai/artifact/Je5rZRVferZZz2BBi7W6nr

`output/` holds:

- `desk-operate.png`: Desk Operate, the 8am brief line and composed cards.
- `desk-oversee.png`: Desk Oversee with Ask the desk.
- `desk-job.png`: a Desk job card with blocks marked Later.
- `handyman-job.png`: the handyman job sheet.
- `website-page.png`: a drafted website page.
- `genui-mockups.html`: the source of all five (fonts load from the drawing machine's paths, so
  Poppins falls back to the system font when opened elsewhere).

Dashed outlines mark what Handy composes from the catalogue or is built later. The block kit that
draws them is in `packages/ui/src/band.tsx`, shown at `/gallery`.
