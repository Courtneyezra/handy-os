# The team skill (HAO-1113, piece 6)

Wakes on the clock, hourly. Keeps two things about each working handyman, both read from the record and
kept as events under the actor `system:team`, and takes no card kind off Ben's pile: a paper that ends
is a status and a fixed ask, a score is for Oversee and the 8am brief.

Tools, all at approve (acting, with Ben reviewing afterwards; at never they stand down):

- `keep_paperwork_status`: insurance, Gas Safe card (only for a handyman who holds one), tax profile and
  CIS check as one status: clear, expiring (ends within 30 days), missing or lapsed. Written when it changes.
- `ask_for_paperwork`: insurance or a Gas Safe card that is not clear: one fixed line, again only after
  14 days or for a paper the last ask did not name. CIS and the tax profile are Ben's to verify, so they
  are never asked for.
- `score_handyman`: from his jobs completed in the last 90 days, once he has three. A customer not happy
  counts one against a job, a complaint passed to him three quarters, a failed completion check a quarter.
  Only a sign-off the customer gave counts: a verdict the handyman reported is his own word.
  Bands: strong from 90, steady from 70, watch below.
- `give_feedback`: one fixed line of those counts, when a sign-off or complaint has come in since the last
  one and a week has passed.

Both lines go as free text inside his open WhatsApp window, and once it has shut only as their approved
utility template (`team_paperwork_ask_v1`, `team_feedback_v1`), which carries the same words.

Never: decides who works (vetting and matching read the profile as before), feeds a score to the
matcher, withholds or changes pay, or reads a customer's words.
