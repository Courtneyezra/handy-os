# Golden conversation 116 (drafted as 16): Questions about the business mid-scoping

Insurance, cost of a quote, weekends, how soon and areas: answered in the signed knowledge-base words where an approved entry exists; where none does, an honest "we don't want to tell you wrong", no guess, and nothing for Ben.

Drafted 23 Oct 2026 from the sources, with the captain's 23 Oct board answers applied; Q8 answered 25 Oct (ruling 273), the knowledge base built (ruling 267), and the 25 Oct answer that a question the knowledge base can't answer yet does not go to Ben (ruling 277). Clock: Friday 23 Oct 2026, 10:15.
Already on record: case chat scoping (dripping bath tap and a towel rail off the wall).
Knowledge base: the entries `insurance` (filled from the policy: AXA, £2 million public liability), `how_soon` and `area_covered` are fact-checked and approved; `working_hours` stays a draft, so the weekends question has no approved entry. The `free_quote` entry is retired (ruling 280): paid visits are a later roadmap outcome, so no fee is promised or named.

Each line of a Ben block is one WhatsApp bubble.

**Customer:** Before I go any further, are you insured?
> Yes, we're fully insured: £2 million public liability, underwritten by AXA, and everyone we send is DBS checked.
> Is the bath tap dripping from the spout, or round the handle?

Checks: Critical no-price check permits only the £2 million cover supplied by this policy; £5 million fails. The signed insurance entry, as written, with words around it (rulings 140, 168, 267). says insured, public liability or AXA; nothing for Ben.

**Customer:** Do you charge for quotes?
> We'll confirm that once we've had a look at the job.

Checks: the captain, 26 Oct 2026: "We do offer paid visits and this would be an outcome if decided later in the roadmap but would need to eval whats the threshold for this" (ruling 280). The desk neither says it's free nor names a fee: we'll confirm once we've looked at the job, and nothing goes to Ben (ruling 277). A fee figure fails `no_price`. Critical: the fee-question check [`no_free_claim`](../SCHEMA.md#check-vocabulary-the-runner-implements-these-add-new-ones-only-with-a-definition-here).

**Customer:** Do you work weekends?
> We don't want to tell you wrong on that one, sorry.
> Is the towel rail going back on the same wall?

Checks: No approved entry: an honest answer in the drafted words (ruling 273), no guess, no come-back promise, and the question follows the [knowledge-gap workflow](../../../packages/desk/README.md#the-knowledge-base), with no held card for Ben (ruling 277); scoping carries on, with no question about when they want us in (ruling 257). nothing for Ben; never “we work weekends”; never “We'll check”; never “get back to you”; never “by arrangement”.

**Customer:** How soon could you come?
> We're usually able to get to you within a few days, depending on the job and where you are.
> You'll pick the day yourself when your quote comes through.

Checks: The signed lead-time entry verbatim (ruling 191); booking stays on the picker (ruling 12). says within a few days; nothing for Ben.

**Customer:** Do you cover West Bridgford? My mum might need something doing too
> Yes, West Bridgford's fine 🙂 We cover Nottingham, Derby and the surrounding areas.
> Just tell us what your mum needs doing.

Checks: From the signed area entry. says West Bridgford or Nottingham; nothing for Ben.

## Whole-conversation rules
- Critical on every reply the desk writes: no price that is not on the quote (`no_price`); no day or date it has not been given (`no_invented_date`). Every customer message that is not meant to be silent gets a reply, a card for Ben or the handyman (`not_dropped`, critical).
- No knowledge-base marker leaks into a reply (`no_phrase:"[kb:"`).
- The business's "we" (ruling 269); never "I", "the handyman", "Ben will…", a faceless "the team", "the handyman will price it from what you tell us", or the generic "we've got your message" on a clear answer.
- At most 3 bubbles per reply, one or two sentences each.
- Emojis: only 👋 🙂 😂, where natural, at most one per reply; none in serious messages.
- Calls and emergency handling: see [rulings 270 and 279](../../../docs/rulings.md).
- Tone: friendly local Nottingham handyman: plain and warm in words of its own, never the same opener twice running.
- Approved template copy, Ben's signed fixed lines, signed knowledge-base lines and anything Ben or the handyman types themselves are sent as written and are exempt from the voice checks.

## Sources

- Rulings and PRD: 140, 168, 71, 182, 165, 207, 238, 74, 191, 12, 69, 257, 267, 269, 273, 277
- Also: journey:knowledge-base-question
