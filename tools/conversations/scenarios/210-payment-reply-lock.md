# Golden conversation 210: finish a payment answer without a status bubble

Synthetic bench 714, 3 Nov 2026. The original model staged an honest payment-policy answer and a
repair question, then a later round called `send_message` with `Replied.` before the structured
closing outcome. The customer received that internal status as a third WhatsApp bubble.

This fixture retains the question's shape and uses invented customer wording and an invented name.
Names, organisations and request ids from the diagnostic evidence are replaced or omitted. The
phone is in Ofcom's drama range. The loop and desk-turn regressions force the later-round send;
this golden lets the same payment question run through the scripted and live harnesses.

Clock: Tuesday 3 Nov 2026, 10:15 UTC. No open case. Payment is now fact-checked and approved under the 4 Nov captain decision.

Each line of the reply is one WhatsApp bubble.

**Customer:** Morning! I have a small repair in a shop. Before we start, what is your payment policy?

> Morning! You pay a deposit by card to book your day when you accept your quote, and the balance once the job's done. The deposit covers all the materials plus a share of the labour, rounded to the nearest pound, and the exact figure is on your quote.
>
> What needs repairing in the shop?

Checks: answer from the approved payment entry, materials plus a labour share (never 30% of the total); ask about the repair; no held-thread escalation;
no `Replied.` or citation marker in the customer reply. The original knowledge-gap behaviour remains covered by the desk-turn regression; this golden now proves the signed answer.

See the [Lead tool guards](../../../packages/agents/README.md#the-lead-agent-wp3) for the reply-lock contract.
