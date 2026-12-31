# Booking skill

What the one Handy agent does around a booked job. The clock, the handyman's taps and a customer's
changed contact wake it; it reads no chat stage of its own (a booked job's chat stays the job-day skill's).
Every tool starts at approve, acts through the one-path rules (the gate, the diary, the ledger and the
event path), is recorded as a decision with its reason for Ben to review, and stands down at never.

- `ask_paid_day`, `offer_job_round`: the two dispatch card kinds (`paid_without_date`, `unassigned`).
  The skill acts first and Ben's card follows only when its own step failed.
- `ask_day_of_job` (rule B8), `confirm_contact_change` (rule B9).
- `tell_extra_work`, `offer_return_visit`, `rebook_after_ill`, `plan_next_stage`, `close_wasted_visit`.

It never prices, discounts, refunds or sends outside the window. A wasted visit keeps the fixed fee and
moves the rest of what the customer paid to the new day (`WASTED_VISIT_TERMS`).
