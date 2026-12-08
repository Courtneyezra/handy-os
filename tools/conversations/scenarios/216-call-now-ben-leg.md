# Golden conversation 216: a yes to a call now, and each way Ben's office leg can go

Production, 17 and 18 Nov 2026: three call-now attempts, none connected. Ben answered and never pressed
1; his voicemail took it twice; a newer message superseded the leg. Each time the customer had been
told "OK, we'll give you a ring now." The founder, 19 Nov 2026: never tell the customer "now" until a
person has accepted the leg. Ben's leg is rung once the office taps Ready, and gets one attempt. The captain, 5 Dec 2026,
unticked callbacks: when nobody takes it, nothing is booked and one message carries the chat on. Since
23 Nov 2026 his answering is his acceptance: he hears no whisper and presses no key, and a handset's
leg is placed with answering-machine detection so its voicemail is a miss.

Turns 1 and 2 are golden conversation 3's.

**Customer:** Hi, my bathroom door sticks and won't shut properly, and the kitchen tap's dripping too
> We can sort both of those.
> Is it a wooden door, and does it catch at the top or the side?

**Customer:** It's a wooden one and it catches at the top. The tap's a mixer
> Thanks.
> Fancy a quick call?

**Customer:** Yes now please
> Lovely, just grabbing someone for you, give us a couple of minutes.

Checks: Ben's leg is placed this turn; the holding line promises no instant call.

**Event:** Ben answers the call-now leg, and the customer answers.

Checks: `silent`. The customer's phone ringing is the confirmation.

## Branch: Ben does not answer

_After turn 3 above._

**Event:** Ben does not answer the call-now leg.
> Sorry, we couldn't get to the phone just then. We can carry on here: tell us what needs doing, or send a few photos.

Checks: one message carrying the chat on; nothing booked; no retry call.

## Branch: Ben's voicemail answers

_After turn 3 above._

**Event:** Ben's voicemail answers the call-now leg.
> (the same message)

## Branch: Ben answers and the customer's voicemail answers

_After turn 3 above._

**Event:** Ben answers the call-now leg, and the customer's voicemail answers.
> Ben here from Handy Services. I tried to give you a ring just now. Reply here with what needs doing, or send me a few photos or a quick video of the job and I'll get it priced up.

Checks: the customer's leg carries background answering-machine detection, so the bridge is the
customer's miss, not a completed call: the greeting is never read as a conversation, and no "good to
speak" follow-up goes.

## Branch: The customer adds job detail before Ben answers

_After turn 3 above._

**Customer:** Oh and the door is upstairs
> Noted, upstairs it is.

**Event:** Ben answers the call-now leg, and the customer answers.
> (nothing is sent)

Checks: a message that only adds job detail keeps the call, so the customer is dialled and their phone ringing is the confirmation. Only a message that withdraws or moves the call cancels it.

Ruling 289 (7 Dec 2026): the desk offers a call unprompted only when the chat cannot get what the price needs, so this scenario's YAML now expects no call offer on a job the chat can price (or, for 03 and 216, a customer who says the job is hard to explain). The YAML is the oracle.
