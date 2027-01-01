# The team skill (HAO-1113, piece 6)

Wakes on the clock, hourly, and when a handyman it asked for a paper sends photos back. Keeps two things
about each working handyman, both read from the record and kept as events under the actor `system:team`,
and takes no card kind off Ben's pile: a paper that ends is a status and a fixed ask, a score is for
Oversee and the 8am brief.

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
- `take_returned_paper`: photos he sends after an ask, while a paper it named is still not clear, at most
  five for one ask, each read once by the photo model, which only reads. Code judges the reading
  (`judgeReturnedPaper`): an insurance certificate whose name carries his surname, read with more than
  low confidence, ending later than the day on file and at most 550 days off, becomes his insured-until
  day. A Gas Safe card counts only once Ben checks the register, so both sides, once in, go to Ben's
  existing card check as the Me tab sends them; one side alone asks for the other. Anything else changes
  nothing and asks once for a clear photo. One fixed line answers each message, inside his open window.

The ask and the feedback go as free text inside his open WhatsApp window, and once it has shut only as
their approved utility template (`team_paperwork_ask_v1`, `team_feedback_v1`), which carries the same words.

Never: decides who works (vetting and matching read the profile as before, the insured-until day a
certificate gave included), feeds a score to the matcher, withholds or changes pay, reads a customer's
words, or reads any photo a handyman sends outside an ask. Neither his name nor a licence number goes
into an event.
