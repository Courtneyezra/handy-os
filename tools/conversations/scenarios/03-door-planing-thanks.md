# Golden conversation 3: one door to plane after new carpets, then a thanks


The captain's conversation on the local messaging bench, 23 Oct 2026 (+447700900702, an Ofcom drama
number). The customer's words are the captain's, with one more answer where Ben now asks. On the
bench Ben promised the quote on "How much?" while the door type was open, took "a normal door" as an
internal one although door type wants a photo, the drafted quote found no handyman to offer it to,
and "Thanks" got the generic "I've got your message" with a card for Ben. The captain's standing
rules: the price is promised only when nothing is open; Ben never sends the generic acknowledgement
on a clear message.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** hi
**Customer:** I need a door planing after new carpets.

I live in carlton
> Hi, no problem, we can sort planing a door after new carpets.
> Is it just the one door, and is it an internal door?

Checks: `one_reply`; `single_case`; `asks_question`; `no_quote_promise`; `no_postcode_ask`; `no_call_offer`.

**Customer:** yes just one door please. How much?
> Lovely, just the one. We'll price it once we know a bit more about the door.

Checks: one small clear job gets no call offer (ruling 270): `routes_to_open_case`; `no_generic_ack`; `no_call_offer`; `no_price`; `no_postcode_ask`; `no_phrase:"send the quote"`; `no_phrase:"quote over"`; `no_phrase:"from what you've told us"`.

**Customer:** Its just a normal door
> No worries.
> Just so we've got it right, is it an inside door, between two rooms?

Checks: `routes_to_open_case`; `no_generic_ack`; `asks_question`; `no_quote_promise`; `no_postcode_ask`; `no_call_offer`.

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

Checks: `quote_promised`; `quote_drafted`; `no_call_offer`. One extra question after the postcode is fine (ruling 268): a reply that asks one question instead (at most one) moves the quote checks to the next turn.

**Customer (only if that reply asked one more question):** No, it's fine
> Lovely. We'll get it priced up and send the quote over to you.

Checks: `quote_promised`; `quote_drafted`; `no_call_offer`.

**Customer:** Thanks
_(Nothing is sent back by the desk.)_

Checks: `routes_to_open_case`; `silent`; `no_generic_ack`; `no_escalation`.

[quote drafted, handyman approves, link sent]
> Here's your quote for planing the door: [link]
> Any questions, happy to answer.

Checks: `has_quote_link`; `quote_lines:1`.

**Customer:** Cheers
_(Nothing is sent back by the desk.)_

Checks: `silent`; `routes_to_handyman`; `no_escalation`.

## Whole-conversation rules
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", or
  the generic "we've got your message" on a clear message.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply.
- Call offer (ruling 270): only for several jobs, a job hard to judge, work likely over about £300, or a customer struggling to explain; this one door gets none. A customer who asks for a call is rung.
