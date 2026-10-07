# OfferClock

The 30-minute offer clock: an 84px ring (slate-700 track, amber-400 arc), the time in the middle, and the line under it.

- Props: `seconds` left, `total` (default 1800), `paused` (outside working hours: "Paused until 8am").
- The ring has `aria-label` with the time in words ("24 minutes 18 seconds left"). Nothing animates; the consumer re-renders each second.
- The clock starts only once the offer is on screen.
