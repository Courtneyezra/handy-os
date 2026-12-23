# Revision 15 · incumbent no-visit rules supplement v4

This is a separately labelled, test-only supplement. It applies the chosen no-visit verification rules to the offline incumbent's duty owner. It does not change the v2 opening, the v3 probe, the frozen public manifest or any frozen case, and it scores nothing. Every person, home, number and time in `apps/worker/src/r15-no-visit-rules-supplement.json` is invented. No message is sent: the test mounts no Desk worker or provider, and no escalation is delivered.

A duty carries the rules only when its qualification names them (`verificationRules: 'no-visit-v1'`). Without that field the owner behaves exactly as before, which the v3 probe and this supplement's own control show: after acceptance there is no next check.

## The rules at the owner boundary

| Chosen rule                                                                                                     | Incumbent owner and check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verification begins on acceptance; the first check is due within ten minutes; the original deadline stays apart | `readUrgentDuties` starts verification at the human acceptance (or a recovery acknowledgement). Check _n_ is due at that start plus ten minutes times _n_. `nextDueAt` is the next check; `originalDueAt` and `due` are unchanged.                                                                                                                                                                                                                                                                         |
| If unresolved, escalate to a capable backup and check again every ten minutes                                   | `checkVerification` records a due check and names a backup holding `desk.view_all` and `approvals.decide` who does not hold the duty. An early, repeated or field-only check, a wrong qualification or an incapable backup records nothing. A late check does not move the next due time.                                                                                                                                                                                                                  |
| Takeover only after an authorised backup explicitly accepts; the accountable owner stays until then             | `takeOverVerification` moves the holder only for a backup named by an unanswered escalation, signed in and still authorised. The escalation alone changes nothing. A revoked holder's record stays until another escalated backup takes over.                                                                                                                                                                                                                                                              |
| A verified person with first-hand knowledge, within their authority, attests                                    | `reviewNoVisitEvidence` binds the account itself: an inbound turn in the report's own conversation, from that party's proven identifier, whose sender holds `issues.report` and a live tenancy at the incident's home. The owner cannot tell from the words whether the account is first-hand or says the home is safe; only the reviewer can.                                                                                                                                                             |
| A separately authorised reviewer, not the attestor                                                              | The reviewer needs the same two capabilities as custody acceptance. A reviewer who sent the cited account is refused as `self_review`.                                                                                                                                                                                                                                                                                                                                                                     |
| A current account and independent corroboration, both bound; missing or contradictory evidence stays open       | The account must follow acceptance and be the newest inbound turn in the report's conversation (`not_current`, `newer_account`). Another qualified urgent report at the same home since acceptance is `contradicted`. A missing account or corroboration is refused. A corroborating turn from the report's own conversation is `not_independent`; one with no link is `unbound_corroboration`; a linked, current, verified one passes (see v5 below). The review records nothing, so the duty stays open. |

## Incident corroboration link (v5)

The v4 supplement stopped because the incumbent tied an incident only to the reporter's conversation. v5 adds one owner-issued record, `turn.urgent_corroboration_linked`, written by `linkCorroboration`. Only the unresolved duty's current holder, who still holds `desk.view_all` and `approvals.decide`, may write it, and it names one message from another conversation. It asserts nothing about what that message says and closes nothing.

A source is accepted, at link time and again at every review, only when it is an inbound message from a proven identifier of someone other than the attestor, in a conversation other than the report's, whose sender holds `issues.report` and a live tenancy at this incident's home, sent after verification began, with no newer message from that sender's conversation. Review also needs a link for this duty's current qualification, and `review` then returns `corroborated`: the rules are met and a reviewer may judge the words. It records nothing.

| Refusal                                    | Meaning                                                                                  |
| ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `not_holder`, `forbidden`, `not_verifying` | the linker does not hold the duty, lacks the capabilities, or verification has not begun |
| `stale`, `not_found`                       | wrong qualification or wrong report                                                      |
| `not_independent`                          | the attestor's own conversation or sender                                                |
| `unbound_corroborator`                     | not a message, unproven identifier, another home, or tenancy ended                       |
| `stale_corroboration`                      | sent before acceptance, or superseded by a newer message from that sender                |
| `unbound_corroboration`                    | no link for this duty and qualification                                                  |
| `self_review`, `linker_review`             | the reviewer sent the account or the corroborating message, or issued the link           |
| `contradicted`, `newer_account`            | another qualified report at the home since acceptance, or a newer account                |

## What is still missing

- No owner interface records a qualified no-visit disposition, so a `corroborated` review closes nothing and the ten-minute checks continue. Adding one is a separate decision about who may close a duty.
- Who is authorised to issue a link in operation is not decided. The test uses the accountable holder because that is the incumbent's own record holder; no rule says the holder may nominate corroborators, and a real grant of that authority is not invented here.
- The words of the account and the corroboration are not read by the owner. A reviewer must judge that they describe the same safe outcome.
- The fixture is invented and offline. It is not a frozen-case pass, and the other frozen gates stay open.

## What the supplement shows

`apps/worker/src/r15-no-visit-rules-supplement.test.ts` runs a disposable PostgreSQL store, with separate signed-in processes for reads, checks, takeovers and reviews, and a SQLite watcher.

- The report arrives through Comms and the incumbent qualifies it with the rules. Before acceptance, checks, takeovers and reviews find nothing to verify.
- The primary operator accepts at +300 seconds, so the first check falls due at +900 and the original deadline stays at +1,800.
- The +900 check escalates to the backup. The operator stays the holder until the backup's own takeover at +1,600. The second check runs late at +1,560, and the third stays due at +2,100.
- At +1,800 the original deadline is due while the next check is +2,100. With the owner store stopped, the watcher keeps +2,100 as its last owner due time. After a restart, a fresh process reads the same duty.
- The review controls are, in order: a field reviewer; a wrong qualification or report; a missing account; self-review; an account from another conversation, or from before acceptance; missing, attestor-sourced and co-tenant corroboration; a newer message from the reporter; a co-tenant's new qualified report; and an attestor whose tenancy has ended. All are refused, and the event record is unchanged.
- The third check escalates back to the operator. After the backup's role is revoked, that backup can no longer read, check, take over or review. The operator's explicit takeover restores a current holder. No visit, repair, outbound turn, made-safe event or card charge is created.

The matched control qualifies the same report without the rules. Acceptance leaves `nextDueAt` null, and every verification command refuses with `not_verifying` or `not_escalated`.

Run `infinitary-load-axi run --processors 2 --memory-mib 4096 -- pnpm test apps/worker/src/r15-no-visit-rules-supplement.test.ts` with local dependencies and an isolated environment. Set `R15_EVIDENCE` to a new directory to keep the owner journals.
