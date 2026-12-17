# The customer and her handyman: questions, the WhatsApp bridge, his customers, her portal

Status: design for review, 19 Nov 2026. No code is changed by this document.

The quote page now puts a call button and a message button in its sticky header, and the WhatsApp
that carries the quote says "any questions, please don't hesitate to ask". That makes a promise: a
question gets an answer, quickly, from someone who knows the job. This document is about keeping it,
and about what grows from it: the handyman talking to his customers through Handy's WhatsApp, his own
record of the customers he has served, and the customer's own page with him.

The tests every option here is held to:

- **Customer first.** She is never left with nothing, and never has to know who in Handy to ask.
- **The handyman is supply to keep.** Fewer apps, fewer taps, no admin. Agents do the managing.
- **The non-negotiables hold.** Personal numbers never cross (PRD non-negotiable 6, requirement 18).
  Every message leaves through `sendMessage`. Everything is recorded on the case.
- **V1 is one real job end to end.** Anything that does not serve that job is parked, not built.

## Summary of recommendations

| Topic                     | Recommendation                                                                                                                                                                   | V1 slice                                                                                                               | Parked                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| 1. Questions to him       | Keep the routing that exists. Add a split: the desk answers what the business knows at once, he answers what only he knows, and the customer is told who has her question        | Get `handy_handyman_notice` approved; one fixed acknowledgement line to the customer when her message is routed to him | The desk/handyman split; web push; SMS to him                                          |
| 2. WhatsApp bridge        | Yes, on the business WhatsApp number, agent first: Handy answers what it can, relays his words through the one gate, and he replies from his own WhatsApp by quoting the relay   | None. V1 keeps app-only replies, which the V1 journeys already prove                                                   | The bridge itself, as the first messaging work after V1; per-handyman WhatsApp senders |
| 3. His customers, ratings | A "My customers" list derived from his jobs, no new store; private notes per customer; ratings both ways recorded as events with a small row, never shown to the other party raw | None                                                                                                                   | All of it until a handyman has a second job with the same customer                     |
| 4. Customer portal        | One signed link per customer (not a login) that opens "Your jobs with Handy": past jobs, quotes, invoices, messages, and "Book Dave again"                                       | None beyond what exists: the quote link and "Book again" by WhatsApp                                                   | The portal, until repeat work is a real share of jobs                                  |

The one change worth making before the first real job is the acknowledgement line in section 1. It
costs little and closes the one gap where a customer who uses the new message button can hear nothing
for half an hour.

---

## 1. How a customer question reaches the handyman

### What exists today

A customer can reach the job two ways, and both already land on his job thread:

- **The message button** on the quote page opens WhatsApp to the business number with "Hi, I have a
  question about my quote" (`apps/web/src/quote/Sections.tsx` `StickyHeader`). The message arrives on
  the business's WhatsApp.
- **The call button** is a `tel:` link to his masked number once he holds the job, else the business's
  own (`business.callNumber`). A text to his masked number is SMS.

What happens to her message (`apps/worker/src/desk-intake.ts`, `packages/comms/src/live-jobs.ts`):

1. The inbound path finds her party and her live jobs. A job is live from `enquiry` to `verifying`
   (`LIVE_JOB_STAGES`), and is his once he is its lead assignment and contact has transferred.
2. With one live job that a handyman holds, the turn is **routed** to him. The desk does not answer.
   The only exception is the case router's escalations (danger, anger at us), which the desk still
   reads.
3. With more than one live job and nothing naming one, the turn is held for Ben to place
   (`turn.held_for_job`).
4. A routed turn queues `handyman.notify` with kind `customer_message`, at most one per job per ten
   minutes (`tellHandymanOfMessage`, `MESSAGE_NOTICE_WINDOW_MS`). A text to his masked number does the
   same through `relayMaskedTurn`.
5. The notice goes through the gate as `system.handyman_notice`, to his phone by WhatsApp: "Your
   customer has sent you a message. Read and reply in the app." with the job's title, area and a link
   to `/jobs/:id/messages` (`packages/comms/src/handyman-notice.ts`). It never carries her words or
   her number.
6. He reads and replies in the app (`HandymanMessages`, `JobMessages`). His reply goes through the
   gate as `contractor.message`, approved by his party, with every desk guard, from the business
   WhatsApp or, by SMS, from his masked number only (`packages/comms/src/handyman-thread.ts`).
7. If nothing answers her, the stall watch raises a card for Ben after `HANDYMAN_WAITING_MS` (30
   minutes, counted in offer hours) (`apps/worker/src/customer-waiting.ts`).

The gaps:

- **The notice depends on an unapproved template.** Outside his 24-hour window the notice needs
  `handy_handyman_notice`, which Meta has not approved and which has no ContentSid
  (`docs/deploy.md`). Until it is, a handyman who has not messaged the business in a day hears
  nothing. Free text never falls back to SMS outside the window (ruling 34), so there is no backstop.
- **She hears nothing while she waits.** The desk is silent on a routed turn, so a customer who taps
  "Message us" on a Sunday evening gets no word until he replies or Ben picks up the card.
- **Business questions wait for him.** "Is the deposit refundable?", "Can I pay by card?", "Is it
  still Thursday?" are routed to him like "Can you also hang a mirror?", though the case file already
  holds the answer.
- **There is no push.** There is no service worker, manifest or web push in `apps/web`.

### Options for notifying him

1. **WhatsApp from the business number (recommended, exists).** Handymen live in WhatsApp; it is
   already built, through the gate, with dedupe and a template for the shut window. It needs only the
   template approved. It also becomes the channel of the bridge in section 2, so every step builds on
   it.
2. **Web push from the handyman app.** Free and immediate on Android. On iPhone it works only when
   he has added the app to his home screen (iOS 16.4 and later), and permission prompts are easy to
   lose. It needs a service worker, a manifest, VAPID keys and a subscription table. Worth having as a
   second signal once the app is installed on his home screen for other reasons. Park.
3. **SMS to him.** A reliable backstop when WhatsApp fails, but every SMS is approved copy under the
   gate's SMS policy, and it costs per message. Use only as the fallback the gate already allows for
   system senders if a WhatsApp send is rejected, never as a parallel ping. Park any new SMS copy.
4. **A native app.** Reliable push, but an app store, a review cycle and an install for each
   handyman. Not before there are enough handymen to justify it. Park.

### When the desk answers instead of him

Recommended: **split by who holds the answer**, not by who holds the job.

- **The desk answers at once** what the case file and the knowledge base already answer: the price
  and deposit on the sent quote, the booked day and slot, how to pay, the cancellation terms, what the
  quote includes, how to change the date (the quote page's date picker). These are the business's
  facts and are the same whoever does the job. The reply goes out as Handy, and is copied onto his
  thread so he sees what she was told.
- **He answers** anything about the work itself: whether he can add a task, materials, access, what
  he will need from her, anything that would change the scope or the price.
- **Mixed or unclear goes to him**, with the desk's acknowledgement to her.
- **Money changes and complaints go to Ben** as they do today.

The case router already reads her questions (`judged.questions`); the split is one more label on its
classification, and the desk's existing `pickerOnly` reading on a routed turn is where it would act.
A model never decides a price or a discount, so nothing here weakens that rule.

Alternatives considered:

- **Everything to him (today).** Simple and respects that it is his customer, but makes her wait on
  business facts and makes him a switchboard. Fine for one job; does not scale to his week.
- **Everything to the desk, he is only told.** Fastest for her, but the desk would be answering craft
  questions it cannot answer, and he would feel bypassed on his own job.

### The smallest V1-safe slice

1. **Approve `handy_handyman_notice`** and configure its ContentSid. This is an operational step, not
   code, and without it the existing path silently does nothing for a quiet handyman.
2. **One acknowledgement line to her when a turn is routed.** A fixed line, once per routing window,
   in her open WhatsApp window (she has just written, so it is free text): "Thanks, your message is
   with Dave, your handyman." It must not promise a reply or a time (the captain's ruling of 18 Sep 2026: no
   line the desk writes promises to come back), and it goes as `system.notification` through the gate.
   It closes the silence without the desk pretending to answer.
3. Leave the stall watch at 30 minutes in offer hours. It is the backstop that guarantees a person.

Park: the desk/handyman split (it needs eval cases and a router label, and the first job will tell us
which questions customers actually ask), web push, SMS to him, a native app.

---

## 2. The Handy WhatsApp bridge

### What exists today

- **Customers already talk to the Handy WhatsApp number.** Every customer WhatsApp is on the business
  number, and a turn on his live job is routed to him (section 1).
- **He does not.** His replies go from the app. A WhatsApp from him to the business number is
  read as not a customer (`NOT_A_CUSTOMER_ROLES`, `apps/worker/src/desk-intake.ts`) and becomes a
  `not_a_customer:` listing on Ben's desk. Nothing is relayed.
- **The masked number is SMS and calls only.** "WhatsApp stays on the business number" is safeguard
  four in `packages/comms/README.md`. His own text to his masked number reaches nobody; he is told
  once to use the app.
- **The rule is deliberate.** TECHNICAL-DECISIONS 10 (the captain, 26 Oct 2026): contact is app-only,
  so the app knows which job a call or text is about.

### The idea

Both the customer and the handyman talk to the one Handy WhatsApp number. To her it is a chat with
Handy that her handyman speaks in. To him it is a chat with Handy that his customers speak in. Handy
sits in the middle: it relays, it records, it checks, and it answers what it can itself.

```
Customer's WhatsApp            Handy (business number)                 Handyman's WhatsApp
 "Can you also fix   ---->  routed to Dave's job; desk answers  ---->  "Sarah, Bath Rd job:
  the gate latch?"           business facts itself, relays the         Can you also fix the
                             rest with the job named                   gate latch?"
                                                                            |
 "Dave: Yes, I'll   <----  his reply checked by every guard,   <----   he quotes the relay:
  bring a latch,            sent through sendMessage as                "Yes, I'll bring a latch,
  about £15."               contractor.message                          about £15."
                             (the £15 is a price: held for him to
                              add as a quote line, see below)
```

### How it fits the system

**The one gate.** Both directions leave through `sendMessage`. Her words to him go as a new
registered sender (say `system.handyman_relay`), allowed only to the handyman who holds her live job.
His words to her go as `contractor.message` with his party as approver, exactly as his app replies do
today, so every guard he is already under applies: personal contact details (`personal-contact.ts`),
cash, figures and dates, the opt-out ledger, Ben's takeover. Nothing new reaches a provider.

**Addressing: which customer is he answering?** One business number carries all his customers, so
his message must name a job:

1. **Quoted reply (recommended).** Every relay to him is a WhatsApp message with its own provider id.
   When he replies by quoting it ("swipe to reply"), the inbound carries the quoted message's id, which
   maps to the relay's turn and so to the job. Unambiguous, and natural on WhatsApp.
2. **His only live conversation.** An unquoted reply when exactly one of his customers has written in
   the last few hours goes to her.
3. **Otherwise Handy asks.** "Which job is this for? 1. Sarah, Bath Rd 2. Tom, Elm Close" as a list
   message. His tap places it. Nothing is sent to a customer on a guess.

**The 24-hour window and templates.** The window is per person, so there are two:

- **Her window.** She usually has just written, so his reply is free text. When her window has shut,
  his words cannot go as free text on any channel (ruling 34). Send a utility template that does not
  carry his words: "Dave has replied about your job. Reply to this message to read it." Her reply opens
  the window and the held words go. A template with his free text as a variable is likely to be
  rejected by Meta as mostly variable, and would carry unchecked words outside the template's approved
  shape.
- **His window.** Handymen write to Handy most days, so it is usually open. When it is shut, the
  relay uses the same pattern through `handy_handyman_notice` (which already exists as copy): "Your
  customer has sent you a message", and her words follow when he replies or opens the app.

**Consent.** She contacted the business, and her handyman is the business's subcontractor, so relaying
her job messages to him is within the service she asked for. The privacy notice
(`docs/privacy/customer-context-notice-draft.md`) must say plainly that messages about her job are
shared with the handyman doing it, through Handy, and recorded. His contractor agreement must say that
customer messages reach him on his own WhatsApp, that he keeps them confidential, uses them only for
the job, and deletes them when asked or when the job's grace period ends. Neither is marketing, so no
marketing consent is involved.

**Masking.** Holds by construction: both sides see only the business number, and the personal-contact
guard refuses a message that carries the other's number or email, whoever wrote it. The relay to him
names her by first name and the job's street or area, never her number, as the handyman notice does
today.

**Handy as an agent in the chat.** The bridge is where agents do the managing:

- **To her**, the desk answers business facts at once (section 1's split) and relays only what he must
  answer, so he is asked less.
- **To him**, Handy can propose a reply: "Suggested: 'Yes, Thursday morning still works.' Reply 1 to
  send." One tap approves it, in his name. This is the one-tap approval pattern already chosen for
  agentic changes.
- **A price in his words** ("about £15") is not sent as words. Prices are written only by the quoting
  package's price writer. Handy replies to him: "Add the gate latch to the quote?" and on his yes the
  line goes through the quote editor's path, and she gets the updated quote link. The guards already
  hold figures in his free text; the bridge turns that refusal into a useful next step.

**What is recorded.** Every relayed message is a turn on her conversation, attributed to the job, with
its sender: exactly the thread his app shows today. The app and the bridge are two views of one
thread: he can reply in either, and the other shows it.

### Compared with letting him use his own WhatsApp

|                                     | Bridge on the Handy number                                                         | His own WhatsApp                                         |
| ----------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Personal numbers                    | Never cross                                                                        | His number is hers for life; non-negotiable 6 broken     |
| Record on the case                  | Every message                                                                      | None; disputes are his word against hers                 |
| Guards (cash, contact, price)       | All, through the gate                                                              | None                                                     |
| Customer if he goes quiet or leaves | The desk and Ben see it; the stall watch fires; the next handyman takes the thread | She is stranded in a chat with a person Handy cannot see |
| Repeat work                         | Comes back through Handy                                                           | Goes direct to him, off the books                        |
| Erasure                             | Within reach, except copies on his phone                                           | Out of reach entirely                                    |
| Effort for him                      | His own WhatsApp, one more chat                                                    | His own WhatsApp                                         |

His own WhatsApp is the cheaper build and the one handymen will ask for. It fails the customer-first
test (she has no one behind him) and the non-negotiables, and it hands the relationship, and the
repeat work, to him outside Handy. Not recommended.

Two other variants:

- **A WhatsApp sender per handyman.** Register each masked number as a WhatsApp sender under Handy's
  business account, display name "Dave at Handy Services". Her side is cleaner (his number is his chat,
  as with SMS today) but his side has the same addressing problem, each number needs Meta's display
  name approval, and every template must be approved per sender. Revisit once there are enough
  handymen that one shared Handy chat on her side becomes confusing. Park.
- **App-only (today).** Safest and proved by V1 journeys, but asks him to open an app for every reply.
  The right answer for V1; not the end state.

### The data protection cost

The bridge puts her words on his phone, in his WhatsApp, where Handy's erasure and retention cannot
reach. Today they stay in the app and the notice carries none of them. That is the real trade, and it
needs a line in the DPIA and the processor register (`packages/compliance`), the contractor agreement
clause above, and a rule that relays carry only her first name and the job's area, never her surname,
door number or full postcode before booking. The record in Handy is still the system of record, and
erasure of it works as today (`packages/compliance/src/erasure.ts`).

### The smallest V1-safe slice

None. The first real job runs on app-only replies, which the V1 journeys
`handyman-messages-through-business-number` and `customer-reaches-handyman-on-his-number` prove. The
customer side of the bridge already exists (she writes to the business number and it reaches his
job). Section 1's acknowledgement line is the only change V1 needs.

### Parked, in build order for after V1

1. Relay her words to him on WhatsApp, with quoted-reply addressing and the "which job?" list.
2. Take his WhatsApp reply to the business number as a `contractor.message` instead of a
   `not_a_customer:` listing.
3. The shut-window templates on both sides ("reply to read").
4. Suggested replies with one-tap approval, and "add it to the quote?" for a price in his words.
5. Contractor agreement clause, privacy notice line, DPIA entry. These come before step 1 goes live.

---

## 3. His saved customers and ratings

### What exists today

- **No "my customers" list.** His app shows his work and each job's thread, nothing per customer.
- **Repeat work already prefers him.** A "Book again" message names a completed job
  (`bookAgainMessage`, `live-jobs.ts`); the new enquiry carries `repeatJobId`, and the offer chain
  makes the last job's lead handyman the favourite, still subject to the matcher and the customer's
  timeframe (`packages/orchestration/src/offers.ts`).
- **One rating exists: the business's of him.** `contractor_profiles.rating` (1 to 5), set by Ben and
  read by the matcher (`packages/db/src/schema.ts`, `packages/orchestration/src/matcher.ts`). There is
  no customer rating of a handyman and no handyman rating of a customer. The quote page shows the
  business's Google reviews, never one handyman's (`quoting.reviews`).
- **The property is the record.** `properties` holds the address and access and parking notes;
  `jobs.property_id` ties each job to it. There is no screen of a property's history.
- **Reviews are out of V1 scope** (PRD section 4, "Marketing messaging, re-engagement campaigns and
  reviews").

### What he sees (recommended)

**"My customers"** in his app: every customer he has done a job for, newest first. Each row is her
first name, the street and area, the jobs he did for her with their dates and what he earned, and
whether she has a job with him now. Tapping a row opens her jobs, the property's access and parking
notes, and his own notes.

- **Derived, not stored.** The list is a read over his assignments, jobs and properties. No new table
  copies her name or address, so there is nothing new to erase or keep in step.
- **Shown while the relationship is live.** He sees a customer while he has a job with her in hand and
  for a set time after his last one (a setting, say 24 months, aligned with the `conversation`
  retention of 730 days). After that she drops off his list, though the job stays in his statements.
- **No contact details, ever.** No phone, no email. To reach her he uses the job's thread or the call
  button, which use the masked number. A customer with no live job is reached by "Offer her a visit",
  which opens an enquiry the desk sends, not a direct message: Handy owns the relationship.
- **His notes are his, about the job.** A short private note per customer ("dog in the garden, park on
  the drive"). Practical, factual, visible to Ben. A note is personal data about her: it is erased with
  her, and the input says so.

### Ratings

Two ratings, used differently:

1. **Her rating of the job** (recommended to build first, after V1). After completion she gets one
   question: "How did Dave do?" with five stars and an optional comment. Recorded as a
   `job_ratings` row (business, job, rater party, stars, comment, at) with an event carrying the ids and
   the stars, never the comment (the event record cannot be erased). It feeds the matcher alongside
   Ben's rating, and he sees his average and recent comments, unattributed by name. A low rating opens a
   card for Ben. Asking for a public Google review comes after a four or five, and only then; that is
   the reviews work the PRD parks.
2. **His rating of the customer** (recommended to park). A private thumbs up or down with a reason from
   a fixed list (paid late, not home, unsafe, changed the scope on the day). Useful to Ben and the
   matcher. It is an opinion about a person that she can see on a subject access request, so the
   reasons must be factual and the list fixed, with no free text. Shown only to Ben, never to another
   handyman as a rating. Park until there is a case where it would have changed a decision.

### Data protection and erasure

- **Lawful basis.** Legitimate interests (running the service, quality of work), recorded in the
  DPIA. His list and notes exist only to do his jobs for her.
- **Erasure.** `packages/compliance/src/erasure.ts` already redacts the party's name, her turns and
  the job's words, and refuses while work is in hand. Because his list is derived, erasure removes her
  from it with no extra step. His notes and her rating comment are two more redactions in the same
  pass: the comment goes, the stars stay as an anonymous number on the job (they are about him and the
  work, not about her). His rating of her is erased with her.
- **Retention.** Notes and comments follow `compliance.retention.conversation_days`. Stars stay with
  the job record.
- **When he leaves.** He loses the list with his role, as he loses his masked number today. Her
  relationship stays with Handy and the next handyman.
- **Subject access.** Her ratings, his notes about her, and his rating of her are all in scope.

### The smallest V1-safe slice

None. With one real job there is one customer, and the job page already shows her. Build "My
customers" when a handyman has a second job with the same customer, and the rating after the first
completed job has been invoiced and paid.

---

## 4. A customer portal with him

### What exists today

- **No customer account, login or portal.** The public pages are the quote page (`/quote/:token`,
  open to whoever holds the link), the enquiry form and the privacy notice. Everything else is the
  signed-in staff and handyman app behind Clerk, by invitation only (`apps/web/src/main.tsx`,
  `apps/web/src/app.tsx`). The README rules out a landlord, tenant or agency portal in V1.
- **The quote link is her page today.** It carries the quote, the deposit, the booking, the date
  picker and, once booked, the job's progress.
- **Rebooking exists by message.** "Book again" by WhatsApp names the old job, and he is the
  favourite (section 3).
- **Her conversation is one thread across channels** (one case file per person,
  `packages/comms/src/conversations.ts`), so her messages are already one history.

### Options

1. **"Your jobs with Handy": one signed link per customer (recommended).** A page reached from a link
   Handy sends her on WhatsApp (and at the foot of every quote and invoice message), signed and
   expiring like the quote link, scoped to her party. It shows:
   - **Now:** her live job with its quote page, the day, and the handyman's face and first name.
   - **Past jobs:** each with the date, what was done, who did it, the invoice and receipt, and any
     certificate, newest first. This is the property's record, shown to the person who owns it.
   - **Messages:** her thread, read-only, with "Message us" opening WhatsApp as the quote page does.
     Writing stays on WhatsApp, so there is one place to reply and the desk's routing is unchanged.
   - **"Book Dave again":** sends the existing "Book again" message for that job, or opens the enquiry
     form with `repeatJobId` set, so the favourite logic already built applies.

   No password, no account to forget. A lost link is re-sent by asking on WhatsApp, which proves her
   number.

2. **A login (Clerk, by phone code).** A true account. Clerk's SMS is locked to the UK and Vietnam
   and handymen sign in by email code; customers would need SMS or WhatsApp codes, a new auth path for
   the public, and a reason to log in that a home owner seldom has. Overbuilt for a few jobs a year.
3. **Nothing beyond the quote link.** Each job's link stays her page for that job. Cheap, and enough
   while she has one job; it gives her no history and no easy rebook.

### Data protection

- The link shows only her own jobs and only what she could already see on each quote page and
  invoice. It must not show the handyman's surname, his own number, or anything from another party at
  the same property (a landlord's or tenant's jobs are a different party, and the property alone is
  not proof of ownership).
- Signed, expiring, and revocable: erasure and an opt-out revoke it. A link forwarded to someone else
  shows them her history, so it should expire sooner than a quote link and never show her full address
  until she has confirmed it is hers in the WhatsApp that re-sends it.
- Reads are logged as events (ids only), as quote views are.

### The smallest V1-safe slice

None. The quote link already is her portal for the one V1 job, and "Book again" by WhatsApp already
rebooks him. Build the portal when repeat customers are a real share of enquiries, starting with
"Past jobs" and "Book Dave again", which reuse the most of what exists.

### Parked

The portal page itself, the customer's rating screen (section 3), certificates shown to her, a
property history screen for Ben, and any login.

---

## Decisions for the founder

1. **Approve `handy_handyman_notice` and the acknowledgement line for V1** (recommended). Without the
   template the existing path fails silently for a quiet handyman; without the line she waits in
   silence.
2. **The bridge: build on the business WhatsApp number after V1, not his own WhatsApp** (recommended).
   It keeps the record, the guards and the customer with Handy. It accepts her words on his phone,
   which needs the contractor clause and a DPIA line first.
3. **The desk answers business facts on his jobs** (recommended, after V1). Faster for her and fewer
   interruptions for him; he still owns every question about the work.
4. **Ratings: hers of the job first, his of her parked.**
5. **Portal: a signed link, never a login.**
