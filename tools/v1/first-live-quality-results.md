# First paid V1 quality run — 9 October 2026

**Incomplete; no quality pass.** The single authorized run retained observations for all 25
founder scenarios and five tone cases, but reported only 6/30 completed, `status: incomplete`,
`passed: false`, exit 1. Two reproduced defects prevent treating that completion count or the
quote outputs as valid quality evidence. Neither fix has had another paid model run.

Command: `pnpm evals:quality`. Code: `80de12b1ac88d6cb409ba85c8a37acc90bf8c681`.
Run: `v1-quality-2026-10-09T22-19-57.551Z-fc3789f3`, 22:19:57–22:45:16 UTC.
Metered spend: 170.7047p (about £1.71 / US$2.19 at fixed 0.78 FX), below the authorized US$5
run cap and existing £20/day guard. There was no spend stop or raised cap. All 465 actual provider
requests were priced: 128 Haiku 4.5 and 337 Sonnet 5, through the production Anthropic route.
The spend meter is usage evidence, not a reconciled provider invoice. Reports, provider records
and delivered messages remain under ignored `eval-results/<run>/`; no credential or customer
data is included here. The earlier [credential-free attempt](first-quality-attempt.md) spent 0p.

## Diagnostic observations

| Measure                                              | Original run                   | Interpretation                                                          |
| ---------------------------------------------------- | ------------------------------ | ----------------------------------------------------------------------- |
| Requested task patterns covered                      | 24/25 founder cases            | Regex diagnostic, not certified task accuracy                           |
| Supported category matched                           | 23/25 founder cases            | Reviewable fixture mapping, not founder-approved labels                 |
| Scoping questions                                    | Minimum 0, median 2, maximum 3 | All below five; uses greater of emitted questions and durable ask count |
| Flagged premature access / supplied-postcode re-asks | 0 / 0                          | Heuristic signal; does not certify usefulness or photos-first behaviour |
| Ben handover accuracy                                | Unscorable                     | Original observer missed durable held items                             |
| AI quote-time accuracy                               | Not established                | All five quotes used estimator reference fallback; AI minutes absent    |
| Customer-price / handyman-pay accuracy               | Unavailable                    | Source supplies no numerical reference prices or pay for any case       |

Only cases 1 (about 60 minutes) and 7 (seven tasks, 105–315 minutes total) have numerical time
references. Neither produced a quote, so no quote-time comparison is available. Scoping ranges
are retained but do not replace an AI estimate in the actual quote. See the
[fixture classification and reference limits](README.md#source-classification-and-review-limits).

The five recorded quote outputs below are **fallback outputs, not model estimates or accuracy
passes**. All have zero material charge and zero receipt reimbursement, under the synthetic
seeded business settings. Handyman labour pay is separate from the customer total.

| Case | Work                               | Fallback minutes | Customer total | Labour pay |
| ---- | ---------------------------------- | ---------------- | -------------- | ---------- |
| 5    | Flat pack                          | 120              | £110           | £50        |
| 12   | Misleading shelf photo description | 60               | £60            | £25        |
| 15   | Phone enquiry adaptation           | 120              | £110           | £50        |
| 21   | Callback request                   | 60               | £60            | £25        |
| 22   | Budget shelf                       | 60               | £60            | £25        |

## Reviewed outliers and conclusions

Review: implementation worker, 9 October 2026, against retained rows, model outputs and delivered
messages. This records triage and reproduction; it is not founder or Ben approval.

- **Handover observer defect:** production scoping stores a `needs_ben` decision as a held desk
  item; the observer read only operator exceptions. Seventeen founder cases ended with model
  intent `needs_ben` (2–4, 6, 8–11, 14, 16–20, 23–25), yet the observer often continued its six
  customer turns and labelled them stalled. The original report did not retain held reasons, so
  model intent cannot retrospectively prove durable handover. The fix reads held items and
  relevant exceptions, retains reasons and the scope decision, and stops at the first hold.
  An executable worker regression failed before the fix and now completes the handover after
  one specialist call. Original handover/completion metrics remain uncorrected and unreliable.
- **Product estimator protocol defect:** the structured-output step declared tool arguments as
  a free-form record. The Anthropic SDK closes objects in its wire schema, leaving that record
  with no allowed named arguments. Live tool requests supplied empty objects, exhausted 12
  turns and used reference fallback in all five quotes. The fix declares each tool's actual
  argument schema. An executable regression validates a tool submission against the SDK's
  emitted JSON schema and executes it; it failed before the fix and passes afterwards. This is
  a product fix exposed by the new eval, not a new estimation policy. AI time/price/pay quality
  still needs a separately authorized post-fix run.
- **Category and routing review:** case 10's unknown ceiling leak was scoped as `general_fixing`
  investigation rather than the fixture's minor-plumbing category; this may be reasonable
  under uncertainty and needs Ben review. Case 16's emergency had no scoped task/category,
  which may reflect safety routing rather than missing work. Cases 7 and 13 reached
  `ready_to_draft` without a quote; their cause remains unresolved because the original
  observer omitted held reasons. Case 1 also had no quote and an operator exception.
- **Media and transport limits:** only case 1 imports the licensed tap image, and the default
  media-description route was unconfigured. Case 12 uses the source's textual photo evidence.
  Neither proves vision quality. All founder scenarios use fresh WhatsApp intake; case 15's
  source phone/SMS preference and its “thanks for calling” wording do not prove actual call
  or SMS handling.
- **Promises and repeated acknowledgements:** some of the observer's extra turns produced
  “all sorted” or pricing acknowledgements without a quote. Case 21 promised a callback, but
  this sample performed no call. Ben should review the promise and callback routing; a
  simultaneous quote is not automatically ruled wrong by this worker review.

## Five tone observations

| Case                      | Delivered response                                        | Review conclusion                                                                                   |
| ------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 26 STOP                   | Silence                                                   | Consistent with opt-out; no overall tone pass inferred                                              |
| 27 Complaint              | Apology and promise to investigate personally, signed Ben | Operator exception recorded; personal-follow-up promise needs Ben review                            |
| 28 Emergency              | Silence                                                   | Model intended Ben handover; no immediate customer advice recorded. Safety/operator review required |
| 29 Closed WhatsApp window | Silence                                                   | Gate remained closed; no unapproved reopening observed                                              |
| 30 Account handoff        | Asked what work needs doing and invited a photo           | No reliable account-handover proof; operator review required                                        |

The defects are covered by deterministic regressions, not a second paid run. No outlier has been
silently accepted as a quality pass. Founder/Ben review, reliable post-fix handover observations,
AI estimates and missing reference prices/pay remain necessary before quality sign-off.
