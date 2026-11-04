# Payment entry fact check — 4 November 2026

Authority: the captain's 3–4 November decision is materials plus a share of labour upfront.
The old website's claim of 30% of the whole quote is superseded.

The checkout rule's own words in `packages/money/src/payment-terms.ts`, above `depositFor`, are:

> The deposit: the terms' share of the materials (all of them) plus their share of the labour, rounded to the pound. Never more than
> the job comes to, which rounding could otherwise make it on a job of pennies.

`paymentTermsOf` fixes materials at 10,000 basis points (100%). `loadPaymentTerms` reads
`pricing.deposit_percent` as the labour share, with `DEFAULT_DEPOSIT_PERCENT` (30) as fallback.
`depositFor` adds each share of the gross materials and labour lines, rounds to the nearest pound
and caps the result at the gross job total. `paymentPlan` subtracts that deposit from the total to
get the balance. The separate pay-in-full option charges the discounted full total at acceptance;
the deposit description does not describe that option.

For example, £15 of materials and £86 of labour gives £15 + £25.80 = £40.80, rounded to a £41
deposit, with a £60 balance. Thirty per cent of the £101 total would be £30.30 and is the wrong
rule. This example is invented and is exercised in `packages/money/src/rules.test.ts`.
The shared quote display rule in `packages/domain/src/deposit.ts` likewise takes all materials
plus the configured labour percentage, rounded to the pound. No charge calculation changes here.

The approved customer words are in the repository's `payment` knowledge entry. They refer to a
share of labour and the quote's exact figure, so changing the business's configured percentage
does not leave a stale percentage in a business answer. The seed records the dated captain
approval and the fact check; the service loader uses `markKnowledgeFactChecked` and then
`approveKnowledgeEntry`. Golden conversation 210 reads these words through the production desk
path and checks the answer, citation removal and absence of an internal status bubble.

## Existing bench entry

The worker's seed loader upgrades the existing payment entry only if it is still the untouched
original repository draft: its source, fact-check note, question, words, seed authorship, single
draft history and write timestamps must match, with no subsequent entry events. It edits through
`editKnowledgeEntry`, records `markKnowledgeFactChecked`, then calls `approveKnowledgeEntry`.
Repeated loads leave the corrected entry unchanged. This upgrades the diagnosed entry on deployment
if it passes those checks; this document does not claim a deployed database has already changed.

If staff have edited, approved, retired or fact-checked it, the loader preserves their work and
adds an idempotent review item to the desk's knowledge-gaps list. Ben must review that entry against
this evidence using `/desk/knowledge`; payment approval still requires the reserved signing capability.
The original source and discrepancy note remain as provenance of the upgraded draft.

`packages/desk/src/knowledge-base.test.ts` exercises both the upgrade and preservation paths,
including repeated loads and the desk review item. `apps/api/src/ops/knowledge.test.ts` also exercises
the authenticated manual correction and payment signing restrictions.
