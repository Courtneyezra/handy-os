# @handy-os/web

The web app. Ben works the whole desk from one screen, Today, the founder reads the week and manages settings,
the handyman answers offers and works his day, and the customer has the quote page, the
tracker and the web form:

- **The handyman's Feed** (`/feed`), the first of his five tabs (Feed, Work, Today, Messages, Me)
  and where he lands. `HandymanFeed.tsx` shows only the job a payment has just booked to him
  ("Booked for you", while he may still hand it back), the paid jobs up for grabs and his flexible
  jobs he could do sooner, one to a
  screen, scroll-snapped, with nothing to price or time (the captain's approved plan, December 2026).
  A booked job comes first, and leaves when his time to hand it back ends, with the Feed left open;
  he taps nothing to keep it, and it stays in Work. With neither it shows "You are up to date" over
  the Handy mark. A pull at the top, or a tap on the Feed tab, reads the Feed again, and an alert's
  link (`/feed?post=<id>`) opens it at that job.
- **HandyCam** (`shell/Handycam.tsx`), behind the setting `handyman.handycam` (off until the business
  switches it on; on in staging). With it on, a raised round button sits in the middle slot of his
  bar (Feed, Work, HandyCam, Today, Messages) and Me moves to a round button at the header's top right,
  on every handyman screen. The button opens a small menu with Amend job, which lists his booked
  jobs from `GET /v1/handyman/handycam`, today's first, with no price. A job today he has not
  reached asks "I'm at <address>", which sends today's on-my-way and arrived taps; a later job says
  "Amend on the day" and opens no camera. While he is on site at one job the list is skipped. The
  camera is the Found Work form full screen, already recording with sound for up to 3 minutes, and a
  find goes through `jobExtraWork` on that job and lands on `/jobs/:jobId/handycam`
  (`screens/HandyCamFind.tsx`), the drawn HandyCam screens in the Headline band look in place of Found
  Work's steps: Handy reading or asking, Handy's read to confirm, waiting, approved and declined. They
  draw the find's screen-contract view from `GET /v1/jobs/:jobId/handycam`, which the API checks for
  the handyman's role (no price, no unapproved copy) and refuses when it fails; agreed lines carry on
  and only changed or added lines wait. Confirm and send, Record again and Handy's questions call
  `jobExtraWorkSend`, `jobExtraWorkNotRight` and `jobExtraWorkReplies`, unchanged. A find Handy never
  prices (gas, asbestos) keeps Found Work's words, for their safety steps. With the setting off the
  bar and the job day, Found Work included, are as they were.
  What he films is first kept on the phone as a draft (`lib/drafts.ts`: IndexedDB, files kept as
  bytes) and sent from there (`shell/outbox.ts`, `lib/draft-send.ts`). Nothing sends in the background:
  with no signal the camera says "Saved on your phone" and the bar menu gains Saved on your phone (n),
  and once signal is back he taps Send there, in the foreground, and the screen waits for the answer
  (Send and Discard are held meanwhile). The draft carries its one effect key from its first write, and a
  retry reuses it, so the server, which makes that key the find's id, holds one find however often it is
  sent. A draft stamped with the approved quote's version is refused `scope_changed` when a newer one
  stands; it then waits with the job's latest approved scope (declined work left out) until he confirms
  it still fits. The camera checks against the scope it opened with, not one a list refresh brings in.
  A draft is deleted when stored or discarded, and a delete that fails after a send is said, not hidden.
  Another person's draft is dropped when he signs in. Sign-out is refused while a send is under way, and
  clears the store only when a draft is held, so a phone with none can always sign out (`forgetDrafts`,
  in `app.tsx`).
  With the setting off the bar and the job day are as they were.
  The same setting changes the
  customer's side of a find: the quote link's extra-work section (`quote/QuotePage.tsx`, `ExtraWork`) is
  drawn as the payer's approval page (`r15/handyman/PayerApprovalPage.tsx`) when the quote view's
  `extraWork.payerPage` is set. It lists the agreed, changed, new and taken-off lines, the new total
  beside the old, the fixed price with VAT, the deposit off the balance and the video, in the earlier
  quote page's look and with no mention of AI. Approve and Keep the original are today's accept and
  decline routes. With the setting off the dark section shows as before.
- **The job card** (`screens/feed/JobCard.tsx`), the Feed's post for such a job. One card of fixed
  height: the photo or video fills it (`CardMedia.tsx`; a job with none says so over a drawn plan,
  never a blank) and the rest floats over it. A sheet rests low at one height, and a tap on the
  picture clears it away and brings it back. He swipes sideways, with no navigation buttons: the
  picture runs across with the next one beside it, the sheet stays put and its words change in place,
  and one bar pinned to the top of the card fills as he goes. Page one has the title, the district, the
  extras the customer added as one line ("Also booked"; `JobCard.test.tsx`),
  his pay, the customer's day and a strip of every picture (one of a part goes to that part); it
  leans now and again to show the next picture's edge, and does not pull up. Each part has a slide:
  its name, sizes and supply note, and pulled up, the description, what is and is not included and
  what to check on arrival. The last slide (`Confirm.tsx`) shows his pay, the day and the materials
  at cost, and ends on **Hand it back** for a booked job, with the time and no penalty, or on the
  claim, made by sliding (`feedClaim`). The slides are also named buttons, kept from the eye, and the
  arrow keys move between them, for a keyboard and a screen reader. A job he has claimed, or was
  booked straight into, is also given back from its own page (`FeedPicks.tsx`, which also keeps the
  hand-back sheet and the materials at cost): while his time to hand a booked job back runs, the
  control says Hand it back, names the time and carries no penalty; after it, or on a claimed job, it
  is Drop this job with its warning. A sheet left open past the time sends nothing until he has seen
  the warning. A flexible job up for grabs is a **Pick your day** card: the days that fit as chips,
  the best chosen first, and a button that takes it for that day
  ([the job card's test](src/screens/feed/JobCard.test.tsx)). On a flexible job with a free time
  inside 48 hours the last slide also offers it to the customer (`Gap.tsx`), alone on an **Earlier
  time free** card where the job is already booked to him; once asked, it says until when the
  customer may say yes. The quote page puts that ask above the booking, with yes and no
  (`quote/picks/EarlierTime.tsx`).
- **The desk's Feed page** (`/desk/feed`, the founder's, under The business in the desk's Settings):
  `DeskFeed.tsx` lists the posts and takes any down after asking once. Writing a tip and posting a staged job are parked (the founder, 24 Nov 2026).
- **The handyman's work** (`/work`), for a phone. Two tabs: **Booked** (booked jobs, done work
  being checked before payment, and finished work), where he lands, and **Waiting** (jobs with the
  customer, and quotes with Handy). He neither prices nor approves a quote. Approved current quotes
  appear **With the customer** only after a recorded outbound send, even while the job remains in
  scoping. A quote still being priced, a held change and an approved quote whose link has not been
  sent appear **With Handy**, and open the job page (`HandymanWork.test.tsx`).
  The glance line names a job booked today, when there is one. Today uses actual booked days in UK
  time, including later days of a multi-day booking without treating gaps as booked days, and the
  later visit extra work was given. Booked cards are ordered by the visit they show (today's, else
  the next one ahead) and show its date badge, arrival slot and area; missing booking times say they
  are to be confirmed. Other cards show a customer-photo thumbnail when readable.
  Offer cards show his pay and the priced quote's on-site time (including allowances, falling back
  to the job estimate when no priced time is available), the customer's timeframe when known,
  and the time left in words (or when the paused clock resumes). Assigned cards identify returned
  material costs separately; customer-waiting and booked cards show approved pay when available,
  and booked, verifying and finished cards show owed and paid amounts. No customer price or drive-time
  estimate is shown on Work cards. Cards open the **job page**
  (`/jobs/:jobId`), the job sheet. Offer photos swipe full width and open into a larger viewer.
  Customer videos on the job sheet open from thumbnails into a larger viewer. On the job sheet,
  returned material costs appear as a unit cost and line total when the quantity is known; materials
  without a cost have no money figure. The sheet shows returned intake assumptions and exclusions
  under **Check before sending**, grouped by scope line. Lines without either are omitted; when no
  notes are returned, the section is hidden. These are notes to verify, with no recorded
  acknowledgement.
  The sheet carries scope, tasks, materials, photos and customer videos, and, while the job is his and open,
  his pay, the customer and the address, with directions, a call through his masked number (see the [comms guide](../../packages/comms/README.md#masked-numbers-wp6)) and
  messages. On a booked job it carries his day: on my way, arrived, before and after photos, extra
  work found on site, finish, and a receipt for a material he bought, which goes to Ben to
  check. Finished work remains available with owed and paid amounts; the job sheet shows his pay.
  Once a job has an approved quote, its handyman's sheet shows the work line by line under
  **What was agreed**, with the version, the date it was agreed and no customer price (**The quoted
  work**, saying it waits for the customer, before they book). This replaces the intake notes above.
  Extra work the customer
  accepts later, and options they add after booking, mark the changed lines and send one message, and each Work
  card shows the date its job was last agreed.
  See [the money guide](../../packages/money/README.md#the-balance-invoice) for approved pay and receipt reimbursement.
- **The handyman's Messages inbox** (`/messages`): existing job threads for his current lead
  assignments, with a signed job photo when available, customer name, job, last message and time.
  Threads without visible messages, including those containing only events, are omitted;
  Handy's replies appear within the job conversation.
  Needs a reply comes first: the latest received/sent turn is from the customer, arrived since
  assignment, and the job is still open. Pending sends and opening the conversation do not clear
  that hint. Everything else
  follows by newest message. There are no per-handyman read receipts, so no unread badge.
  The Messages tab counts conversations needing a reply; the Work tab counts open offers.
  Missing or failed data and zero counts have no badges. Team conversations and held-message previews
  stay hidden until their backend exists.
- **The handyman's job messages** (`/jobs/:jobId/messages`): the job's thread under the [comms contact rules](../../packages/comms/README.md#masked-numbers-wp6),
  with quick messages and visible labels for unsupported customer attachments. Messages and
  job event rows appear together in time order. Existing event records show customer photos and
  videos received, extra work proposed, quote approval, booking, payment received, on the way,
  arrival, completion and calls. Extra work proposed does not mean a quote was sent to the customer.
  Calls use their latest recorded status: no answer, busy or failed appears as Missed call.
  See
  [S9 in the product guide](../../packages/comms/README.md#handyman-messages-and-calls) for messaging behavior when the WhatsApp window closes.
- **The handyman's Statements** (`/statements`), opened from My pay on Me, shows weekly pay, monthly
  deduction statements and per-job statements or self-billed invoices. Weekly pay lists each job’s
  labour, materials, tax withheld, VAT and net pay, with paid and still-owed totals. Bank failures,
  transfers in flight and reversals have their own labels; reconciliation alone does not mean he was paid.
  Manual payments appear separately from runs, in the week ending on the first run day on or after
  payment, even after an earlier failed run. Reversed payments are neither upcoming nor owed. See
  [the money guide](../../packages/money/README.md#the-rules) for issuance and corrected versions.
- **The handyman's working days** (`/days`), opened from the My working days row on Me: he
  keeps his own diary using the same [working-days panel](#working-days-panel) as Ben.
- **Me** (`/me`): sign out beside the title, then **My diary**, this week and next, Monday first. Each
  day shows its date and a bar of 8am to 6pm: Handy work ice cyan at its real times (the
  `handymanAvailability` view's `bookings`), free time grey, time he does not work dark; a day off has
  no bar and a dashed edge, today is outlined ice cyan and gone days are faded. A tap on a day still to
  come moves it on (all day, morning, afternoon, off, split at 12:00) and is saved a moment later as a
  one-off for that date through the same route; his standing week is unchanged. A usual day whose
  confirmation has lapsed shows as off, and the diary says why and how to open it. On a day with
  work the first tap lists it under the grid, and a half with work in it never closes: he is told to
  ask Ben.
  A day held for a paid job no handyman has claimed (`to_claim`) is outlined instead of filled, counted
  as waiting for a claim, and listed as "Paid job waiting for a claim. Not yours yet."; its half still
  never closes by tap, unless the job is flexible: closing that half asks first, and **Shut it and
  move the job** saves it. **Daytime** and **Evenings 6pm–9pm** under the grid say what a tap
  changes: in Evenings it switches that date's evening alone. Where a day shown has its evening on,
  the bars run to 9pm with the evening paler at the end; a daytime tap to off takes the evening too.
  My pay sits under the diary.
- **The handyman's Today view** (`/day`): his next packed day, headed **Your next day** when it is
  not today in UK time; a day bar from 8am to 6pm (each stop ice cyan at its real start and length, its
  drive striped before it, free time grey, a white line for now, and the longest stretch still free);
  his jobs and booked home visits in visit order, the drive between them, each one's pay, and his pay against the aim in words, with stops labelled Held while the customer pays and Booked once confirmed.
  It expands the job under way from returned job-sheet progress, including
  multi-day visits, otherwise the next unfinished accepted stop whose scheduled end is still ahead.
  Each accepted stop opens its job sheet with a progress bar and next-step action: I'm on my way,
  then I'm here. Progress updates show the returned customer wording after the action; there is
  no preview before sending. Receipts and extra work open through disclosures.
  It books nothing itself and the customer price is not
  on it; he can accept the open offers on it from there.
  **Extra or changed work** (`FoundWork.tsx`) records a video in the page (`VideoRecorder.tsx`; no file
  is picked from the phone, and one that did not upload is kept to send again), with words and photos
  if he likes, shows any questions Handy has, then what changes, the time, parts and his pay to send
  or correct once, and says when Ben has it. The parts list marks what the customer supplies, and a
  find held as gas work says it needs a Gas Safe registered engineer, with the safety line for a smell;
  one held as asbestos says not to disturb it. Ben's card on Today says which it is, and that it is never
  priced. It reloads the sheet every five seconds while a find is open.
- **A customer's record on the desk** (`DeskCard.tsx`, `DeskRecord.tsx`, `DeskHomeRecord.tsx`): a customer's
  card has Timeline, Jobs, Homes, Photos and Notes tabs over what the API serves as `deskCustomerRecord`.
  It lists every number and email with how they first reached us, each home their jobs, tenancies and
  lets stand at, every photo and video (those waiting in messages too), and Ben's notes with a box to
  add one under the line saying who reads them: every handyman on that customer's jobs, naming those on
  live jobs. The Timeline lists their calls, each with **Play** and its transcript, and their team
  emails, which open on the stage as the Email tab opens one. A home's record (`/desk/homes/:propertyId`)
  opens in the middle of Today with the rails folded, from a customer's Homes tab, a job's address or a
  landlord's home in the Landlords view: its landlord and tenants now and past, every job there with its
  quote and invoice, photos, getting-in and parking words Ben changes in place, notes, the home file,
  visits and papers, and what handymen left written down. On a phone it is one column with **Back to cards**.
- **The desk's exceptions** (`/desk`): the one ranked queue of what needs a person, each item carrying
  what happened, why it stopped and what can be done, and the actions that close it (resolve, assign a
  handyman, offer it round again, take it to the founder or back), each sent to the API.
  A `lead_flag` note shows what was noted for that turn, when available (the lead's, or the desk's naming
  a question the quote, sent in its approved words, left unanswered), and leaves the
  conversation running; Ben reads it and presses **Got it**. The API projects
  the note from the erasable case file, never from exception context or the event record.
  The other [notes](#bens-desk-home) close the same way, with nothing to write; a late start has
  nothing to press and clears itself when he sets off or the booking moves.
  For communication failure cards and their disposition requirements, see the
  [recovery guide](../../docs/comms-recovery.md). A message
  held because she has more than one live job and it names none, or asks to book again while her desk
  file is open on work still going (`which_job`), shows her words and the jobs on its card.
  When the desk has asked which job, the card waits up to 24 hours from the held message
  for her answer before appearing here; an escalated message appears immediately, as does one
  that needs a scope review, including one Ben has already put on a job whose change was read
  afterwards, since it closes quotes until he deals with it.
  Ben puts it on one still live from there, or enters **How you settled it** and marks it
  **Done, I have answered her** after answering it himself. Closing an unassigned message leaves
  it on no job. Routing a material message leaves a review for its current human owner;
  the [recovery guide](../../docs/comms-recovery.md#arrival-attribution-and-staged-legacy-readiness)
  owns the disposition requirements. A complaint closes, or is refunded, only with a note of
  what was done to put it right, including any return visit. A callback the customer booked
  (`callback_booked`), or one to make now because Ben missed the call (`call_back_now`), shows its
  time; Ben marks it Done after the call. A withheld-call line in Activity shows the call or
  voicemail words when available. A card for a call Ben took about a
  handyman's job shows any available words and asks him to pass them on or reply to the customer,
  then mark it Done. The [worker guide](../worker/README.md#the-call-first-flow-wp2) owns call-card
  routing and follow-up behavior. Accepted-offer review cards provide a handyman picker,
  Assign, Offer it round again and Done with a note; see the
  [product guide](../../docs/desk-rulebook.md#assign-by-hand) for eligibility and timing. Above the queue, speed to lead: each lead of the last week,
  how long it waited for first human contact, flagged once overdue. The live jobs are on the Pipeline
  (the old `/desk/jobs` address opens it), and a job's card has **Make a quote** for Ben on a job
  being scoped and **Change quote** on one whose quote has gone, each opening the quote card below.
  Jobs whose current [customer timeframe](../../docs/customer-timeframe.md) is urgent show a
  **Priority** chip on the Pipeline; it marks urgency, not confirmed Priority capacity or a booked
  tier. The Pipeline also badges an open
  job **Keep an eye** with why (big, complex, commercial); the badge notifies nobody. A
  [price still held for a check](../../packages/quoting/README.md#big-or-complex-prices) has
  a card on the queue showing why, the figure and each line's time (an either-or option follows as
  an “Or:” line, which the figure leaves out, and where keeping it costs more the card says up to how
  much): Ben sends it as it stands, or
  changes a line's time or removes a line and reads the new price before sending. An **Extra on site** card shows the
  handyman's words, photos and Handy's estimate, with the time and parts Ben may set and send to the
  customer (`FoundWorkCard.tsx`). The customer's card and the job page
  show staff who hold `customers.see_contact` (owner, admin, operator) the customer's own number
  when one is on file, to ring from their phone or copy; a handyman's screens never carry it. The
  **quote card** (`DeskQuoteCard.tsx`, at `/desk/jobs/:jobId/manual-quote`) is where Ben makes or
  changes a quote: **New quote** in the top bar asks who it is for (`/desk/new-quote`): a customer
  with a job to quote, found by name or phone; a past customer or one whose job is already
  accepted, who gets a new job at their last job's home (a postcode is asked where there is none,
  or it is outside the service area); or **Add someone new** by name, phone and postcode, where a
  number already on record opens that customer ([how a quote is
  started](../../packages/desk/README.md#a-quote-started-from-the-desk)). **Make a quote** or
  **Change quote** sits on a job's card until the customer accepts. A job just started opens with
  the line for its first job ready to type in. Ben sets each job's time, parts and price beside
  Handy's, **Check it** reads the quote back with the date prices and shows the message in the
  conversation, and it is sent from there; a message the customer sends meanwhile is shown and the
  price read again. A tenant's repair is sent to their landlord, whose message is shown on the
  card, because the conversation beside it is the tenant's. While it is open the Team and Activity
  panels fold away; on a phone **Conversation** swaps to the messages and photos. A quote half
  made is kept in that browser until it is sent or closed with its jobs removed. Where the customer has
  been in touch, an empty quote offers **Handy drafts it** beside **Type it yourself**; a job Ben types
  or pastes is filled in by Handy, one job for each piece of work (`DeskQuoteHandy.tsx`). He can keep
  typing meanwhile, what he has edited is never overwritten, and when Handy cannot answer the card says
  so and keeps what he typed. Each ask is one paid request, made once and again only on **Try again**;
  where no model is connected, neither is offered. See [Ben's manual quote guide](../../packages/quoting/README.md#bens-manual-quote) for eligibility, typed prices
  and sending. **Payments** (`/desk/payouts`, opened in the middle of Today) shows the handyman, owed
  amount, materials and blockers,
  plus approved payouts waiting to be paid by hand and any past runs with their reconciliation status.
  While a payment is unfinished, a **Payments due** card stands on the pile behind the customers' cards,
  with its row in Waiting on you, and a job on it opens the same payment controls. No bank is
  connected, so the screen says payments are made by hand; see
  [the money guide](../../packages/money/README.md#the-rules) for weekly run behavior.
  Each opens the job page's separate **Approve handyman payout** and verified **Record bank transfer** controls;
  see [the money guide](../../packages/money/README.md#the-balance-invoice) for queue eligibility and manual payment rules. Receipts
  to check are cards on the pile (the old `/desk/quality` address brings up the first); their payout
  approval requirements are in
  [the money guide](../../packages/money/README.md#the-balance-invoice). The handymen are kept on
  the **Team** view (the old `/desk/handymen` addresses open it at the same handyman). The list holds
  everyone whose work is on, and those whose work is stopped under **Not working**. A handyman's
  **Details** hold each fact as a row that opens the form changing it in place (`DeskTeam.tsx`, with
  the forms of `DeskHandyman.tsx` and `DeskHandymen.tsx`): whether he can take jobs, his sign-in, his
  trades and area, his masked number, given, changed or taken back from the spare-number list
  (number lifecycle rules belong to the [comms guide](../../packages/comms/README.md#masked-numbers-wp6)),
  his photo and introduction, HMRC verification, bank payee, a read-only line on his tax paperwork,
  and stopping or restarting his work.
  **Add a handyman** (`/desk/team/new`, on the list) takes his name, mobile, optional email, trades (each
  job category the matcher reads), base postcode, travel radius and, optionally, his own rates, and
  sends his sign-in invitation now by text or WhatsApp, or not yet. His Details
  (`/desk/team/:partyId/details`) change those details (an email or own rates once held can be changed,
  not removed), send a new invitation in place of any he has not used, give him a masked number
  or say he needs one, and stop or restart his work. Stopping asks Ben to confirm: he can no
  longer be offered jobs or sign in, his number reaches the desk, and any live jobs still with him
  are counted for Ben to give to someone else. A restarted handyman needs a new invitation.
  **Approved** opens an **Approved** switch and an **Insured until** date, saved
  together through `deskHandymanVetting` (`handymen.manage`; without it the facts are read-only).
  A handyman is shown and alerted to jobs only while he is approved and that date has not passed,
  and the fact says which in words: not approved, no insurance date, insurance expired, insurance
  running out within 30 days, or shown jobs; one with no profile yet is shown none.
  Changing his mobile or email withdraws unused invitations; Ben must send a fresh one to the
  corrected number. Each fact still missing says so in its own row (photo, intro, confirmed working
  week, sign-in, masked number, tax paperwork, HMRC verification, bank payee).
  **Quote page** holds his picture and words: **Choose photo** or **Replace photo** uploads his
  picture through a signed URL (hashed in the browser, PUT to the store, then confirmed), and
  **Introduction** (up to 400 characters, saved with his details) is shown with a preview of how the
  customer sees him: photo, first name and intro. Existing linked logins stay. His saved base map point is shown in the editor
  and kept when the postcode is unchanged and no replacement point is supplied.
  <a id="working-days-panel"></a>
  **Working days**, under Details, opens `/desk/team/:partyId/days` in the place of his record (the
  old `/desk/handymen/:partyId/availability` address opens the same), with **Back to his details**:
  one calendar of the next four weeks of weekdays. Each tap moves a day on (off, full day, morning,
  afternoon) and saves it by itself as a one-off for that date, in the name of whoever tapped. If a
  change closes a day with held or booked Handy work, the panel names
  the jobs before saving. **Keep the Handy job** saves the diary change with the work still in place;
  **Move it to another day** (**Ask the customer to pick a day** on the handyman's own panel) also
  moves the work through the `booking.day_move` queue. **Change nothing** cancels the change. A
  handyman's own change that would close a day, or the half held, for a job nobody has claimed
  (paid, or still being paid for) is not saved: the panel lists that job as not theirs yet, says to
  ask Ben and offers only **Change nothing**. A paid flexible job nobody has picked is the exception
  (`movable`): the panel says Handy moves the job to another day or handyman and offers **Shut it and
  move the job** or **Change nothing**. Where that change also shuts booked work, it offers **Keep my
  booked work** or **Ask the customer to pick a day** for that work, and says the held job moves
  either way. Ben's panel keeps every choice and says what happens to such a job instead: its day, or
  a flexible job's held place, moves where it can, or Ben has it as paid with no date.
  Under the calendar, **Usual evenings · 6pm to 9pm** has a switch for each weekday, and a date with
  its evening on says 6–9pm on its card. Switching one on where that weekday's daytime is waiting to
  be confirmed asks first, as saving it confirms both. A business premises' quote offers customers
  Evening, 6pm to 9pm, as a time of day on Pick a Day, and on Priority where a handyman is named, for work of up to three hours, at
  the version's frozen evening fee, shown as +£ on the choice and as its own row in the price. Let us
  pick says it is daytime, and so does Priority on Handy's price.
  Beneath it, **On call for emergencies · 6pm to 8am** has a switch for each of the next 14 nights; a press
  saves at once, shuts nothing in the diary and is paid by call-out only (`onCall` in the diary change).
  When the usual days are closed to customers because their confirmation has lapsed, the panel shows
  them as off, names the usual days and hours and offers **Confirm these days**, which vouches for
  the days that are on, as they stand, in the name of whoever presses it. A day typed in by date
  opens that date alone.
  On **My working days** (`/days`), the handyman uses this same panel and vouches in his own name.
  The [scheduling guide](../../packages/scheduling/README.md#working-days-and-capacity) owns how those hours become customer slots.
  **HMRC verification** records HMRC’s answer after verification outside Handy;
  legal name and address must already be on the tax profile. **Bank payee** takes the bank’s
  payee reference after setting him up in that bank, never a sort code or account number; a new
  reference replaces the active one for that bank. **Monthly CIS return** (`/desk/cis-return`), the
  founder's and linked from Payments for the founder, shows a selected tax month’s figures and
  downloads CSV; it files nothing with HMRC.
  The morning brief takes the stage when no card is up, and `/desk/brief` opens it over the cards: it
  is that morning's
  lines; before 8am it has not opened, and it sends nothing. After its first four lines it says
  when Ben or the owner gets no WhatsApp about a waiting customer because no phone is set up, then that
  no handyman can take work, or whose insurance runs out within 30 days, when either is so, then
  how many customers Ben is to ring about a big quote, then how many quotes sent since the last brief
  are not booked, by how far each customer got, then each handyman's paperwork status and quality
  score as the team skill kept them. For the opening-invoice controls above
  the queue, see [the cutover collection guide](../../docs/cutover.md#opening-invoice-payment-links).
- **Quote page** (`/desk/quote-page`, `showcase.manage`, the founder's, under The business in the desk's Settings) keeps what the customer's quote page shows of the business: its Google rating and up to six reviews copied from its profile, and a gallery of up to twelve example photos and videos with captions, order and removal. The page hides each while it is empty.
- **Erase a person** (`/desk/erasure`, in the desk's Settings), available with `data.erase`, finds a
  person by exact phone or email,
  including people without jobs, and shows their job and contact counts. The lookup sends the identifier
  in a POST body, keeping it out of the URL. The same erasure control is on each customer's card
  (`EraseCustomer.tsx`). It explains what is removed and retained, requires a verification method and an
  irreversible-action acknowledgement, then reports the redacted and kept record counts.
  [The compliance guide](../../packages/compliance/README.md) owns eligibility, verification and retention rules.
- **The ops console** adds **Review** (`/desk/review`), **Autonomy** (`/desk/ladder`),
  **Metrics** (`/desk/metrics`), **Evals** (`/desk/evals`) and **Config** (`/desk/config`).
  Review is open to whoever may decide approvals (Ben's operator included), checked by capability; the
  rest are the founder's alone. All are listed under The business in the desk's Settings; on a computer
  a Builder tools row links them to each other.
  Review opens sampled threads so staff can record decision verdicts, tags and severity, and its
  when an action is open to pooled promotion (none is today), a "Review more of one action" picker
  appears and pulls up its unreviewed named-category threads, to reach the 100 reviewed cases it needs. Autonomy
  shows recorded levels, their source and the count toward promotion, with promotion and demotion
  controls for the founder.
  See [the desk guide](../../packages/desk/README.md#the-autonomy-ladder-and-bens-review)
  for sampling and promotion rules, and [the lead agent guide](../../packages/agents/README.md#the-lead-agent-wp3)
  for enforcement.
  [The ops route guide](../api/src/ops/README.md) owns metric counting rules and unavailable figures;
  [the eval guide](../../packages/evals/README.md) owns live history and separate label self-checks.
  Config is read-only and identifies unavailable configuration owners.
  Full exception cards and the job page (**The customer**) offer **Take over**
  and **Release** when a thread is available; see
  [thread takeover](../../packages/desk/README.md#thread-takeover) for their effect. A full held or
  escalation card, and the job page, offer **Mark scoped** while the job is an enquiry or being scoped.
  On `/desk` both sit under **More**, as **Take over the chat** and **Mark ready to price**.
  Ben confirms the mark first; see [the gate](../../packages/desk/README.md) for what it does.
  `MarkScoped.test.tsx` and the iPhone journey cover both controls.
  **The customer** on the job page also shows **Name on the quote** (`QuoteName.tsx`): Ben puts a
  payer's name on the quote and invoice, or goes back to the customer's own.
  The job page of a booked job has **Move this job** (`MoveJob.tsx`, a component that needs only the
  job's id and its booking, so another card can carry it): Ben says why, chooses another handyman on
  the same day or another day, reads what will happen and confirms. See
  [moving a booked job](../../packages/orchestration/README.md#moving-a-booked-job) for the rule;
  `MoveJob.test.tsx` covers the control.
  A job paid for or booked, before its work starts, has **Cancel this job** (`CancelJob.tsx`): Ben
  reads what one press does (the job closed, the handyman told and his day freed, everything the
  customer paid refunded at once, the customer texted) and confirms. See
  [cancelling a job](../../packages/orchestration/README.md#cancelling-a-job) for the rule;
  `CancelJob.test.tsx` covers the control.
  Refunds require a reason selection. Paid payouts can be reversed from job money or an anomaly
  card, also with a reason; [the money guide](../../packages/money/README.md#the-rules)
  owns the accounting effect and separate bank recovery requirement.
- **The customer's quote** (`/quote/:token`), for whoever holds the link. No one signs in. It shows the
  approved quote, the dates the assigned handyman's diary can offer, and books with payment in one step.
  A link opens the Express page, described under
  [The customer's quote page](#the-customers-quote-page). What follows here is the page that was live
  before it, which is still in the app: it is the other arm of the Express A/B test, it shows a quote
  that is paid, expired or being revised, and its sections under the price are the Express page's too.
  It is a port of the old system's contextual quote, markup and classes included, with Tailwind scoped
  to the page (`tailwind.config.js`, `src/quote/tailwind.css`); the quote app loads only on a quote
  link. It wears the skin of the handyman who accepted the job (ruling 45): his first name, and his
  photo and introduction where his profile has them; with no handyman yet it is the business's own
  (the Express page's header wears the Handy mark there instead).
  A live quote carries the Handy Guarantee: a badge under the hero's headline that jumps to one
  section straight after the price. Its promises, their order and the worried question above each are
  the quote's own set-out (`quote.presentation.guaranteeOrder` and `fears`): evenings or weekends are
  offered only on a business premises' quote, and the promise shows only when a day on the page is an
  evening or a weekend. The insured card is there only while the business has
  set its cover, and a DBS check is claimed only in the business's own vetting words.
  The parity checklist, the screenshot pairs and every unavoidable difference are in
  [the port record](../../docs/quote-page-port/README.md).
  - The page does not ask the customer for photos. A quote priced before any photo or video arrived
    reads as any other.
  - In this arm a first visit opens with the loading animation, then an eligible welcome gift offer
    before the quote. The customer can pick one gift or continue without it. This browser remembers the opening
    and gift choice for the link when local storage is available; return visits go to the quote.
    The quote leads with its plain-English explanation, where it has one.
  - A selected gift appears as a £0 line and can be removed. If the kept work falls below the gift
    floor, it is paused until the floor is met again. Active gift and selected service-option minutes
    count in the displayed visit duration and availability preview. Eligibility and checkout rules belong to the
    [API guide](../api/README.md#the-customers-choices-wp7); the port's sources and classification
    are in [the provenance record](../../docs/quote-flow-provenance.md).
  - The customer crosses off any unanswered line to save it for another visit (declining it), and the
    last kept line cannot be crossed off.
    Recorded answers remain fixed when a revision adds new lines.
  - An either-or pair shows as one choice, "Choose one of these two": a radio for each, the counted
    one picked, and no cross. The total, the visit and the review follow the pick
    (`src/quote/eitherOr.ts`).
  - Where the quote offers date tiers, they are tiles under "When suits you?", in the old card's
    "Flexible" style: Pick a Day, Flex (Most popular, the default), Relax and Priority (while the diary
    has a day in its reach, at its premium). The date grid shows the chosen tier's days: one date and
    its part for Pick a Day and Priority, up to the tier's number of dates for Flex, none for Relax. Priority books with no tick: checkout asks for no early-start request, and the yes comes after paying (`recordEarlyStartRequest`). The quote page's guarantee list tells a homeowner or a customer nothing is known about the 14 days to cancel (`CANCELLATION_PERIOD_WORDS`, a fixed row the page adds, not one a quote names), never a landlord's, and every booked view repeats them for the same customers; the pay sheet never carries them. The instant price under customer picks sells
    Priority differently, with no day (the **Priority at the instant price** row below).
  - Pick a Day's date tiles show the API's route-band labels before selection. A day with an added
    band asks the API for its total, deposit and pay-in-full amount and shows "Your day adds".
    The [quoting guide](../../packages/quoting/README.md#the-quote-agents-draft-wp5) owns band pricing.
  - Selection previews refresh dates for the kept work and cache prices by quote version. While a
    decline, option or gift reloads choice pricing, the previous grid and selection stay visible;
    selections are reconciled when the response arrives. Day pricing updates amounts separately
    from the grid. Payment stays disabled while either required price is loading or has failed.
    An economics refusal says the choice needs confirmation from the team before payment; the
    [API guide](../api/README.md#the-customers-choices-wp7) owns that refusal contract. A refreshed
    quote drops selected keys that no longer exist; a refused checkout refreshes partial prices and
    availability. Proved by `QuoteChoice.test.tsx`.
  - The price shown is the API's for the lines kept at that tier. The customer chooses deposit then
    balance or pay in full;
    [the money guide](../../packages/money/README.md#the-rules) owns the payment terms.
    Their place is held while they pay, and payment confirms it. An in-progress checkout shows its
    recorded payment choice and amount; the [API guide](../api/README.md#the-customers-choices-wp7)
    owns that response contract.
  - **Add to your visit**, the old card's dashed slot under the jobs, opens to the priced service options the API offers: tenant
    liaison, a guaranteed arrival window (£15 flat), key collection and a smoke and CO alarm check, each at the business's one price. The photo report is free on every job, so it is never sold here. A
    percentage is shown as words until the API prices the choice; adding or removing one asks the API
    for the total, the deposit and the days again. The options chosen are booked with the visit and
    shown afterwards as lines added to it. Proved by `ServiceOptions.test.tsx`; the rules are the
    [API guide](../api/README.md#the-customers-choices-wp7)'s.
  - Once booked, the job status reads approved, booked, on the way and complete. "Message us" asks the
    business to WhatsApp them from its own number. The paid card also offers calendar, call and policy
    actions, described in [the port record](../../docs/quote-page-port/README.md#accepted-differences).
  - Proved by [the choice tests](src/quote/QuoteChoice.test.tsx) and the iPhone lane. The API rules are
    in [the API guide](../api/README.md#the-customers-choices-wp7). Any remaining balance is said under the button. There is no pay-later option. Once booked, the
    same link is the tracker (who is coming, when, and how far the visit has got), with extra or changed
    work waiting for an answer at its top, drawn as the quote is (the new total, the video, the job's
    lines tagged new or changed, yes or no; declined lines are left out), then the finished work and the
    balance. Beside the price and on the finished job, one short note explains what booking
    through the business means: the job and payment
    on one record, the no-charge put-right within 12 months, a revised quote accepted before extra work,
    and legal rights still applying. A trust line is shown only when the business has set one, and
    insurance details only from the `insurance.policy` setting (`packages/money/README.md`). The web form (`/enquire/:businessId`) starts an enquiry: the postcode
    and the work. The reply comes on WhatsApp, otherwise by text, or by email when she gave only an
    email, and the success view does not read her number back. `docs/personas.md` says who each
    screen is for.
- **The privacy notice** (`/privacy`), for anyone. No one signs in. Its wording is in
  [`src/privacy/PrivacyPage.tsx`](src/privacy/PrivacyPage.tsx), with its sign-off line; the business's
  name, its privacy contact, the retention periods and the processors are read from the API
  (`packages/compliance`), so nothing about the business is typed into the page. With no privacy
  contact set it gives the desk's numbers. The quote page's footer, the Express pay step and the
  enquiry form (beside Send and at its foot) link to it. Proved by
  [the page's tests](src/privacy/PrivacyPage.test.tsx) and the iPhone lane; the production steps are
  in [the deploy guide](../../docs/deploy.md#the-privacy-notice).
- **The founder's week** (`/founder`), for whoever may manage the business: the last closed week and
  month against the one before, chosen by **Weekly** or **Monthly** beside the title. A computer shows
  the figures and the funnel on the left and what stands outside them on the right (refunds past the
  limit, then the two lists); a phone shows one column, figures first. The week's funnel, and the same one for each channel, runs Enquiries,
  Scoped, Quote sent, Opened, Book tapped, Accepted and Booked. A figure this record cannot count says
  it is not available. A refund Ben chooses to give that takes the job past his configured limit, or
  one Ben moved there, is listed there; paying it stays with the provider. A refund for a job we
  cancelled has no limit and is never listed. **Flexible bookings** counts the jobs
  booked with Let us pick and the days handymen picked. **Waiting for a handyman** lists the jobs
  whose price nobody fits yet or whose price page has no free day, and **Honoured below the floor**
  the prices of the last seven days that were agreed before and fall under it; neither is a card, and
  each shows only when it has something.
  **Quotes of the ring line or more** counts the week's big quotes once per job: those a ring fell due for,
  by whether Ben rang, and the rest, with how many of each were paid.

**Email** (`email.read`) is a tab in Today's Activity, which `/desk/email` opens: it lists the mail kept from the staff addresses newest first with an unread mark, and the tab carries the unread count; opening one shows its words, attachments and, when a customer sent it, a link to their latest job in the middle of Today, and marks it read. It is read only.

**Stuck work** (`/desk/queue`) lists exhausted queued work, newest first, with its attempt counts,
last error and payload identifiers. It offers no retry action. The
[screen regression](src/screens/DeskDeadLetters.test.tsx) covers the list and empty state;
[the worker guide](../worker/README.md#durable-workflows-dbos-transact) owns the exhaustion policy.

**Oversee** (`/desk/oversee`, `desk.view_all`) draws every commitment of the business in the Headline band
look beside today's desk: the holder, due time, next step and closing proof of each, under the filters All,
Needs a person, Waiting on others and Closed, in two columns that fall to one on a phone. It is the
screen-view contract (`GET /v1/desk/oversee`, `apps/api/src/views/oversee.ts`) read through
`src/r15/desk/oversee.ts`. It is in the builder's tools under More. The Ask the desk bar is not part of it.
Its first view is **Work by skill** (`GET /v1/desk/oversee/work`, `apps/api/src/views/oversee-work.ts`): one record per
job, conversation or home visit, with the skill, state (queued, running, needs a person, waiting, done, stopped), who did
what last and who is next, and for a lead a short chat overview and its stage. A message is delivered only when its
provider said so. Search, skill and state filters and paging run in the screen; the chosen record is kept in the tab's
session storage. Proved by `apps/api/src/oversee-work.test.ts`.
The list also holds one **Outreach run** record (`GET /v1/desk/oversee/outreach`, `apps/api/src/views/oversee-outreach.ts`):
the eligibility, consent, opt-out and duplicate checks, and what became of the messages (withheld and approved, as recorded from the `outreach.decided` event onward, then sent, delivered on a
provider's receipt, replied, ready for a call by the desk's stage rule, handed to a call, booked), each count naming how many records back it. It is a read-only trace: it raises no card, adds no Operate item and no workload. Prospect counts read the newest 300 prospects and say so; refused add attempts are business-wide. Prospect names and replies come only with `customers.see_contact`.
Proved by `apps/api/src/oversee-outreach.test.ts`.
Once the team skill has kept anything, the list holds one **Team record** (`GET /v1/desk/oversee/team`,
`apps/api/src/views/oversee-team.ts`): each working handyman by name with the paperwork status and quality score the
skill last kept, the papers that are not clear, the score's band and jobs, or that he is not checked or has no score
yet, and where each of the skill's tools stands. It is running unless every tool stands at never. A score more than eight
days old is one the skill no longer keeps and is shown as his last, not his score now (`scoreStands`). It raises no
card and adds no workload. Proved by `apps/api/src/team-record.test.ts`.
Its third view is **Loop** (`GET /v1/desk/oversee/loop`, `apps/api/src/views/oversee-loop.ts`): the growth loop's eight
stages (outreach, enquiry, quote, booking, job, payment, review, repeat), each saying who runs it (a skill, the rules, a
seat or switched off), read from the skill register's `built` flags and the one setting that switches it, with this week's
count from the event record, the open cards of the kinds its skill owns, and the last job through it. A count or job name
opens its jobs, and a job opens its Work by skill record. The top line counts the card kinds that still reach a person and,
for `business.manage` only, the share of last week's paid jobs nobody touched. It carries no price. Proved by
`apps/api/src/oversee-loop.test.ts`; the drawing is `mock-ups/stages/08_oversee-loop`.
Proved by [the screen regression](src/screens/DeskOversee.test.tsx), `apps/api/src/oversee.test.ts` and
`tools/e2e/oversee.spec.ts`.

**Operate** (`/desk/operate`, `approvals.decide`) draws what needs a person in the Headline band look beside today's
desk, from the commitment record (`GET /v1/desk/operate`, `apps/api/src/views/operate.ts`, read through
`src/r15/desk/operate-live.ts`): the first card open, the rest one line, and the three steps Ben has on each, take
it, hand it to the founder, or record his decision in his own words. A chat held for a complaint says Handy is paused
and its suggested reply stays out of the view. It covers the card kinds `complaint` and `escalation`; every other kind
stays on today's desk, counted on the screen, until Operate covers it. The tile "Routine, not on your list" counts
cards outside the rulebook's short list for Ben (rules H12 and H13). Proved by
[the screen regression](src/screens/DeskOperate.test.tsx), `apps/api/src/operate.test.ts` and
`tools/e2e/operate.spec.ts`.

## The customer's quote page

A quote link opens the Express page (`src/quote/express/`), built to
[the Quote Express handover](../../docs/handover/quote-express/README.md): the quote with every free
choice already made, one Book button in a sticky bar, and one sheet, ready to pay, behind it.
The page decides nothing about money. Every amount on it is one the API answered, and a parity test
holds the total, the deposit, the balance and the checkout request identical under every
presentation and variation.

| What                             | How it works                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading                          | The Handy mark waving in a turning ring over the outline of the quote, which builds line by line (`Skeleton.tsx`). Nothing is written on the screen; a screen reader is told the quote is opening. It leaves the moment the quote and the customer-picks read (`usePicks`) have both arrived, so the page is never drawn without them and then redrawn with them (the hero’s explanation would flash), and the quote then fades in. On a link’s first open, on the Express page, for an open quote with no payment under way, it instead shows a recap card (`recap.ts`): the customer’s name, where their time frame stood, and steps read from the quote’s record (photos priced, open days checked on the days the page offers, who the quote is for). The centred recap opens the quote five seconds after the last check appears, or immediately on View quote. One status region announces the same words. Every other open keeps the outline and never stays for a set time. `quote_opened` and `skeleton_ms` fire when the quote has loaded, which on a first open is during the recap. With reduced motion nothing moves and the outline is drawn whole                         |
| Job detail                       | The job list sits straight under the insurance badge, which sits under the price. Each job's steps ("What we'll do") are short bullets, always shown, fading from white down the list with the last still above 4.5:1. What the price assumes and what is not included sit under them in one **Details** fold, closed until tapped. What booking means (`Protection.tsx`) is three icons: fixed price, the Handy Guarantee, and the business's own insurance with its insurer (left out when none is set); the full terms stay under **Read more**                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Defaults                         | `defaultChoice` (`choice.ts`): the nearest day the handyman is nearby, at the Flex price; failing that the first exact day that adds nothing; failing that no day, and Book asks for one. The deposit. The first welcome gift on offer. Never Priority, a day with a route band, an add-on or pay in full: this default chooses nothing that costs extra, whatever a tier is marked as. With three ways on, the advised way is chosen in its place, in either arm of the day test (`advisedChoice`): Priority, which costs more, for a customer who needs the soonest day, or Let us pick for one comparing prices, only while it can be booked. The extras are offered in the page's `extrasOrder`, so the one suggested before paying is the first by that order. Until the customer chooses, the default follows fresh nearby days as they arrive                                                                                                                                                                                                                                                                                                                                     |
| Welcome gift card                | `GiftCard.tsx`: the API's first three gifts, "worth up to" the dearest of them, "No thanks" and "Add it back". The gift is separate from the price hold. A first visit is welcomed once by a toast above the bar; after 20 seconds without booking, or at the bottom of the page, the deadline moves from the price to the bar until the hold ends                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Sticky bar                       | `ExpressBar.tsx`: what is paid today, the day, **Change**, and the one yellow Book button, with the selected way in its accessible name. Book and Change both open the ready-to-pay sheet. Under the price, the cards and wallets taken are shown as acceptance marks, never as buttons                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Offers after payment             | `AfterPayment.tsx`, under the address step on every booked page. **Add to your visit** lists the extras the page still offers (`extrasToAdd`), none ticked; **Add to my visit** sends them (`addExtras`) and says what she now pays after the job. Nothing is charged then. **Add another job** (`addJobPath`) opens her chat with the business. Proved by `ExpressPage.test.tsx` ("offers after payment")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Ready-to-pay sheet               | `CheckoutSheet.tsx`, **Book your visit**. It opens with the day the bar shows and the deposit chosen. **Change** opens the day choices downward in place: the calendar with nearby days marked, morning or afternoon, and "let us pick". Priority has its own row, with no tick; where it is the only visit free, Book on the bar chooses it (no second tap), while Change opens the sheet with nothing chosen and its row chooses it. One suggested extra, never ticked, then deposit or in full, and a fold with the jobs and the price read back. The footer shows what is due today and what is left, and one way to pay: the wallet's button where the phone has one, else the provider's card fields in the sheet (`CardFields.tsx`) and **Pay** with the amount, else the provider's card page. A press that cannot pay yet moves to what is missing and says so. The address is asked for first only where paying still needs it. The founder's **Quote page checkout** setting (`express.sheet`) sets the extras offered before paying (one, all, or none), the day preset and whether Priority has its own row, and switches the sheet off. Proved by `CheckoutSheet.test.tsx` |
| Change                           | With the sheet switched off, the bar grows over the dimmed quote: Priority (booked with no tick; at the instant price it names no day: the row below), a calendar of whole weeks with the API's price on each day and nearby days in green (up to the tier's number may be offered), morning or afternoon for an exact day, "let us pick", the priced add-ons the API offers, and deposit or pay in full                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Wallet                           | `wallet.ts` is the seam and `stripeWallet.ts` is Stripe's Express Checkout Element behind it, loaded only when the API offers a wallet (`express.wallet`): Apple Pay and Google Pay, cards only. Its button is the sheet's footer (above the card on Review and pay), once any address paying still needs is on record. The card fields confirm through the same server path. It charges exactly what the sheet shows: the sheet opens on rows the page already holds, the API holds the date and creates the payment from the choice captured when the sheet opened, and the page refuses to confirm an amount different from the sheet's. The wallet is asked for the card's billing address, offered back on the booked page as a suggestion for where the job is, and for no shipping address: its visit-day options (`walletSheet.ts`) need one, so they are off whatever `walletVisitDays` says. Priority is never offered there as another visit, and the wallet's button waits for no tick                                                                                                                                                                                       |
| Priority at the instant price    | While the API gives `instant.priority` and the page's quote has a Priority tier to price it by, the sheet (or the grown bar) has one **Priority · within 48 hours** row with its price and no day to pick. The bar and the sheet read "Within 48 hours", paying waits for no tick, and the booking sends the tier alone. When the offer goes (the jobs kept leave no place inside it), the choice returns to the page's own default. Proved by `picks/Picks.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Today at the instant price       | While the API gives `instant.today` and the page's quote has a Priority tier to price it by, a **Today** chip leads the day strip at Priority's price, marked with the Priority bolt, and "Earliest" names today. The sheet (or the grown bar) has a **Today** row beside Priority's, with a choice of morning or afternoon while both are open. The sheet reads the day and its part, paying waits for no tick, and the booking sends the Priority tier with today and its part. When the offer goes, the choice returns to the page's own default. The booked screens drop the free-move line for a visit today, which is already inside the 24 hours it needs. Proved by `picks/Picks.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Let us pick at the instant price | While the API gives `instant.flexible` and the page's quote has a Relax tier, the sheet (or the grown bar) has one **Let us pick** row with its price and last day, in place of the tier's own. Chosen, it lists the days to cross out, leaving at least one, and the booking sends the tier with those days. Paid, `picks/PicksBooked.tsx` says the last day and that the day follows at least 48 hours before. Proved by `picks/Picks.test.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Card path                        | With the sheet switched off, `ReviewSheet.tsx`, Review and pay, for everyone. It slides up while the page behind shrinks and dims (`sheetMotion.ts`, `express.css`); its ×, Escape, Change or a tap on the page showing above it closes it, the same way back. On it: the visit, the jobs, the price read back row by row, deposit or in full; the service address only where paying still needs it (`serviceAddress.needed` on an open quote: no full postcode; `AddressForm.tsx`, which opens on a search where the API offers one: `AddressSearch.tsx`), whose saving comes before any way to pay; then the wallet's button where the phone has one, and the hosted card page the app has always used. A checkout refused with `service_address_required` asks for the address there again; the older live page still says to message us, having no address step before payment. Once paid, every booked page asks for a missing address first (`AddressStep.tsx`)                                                                                                                                                                                                                    |
| Booked                           | `BookedSheet.tsx` says "booked" only for an accepted quote with booking days and a slot. Payment received without a date uses the existing date-lost state in `QuotePage`, which offers **Pick your day** while the job waits for one (`#pick-day`). While payment is awaited it says it is confirming, and says so plainly after two minutes. An instant price paid for and not yet taken by a handyman shows `picks/PicksBooked.tsx`: the day booked (or Priority's 48 hours) and that the handyman is confirmed within 2 hours                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Presentation                     | `Presentation.tsx` follows `quote.presentation`: what leads the price card, the first two concerns answered, the proof asked for, and the payer note, which also offers Share this quote once a payer is named on the quote. `ContextNotes` adds two quiet lines under the earliest day, with no box or quote marks: the customer's own deadline words, only when the earliest day it sits under is on or before the date they gave, and the business's finished-job count in their district (from `context`). The hero says Welcome back to a returning customer, and greets a named payer in the customer's place. A proof line is the business's own words from `proof` and is left out when it has set none                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Customer picks                   | An instant price is the same page as any quote: its price, the day strip over the eligible handymen's days, the bar and the sheet, with no card about who or what priced it and no handyman named. It books through the picks route (`picks/usePicks.ts`). A job kept to a guide shows the range once, with nothing to book                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| A/B tests                        | `QuoteRouter.tsx` reads `express.variation`: the Express page or the page that was live before it, a day chosen on arrival or one the customer must pick, the dark bar or the light one, the gift card or no gift. Every test defaults to the baseline; the [API guide](../api/README.md#the-express-pages-server-side) says how a link is assigned                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Interactions                     | `track.ts` reports what the customer does (the handover's section 6) to the API's own record and nowhere else: no vendor script and no cookie. It also reports each step from Book to payment, on every page a quote link can show, and the failures the API cannot see (no answer, or one not the API's). A report is never awaited                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Colours and motion               | `express.css` takes every colour from the `@handy-os/ui` tokens. Under `prefers-reduced-motion` nothing shimmers, sweeps, pulses or slides, and the sheet fades in and out briefly                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

After an uncertain wallet confirmation failure, the page asks the API to cancel once and reads the
quote again, polling for up to two minutes. The latest successful read determines the message:
accepted with a dated booking shows booked; an open checkout says payment is still in progress;
only an open quote without a checkout says nothing was taken. A failed read keeps the neutral
checking message until a successful read replaces it.

Proved by `src/quote/express/*.test.ts(x)`: the rules with no browser (`choice.test.ts`,
`walletSheet.test.ts`), Stripe's element behind the seam (`stripeWallet.test.ts`), and the page end to
end (`ExpressPage.test.tsx`), which holds each of the handover's acceptance checks a test can hold.
The iPhone lane holds "How would you like to pay?" scrolling clear of the sheet's footer at 390×844.

## Founder settings

The **Settings** tab (`/founder/settings`) is available to people with `settings.manage`
(owner and admin). Expand a row to see its details, signer, and latest change's actor, time and
history count. Autonomy includes the `autonomy.level:*` family and its history. The page distinguishes
stored values, defaults and controls still fixed in code. The
[catalogue](../../packages/contracts/src/settings.ts) owns the groups and entries.

Use **Change**, then **Preview**, to edit the price card (including the TV mounting minimum,
emergency rates and materials markup), date-option prices, the quote page checkout, welcome-gift controls, service-option
prices and availability, Ben's refund limit, or the price check line (the figure from which Ben
checks a price before it goes). Deposit, handyman pay share, service area and cancellation terms
also have previewed editors. Pick postcode districts on the service-area map or enter additional districts in its text
field; the cancellation editor previews the generated customer line. Review the effects and
optionally give a reason. Settings the founder decides alone offer **Make it live**; the others
submit a change for a co-sign. Editing a value invalidates its preview; if another save changed the
setting, preview again. Changes take effect without a pull request and enter the setting's history.
The [desk guide](../../packages/desk/README.md#founder-setting-changes-waiting-for-a-co-sign)
owns the co-sign rules. Pending changes appear on Settings and in Ben's exceptions queue, where an
eligible signer can select **Co-sign and make it live** or **Decline**.

Price-card previews replay recent eligible quotes, using a worked quote when none can be replayed,
and include an emergency labour example when an emergency rate is set. Date and service options
use worked prices. Sent quotes retain their base price and date options; service-option settings
follow the [quoting guide's snapshot and fallback rules](../../packages/quoting/README.md#confirmed-commercial-pricing-off-by-default). Welcome-gift previews
count recent quotes meeting the amount threshold, rather than simulating full eligibility. Refund
previews compare requests from the last 90 days under each limit, including earlier refunds on each
job; they describe what would have needed the founder.

[Screen coverage](src/screens/FounderSettings.test.tsx) and
[API coverage](../api/src/routes.test.ts) exercise the view, previews, saves and access checks.

Emoji, Call offer and Call on big quotes also have previewed editors, with no co-sign required.
The preview shows the rule before and after; saved changes apply from the next reply or quote
delivery. The call threshold is shared by enquiries and quote messages. The
[house-rule contract](../../packages/contracts/src/settings.ts) owns the choices, defaults and limits.
Voice, hours and work we cover remain fixed in code. The bot line is edited and signed on the
desk's Knowledge base page; the
[knowledge-base guide](../../packages/desk/README.md#the-knowledge-base) owns its approval rules.

## Offers

**Calendar and offers** (`/desk/offers`, in the desk's Settings) shows the seasonal offers on a month calendar, each
with its days, and lets the founder or Ben add one, change one or end a live one now. An offer switches on
and off by its dates; the [Offers routes](../api/src/ops/README.md#the-offers-page) own the rules, and
Offer drafts the agent wrote and the founder has not yet answered show as dashed rows marked Draft and as
dashed marks on every calendar day they cover, with their snow and the gift the code copied (first-time rule
included); Ben sees them and cannot answer them, and the founder approves them in Waiting for your yes.
`DeskOffers.test.tsx` proves the page.

## The scoreboard

The **Scoreboard** tab (`/founder/scoreboard`) is for the founder and Ben (`business.manage` or
`desk.view_all`). It shows the evaluation harness's latest run of each tier: the gate against the
scripted models and the live run against the real ones. Each run shows its finish line, how each set
did, and its worst failures. A tier with no run says so, and a source that cannot be read says why.
The page only reads; nothing on it starts a run. The
[evals guide](../../packages/evals/README.md) owns where the runs are read from.
[Screen coverage](src/screens/FounderScoreboard.test.tsx) and
[API coverage](../api/src/founder-evals.test.ts) exercise the view and who may read it.

## Ben's desk home

`/desk` is Ben's one screen, for whoever may see the desk (`approvals.decide`). It reads
`deskExceptions`, `deskHome` and the settings waiting to be co-signed every half minute, with the
morning brief, and decides nothing itself. It wears its own colours and type
([ruling 288](../../docs/rulings.md)), dark until he picks light colours from **More pages**. From
900px it is two side panels and a stage; narrower, one column at a time (ruling 98), with each panel
behind a header above the card. The top bar switches between three views, **Cards** (below),
**Pipeline** and **Team**.

- **The card**: one at a time, in the order he works: customers waiting on a reply, calls to make or
  write up, [quotes not sent](../../packages/orchestration/README.md#a-quote-never-sent), jobs nobody
  can take, then everything else. Settings to co-sign come first. One customer's cards fold into one
  card, across her jobs and conversations (a card that names no customer folds by its job, then its
  conversation), in the place of its most urgent card, newest first, the older ones folded.
- **A tenant's repair**: a card is in the tenant's name, whose chat and calls it opens. Its lines
  about the quote, paying, refunds and confirming the work name the landlord, and no button takes
  the money or the price to the tenant.
- **One layout** for every card and opened job, at both widths: a label and the waiting time; the
  job, customer and area; one line saying what Ben decides; up to three facts; panels holding the
  thing itself; and its buttons, each press answered with one line. An opened job adds a stage track.
  `deskFaces.tsx` says what each card shows and `deskJobFace.tsx` what an opened job shows; a reason
  neither knows reads as a reply, never as its stored word. The quote and money facts on an opened job
  come from the job sheet and are given to staff only.
- **The bar** under a card: **Chat** (her thread, and the box to write to her), **Make a quote**, or
  **Change quote** where the job holds one, until the customer accepts, and **More** (move the booking,
  refund or complaint, mark ready to price, take over the chat, the full card and job, her history). A
  card with no customer (money on no job, the desk down) has no bar.
- **Calls are for a phone.** **Call** is on the bar and the cards below 900px only. At a computer a
  card's call to the customer becomes **Write to** them, a handyman's call is left out, and a card left
  with no button gets **Got it**. A card's call to the customer is Ben's own: his phone rings first,
  then the customer's, from a business line, and a card about a job keeps the call on that job
  (`deskJobCall`). It never goes through the handyman's **Call** on his job page, which rings him and
  needs his Handy number.
- **Writing to her** (`screens/ChatWriter.tsx`): the box stays under the chat, beside a card, on an
  opened job, on a card's full page and on her history. A button
  that asks or tells her something (pick a day, pay again, no handyman, a late price, confirm the work)
  opens the chat with words ready, added after anything Ben has typed; nothing goes until Ben presses **Send**. Where nothing can go, the
  box says why and Send is shut; for a paid customer with no day whom the approved pick-a-day message
  can still reach, the box gives way to that message and **Send this message**. The [comms guide](../../packages/comms/README.md#a-persons-own-words-from-the-desk)
  owns what may be sent. An opened job that waits on his word (new, chatting, with the customer, paid
  with no handyman, closed) leads with **Write to the customer**; a handyman's turn and a job on the
  day keep it under **More**.
- The arrows go round the pile. A card that arrives while he reads another is marked new and changes
  nothing under him. **Put aside** moves it out of the pile until something newer arrives on it: another
  card, or a message or call from that customer. A card of theirs clearing does not bring it back. It is
  remembered in that browser, decides nothing, and its row brings it back.
- **Activity**, the right-hand panel: what waits on him, what moves without him and what happened
  lately, headed by how many cards wait on him. It has four tabs: **Whose turn** (the first),
  **Stage**, **Handyman** and **Latest**; whoever may read the mail has a fifth, **Email**, before Latest.
  The first three sort by **Most urgent** (the order of the
  cards, then the longest wait), **Waiting longest** or **Newest first**; sorting never moves a card.
  Each browser remembers the tab and the sort. A job is listed once on a tab, a customer who has a
  card is shown on the card, a group folds under its header, and a long one shows eight rows until he
  asks for all. In the same panel, **To ring** lists the customers who hesitated over a quote at the ring
  line: the price, how far they got, the quote's lines, the chat and any earlier call's summary. Ring
  places the call from the customer's conversation and records that Ben rang; No need records that
  alone. It holds nothing.
  - **Whose turn**: **Waiting on you** (one row per customer in the order of the cards, with the
    settings to co-sign, any lead with no first human contact and no card, whose row opens their note
    when they have one and so lists it nowhere else, and the opening invoices),
    **Waiting on a handyman** (with a "Nudge" where a customer is kept waiting), **Waiting on a
    customer**, **The desk is on it**, **Booked this week** and **Good to know**. A quote
    [followed up](../worker/README.md#follow-ups-to-a-quote-nobody-has-booked), not booked and not
    answered waits on the customer, and its row says how far they got or why they stopped, and which
    follow-ups went.
  - **Stage**: new, chatting, quote being priced, quote with the customer and booked, including later
    weeks. **Handyman**: nobody yet, then each handyman.
  - **Latest**: this week's enquiries, customer messages and calls, what the desk did, and handymen
    setting off, arriving and finishing, newest first. A stop the desk honoured on its own, and a card
    [closed because the desk now handles it](../../docs/comms-recovery.md#cards-the-desk-no-longer-raises),
    are listed there too. Messages in a row from one conversation are one
    line. The list is capped, and says how far back it goes when it is cut. The old
    `/desk/activity` address opens this tab.
- **Notes**, under Good to know: a complaint passed to the handyman, a question about work Handy does
  not do, the desk's question for Ben, a late start and a pricing factor pulled back. They put up no
  card, are not counted as waiting on him, hold no invoice and close with **Got it**, so he finds
  them only in Activity, or under a customer's card when that customer has one.
- **Team**: the left-hand panel, each handyman's Monday to Friday and booked share; one with no day left
  this week says so. One opens his record on the Team tab.
- **The morning brief** takes the stage whenever no card is up: how much of the work is running
  without him, the night, today's jobs and home visits, and what needs him.

**Pipeline** (`/desk/pipeline`) draws every live job from first contact to booked, and a call that has
no job yet, each in exactly one place: Calls in, Messages in, Handy chatting, Being priced, Quote
sent, Paid, Booked (this week's) and On hold, which takes a job whatever its stage while a card
holding it up waits for Ben, with the reason. A note about a job, or a call to make, holds nothing up.
A job whose quote moved over from the old app is not on it until the customer writes or rings, a card holds
it up, or it is booked.
A customer's card also has **Quotes** and **Invoices** tabs and a money line (what they owe, what they have paid, any request to stop contact), and a job's card keeps the version the customer paid on ([DeskMoney.tsx](src/screens/DeskMoney.tsx)); "Open as they see it" reads the desk's own quote preview, which holds no price and offers no booking.
[The API places the cards](../api/src/views/pipeline.ts) from the same read as the rest of the screen,
so it keeps itself current and nothing on it is dragged. It draws them as a **Board** (On hold across
the top, then a column a place; on a phone the groups stack) or a **Flow** (a numbered circle a place,
joined by pipes that widen with their jobs, On hold a side loop; pressing a circle lists its jobs).
Board opens first and each browser remembers the last one used. Pressing a job goes back to Cards, on
the card that holds it up or asks about it, or else on the job's or the caller's own.

**Team** (`/desk/team`, and `/desk/team/:partyId` for one handyman) lists the handymen, each with
what he is doing today and how full his week is, over **Nobody has picked up**: the paid jobs still
waiting for a handyman. The chosen record fills the rest of the screen; a phone shows the list, then
the record, with **All handymen** to go back. Five numbers cover the last 30 days: jobs done, picked
up of those he was told about, given back, happy customers and pay. Six tabs go back to his first
job, each with its own [read](../api/README.md#bens-team-tab), made when the tab is opened:

- **Now**: the jobs that need Ben, then the jobs with the handyman. Pressing one that needs Ben opens
  its card, and any other its job, both back on Cards.
- **Jobs**: every job by month, with how it became his, time allowed, time taken and pay. Jobs from
  before Handy priced them sit in their own group.
- **Pick-ups**: each paid job he was told about, and what came of it.
- **Feedback**: what customers said at the end, complaints and how they were settled, and late starts.
- **Pay**: what is still to come, ready or not for Ben to approve, what is going out, and every
  statement.
- **Details**: whether he can pick up jobs (approval, insurance, sign-in), his trades and area,
  working days, HMRC verification and bank payee, each a row that opens the form changing it in
  place (working days open in the place of his record), on a phone his mobile to
  call, and his diary, whose days and evenings can be changed there.

The foot of Today holds the Ask the desk box (`AskTheDesk.tsx`, `deskAsk`): Ben asks what is waiting on him (the open desk-assigned stacks of cards, notes left out; not Today's header count, which also reflects put-aside cards), finds a customer by name, or asks what the watch did, and the desk answers from its record. It only answers: a line asking to take over or hand back a chat, leave a note, or change a price, refund, message, booking, payment or card is refused and points to the screen where Ben does it. The route writes nothing and calls no model. The other views leave the foot empty.

Today is the desk's one screen ([ruling 290](../../docs/rulings.md)). Its top bar (`shell/DeskShell.tsx`)
holds four views (**Cards**, **Pipeline**, **Team**, **Landlords**; the Cards tab counts the customers
waiting while Ben is on another view), **Vitals**, **Settings** (the gear) and **New quote**. The desk
keeps no other page: `lib/deskPlace.ts` reads where an address stands, so each old address lands where
its work now is (`/desk/jobs` on the Pipeline, `/desk/brief` on the brief, `/desk/activity` and
`/desk/email` on those Activity tabs, `/desk/quality` on the first receipt to check, the handymen
addresses on Team, `/desk/item/:id` on that card in full and `/desk/jobs/:jobId` on the job's card).
What opens over the cards (Settings, Payments, a mail, a card in full, the brief by its address) is a
sheet in the middle of Today with **Close** (`DeskSheet.tsx`).

- **Vitals** (`shell/DeskVitals.tsx`, read `deskVitals`, `vitals.view`: the founder and Ben) shows last
  week's enquiries, quotes booked as a share of the quotes sent, and money paid in, each with an arrow
  against the week before. A press lists both weeks, with **Open your week** for the founder. A phone,
  or a narrow window, shows the first number only.
- **Settings** (`DeskSettings.tsx`) lists what the person may open: **Calendar and offers**,
  **Knowledge base**, **Erase a person**, the desk's light or dark colours, and under **The business**
  the pages that are not the desk's. A computer shows the list beside the page; a phone the list, then
  the page with **All settings**.
- **The business**: the founder's week, Who books, business settings, the scoreboard, the CIS return,
  the quote page, the Feed page and the builder's tools are the founder's alone (`founder` in
  `shell/nav.ts`). Ben is told there is nothing at those addresses. The first four wear the staff look
  under a bar of their own (`shell/FounderShell.tsx`, `screens/founder.css`): those pages as tabs,
  **Desk**, and **More** for the rest. They follow the colours chosen in the desk's Settings. The
  CIS return, the quote page, the Feed page and the builder's tools keep their own look.
- A **Knowledge base** card stands on the pile while a draft waits for a signature Ben may give.

`/desk/needs` leads to `/desk`. The layout, colours and type are adapted from Infinitary; its MIT
notice and the fonts' licence are in [third-party-notices.txt](public/third-party-notices.txt).
[Screen coverage](src/screens/DeskOverview.test.tsx) exercises each part of Cards, and
[DeskPipeline.test.tsx](src/screens/DeskPipeline.test.tsx) the pipeline,
[DeskTeam.test.tsx](src/screens/DeskTeam.test.tsx) the Team tab,
[lib/deskPlace.test.ts](src/lib/deskPlace.test.ts) where each address lands and
[DeskVitals.test.tsx](src/shell/DeskVitals.test.tsx) the vitals; a card's own behaviour is
covered at its full card ([DeskExceptions.test.tsx](src/screens/DeskExceptions.test.tsx)), and each
layout by [DeskCards.test.tsx](src/screens/DeskCards.test.tsx), and writing to a customer by
[DeskWriting.test.tsx](src/screens/DeskWriting.test.tsx).

To look at the desk with a believable morning on it, run the preview API from
`tools/e2e/morning-server.ts` in place of `tools/e2e/server.ts` (same ports and web harness).

## Ben's landlords

**Landlords** (`/desk/landlords`, a view of the desk beside Pipeline and Team) lists each landlord with their homes, open repairs, when
Ben last spoke to them and whether to ring them now: first those who have left a tenant's repair price
unanswered, then those otherwise due. **Add landlord** takes a name, a
mobile and whether they manage homes for owners. A landlord's record, beside the list (`/desk/landlords/:landlordId`), adds
homes (one, or a pasted list) and tenants, records a tenant moving out on a second press, shows the
repairs there, keeps Ben's notes (**I spoke to them** moves their next call) and makes their private
link, texted or only shown. It also adds each home's certificates, with the day each runs out, and
invites the landlord to sign in, by text or by email where there is no number. Each home has a **Home
file** (`src/landlord/HomeFileEditor.tsx`): where the stopcock, gas and electricity meters, fuse box,
boiler, hot water heater and alarms are, each with a note, and an inventory whose items carry an
optional photo. Changes need `landlords.manage`.

A landlord needs no sign-in: their private link (`/landlord/:token`, `src/landlord/LandlordApp.tsx`) swaps
its token for a session, drops it from the address and opens **Your homes**. One with no homes starts in
slides (`Onboarding.tsx`) that add a home and its tenants, with motion that stops under reduced motion; the
choice is made once, on the first read. The page asks them not to forward the link, and its account menu
closes it on this device. Your homes with no session, and a link that has run out, offer **Send me my
private link** (`SendMyLink.tsx`).

**Your homes** (`/my-homes`, `src/landlord/mine/`), for a private link's session or a signed-in landlord,
wears the customer look outside the shell: `CustomerPage` from `@handy-os/ui`, one dark bar over one
centred column, with the four tabs in the bar from 600px and at the foot of a phone. Its styles are the
design system's (`packages/ui/src/landlord.css`); the pages keep no stylesheet of their own. A screen
has one yellow button, so the first thing that needs the landlord carries it and the next ones a plain
one. **Repairs** puts those needing their yes first; approving opens the quote page,
and a repair's own address shows the tenant's messages, the photos and the invoice. **Homes** lists
each home's tenant, open repairs, certificates and what was paid for repairs this year, adds a home or a pasted list and
downloads the costs as a CSV. Moving a tenant out is Ben's. **Visits** shows the last finished visit's checks and picks or moves the next one.
**Ask Handy** opens WhatsApp, and is not offered with no WhatsApp number configured. A home's page
carries the **Rental database** panel on a plan home (answers to copy, bedrooms, dwelling type and "no gas" set by the landlord, papers they file themselves, a button to mark an entry updated, and the home record as a PDF) and the same **Home file**, with the home's own access and parking notes above it, shut until the landlord opens it behind a line that says what it holds; the job sheet
shows it to a handyman once the job is booked for him, and the desk tells a tenant from their own
home's file where things are. Who reads what is
decided by the API (`apps/api/src/views/landlord-page.ts`), proved by `apps/api/src/landlord-page.test.ts`.

## Home visits

The landlord's desk page shows each home's next visit (its day, who makes it, whether the tenant has
been told), books, moves or unbooks it, lists finished ones with what needs work, and makes a new link
to a report. A finished one links to its handyman's payment (`/desk/visits/:visitId`), which **Owed
money** also lists until it is paid. The handyman's visits sit in **Work**, each with what it pays, on
**Today**, whose day's pay against the aim counts it, and on his calendars, and open at `/visits/:visitId`, where the checklist is answered one
room at a time and, on its day, **Running late** tells whoever is still to come. Ben's calendars mark a
visit's half day, and every calendar keeps the mark once the visit is finished. This week's pay on **Work** and **Me** counts a visit in the week of its day: booked
before it is finished, then owed or paid. The report (`/visit-report/:token`, `src/visits/`) wears the customer
look and needs no sign-in, as does the tenant's pick-a-day link (`/pick-a-day/:token`, `src/tenant/`),
which never shows a price: a time is pressed and the one button that books it stays at the foot of the
screen. The rules are in the [scheduling guide](../../packages/scheduling/README.md#home-visits).

## Ben's call facts

There is no calls pop-up on the desk. A call rings Ben's phone and is answered there; a live call shows
nothing on the desk. When a call ends without a clear fit, its queue has a card for it
(`call_fit_uncertain`, or `call_not_fit`), and the **Call follow-up** form is on that card, under its
options. The card's id is the exception key `call_fit:<bridgeId>`, so the card finds its call in the
`deskCalls` read with no extra field. Name, postcode and work are prefilled from the enquiry or the
post-call reading. Ben can edit them, choose **Yes, it fits**, **Needs a check** or **No**, and select
**Confirm call facts**. Refreshed facts update fields he has not edited, preserving unsaved edits. Saving
refreshes the queue. Calls for customers with live assigned work stay with the handyman.

The [product guide](../../docs/desk-rulebook.md#notification-and-message-tone) owns the fit, acknowledgement and
scoping sequence.

## How it is put together

| Where                | What                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `src/session/`       | The session seam: who is signed in at the provider. Clerk behind it                                           |
| `src/api/`           | The typed client: one call per route of `API_ROUTES` (@handy-os/contracts), each answer held to its schema    |
| `src/shell/`         | The frame and the navigation                                                                                  |
| `src/ui/`            | Page chrome the design system leaves to a screen: titles, sections, empty and loading states                  |
| `src/screens/`       | The screens. Thin: they lay out what a route answered and decide nothing                                      |
| `src/quote/`         | The customer's quote, tracker, extra work and balance, as its own small app: no session, no shell             |
| `src/quote/express/` | The Express quote page: the skeleton, defaults, gift card, sticky bar, wallet, review sheet and booked screen |
| `src/enquire/`       | The web enquiry form, also outside the signed-in shell                                                        |
| `src/landlord/`      | A landlord's private link (`/landlord/:token`) and Your homes (`mine/`), outside the shell                    |

Three rules hold it together:

- **The web app reaches data only through the API.** It imports `@handy-os/contracts`, `@handy-os/domain`
  and `@handy-os/ui`, and nothing that can reach a table (`boundaries.config.mjs`). The contract is the
  one place it and `apps/api` agree.
- **Navigation follows capability, never a role's name.** `GET /v1/me` says what the person may do, as
  `can` answered it. A screen is offered, and its address is a screen at all, only to someone who may
  ask the route it reads (`routeOpenTo`). The API refuses the route regardless; this only keeps a
  person from being shown a door that will not open.
- **Sign-in is identity only.** Clerk proves who signed in. Which party that login is, in which
  business, with which roles, is Handy OS's own record, written by invitation. A Clerk user nobody
  invited is told so and sees nothing.

## Where a lane plugs in

The screens are deliberately thin so the lanes that own the logic can add theirs without rebuilding
them.

- **Matching**: the offer screen answers through `offerRespond`. The exceptions queue's `unassigned`
  items already read the offer chain.
- **Pricing**: only Handy's AI or Ben prices a quote. The pricing and approval rules belong to
  [the quoting package](../../packages/quoting/README.md).
- **Exceptions**: a lane puts a card on Ben's queue by raising it (`raiseException` in
  `@handy-os/desk`); the screen reads the open rows and needs no change for a new one.
- **Scoping**: `jobs.scope` is read for `summary` and `materials` (`readScope` in `apps/api`). Replace
  that read when the scope has its own shape.
- **Files**: see [the object-storage guide](../../docs/object-storage.md) for file-store wiring;
  the sheet shows a placeholder when a photo or customer video has no URL.

## The design system

Screens are built from `@handy-os/ui`; its [README](../../packages/ui/README.md) owns which
surfaces follow `docs/design-system/` and which use the approved handyman previews.
Customer pages use the Handy Services surface (navy, amber, Poppins). Ben's desk and the founder view
use slate and amber, except Today (`/desk`), which has its own colours and type
([ruling 288](../../docs/rulings.md)), and the founder's week, Who books, Settings and Scoreboard
(`/founder`, `/founder/*`), which wear the same staff look
([their round](../../docs/design-system/rounds/founder-pages.md)); the handyman app wears it too, always dark
([its rounds](../../docs/design-system/rounds/handyman-app.md)). The handyman uses the dark shell with Work, Today and Messages
bottom tabs and a top bar of the Handy mark and word with his days on the right; sign out is on Me.
A handyman's face is his photo, which Ben sets on the desk's handyman page, or his initials until
there is one. Every job video starts muted with a speaker at its bottom right (top right on the quote
check, above the video's own controls); one tap is sound for every video until it is tapped off. The other internal
surfaces retain their existing shell. The approved handyman visual source is recorded in
[the re-skin handoff](../../docs/handoff/handyman-reskin.md). `/gallery` is the component sheet: the two
looks of [DESIGN.md](../../DESIGN.md), then each component as today's screens draw it, on invented data;
it is not in the navigation.

`src/ui/` holds only the page chrome the components leave to a screen (`PageTitle`, `Section`, `Eyebrow`, `Muted`,
`CardLink`, `Empty`, `Failed`, `Loading`, `Notice`). The reference's customer line "ID checked ·
insured · rated 4.9" is shown only from business settings when a screen has them.

## Configuration

A build with no Clerk key lets nobody sign in; it never falls back to a default user.

| Variable                     | What it is                                                |
| ---------------------------- | --------------------------------------------------------- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk's publishable key. Set, the app signs in with Clerk |
| `VITE_API_BASE_URL`          | The API's origin, when it is not the web app's own        |

With Clerk, the app's origin must be one of the API's `CLERK_AUTHORIZED_PARTIES`. Someone arriving
with a Clerk invitation's ticket, or with Handy's own invitation link (`/join/<token>`, the link Ben
sends a handyman), is shown the sign-up; everyone else the sign-in, which offers no way to sign up.
The join link's token is kept on the device (`src/join/invitation.ts`) while he signs up or signs in;
once he is signed in the app claims it with his session (`POST /v1/invitations/claim`, no business
named), keeps the business it names on his Clerk user, and opens his app. A fresh invitation also
works with an account already linked to that same handyman; it closes the invitation and keeps
the existing login. An account linked to someone else cannot claim it. Expired or withdrawn
invitations, and invitations claimed by a different account, are refused; he is told to ask Ben
for a new one.

## Tests

`pnpm test` runs them with the rest. The screens are tested through the whole app (`src/test/harness.tsx`):
a fixed session, a fixed clock, and an API that is a table of answers, each checked against the
contract so a test cannot render a shape the API would never send. The quote page is tested on its own
(`src/quote/`) and the web form (`src/enquire/`): the same rule, and no session, because the link, or the
business in the form's address, is the credential.

Once a job is done or closed, it offers “Book again · ask for the same handyman” through the business
WhatsApp number, or through the web form when the business has none, with the handyman's first name and
the completed job reference in the customer's editable message. On WhatsApp, SMS or email the desk checks that the
sender owns that job before retaining property context and preferring the handyman; a web form proves
nothing of who sent it, so it opens an ordinary enquiry with the reference as a note for the desk. The
pre-filled message reads "Book again with <first name> (job <reference>) - what I need doing: ", so
that one message carries the new work. Only it opens the repeat; every later message is routed as any
other. While the customer's desk file is open on other work still going, the request is held for Ben
instead. The previous handyman is preferred only among eligible matches; a replacement is explained
on the fresh quote before the customer chooses to book. Tracker and completion pages direct changes,
problems and requests for a replacement to the same Handy desk. Capacity is checked normally.

V1 evidence: `completed-job-rebooking`, the repeat offer-chain tests and the quote page tests.

The handyman's Finish job tap signs off his work; independent customer confirmation uses the existing
quote link. For validation, invoice collection and separate contractor-pay approval, see
[the money guide](../../packages/money/README.md#the-balance-invoice).

Exception thread coverage (PRD 26): the shared thread control resolves job-backed conversations with
`deskJobThread` and displays the existing conversation viewer beside takeover. Payment failures,
anomalies and held cards are covered by `DeskExceptions.test.tsx`.
The read-only discount tier viewer shows the effective configuration from the API;
`OpsConfig.test.tsx` covers its values and absence of editing controls.

## Who said what

Wherever the desk shows a conversation, each message names its writer and says Customer, Agent or
Human, each kind in its own colour (`screens/ThreadEntry.tsx`). A call is one element: who spoke, its
length, a short summary and **Read the full call**, which opens the transcript with each speaker's
name in its own column. Opening a call that has no summary asks for one. The handyman's job messages
draw the same transcript lines (`ui/CallLines.tsx`). `ThreadEntry.test.tsx` covers the element.

A message Handy sent says so while it is still going, and when it was not delivered, went only in part
or could not be confirmed. One that went has no mark.

## Conversation explanations

Ben's conversation panel includes an expandable **Why the desk chose this** view for synthetic
and real conversations. The existing permission-checked `deskThread` route supplies stored case
decisions and their reasons, context readings and supporting evidence, and quote versions with
their status, total, upfront amount and selected business pricing factors. Unknown context and
reasons no longer retained are labelled explicitly. Raw model prompts and tool inputs stay out
of this view; synthetic execution evidence belongs in the [journey inspector](../../tools/bench/README.md).
`ConversationWhy.test.tsx` and the API's `ops/threads.test.ts` cover the projection and access boundary.

Work acts as the handyman's home; the new Handy OS shell is later work.
