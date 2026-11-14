# Where `rulings.md` came from

`docs/rulings.md` is the rulings record: the captain's own answers on what the comms desk should do,
numbered. The journeys in `packages/evals/journeys/` cite it by answer number. It is a copy; the live
record is kept outside this repository and grows as new answers are given.

|                             |                                                                             |
| --------------------------- | --------------------------------------------------------------------------- |
| Source                      | `comms-expected-behaviour.md`, the live record kept by the fleet supervisor |
| Source sha256 when copied   | `ee5836933fd21d538245b34058b8e37d76a88bcde63cb6c3c446a84860a84851`          |
| Copied                      | 6 Oct 2026                                                                  |
| States of itself            | 287 answers, the highest being 287, as at 14 Nov 2026                       |
| sha256 of `docs/rulings.md` | `8e74ec24616255405a0c8305453f16f15d291babb1fb396720be1a593b1f0c01`          |

## Is the copy current?

The record states its own size on its seventh line. `packages/evals/src/rulings.test.ts` fails when the
copy does not hold what it states, when a journey cites an answer the copy does not hold, or when the
file no longer matches the sha256 above (so an edit is always deliberate: update the copy, then this
table, in one change).

To compare the copy with the live record:

```
pnpm evals:list -- --rulings-source /path/to/comms-expected-behaviour.md
```

It prints `STALE` and exits 1 when the live record has moved on.

Answers 264, 265 and 266 (23 Oct 2026) were added to this copy from the captain's words as firstmate
relayed them, ahead of the live record. Answer 266 supersedes only the call clause of 264, marked in place.
Answer 267 (25 Oct 2026) was added the same way, from the captain's words on the knowledge base as firstmate
relayed them.
Answers 268, 269 and 270 (25 Oct 2026) were added the same way.
Answers 271 to 277 (25 Oct 2026), 278 and 279 (26 Oct 2026) were added the same way, from the captain's answers to the
golden-conversation review's open questions, messaging round 2 and the messaging sweep, as firstmate relayed them.
Answers 280 and 281 (26 Oct 2026) were added the same way, from the captain's notes on the golden-conversation review
board and his clarifications as firstmate relayed them, with the follow-up's words set by firstmate.
Answer 282 (27 Oct 2026) was added the same way, from the captain's instruction on asking for a video first, as
firstmate relayed it.
Answers 283 to 286 (28 Oct 2026) were added the same way, from the captain's answers to the hold audit's four questions
as firstmate relayed them; answers 256 and 278 carry in-place marks of what 283 and 284 change.
Answer 287 (14 Nov 2026) was added in this repository first, from the captain's own instruction of 12 Nov 2026 and
his confirmation of 14 Nov 2026, given directly in a build session; the live record must be given the same answer.

## Classification pass

The record was written as working notes and named real people and real jobs in eight places. Nothing
that identifies a customer is copied into this repository, so those eight strings were replaced with a
bracketed note and everything else is byte for byte the source, except the supersession marks below. No answer was changed, removed or
renumbered.

| Line | What was there                                                  | Class               | Now reads                                       |
| ---- | --------------------------------------------------------------- | ------------------- | ----------------------------------------------- |
| 15   | a production thread id and a customer's first name              | customer identifier | `[thread id removed] ([customer name removed])` |
| 338  | a mobile phone number                                           | phone number        | `[phone number removed]`                        |
| 357  | a customer's first name, twice (a case study and its task name) | customer identifier | `[customer name removed]`, `[removed]`          |
| 729  | a customer's first name                                         | customer identifier | `[customer name removed]`                       |
| 921  | a customer's first name                                         | customer identifier | `[Customer name removed]`                       |
| 970  | a customer's first name                                         | customer identifier | `[Customer name removed]`                       |
| 1008 | a quote reference                                               | customer identifier | `[quote reference removed]`                     |
| 1009 | a customer's postcode                                           | address             | `[postcode removed]`                            |

Left in, on purpose: the first names of the people who run the business and the names of products and
suppliers. They are not customers, and the answers do not read without them.

When the copy is refreshed from the live record, run the same pass on whatever is new before it is
committed. The test fails a copy that carries a phone number or an email address.

## Marked superseded

`docs/handover/PRD.md` is the requirements of record for the first release and overrides the signed
specification where they disagree, and so does a later answer of the captain's that replaces an
earlier one. Where a ruling's detail conflicts with either, the copy marks that detail SUPERSEDED in
place, with a pointer to what replaces it. No answer is deleted, reworded or renumbered, the
original words stay beside the mark, and each mark is appended to an existing line so the line
numbers above still hold. A refresh from the live record carries these marks forward.

| Answer | Detail marked                                                       | Superseded by                                                                        |
| ------ | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 162    | "Always a text": every missed call gets one SMS                     | PRD requirement 4: line type first, WhatsApp utility template, SMS only off WhatsApp |
| 250    | the customer sees the business number                               | PRD requirement 6, TECHNICAL-DECISIONS 11: the bridge dials from the pool number     |
| 250    | short whisper, then connected automatically, no key press           | PRD requirement 6, TECHNICAL-DECISIONS 11: a one-key accept                          |
| 250    | the after-call follow-up waits 5 minutes for Ben                    | PRD requirement 7, WP2's done-when: the follow-up within two minutes of `call.ended` |
| 255    | the follow-up after a call Ben answers waits 5 minutes (both cases) | PRD requirement 7, WP2's done-when: within two minutes of `call.ended`               |
| 187    | one "is that everything?" when there is more than one job           | The captain, 23 Oct 2026, golden-conversation review Q12: "(b) Never ask it"         |
| 264    | a call offered only when the customer asks for one                  | answer 266: call first, as the PRD has it                                            |
| 89     | the fixed lines in Ben's first person "I"                           | answer 269: the desk speaks as "we"                                                  |
| 266    | a call offered to every new enquiry once the jobs are described     | answer 270: a call only for several, unclear, large or hard-to-explain jobs          |
| 245    | discounts and haggling stay Ben's                                   | answer 277: the desk handles haggling without Ben                                    |
| 256    | an immediate bridged call offered on an emergency                   | answer 279: the customer is asked to call us now; the conversation carries on        |
| 74     | a free quote and no call-out charge                                 | answer 280: no fee promised or named; paid visits are a later outcome                |

The messaging round 2 clarifications are retained after answer 281 under their corresponding answers 276, 277 and 279. Their earlier local numbering (271–273) is preserved in historical references only. No personal data was added.
