# Where `rulings.md` came from

`docs/rulings.md` is the rulings record: the captain's own answers on what the comms desk should do,
numbered. The journeys in `packages/evals/journeys/` cite it by answer number. It is a copy; the live
record is kept outside this repository and grows as new answers are given.

|                             |                                                                             |
| --------------------------- | --------------------------------------------------------------------------- |
| Source                      | `comms-expected-behaviour.md`, the live record kept by the fleet supervisor |
| Source sha256 when copied   | `ee5836933fd21d538245b34058b8e37d76a88bcde63cb6c3c446a84860a84851`          |
| Copied                      | 6 Oct 2026                                                                  |
| States of itself            | 290 answers, the highest being 290, as at 11 Dec 2026                       |
| sha256 of `docs/rulings.md` | `53b0d12e0c073f56f3499fdfc1114a278ba669f9ae1eb776497e38c704a650bc`          |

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
Answer 289 (7 Dec 2026) was added in this repository first, from the captain's choice of option A on the call-offer plan.

Answer 288 (30 Nov 2026) was added in this repository first, from the captain's choices on the preview of the redrawn
Today screen; answer 95 carries an in-place mark of what 288 changes, and the live record must be given both.

Answer 290 (11 Dec 2026) was added in this repository first, from the captain's words on the plan for the desk as one
hub and the plan's answers as saved; answer 288 carries an in-place mark of what 290 changes, and the live record must
be given both. Answer 290 carries an in-place mark of the captain's choice of 11 Dec 2026 that the founder's pages take
the desk's look, from the earlier plan pick "One staff look, from the desk, and one customer look"; the live record must
be given that mark too.

## Classification pass

The record was written as working notes and named real people and real jobs in eight places. Nothing
that identifies a customer is copied into this repository, so those eight strings were replaced with a
bracketed note and everything else is byte for byte the source, except the supersession marks and the two header lines below. No answer was changed, removed or
renumbered.

| Line | What was there                                                  | Class               | Now reads                                       |
| ---- | --------------------------------------------------------------- | ------------------- | ----------------------------------------------- |
| 15   | a production thread id and a customer's first name              | customer identifier | `[thread id removed] ([customer name removed])` |
| 361  | a mobile phone number                                           | phone number        | `[phone number removed]`                        |
| 380  | a customer's first name, twice (a case study and its task name) | customer identifier | `[customer name removed]`, `[removed]`          |
| 770  | a customer's first name                                         | customer identifier | `[customer name removed]`                       |
| 962  | a customer's first name                                         | customer identifier | `[Customer name removed]`                       |
| 1011 | a customer's first name                                         | customer identifier | `[Customer name removed]`                       |
| 1053 | a quote reference                                               | customer identifier | `[quote reference removed]`                     |
| 1054 | a customer's postcode                                           | address             | `[postcode removed]`                            |

Left in, on purpose: the first names of the people who run the business and the names of products and
suppliers. They are not customers, and the answers do not read without them.

When the copy is refreshed from the live record, run the same pass on whatever is new before it is
committed. The test fails a copy that carries a phone number or an email address.

## Marked superseded

`docs/handover/PRD.md` is the requirements of record for the first release and overrides the signed
specification where they disagree, and so does a later answer of the captain's that replaces an
earlier one, or a later decision of the captain or the founder that the record does not number. Where a ruling's detail conflicts with either, the copy marks that detail SUPERSEDED in
place, with a pointer to what replaces it. No answer is deleted, reworded or renumbered, the
original words stay beside the mark, and each mark is appended to an existing line, so it moves no
line number above. A refresh from the live record carries these marks forward. The header's two
descriptive lines were rewritten in place on 11 Dec 2026 to name the rulebook and to say whose words the
record holds.

| Answer            | Detail marked                                                                | Superseded by                                                                        |
| ----------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 162               | "Always a text": every missed call gets one SMS                              | PRD requirement 4: line type first, WhatsApp utility template, SMS only off WhatsApp |
| 250               | the customer sees the business number                                        | PRD requirement 6, TECHNICAL-DECISIONS 11: the bridge dials from the pool number     |
| 250               | short whisper, then connected automatically, no key press                    | PRD requirement 6, TECHNICAL-DECISIONS 11: a one-key accept                          |
| 250               | the after-call follow-up waits 5 minutes for Ben                             | PRD requirement 7, WP2's done-when: the follow-up within two minutes of `call.ended` |
| 255               | the follow-up after a call Ben answers waits 5 minutes (both cases)          | PRD requirement 7, WP2's done-when: within two minutes of `call.ended`               |
| 187               | one "is that everything?" when there is more than one job                    | The captain, 23 Oct 2026, golden-conversation review Q12: "(b) Never ask it"         |
| 264               | a call offered only when the customer asks for one                           | answer 266: call first, as the PRD has it                                            |
| 89                | the fixed lines in Ben's first person "I"                                    | answer 269: the desk speaks as "we"                                                  |
| 266               | a call offered to every new enquiry once the jobs are described              | answer 270: a call only for several, unclear, large or hard-to-explain jobs          |
| 245               | discounts and haggling stay Ben's                                            | answer 277: the desk handles haggling without Ben                                    |
| 256               | an immediate bridged call offered on an emergency                            | answer 279: the customer is asked to call us now; the conversation carries on        |
| 74                | a free quote and no call-out charge                                          | answer 280: no fee promised or named; paid visits are a later outcome                |
| 95                | slate and amber on Ben's Today screen                                        | answer 288: Infinitary's palette and type on that screen                             |
| 8                 | "no follow-up work" after "not yet"                                          | answer 281; quote follow-ups (founder, 30 Nov 2026)                                  |
| 10                | the call offered on the first reply                                          | answer 289                                                                           |
| 14                | the desk says Ben will come back                                             | answers 247, 273                                                                     |
| 21                | the whole thread is Ben's on a complaint, refund, trust doubt or gas         | answers 247, 254, 283                                                                |
| 68                | count missed follow-ups first                                                | answer 154                                                                           |
| 69                | one unchecked claim in an answer                                             | answer 267                                                                           |
| 71                | only trust and policy questions answered                                     | answers 267, 283                                                                     |
| 72                | a facts list                                                                 | answer 267                                                                           |
| 101               | preset messages only                                                         | answer 262                                                                           |
| 103               | job value hidden from the handyman                                           | answer 263                                                                           |
| 130               | the desk stops after booking                                                 | answers 156, 274                                                                     |
| 137               | a money card, a figure only on a second ask                                  | answer 238                                                                           |
| 138               | a change of details waits for Ben's tap                                      | answer 253                                                                           |
| 143               | when a call is offered                                                       | answers 250, 289                                                                     |
| 156               | the desk keeps talking after booking                                         | answer 274                                                                           |
| 170               | silence when the AI fails                                                    | the founder, 18 Nov 2026: one holding line                                           |
| 179               | what stops a whole conversation                                              | answers 254, 283                                                                     |
| 183               | booked jobs stay with the desk                                               | answer 274                                                                           |
| 186               | Ben prices every quote                                                       | answer 261                                                                           |
| 216               | money cards Ben can keep                                                     | answer 238                                                                           |
| 217               | sign-off judged by what a row says                                           | answer 226                                                                           |
| 222               | Ben told once per customer to keep an eye                                    | answer 251                                                                           |
| 238               | anger and stress are held                                                    | answer 283                                                                           |
| 242               | no automatic follow-up on a call                                             | answer 255                                                                           |
| 258               | when the call offer fires                                                    | answer 289                                                                           |
| 259               | the call as the human touch point                                            | answer 289                                                                           |
| 270               | the reasons for offering a call                                              | answer 289                                                                           |
| 277 clarification | a quick call offered for an unanswered question                              | answer 289                                                                           |
| 278               | a daily cap of 30 replies                                                    | the captain, 26 Oct 2026: a runaway guard instead                                    |
| 140               | the Fixed-price guarantee line and a second price stated as facts of a quote | the founder, 7 Dec 2026: no new quote carries either                                 |
| 172               | booking help is a callback while booking is broken                           | booking is built                                                                     |
| 192               | Ben's quote message carries a call line he may edit                          | answers 261, 264                                                                     |
| 274               | the handyman approves the quote before the desk stays silent                 | customer picks, founder 21 Nov 2026                                                  |
| 276               | the name is first told with the quote the handyman approved                  | customer picks, founder 21 Nov 2026                                                  |
| 288               | the other desk pages keep their look                                         | answer 290: the pages that fold into Today wear that screen's look                   |
| 290               | the founder's pages keep their own look                                      | the captain, 11 Dec 2026: one staff look, from the desk, and one customer look       |

## Dated revisions

From 24 Nov 2026 the copy is brought up to date by the founder's decision: where a later decision of
his changes what an answer says, a short dated note is ADDED on its own lines directly under that
answer, beginning "Revised <date> (founder):". The answer's original words are left untouched, no
answer is deleted, reworded or renumbered, and the record's stated size does not change. Each set of
notes changes the sha256 above and moves the lines below it, so the sha256 and the line numbers in
the classification table are updated in the same change. A refresh from the live record carries the
notes forward, and the live record must be given the same revisions.

| Answer | Revised     | What the note records                                                                                                    |
| ------ | ----------- | ------------------------------------------------------------------------------------------------------------------------ |
| 158    | 24 Nov 2026 | no card after an unclear call once the follow-up request has gone; a call that is clearly not a fit is Ben's             |
| 248    | 24 Nov 2026 | holds removed by customer picks and enquiries closed by rule are not chased                                              |
| 250    | 24 Nov 2026 | a call time the desk cannot book is answered with the nearest free times; Ben only when there is none                    |
| 250    | 24 Nov 2026 | the office hears no whisper and presses no key; a push alert says who is calling; a handyman keeps his press of 1        |
| 250    | 24 Nov 2026 | bridged calls stay recorded and transcribed; no recording notice is spoken                                               |
| 250    | 24 Nov 2026 | a call to her handyman rings him alone: a miss is a text for her, a notice for him, a push alert for the office          |
| 250    | 24 Nov 2026 | a customer ringing within 10 minutes of the office ringing her rings the office first                                    |
| 250    | 24 Nov 2026 | no second call to an office on a call: busy line, one call-back card, a push alert; busy lapses at 3 minutes or 1 hour   |
| 250    | 24 Nov 2026 | a call is connected, and closes its call cards, only after 20 seconds of talk                                            |
| 252    | 24 Nov 2026 | the same, for a call the customer asks for                                                                               |
| 255    | 24 Nov 2026 | low confidence alone raises no card; a complaint, safety or legal matter on a voicemail still does (see below)           |
| 261    | 24 Nov 2026 | a handyman pricing his own job may add an off-list part at his estimate, or mark an item hers; repaid by receipt         |
| 271    | 24 Nov 2026 | an out-of-area or not-our-work enquiry with nothing else attached closes by rule; Ben no longer approves it              |
| 140    | 24 Nov 2026 | the desk may state a customer's own quote's two prices and its Fixed-price guarantee line as facts of it                 |
| 243    | 24 Nov 2026 | a possible change to the work of Handy's own standing price re-prices itself; Ben's card is the frozen quote             |
| 245    | 24 Nov 2026 | the quote drafter prices that change of scope through the price writer, not Ben; the desk names no new figure            |
| 238    | 26 Nov 2026 | a complaint about work done goes to the handyman who did the job; Ben is told; with no handyman, or about us, Ben's      |
| 277    | 26 Nov 2026 | the desk names a saving only if her page shows it; Flex and Relax only on a handyman's quote where he selected them      |
| 261    | 30 Nov 2026 | under customer picks Handy's price goes to the customer with no person checking it first; approval mode does not hold it |
| 287    | 30 Nov 2026 | a handyman's own quote only; under customer picks Handy's price is approved by the system with no check (see 261)        |
| 26     | 4 Dec 2026  | landlords, homes and tenants are built first; a price for a tenant's home waits for Ben until repairs follow             |
| 150    | 4 Dec 2026  | a manager added as a landlord is kept as one; their own enquiries stay a customer's until two-party repairs              |
| 26     | 4 Dec 2026  | home visits twice a year, with notice to the tenant and a report with photos                                             |
| 150    | 4 Dec 2026  | a property manager's homes are visited too, and they get the report and the prices                                       |
| 26     | 4 Dec 2026  | tenant repairs are built: the landlord approves and pays, paying books a tenant's day, and the tenant sees no price      |
| 150    | 4 Dec 2026  | the two-party repair is built; a landlord's or property manager's own enquiry is still a customer's                      |
| 261    | 4 Dec 2026  | Ben may type a price on a job of his own hand-made quote where it still makes a profit; a handyman types none            |
| 261    | 4 Dec 2026  | Ben may type a price on his own hand-made quote where it still makes a profit, kept on jobs a later change leaves alone  |
| 26     | 5 Dec 2026  | the landlord's signed-in page: repairs, homes, visits, costs and certificates, with the tenant's repair messages         |
| 26     | 6 Dec 2026  | the landlord plan: £30 a home a month by saved card, 12 months, visits with the paid fee, and booking within a limit     |
| 26     | 12 Dec 2026 | the landlord plan stays priced per home: £5 more for each let room after the first, a home keeps its joined price        |
| 150    | 6 Dec 2026  | a manager kept as a landlord joins and pays as one; one monthly bill is not built                                        |
| 150    | 10 Dec 2026 | the desk knows a landlord writing from their own number and answers from their record; let-home work is a repair         |

Answer 140 (24 Nov 2026) lets the desk state a customer's quote's two prices and its Fixed-price guarantee line as
facts of it. On 7 Dec 2026 the founder dropped the Fixed-price guarantee from prices, so no new quote carries that line or the second price (the total with it)
(a quote paid with it before the drop keeps it) and the desk has no line to name. The ruling stays as signed in `docs/rulings.md`, with its 24 Nov revision marked superseded for the guarantee line and the second price (table above), and
it still holds for any guarantee the desk would otherwise invent: the desk treats any "Fixed-price guarantee" wording
as an unapproved guarantee.

No answer in the record says a low-confidence call goes to Ben: the build raised that card itself
(the `low_confidence` escalation in `packages/contracts`). Its revision is noted under answer 255, the
nearest answer on what follows a call.

The six call set-up notes of 24 Nov 2026 all sit under answer 250, the answer that holds the bridge's
details (the whisper, the recording, the business number). Its whisper detail and the one-key accept
that superseded it for the first release (the table above) are both replaced for the office by the
first note, and the recorded-call notice of PRD requirement 6 and TECHNICAL-DECISIONS.md decision 11 by
the second. No answer in the record says what happens when a customer rings her handyman, rings back
after the office rang her, or rings an office already on a call: the build set those itself, so their
notes sit under answer 250 as the nearest answer on calls. They are below every line in the
classification table, so no line number there moved.

The messaging round 2 clarifications are retained after answer 281 under their corresponding answers 276, 277 and 279. Their earlier local numbering (271–273) is preserved in historical references only. No personal data was added.
