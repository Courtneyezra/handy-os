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

The seed loader deliberately does not overwrite an existing entry. Deploying the seed change
alone cannot fix the existing entry identified as `c38f88ed…` in the diagnosis. It must be corrected
using the existing Knowledge base page (`/desk/knowledge`) or its authenticated typed routes:

1. Read `/v1/desk/knowledge` in the intended business and identify the full existing entry id.
   Confirm that it is the diagnosed payment draft, not another entry with a similar question.
2. Edit its draft to the exact `payment.words` in `packages/contracts/src/knowledge-base-seed.json`
   through `deskKnowledgeEdit`. Check the returned draft's words and version id.
3. Mark it fact-checked through `deskKnowledgeFactCheck` after comparing this evidence. If already
   checked, read the current state rather than submitting a duplicate check.
4. Approve through `deskKnowledgeApprove` as a principal who passes the reserved payment-topic
   capability check, submitting the exact reviewed version id, question and words.
5. Read back `status: approved`, `factCheck: checked`, approved words and approval identity, then
   replay the payment question. Do not claim the existing bench entry is corrected from a seed-only
   run or a private test database.

`apps/api/src/ops/knowledge.test.ts` exercises this correction sequence against an existing
30%-of-total draft, including rejection before fact checking and rejection of an admin who cannot
sign reserved payment terms. It proves the route, not a mutation of the deployed bench database.
