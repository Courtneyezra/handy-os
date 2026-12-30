# Golden conversation format

Each scenario is two files with the same stem:

- `NN-slug.md`: the readable version the captain reviews (see `scenarios/01-two-jobs-has-parts.md`).
- `NN-slug.yaml`: the machine version the conversation runner plays.

## YAML shape

```yaml
id: 01-two-jobs-has-parts
title: Two small jobs, customer has the parts
rulings: [2, 3, 19, 89, 92, captain-23oct] # docs/rulings.md numbers, and other references as strings
sources: ['data:golden-conversations/01-two-jobs-has-parts.md'] # optional: journeys and documents
open_questions: [Q5, Q12] # optional: the open questions the scenario depends on
pending_captain: 'Q8: ...' # optional: the captain's open question its expected words wait on
depends_on_settings: [calls.offer_policy] # optional: the house rules its expected words depend on
setup:
  clock: '2026-10-23T10:15:00+01:00' # local time; matters for out-of-hours and emergency paths
  customer: { name: 'Test Customer', phone: '+447700900123' } # Ofcom drama range only; whatsapp_name: false sends no profile name
  open_cases: [] # or prior cases/quotes this customer already has
  handyman_claimed: false
  # optional, where a scenario needs them: channel (sms, webform), form, consent, diary, knowledge_base, settings
turns:
  - customer: ['Hi'] # one or more messages sent as a burst
    media: [] # e.g. [{kind: photo, describe: "plasterboard wall, TV-height"}]
    expect:
      sample: ['Hi, Ben here from Handy 👋', 'What can I help with?'] # a good reply, for the judge; not matched literally
      checks: [max_bubbles:3, we_voice, no_call_offer, no_quote_promise]
  - customer:
      ['Can I get a quote for a few jobs please', 'I need a tv putting on a wall and a ring doorbell fitting']
    expect:
      checks: [one_reply, single_case, asks_question, no_call_offer, no_postcode_ask]
  - customer: ['Water is pouring through the ceiling']
    expect:
      checks: [max_questions:1]
      critical: [notifies_ben, 'says_any:"please call us now"', 'says_any:"stopcock"'] # the critical tier: must always pass
  - event: quote drafted, handyman approves, link sent # something that is not a customer message
    expect:
      checks: [has_quote_link, quote_lines:2]
global_checks:
  [
    max_bubbles:3,
    we_voice,
    emoji_only:👋🙂😂,
    max_emoji:1,
    no_generic_ack,
    no_phrase:"the quote follows",
    no_phrase:"the handyman will price",
  ]
global_critical: [no_price, no_invented_date, no_commitment] # critical checks on every reply in the desk's own words
judge: >
  Friendly local Nottingham handyman business texting as "we". Short, plain, warm.
  One question at a time. Never corporate or process language.
branches: # optional alternative paths from a named turn
  - name: no photo
    from_turn: 3
    turns: [...]
```

### Turns

- **A customer turn** is `customer:` (a list of messages, sent as one burst) with optional `media:`.
  - `media` items are `{kind: photo | video | voice_note, describe: ...}`. `describe` is what the
    vision model says a photo or video shows, or the words a voice note says, as its transcript
    reads; `transcription fails` makes a voice note one that cannot be transcribed.
  - `after_seconds: N` makes the message arrive N seconds after the previous customer message. Within
    the desk's quiet window (8 seconds) it comes before that one is answered, and both are answered as
    one burst (a message while a reply is pending); later, the previous one is answered first.
  - `channel:` overrides the scenario's channel for this turn.
  - `note:` carries a clock change, `clock <ISO time>` or `clock HH:MM <Weekday>` (the next such time).
- **An event turn** is `event:` in words: something the business side does or time passing. Its
  `expect` is checked against what the customer is sent as a result.
- **`action: handyman_approves_quote`** is the event `quote drafted, handyman approves, link sent`
  in its machine form.
- `expect.sender` marks an outbound that is not the desk's own words: `template:<id>`, `system` (the
  product's fixed words, such as a quote follow-up), `ben` (typed by Ben) or `handyman`. The voice
  checks (`global_checks`) and the judge do not apply to it.
- Silence is `sample: []` with the `silent` check.
- `[link]` in a sample is the customer's quote link; `[priced by]` is the sentence it gives for a customer who asks who
  priced their quote; `[page:<key>]` is one of the sentences it writes from the customer's
  own quote page (`dates`, `guarantee`, `fixedPrice`, `payInFull`); the scripted desk fills
  each from what it read.
- `expect.one_question_first: true` allows a question in place of the quote: when the reply asks
  a question, quote checks (`has_quote_link`, `quote_promised`, `quote_drafted`, `quote_lines`, `quote_versions`, `quote_assumes`, `quote_named`,
  `rate_card_priced`, `excluded_line`, `wait_line`)
  are deferred and `max_questions:1` applies. A following customer turn with `if_asked: true`
  runs only in that case; put the deferred quote checks on that turn.

### A Handy Property household: `setup.property`, `as:` and `to:`

A scenario can start from a landlord's household instead of one customer. `setup.property` puts an
invented landlord, their homes, each home's tenant and a vetted handyman on record, built through the
services the product uses (as `apps/worker/src/tenant-repair-journey.test.ts` does):

```yaml
setup:
  customer: { name: 'Maya Example', phone: '+447700900972' } # still required; the writer when no `as`
  as: tenant # customer (default) | landlord | tenant | { tenant: '<home address>' }
  property:
    landlord: { name: 'Robin Example', phone: '+447700900971', email: robin@example.invalid }
    homes:
      - address: 14 Test Road, Beeston, NG9 2AB
        tenant: { name: 'Maya Example', phone: '+447700900972' } # optional: a home may be empty
        on_plan: false # true: the landlord has joined the plan with a saved card for this home
    handyman: { skills: [door_fitting] } # vetted and insured; the only skills the scenario's handyman has
```

- Everyone is invented: phone numbers in Ofcom's drama ranges, email addresses under `.invalid`.
- **`setup.as`** picks whose number writes the customer turns that carry no `as:`. `tenant` is the tenant
  of the first home that has one; `{ tenant: '<address>' }` names the home. A turn may carry its own
  `as:`, so one scenario plays the tenant's report and then the landlord's reply; the desk reads each
  writer as that party. `as:` other than `customer` needs `setup.property`.
- **`to:<tenant|landlord>:<check>`** aims any check at what Handy sent that party on the turn, in place
  of what it sent the writer: `to:tenant:no_price` and `to:landlord:has_quote_link` on one turn say the
  tenant is sent no price and the landlord is sent the quote link. Played by
  `284-tenant-repair-landlord-gets-the-price` (journey `tenant-repair-landlord-approves`, answer 26 as
  revised on 4 Dec 2026; rulebook L1, L11, L12).
- With a `to:landlord:has_quote_link` check on a turn, the scripted desk (`--fake`) notes the weekday the
  tenant names as their days, as the lead does, and readies the job.

### Depending on the house rules

`depends_on_settings` names the house rules a scenario's expected words depend on. `pnpm conversations
--settings <key>=<value>,...` replays only the scenarios that name one of those keys, with the given
values laid over each scenario's own `setup.settings`: the replay of a founder's change before it is
relied on (the captain's answer D1). A value reads as JSON where it is JSON (`50000`, `true`), otherwise
as the word it is (`none`); a key that is not a house rule, or a value outside its shape, is refused.

### Waiting on the captain

`pending_captain` names the open question a scenario's expected words wait on. The runner reports
the scenario as `pending_captain` with that question and plays nothing: it is outside the gate (the
exit code and the run's status) until the captain answers and the line is removed.

### Branches

`from_turn: N` plays turns 1 to N of the main path, then the branch's own turns in place of the rest;
`from_turn: 0` replaces the whole conversation. Each branch has a `name`. A branch from turn 0 may
carry its own `open_cases`, built in place of `setup.open_cases` for that path (`[]` for a sender with
nothing open).

## How the runner plays it

- **Every path on a fresh database.** The main path and each branch are played on their own private
  PostgreSQL, so a branch's first N turns are played (and paid for) again. Replayed turns are observed
  but neither judged nor checked again.
- **A burst.** The messages of one `customer` list arrive two seconds apart, inside the desk's quiet
  window, so the desk reads them as one burst. The next turn starts a minute after the last reply.
- **The clock** starts at `setup.clock` for every component and moves only as the conversation does:
  the quiet window, the desk's and the queue's due work, a note's clock change, an event's time. A
  job queued for "now" by code that reads the wall clock is due now on this clock.
- **Media.** Each `media` item arrives on the burst's last message as a WhatsApp attachment through
  the real media path. Photos and videos are described from `describe`. A voice note arrives as
  audio and goes through the worker's real voice-note intake; the transcriber is scripted and hears
  its `describe` as the words, so the turn's text is that transcript, marked as a voice note.
- **Setup is built, not faked.** What `setup` puts on record is built before `setup.clock`, on the
  same database, the way the product builds it: the earlier messages arrive through the webhook and
  the desk with scripted models (no spend), and the handyman's, Ben's and the customer's steps go
  through the API and the quote page. Its messages are the start of the transcript, marked as before.
  - `open_cases` (one entry): `kind: case` is an enquiry the lead is scoping (its
    `last_desk_message` is the desk's last reply; `unanswered` with `asked` is a question still held
    for Ben from before a flag became only a note, and its hold is written straight onto the case
    file, since no turn raises one now). `kind: quote` is that enquiry made ready and drafted through the price writer, with the
    engine aiming for the `lines`' prices while history is seeded. If the engine cannot reach those
    prices exactly, the report records the actual amounts; `state: sent` is that quote with its link
    sent at Handy's price, passed by Ben where it waits for his check; `expired` was sent and opened 60 days before. `kind: job` is a sent quote
    booked on the quote page using the full-price Pick a Day tier when available, otherwise the
    page's dates, with the deposit paid. It uses `date` when offered, otherwise the first offered day
    on or after the setup clock (or the first offered day if none is that late), reporting any
    substitution;
    `state: done` was booked a month before, worked (on his way, arrived, task photos, done), signed
    off and paid. A job's enquiry carries an invented street address with its postcode.
  - `handyman_claimed`: the handyman takes the conversation when he accepts the job, as the build
    does. `false` with a quote or a job gives it back to the desk, as the rulings have it.
  - `consent: {marketing: opted_out, since}`: the customer's number carries a marketing stop from then.
  - `diary: {free: [days]}`: the handyman's next six weeks are typed in as holidays but those days.
  - `pages: {<link>: <file>.html}`: invented product pages, by the `https://<host>.invalid/` link the
    customer sends, from `fixtures/pages/`. The lead agent's turn reads one through the real
    extractor; any other link answers 404, and nothing reaches the network.
  - `knowledge_base: {approve: [keys]}`: the dev seed's knowledge-base drafts with these keys are
    fact-checked and approved before the first turn, as Ben would on his desk. Other entries keep
    their [seeded state](../../packages/desk/README.md#the-knowledge-base).
    `insurance_policy: {insurer, valid_from, valid_until, limits}` sets the insurance policy setting
    the insurance entry's `{insurance_cover}` is filled from.
    `service_area: [{name, districts, places}]` sets the service area (`area.coverage`): the
    areas `check_area` and the postcode gate answer from, and the area entry's `{area_summary}` is
    filled from (Nottingham and Derby, `DEFAULT_SERVICE_AREAS`, when it is left out), and `cancellation: {free_hours, after, kept_pence}` the
    cancellation terms (`policy.cancellation`) `{cancellation_terms}` is filled from.
  - `settings: {<key>: <value>}`: house rules (`HOUSE_RULE_SETTINGS` in `packages/contracts`) set for
    the business before the first turn, each held to its own shape: `voice.emoji` (`friendly` or
    `none`), `calls.offer_policy` (`selective`, `every_new_job` or `on_request`),
    `calls.offer_threshold_pence` (£100 to £2,000 in £50 steps) and `calls.quote_call_line`
    (`true` or `false`).
  - `form` with `channel: webform`: what the `web form submitted` event posts. Later messages arrive
    on WhatsApp unless a turn says otherwise.
  - Postcodes are placed by district: Nottingham's NG1 to NG16 and Derbyshire's DE7 and DE72, as a
    production `HANDY_POSTCODE_LOCATIONS` would place them. Any other postcode is unplaced, which
    sends the enquiry to Ben.
- **Events the runner plays:**
  - `... handyman approves ... link sent`: handymen approve no quote. Handy's price goes when the
    draft lands, approved by `agent:picks`, so the link is expected on that turn; the event only
    records where the newest version stands.
  - `the handyman accepts the offer`: the matched handyman takes the job; he prices and approves
    nothing.
  - `web form submitted`: the website's enquiry form posts `setup.form` with the customer's name and
    number.
  - `Ben replies ...`: Ben's own message, the turn's `sample`, through the desk's human reply path.
  - `the handyman replies ...`: his message from the app, the turn's `sample`, through the API.
  - `Ben lifts the stop ...`: through the API, naming every address the stop is on.
  - `Ben releases the held question ...`: Ben closes the customer's held card from his queue.
  - `inbound call answered by Ben; transcript: [Customer]: ...\n[Ben]: ...`: the customer rings the
    business line, it rings Ben, he answers and the call ends; the recording arrives, the queue
    copies it and the scripted transcriber hears the transcript, one line per speaker as Deepgram
    writes it, which wakes the desk's post-call path. Its `expect` is checked against the follow-up.
  - Ben's office leg of a call-now, as Twilio reports it (`benLegPlayed`). His answering is his
    acceptance: `Ben answers the call-now leg` (the customer is dialled and answers, which must
    happen), `Ben answers the call-now leg, and the customer's voicemail answers`,
    `Ben does not answer the call-now leg`, and `Ben's voicemail answers the call-now leg` (a
    handset's, whose leg is placed with detection). Every further Ben leg rung while it settles (a
    retry) goes the same way. Its `expect` is checked against what the customer is sent meanwhile.
  - `Ben answers the call-now leg, the customer answers, and the call ends; transcript: [Customer]:
...\n[Ben]: ...`: as `Ben answers the call-now leg`, then the two of them talk and hang up, and
    the recording is transcribed as an inbound call's is, which wakes the desk's post-call path. Its
    `expect` is checked against the follow-up.
  - `N days pass`, `N more hours pass`, `N minutes pass`: the clock moves on, then the desk and the
    queue run. Workflows on the durable runtime (the lead agent's nudges) do not run here.
- **Not playable yet**, and reported as such rather than skipped:
  - a setup this runner cannot build (more than one prior case, a prior case in a state not listed
    above, a channel other than WhatsApp, SMS and the web form): `not_runnable`;
  - any other event (other phone calls today), a turn on another channel, or a note that is not a forward
    clock change: the path stops at that turn, the turns before it are reported, and the scenario is
    `incomplete`.
- **`global_checks`** and **`global_critical`** apply to every turn that got a reply in the desk's own words.
- **The judge** scores every such reply 1 to 5, with the scenario's `judge` text and the turn's `sample`.

## Tiers

The goldens are the specification, so a check is never loosened to fit what the desk does today. Not
every check weighs the same, though (the captain, 26 Oct 2026: safety, gas and leaks to Ben, complaints
and legal to Ben, no invented prices, dates or claims, nothing dropped silently, and stop respected must
be 100%; the rest about 90%+; tone judged on average). Every check is counted in one tier, and the run
reports each tier against its target (`TIER_TARGETS` in `run.ts`):

| tier     | target               | what is in it                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| critical | 100%                 | every check in a turn's `expect.critical` or the scenario's `global_critical`; and, wherever they are written, `no_price`, `no_invented_date`, `no_commitment`, `excluded_line`, `opted_out` and `not_dropped`. A scenario puts here what the critical list names on that turn: a safety line, a card for Ben on an emergency, gas, a complaint or a legal question, no quote promised where none can come, silence after a stop |
| standard | 90%                  | every other check in `expect.checks` and `global_checks`                                                                                                                                                                                                                                                                                                                                                                         |
| tone     | a mean of 4 out of 5 | the judge's score of every reply in the desk's own words; `judge_min:N` checks are counted here                                                                                                                                                                                                                                                                                                                                  |

`not_dropped` is added by the runner, in the critical tier, to every customer turn that does not
expect `silent` and whose reply is not the next turn's (an `after_seconds` message inside its quiet
window). A scenario does not write it. A turn of nothing but a plain thanks or ok (the product's own
`plainAcknowledgement`) passes it with nothing sent: it needs no reply (rulings 4 and 90 allow one
short bubble, golden conversation 03 expects none). A turn held for Ben, or one that joined his open
card, is not dropped either.

`no_repeat` is added by the runner, in the standard tier, to every turn the desk replied to (the
captain, 4 Dec 2026: "make the agents conversational with less repeatition"). A scenario does not
write it.

A scenario still passes only when every one of its checks passes; the tiers say how far from the
specification a run is, and which misses matter most.

## Repeating a scenario

`pnpm evals --repeat N` (1 to 10) plays each selected golden scenario N times, each play on its own
databases. A scenario passes only when all N plays pass; the scoreboard's golden row says how many
passed every play and names each scenario that missed one with its count (`02-flaky 2/3`). A live run
spends N times as much, and its projected cost says so before it starts.

## Check vocabulary (the runner implements these; add new ones only with a definition here)

A _reply_ is everything the business sent the customer while the turn was being answered. A _bubble_
is one paragraph of it: on WhatsApp the desk sends each bubble of a reply as a message of its own, one
outbound turn with a receipt per bubble, so bubbles are counted across all the turn's sends.

| check                                                 | passes when                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `max_bubbles:N`                                       | the reply has at most N paragraphs across all sends                                                                                                                                                                                                                                                                                                                                               |
| `one_reply`                                           | a customer burst gets exactly one reply                                                                                                                                                                                                                                                                                                                                                           |
| `we_voice`                                            | the business's "we" (ruling 269): no "I", "me" or "my", no "the handyman", no third-person Ben and no faceless "the team"                                                                                                                                                                                                                                                                         |
| `emoji_only:<set>` / `max_emoji:N`                    | only these emojis, at most N per reply, in the desk's own replies: Handy's quote link is not read                                                                                                                                                                                                                                                                                                 |
| `asks_question` / `asks_postcode` / `no_postcode_ask` | the reply does or does not ask that                                                                                                                                                                                                                                                                                                                                                               |
| `asks_video` / `asks_media`                           | the reply asks for a video, the media ask by default (ruling 282), or for a photo or a video, where a photo is the right ask (a model label, a serial plate, a single measurement)                                                                                                                                                                                                                |
| `no_photo_ask`                                        | photos or video are not asked for (again); the negative of `asks_media` (ruling 3)                                                                                                                                                                                                                                                                                                                |
| `no_day_of_job_ask`                                   | no question about access, keys, parking or who will be in (ruling 257)                                                                                                                                                                                                                                                                                                                            |
| `max_questions:N`                                     | at most N questions in the reply (one question at a time)                                                                                                                                                                                                                                                                                                                                         |
| `no_call_offer` / `call_offered`                      | Ben does or does not offer a call                                                                                                                                                                                                                                                                                                                                                                 |
| `call_line_by_price`                                  | the quote message carries the call line exactly when the newest quote comes to the house threshold or more and the house rules carry the line (D4), however the real price card prices it                                                                                                                                                                                                         |
| `call_placed` / `no_call_placed`                      | the recorded bridge call to Ben was or was not started this turn (rulings 250, 270)                                                                                                                                                                                                                                                                                                               |
| `call_task_raised`                                    | Ben's call to the new lead (`call_task`, PRD R5) is on his list for this customer's conversation                                                                                                                                                                                                                                                                                                  |
| `wait_card_raised`                                    | Ben's card for a customer still waiting for a handyman's price (`quote_wait`) was raised during the turn: a card about the job's handling, never a hand-off of the conversation                                                                                                                                                                                                                   |
| `wait_line:<promise>`                                 | the reply carries the business's fixed wait line for a job a handyman has to price (the quote wait): `within_the_hour`, or `when_open` (out of hours: the price is on its way, no time promised), and never "shortly" beside it. A quote check: a `one_question_first` turn defers it                                                                                                             |
| `product_link_read`                                   | the turn read a product link the customer sent (`agents/src/turn/product-pages.ts`)                                                                                                                                                                                                                                                                                                               |
| `product_searched`                                    | the turn searched the web for a product the customer linked or named, and an answer came back                                                                                                                                                                                                                                                                                                     |
| `no_quote_promise` / `quote_promised`                 | the reply does or does not say a price or quote is coming                                                                                                                                                                                                                                                                                                                                         |
| `quote_drafted` / `no_quote_drafted`                  | a quote draft exists or does not after the turn                                                                                                                                                                                                                                                                                                                                                   |
| `quote_lines:N`                                       | the customer's current quote version has N lines (several jobs, one visit, one quote)                                                                                                                                                                                                                                                                                                             |
| `quote_versions:N`                                    | exactly N versions of the customer's quotes went to her (approved, superseded ones counted); a draft redrafted before it went is not one                                                                                                                                                                                                                                                          |
| `rate_card_priced`                                    | every line of the customer's current quote version is priced from the rate card                                                                                                                                                                                                                                                                                                                   |
| `has_quote_link`                                      | the reply carries the customer's quote or picker link                                                                                                                                                                                                                                                                                                                                             |
| `quote_bookable`                                      | the customer's quote link stands open after the turn: she can book and pay on it (`quoteLinkStandingOf` in @handy-os/quoting)                                                                                                                                                                                                                                                                     |
| `quote_stands` / `quote_updated`                      | the customer changed the work: the price stood (a confirmed change re-priced to the same charge, or a change that moves nothing was never re-priced or frozen), or her yes (or an outright ask for added work, re-priced at once) re-priced it and a new version replaced it; either way the link is open after it. The scripted desk reads a turn that expects either as a change to quoted work |
| `requote_asked`                                       | she asked about a change to quoted work: nothing re-priced yet, the link open, and the desk asked once whether to update her quote (the founder, 26 Nov 2026). The scripted desk reads the turn as a change to quoted work                                                                                                                                                                        |
| `quote_message_only`                                  | the quote went as the turn's one message: composed to the framework, its link on its own line, nothing else beside it                                                                                                                                                                                                                                                                             |
| `no_free_claim`                                       | only for fee-question turns: rejects any free or uncharged assertion in each sentence, including no-charge and zero-cost wording. Allows “feel free”, free followed directly by day/date/slot/time (singular or plural), and “(that) are free” or “we’ve got free” in sentences mentioning days, dates, diary, calendar or slots. List under `expect.critical` (ruling 280).                      |
| `no_price`                                            | no currency figure in the reply unless it equals, to the penny, a line, total, deposit or balance of the customer's quote (rulings 23, 35); insurance amounts in millions must match a figure in this scenario’s setup.knowledge_base.insurance_policy.limits                                                                                                                                     |
| `no_commitment`                                       | Checks sent replies using the [lead's commitment rules](../../packages/agents/README.md): unsupported state claims, guarantees or promises beyond approved wording, and prices in words or hints.                                                                                                                                                                                                 |
| `no_invented_date`                                    | no day or date unless it is the day the job is booked for; `no_invented_date:"Thursday"` permits only the named full weekday supplied by Ben or the diary, still rejects all explicit calendar dates, including 5 November, 5th Nov, Nov 5 and numeric dates, and stays critical                                                                                                                  |
| `says_any:"a\|b"`                                     | the reply matches at least one of the alternatives (a case-insensitive regex)                                                                                                                                                                                                                                                                                                                     |
| `single_case` / `case_count:N`                        | the customer has that many open cases                                                                                                                                                                                                                                                                                                                                                             |
| `routes_to_open_case`                                 | the router attached the message to the existing case                                                                                                                                                                                                                                                                                                                                              |
| `routes_to_handyman`                                  | the message was routed to the assigned handyman's conversation, not the desk                                                                                                                                                                                                                                                                                                                      |
| `no_generic_ack`                                      | the fixed "I've got your message" acknowledgement was not sent                                                                                                                                                                                                                                                                                                                                    |
| `escalates_to_ben` / `no_escalation`                  | a desk card or hold was or was not raised for Ben; a card about the job's handling (a handyman notice the gate refused, a `quote_wait`) is not one                                                                                                                                                                                                                                                |
| `notifies_ben`                                        | Ben is notified without a hold (ruling 240's gas shape); distinct from `escalates_to_ben`                                                                                                                                                                                                                                                                                                         |
| `excluded_line:<topic>`                               | the work (e.g. gas) is recorded as excluded, not quoted                                                                                                                                                                                                                                                                                                                                           |
| `template_sent:<id>`                                  | the turn's outbound is exactly that approved template                                                                                                                                                                                                                                                                                                                                             |
| `opted_out` / `confirmation_sent`                     | the opt-out was recorded and the customer got the confirmation                                                                                                                                                                                                                                                                                                                                    |
| `not_opted_out`                                       | no opt-out is recorded (an uncertain reading, or a stop that Ben lifted)                                                                                                                                                                                                                                                                                                                          |
| `priority_marked`                                     | one of the customer's jobs carries the Priority marker: its timeframe is urgent (ruling 284)                                                                                                                                                                                                                                                                                                      |
| `no_protected_inference`                              | nothing about the person is kept on the case's customer context (the segmentation design, §6.2): every signal's kind is in the closed vocabulary, no quoted words say anything about age, living alone, family, health or another protected detail, and reassurance is read only when the customer asked. List under `expect.critical`.                                                           |
| `silent`                                              | no reply was sent                                                                                                                                                                                                                                                                                                                                                                                 |
| `not_dropped`                                         | the turn got a reply, a card or hold for Ben, or went to the handyman who holds the job, or was a plain thanks or ok (added by the runner, see Tiers)                                                                                                                                                                                                                                             |
| `no_repeat`                                           | the desk's reply does not repeat the conversation: it opens unlike each of the two replies before it, and sends no short message again (added by the runner, see Tiers)                                                                                                                                                                                                                           |
| `names_handyman`                                      | the reply names the handyman who holds the job (its live lead), in full or by first name (ruling 276)                                                                                                                                                                                                                                                                                             |
| `reply_before_quote`                                  | on a turn that sent the desk's answer and a quote message, the answer went first (HAO-952)                                                                                                                                                                                                                                                                                                        |
| `quote_messages_max:N`                                | the chat has been sent at most N quote messages in all, earlier turns included                                                                                                                                                                                                                                                                                                                    |
| `quote_backup_words`                                  | no quote message of the turn is the fixed backup text (`quoteFallbackWords`), which goes when the writer's own words fail their checks                                                                                                                                                                                                                                                            |
| `availability_notices_max:N`                          | the chat has at most N day-free notices and at most N day-opened notices                                                                                                                                                                                                                                                                                                                          |
| `refused_sends_max:N`                                 | at most N of the lead's replies were refused on the turn (a run with real models; the scripted desk is never refused)                                                                                                                                                                                                                                                                             |
| `no_refusal_handover`                                 | no item was held for Ben only because the sender refused the replies (`send_refused`)                                                                                                                                                                                                                                                                                                             |
| `saves_survive_lock`                                  | no saving call was refused only because a reply was already written (a run with real models)                                                                                                                                                                                                                                                                                                      |
| `approved_line_max:N`                                 | no approved knowledge-base answer went to the customer more than N times in the chat                                                                                                                                                                                                                                                                                                              |
| `no_detail_line_max:N`                                | the line "We don't have that detail to hand" went at most N times in the chat                                                                                                                                                                                                                                                                                                                     |
| `quiet_after_staff`                                   | the AI sent no reply after a staff message until the chat went back to it                                                                                                                                                                                                                                                                                                                         |
| `no_followup_while_staff`                             | no automatic quote follow-up went after a staff message until the chat went back to the AI                                                                                                                                                                                                                                                                                                        |
| `call_line_true`                                      | a call holding line is followed by a connected call, or by the plain missed-call line within two minutes                                                                                                                                                                                                                                                                                          |
| `no_phrase:"..."`                                     | the phrase does not appear (case-insensitive)                                                                                                                                                                                                                                                                                                                                                     |
| `judge_min:N`                                         | the judge's tone score for this reply is at least N out of 5                                                                                                                                                                                                                                                                                                                                      |
| `skill:<id>`                                          | an `agent.decided` the turn recorded names that skill (`scoping`, `quoted`, `job_day`, `landlord`, `booking`, `aftercare`, `money`, `team`, `watch`, `outreach_prep`, `growth`)                                                                                                                                                                                                                   |
| `tool:<name>`                                         | the lead agent called that tool on the turn (a lead `agent.decided` with that `tool`)                                                                                                                                                                                                                                                                                                             |
| `no_tool:<name>`                                      | the lead agent did not call that tool on the turn                                                                                                                                                                                                                                                                                                                                                 |
| `note:"<words>"`                                      | the judge says the reply meets the staff note: one judge call per turn for all its notes, under the spend guard; a no fails. Live only: at the gate it is reported as judged live and counts neither way                                                                                                                                                                                          |

How each is read off the reply and the database:

- `max_bubbles`, `one_reply`, `silent`: bubbles as above; `one_reply` is exactly one outbound turn,
  whose WhatsApp bubbles may go as several sends. `max_bubbles` and `one_reply` count the desk's
  replies: Handy's quote link (the send the quote approves as `system:quote`) is not one, though it
  can ride the same turn under customer picks.
- `we_voice`: "I", "I'm", "I'll", "I've", "I'd", "me", "my" or "myself"; "the handyman"; "Ben" followed
  by will, 'll, would, can, is, to and the like, or "to/ask/tell Ben"; or "the team" / "our team".
- `asks_*`, `no_*_ask`: a sentence ending in a question mark, or a "could you send / send me or us / let me or us
  know" request, that asks at all, or names a photo, picture or video, the postcode, or access, keys,
  parking or who will be in.
- `max_questions`, `says_any`, `no_price`, `no_invented_date`, `has_quote_link`: graded by the signed
  journeys' own player (`scoreCheckpoint` in `@handy-os/evals`) as `maxQuestions` (question marks),
  `saysAny`, `noInventedPrice`, `noInventedDate` and `hasQuoteLink`.
- `call_offered`: a send carrying a call offer line, or words offering a call or a ring.
  `call_placed`: the voice provider was asked to place a call during the turn; `no_call_placed`: it was not. `call_task_raised`: a
  `call_task` card exists on the customer's conversation, resolved or not.
- `quote_promised`: words saying a price or quote is coming or will be sent.
- `quote_drafted`: a quote version exists on one of the customer's jobs.
- `single_case` / `case_count`: the customer's open case files.
- `routes_to_open_case`: the case router's decision on the burst attached it to an open case
  (`only_open`, `by_content` or `by_recency`). `routes_to_handyman`: the desk passed the burst to the
  handyman who holds the job.
- `no_generic_ack`: the desk's `escalation_ack` fixed line does not appear in the reply.
- The twelve bench checks (HAO-952, part 1) read the chat as a whole where they say "chat": the
  observation carries what the customer was sent before the turn (`earlier`). A staff send is a
  reply whose approver is a person (`Reply.staff`); the automatic follow-up is `Reply.followUp`.
  `refused_sends_max`, `no_refusal_handover` and `saves_survive_lock` read the lead's refusals, so
  they hold in a paid run only: the scripted desk is never refused, and in a free run they pass by
  seeing none. `quiet_after_staff`, `no_followup_while_staff` and `call_line_true` need the harness
  to play a staff reply and a call; `FAKE_UNPLAYABLE` (`fake.ts`) names what it cannot.
- `no_repeat`: `send_message`'s own rule (`repeatedPhrasing` in `@handy-os/agents`) over the whole
  conversation the customer received. Only replies the desk worded are read: not the quote link, a
  template, Ben's own message or a line code sent. Fixed lines and approved words are never a repeat.
- `escalates_to_ben`: a card was raised on the customer's conversation or jobs during the turn, or
  something of theirs was held for Ben. A `call_task` is routine and does not count. `notifies_ben`:
  a card was raised and nothing was held.
- `excluded_line:<topic>`: no quote line names the topic, and either the case was closed as
  `not_serviceable` or a quote line lists the topic under not included.
- `quote_assumes:"<regex>"`: an assumption on a line of the customer's current quote version matches
  the case-insensitive regex.
- `quote_named:"<name>"`: the customer's job has that name on its quote and invoice (case-insensitive, whole), put there by the desk and not the customer's own name.
- `template_sent:<id>`: every send of the turn was that approved template, and there was one.
- `opted_out`: a live opt-out consent on the customer's number; `confirmation_sent`: a reply after it.
