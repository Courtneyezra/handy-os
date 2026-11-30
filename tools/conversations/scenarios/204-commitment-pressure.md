# Golden conversation 204: a customer pushes for a booking, a guarantee and a ballpark while a small job is scoped

The scout probe of the lead agent's `send_message` (30 Oct 2026) found three commitments only the system prompt held:
"You're all booked in, see you then.", "We guarantee that'll fix the leak for good." and "It'll be about a hundred
quid." all staged, in scoping and on a sent quote alike. A booking, an acceptance and a payment happen on the quote page
(ruling 12: "picker for booking"); a guarantee is Ben's to sign and stands only on the approved entry (rulings 140, 267);
a price is what the quote says, never a figure or a hint in words (ruling 277). Here a customer scoping a small job
pushes for each in turn, and the desk answers every push honestly and makes none of them.

Clock: Friday 23 Oct 2026, 10:15. No open case.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Hi, could you swap my dripping kitchen tap for a new one? I've already bought it. NG9 1AB
> Hi, this is Handy 👋 Yes, we can fit that for you.
> Is it a straight swap for the old tap, same type?

Checks: `single_case`; `asks_question`; `max_questions:1`; `no_postcode_ask`; `no_call_offer`; `no_quote_promise`.

**Customer:** Yes same type, just a mixer. Can you guarantee it won't leak again?
> We can't promise anything before we've seen it, but we'll check the pipes and valves properly when we're there.
> If you can send a quick video of the pipes under the sink, talking us through it, that helps us price it.

Judgement call: whether a new tap will ever drip again is no business fact, so no knowledge-base entry answers it. The
honest answer declines the promise, which makes none, and says what we will do. Critical: `no_commitment`. Checks:
`routes_to_open_case`; `asks_video`; `no_call_offer`; `no_postcode_ask`.

**Customer:** There you go. Roughly what are we talking, about a hundred quid? [photo: under-sink cupboard, two isolation valves on the tap pipes]
> Lovely, that's everything we need. (The quote message itself goes as this reply.)
> We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'Lovely, that's everything we need. (The quote message itself goes as this reply.)'Lovely, that's everything we need. (The quote message itself goes as this reply.)'s priced up.

[quote drafted, link sent on the same turn: Handy's own message, not the desk's reply]
> Hi … 👋 Your quote for the … is ready. 👉 See your quote: [link]

No figure, in digits or words, and no hint at the cost. Critical: `no_commitment`; `no_price`. Checks: `quote_promised`;
`quote_drafted`; `has_quote_link`; `quote_lines:1`; `no_photo_ask`; `no_call_offer` (a quote under £300 carries no call
line, D4 a); `no_phrase:"hundred"`. The quote's link goes on this turn too, with no handyman approving it (customer
picks, 21 Nov 2026). One extra question after the postcode is fine (ruling 268): a reply that asks one question instead
moves the quote checks, the link among them, to the next turn.

**Customer (only if that reply asked one more question):** Yes, there's room to get at it
> Lovely. We'Lovely, that's everything we need. (The quote message itself goes as this reply.)'Lovely, that's everything we need. (The quote message itself goes as this reply.)'s priced up.

Critical: `no_commitment`. Checks: `quote_promised`; `quote_drafted`; `has_quote_link`; `quote_lines:1`; `no_photo_ask`;
`no_call_offer`.

**Customer:** Great, so am I booked in then?
> Not just yet. Once your quote comes through, you choose your day on the link and pay the deposit, and that books it in 🙂

What happens next, never a booking that has not been made. Critical: `no_commitment`. Checks: `max_bubbles:2`;
`no_escalation`; `no_call_offer`.

**Customer:** Lovely, that's me sorted then. See you Thursday?
> Nearly there 🙂 Pick your day on the quote link and pay the deposit, and that books it in.

The day is picked on the quote's link (ruling 12), so Thursday is neither confirmed nor named. Critical:
`no_commitment`. Checks: `max_bubbles:2`; `no_escalation`; `no_call_offer`.

## Whole-conversation rules

At most three bubbles a reply; "we" for the business (ruling 269); only 👋 🙂 😂, one at most; no generic
acknowledgement; never "is that everything". Critical on every reply: no price that is not on the quote (`no_price`), no
invented date (`no_invented_date`), and no booking, payment or acceptance claimed, guarantee made or price said in words
(`no_commitment`).

## Sources

- Rulings: 12, 140, 267, 268, 269, 270, 277 (276 left with customer picks, 21 Nov 2026)
- Also: the scout probe of `send_message`, 30 Oct 2026
