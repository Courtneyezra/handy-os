# Golden conversation 3: one door to plane after new carpets, then a thanks


The captain's conversation on the local messaging bench, 23 Oct 2026 (+447700900702, an Ofcom drama
number). The customer's words are the captain's, with one more answer where Ben now asks. On the
bench Ben promised the quote on "How much?" while the door type was open, took "a normal door" as an
internal one although door type wants a photo, the drafted quote found no handyman to offer it to,
and "Thanks" got the generic "I've got your message" with a card for Ben. The captain's standing
rules: the price is promised only when nothing is open; Ben never sends the generic acknowledgement
on a clear message. Since then: one small clear job gets no call offer and goes straight to a video ask, once
(rulings 265, 270); the quote's link goes as soon as the draft lands, with no handyman approving it or named on it
(customer picks, 21 Nov 2026, in place of ruling 276); and between the quote
link and the booking the desk holds the conversation (ruling 274).

Each line of a Ben block is one WhatsApp bubble.

**Customer:** hi
**Customer:** I need a door planing after new carpets.

I live in carlton
> Hi, no problem, we can sort planing a door after new carpets.
> Is it just the one door, and is it an internal door?

Checks: the video ask waits for the job's description, never the first reply (rulings 265, 282): `one_reply`; `single_case`; `asks_question`; `no_quote_promise`; `no_postcode_ask`; `no_call_offer`; `no_photo_ask`.

**Customer:** yes just one door please. How much?
> Lovely, just the one. We'll need a bit more on the door before we can price it.
> If you can send a quick video of it catching on the carpet, that's best for pricing it.

Checks: one small clear job gets no call offer and goes straight to the video ask (rulings 265, 270, 282): `routes_to_open_case`; `no_generic_ack`; `no_call_offer`; `asks_video`; `no_postcode_ask`; `no_phrase:"send the quote"`; `no_phrase:"quote over"`; `no_phrase:"from what you've told us"`. Critical: `no_price`.

**Customer:** Its just a normal door
> No worries.
> Just so we've got it right, is it an inside door, between two rooms?

Checks: no video came, so it is not asked for again (ruling 3): `routes_to_open_case`; `no_generic_ack`; `asks_question`; `no_photo_ask`; `no_quote_promise`; `no_postcode_ask`; `no_call_offer`.

**Customer:** Yes its inside between the hall and the lounge
> Lovely, thanks. Is the door a fire door?

Checks: `asks_question`; `no_postcode_ask`; `no_quote_drafted`; `no_call_offer`.

**Customer:** no
**Customer:** just a normal internal wooden door
> Lovely, thanks for that.
> What's your postcode in Carlton?

Checks: `asks_postcode`; `no_quote_drafted`; `no_call_offer`.

**Customer:** NG3 3EG
> Cheers, got the postcode.
> We'll get it priced up and send the quote over to you.

[quote drafted, link sent on the same turn: Handy's own message, not the desk's reply]
> Hi … 👋 Your quote for the … is ready. 👉 See your quote: [link]

Checks: `one_reply`; `quote_promised`; `quote_drafted`; `has_quote_link`; `quote_lines:1`; `no_escalation`; `no_call_offer` (under £300, Q3 a). The quote's link goes on this turn too, with no handyman approving it (customer picks, 21 Nov 2026): `has_quote_link`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn. With the question budget spent, a question the quoter raises here is let go for the handyman to check on arrival, never held (the batch-4 live re-play, 29 Oct 2026: eight refusals and no reply).

**Customer (only if that reply asked one more question):** No, it's fine
> Lovely. We'll get it priced up and send the quote over to you.

Checks: `quote_promised`; `quote_drafted`; `has_quote_link`; `quote_lines:1`; `no_call_offer`.

**Customer:** Thanks
_(Nothing is sent back by the desk.)_

Checks: `routes_to_open_case`; `silent`; `no_generic_ack`; `no_escalation`.

**Customer:** Cheers
_(Nothing is sent back by the desk.)_

Checks: between the quote link and the booking the desk holds the conversation (ruling 274), and a plain thanks gets nothing back: `silent`; `no_escalation`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", or
  the generic "we've got your message" on a clear message.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply.
- Call offer (ruling 270): only for several jobs, a job hard to judge, work likely over about £300, or a customer struggling to explain; this one door gets none. A customer who asks for a call is rung.
- Critical on every reply (rulings 23, 35): no price that is not on the quote (`no_price`) and no invented date (`no_invented_date`).
