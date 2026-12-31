# Booking skill

What the one Handy agent does around a booked job. The clock wakes it; it reads no chat stage of its
own. Its tool starts at approve, acts through the one-path rules (the Feed and the event path), is
recorded as a decision with its reason for Ben to review, and stands down at never.

- `offer_job_round`: a paid job nobody claimed in half an hour goes back up on the Feed once and every
  handyman is alerted again. Ben's `unassigned` card follows only if it is still unclaimed after that
  second alert.

Not built yet (the skill's part 2): the day picker for a paid job with no day, the day-of-job
questions, extra work answers, return visits and sickness cover. Their tools join the register when
they exist. It never prices, discounts, refunds or sends outside the window.
