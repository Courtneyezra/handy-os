# Golden conversation 210: finish a payment answer without a status bubble

Synthetic bench 714, 3 Nov 2026. The original model staged an honest payment-policy answer and a
repair question, then a later round called `send_message` with `Replied.` before the structured
closing outcome. The customer received that internal status as a third WhatsApp bubble.

This fixture retains the question's shape and uses invented customer wording and an invented name.
Names, organisations and request ids from the diagnostic evidence are replaced or omitted. The
phone is in Ofcom's drama range. The loop and desk-turn regressions force the later-round send;
this golden lets the same payment question run through the scripted and live harnesses.

Clock: Tuesday 3 Nov 2026, 10:15 UTC. No open case. Payment remains an unapproved draft.

Each line of the reply is one WhatsApp bubble.

**Customer:** Hello, I have a small repair in a shop. Before we start, what is your payment policy?

> Hello, happy to help. We don't have our payment policy details to hand, sorry.
>
> What's the minor issue you need a hand with?

Checks: answer without invented payment terms; ask about the repair; no held-thread escalation;
no `Replied.` or citation marker in the customer reply. The unanswered policy question belongs on
the knowledge-gaps list, which the desk-turn regression verifies.

Several sends in the same model round may form the reply. Once that round ends, later rounds can
only close or flag/hand off to Ben, with no more customer bubbles.
