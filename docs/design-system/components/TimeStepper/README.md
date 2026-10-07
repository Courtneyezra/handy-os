# TimeStepper

One task on the quote check: round 44px keys, the time at 20px ExtraBold, the AI's time marked, and the three positions as dots.

- Props: `title`, `aiMinutes`, `minutes`, `onChange`, `onAskBen`; `step` (15), `min`/`max` (default one step either side of the AI). Step sizes are an open product question.
- At the last upward step the card takes the amber-500 limit border, plus greys out, the line reads "15m more than the AI · the most you can add" in amber-700, and the Ask-Ben card appears.
- Never render it for a draft with no tasks.
