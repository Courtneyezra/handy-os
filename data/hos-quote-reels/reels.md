# Quote page reels evidence

The reels row (`apps/web/src/quote/Reels.tsx`) rendered at the iPhone 15 descriptor (393 x 852 CSS
pixels, its own device scale) in Playwright's Chromium, from a throwaway local Vite entry that
rendered `Reels` alone inside the quote page's `.cq-tw` root. The entry was removed after capture.

The three clips are generated, not filmed: four seconds each of ffmpeg's `testsrc2`,
`smptehdbars` and `mandelbrot` sources at 720 x 1280, H.264. Each poster was made by the code in
this change (`videoFirstFrame`, then `makeImageVariants` at `w600`). The captions are invented. No
person, place or customer is in any of it.

- `evidence/01-reels-row.png`: the row as the section scrolls into view. The first card is playing,
  the second has loaded (it is within the 200px margin) and is paused, and the third has fetched
  nothing (`src` unset).
- `evidence/02-reels-row-swiped.png`: after swiping to the second card. The first paused, the
  second plays, and the third has now loaded.
