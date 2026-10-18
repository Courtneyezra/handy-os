# Data protection impact assessment: first release

> **DRAFT for human review before the live trial.** Nothing here is legal advice and nothing here has
> been signed off. It records what the code does, what it is for and the risks as the builders see
> them, so that the founder and an adviser can review it before any real customer's data is
> processed (PRD section 11; TECHNICAL-DECISIONS.md decision 22). Written for WP11.

Controller: Handy Services. Processors: [the processor register](processors.md). Retention and
erasure are built in `packages/compliance` ([its README](../../packages/compliance/README.md) cites the
journey or test that proves each rule).

## Why a DPIA

The first release records phone calls, keeps customers' photos and videos of their homes, lets AI
models read conversations and write replies, keeps a log of every agent decision, and builds
evaluation fixtures from production conversations. Recording calls and systematic automated
processing of conversations are the kinds of processing the ICO expects a DPIA for, and ICO guidance
treats testing and evaluation as a purpose of its own that needs its own assessment.

## The processing, entry by entry

### 1. Call recordings and transcripts

|                   |                                                                                                                                                                                                                                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What              | Ben's call-first bridge and inbound calls are recorded dual-channel by Twilio, copied into Handy's object store, and transcribed by Deepgram. The transcript lands on the case as the call's turn; facts from it are extracted into the brief.                                                    |
| Whose             | Customers (and anyone else in the home who speaks), Ben, handymen.                                                                                                                                                                                                                                |
| Purpose and basis | To keep an accurate record of what was asked for, so the job is scoped and quoted correctly without asking again. Legitimate interests; the Lawful Business Practice Regulations require that both parties are informed, not that they consent.                                                   |
| Informing         | A recorded-call notice is played to both legs before they are connected. The wording is configuration (`call.recording_notice` in `packages/comms/src/call-settings.ts`; default "This call is recorded so it can be kept on the job."). The final wording is an open question in PRD section 11. |
| Retention         | Recording audio: 90 days by default. Transcript (the turn's words and the transcript document): 365 days by default. Both are settings (`compliance.retention.call_recording_days`, `compliance.retention.transcript_days`). Twilio's own copy: see the register's note.                          |
| Erasure           | The audio and transcript files are deleted and the turn's words removed on a verified erasure request.                                                                                                                                                                                            |
| Risks             | Recording a third party in the home; sensitive information said on a call (health, vulnerability); a recording kept longer than needed; a transcript error becoming a "fact".                                                                                                                     |
| Measures          | Notice on every bridged call; the shortest default period for audio; transcripts feed facts with their source, and Ben confirms call facts; access to recordings only through the desk.                                                                                                           |

### 2. Customer photos and videos

|                   |                                                                                                                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What              | Photos and videos a customer sends on WhatsApp are copied into the object store, described by a model (Google Gemini, or OpenRouter when the gateway is switched on), and shown to Ben and the offered or assigned handyman.            |
| Purpose and basis | To scope and price the job without a visit. Legitimate interests / steps at the customer's request before a contract.                                                                                                                   |
| Retention         | 730 days by default from receipt (`compliance.retention.customer_media_days`). Handymen's before-and-after photos are part of the job record and are not swept in this release.                                                         |
| Erasure           | Files deleted and document rows marked erased on a verified erasure request.                                                                                                                                                            |
| Risks             | Photos of the inside of a home can show people, children, documents, valuables and the address; photo metadata (EXIF) can carry GPS position and device identifiers.                                                                    |
| Measures          | Private bucket, short-lived signed read links, only the job's handyman can read them; photo metadata stripped before any photo becomes an eval fixture (`stripPhotoMetadata`). Stripping metadata on intake is a follow-up (not built). |

### 3. The decision log

|                     |                                                                                                                                                                                                                                                                                          |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What                | Every agent decision is to be recorded as an `agent.decided` event (EVALS.md section 8): the agent, the case, the action, tool arguments as ids, a one-line rationale, the autonomy level, and later the human verdict. Built in WP0; not on main at the time of writing.                |
| Purpose and basis   | Accountability for automated decisions, replay, and promotion or demotion on the autonomy ladder. Legitimate interests.                                                                                                                                                                  |
| Retention           | The event record is append-only and is never erased (AGENTS.md).                                                                                                                                                                                                                         |
| Risks               | **The one-line rationale is words a model wrote about a person.** If it names the customer or repeats what they said, that personal data enters a record that cannot be erased, which conflicts with erasure and with AGENTS.md's rule that an event payload carries ids and state only. |
| Measures (proposed) | Keep the rationale in an erasable row the event points at, or restrict it to a closed vocabulary of reason codes, so the event itself stays ids and state. Raised in the WP11 report for decision.                                                                                       |

### 4. The eval pipeline

|                       |                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What                  | Reviewed production conversations become eval fixtures (EVALS.md section 9), run against the agents in CI and nightly, with results sent to the eval vendor (Langfuse, TECHNICAL-DECISIONS.md decision 21; see the register).                                                                                                                                                                                                              |
| Purpose and basis     | Testing that the agents behave before a change ships: a distinct purpose from serving the customer. Legitimate interests, with the pseudonymisation below so that what is processed for testing no longer identifies anyone.                                                                                                                                                                                                               |
| How a fixture is made | `pseudonymiseFixture` replaces the names, numbers, addresses and email addresses it is given, then every phone number outside Ofcom's drama ranges, every email address outside `.invalid`, every full postcode (cut to its district) and every street address it finds; a person reviews the remaining free text; `stampReviewed` records the reviewer, the date, a keep-until date and a digest. Photos go through `stripPhotoMetadata`. |
| The gate              | A test runs over `packages/evals/fixtures` on every `pnpm test`: a production fixture without a valid stamp, with a changed digest, past its keep-until date, or still carrying a phone number, email address, postcode or street address fails CI, as does a photo with metadata.                                                                                                                                                         |
| Retention             | Production fixtures: 365 days from review by default; the gate fails a fixture past its date, so it must be removed or re-reviewed.                                                                                                                                                                                                                                                                                                        |
| Risks                 | Re-identification from free text (a nickname, a workplace, a neighbour); a fixture copied outside the repository; the eval vendor training on fixtures.                                                                                                                                                                                                                                                                                    |
| Measures              | Human review of free text; processor terms forbidding training; the eval vendor receives fixtures only, never live conversations. The first release uses new conversations only; nothing from the previous business is imported.                                                                                                                                                                                                           |

## Retention schedule (defaults)

| Record                                                                           | Default                   | Setting                                                                            |
| -------------------------------------------------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------- |
| Call recording audio                                                             | 90 days                   | `compliance.retention.call_recording_days`                                         |
| Call transcript                                                                  | 365 days                  | `compliance.retention.transcript_days`                                             |
| Customer photos and videos                                                       | 730 days                  | `compliance.retention.customer_media_days`                                         |
| Message words and the closed case record                                         | 730 days                  | `compliance.retention.conversation_days`                                           |
| Records marked transient                                                         | 30 days                   | `compliance.retention.transient_days`                                              |
| Production eval fixtures                                                         | 365 days from review      | `compliance.retention.fixture_days` (the review records the date)                  |
| Job and financial records (invoices, quotes, payments, the ledger, certificates) | Not swept in this release | Six years is the working assumption (HMRC, limitation period): an adviser question |
| The event record                                                                 | Never erased              | Holds ids and state only                                                           |

The sweep is **off** until `compliance.retention_enabled` is set to true for the business, so that
deploying it deletes nothing before this assessment is reviewed. The periods are assumptions, not
decisions: the PRD does not fix them.

## Rights of the people concerned

- **Erasure.** Ben (or anyone holding `data.erase`) carries out a verified request from the desk:
  `POST /v1/desk/people/:partyId/erasure`, naming how the person was verified (same number, a call
  back to the number on record, or a written request matched to the address on record). Name,
  numbers, email, property address, messages, the desk's case record, photos, recordings,
  transcripts and Ben's notes are removed; invoices, quotes, payments and the ledger are kept for the
  legal obligation; the event record is untouched. Refused while work is in hand, and for a handyman
  or member of staff (by hand, with the adviser).
- **Objection to marketing.** A STOP of any kind bars marketing and withdraws marketing consent.
  Marketing consent is a flag of its own, separate from service contact; whether marketing waits for
  it is a business setting, off while the quiet-enquiry follow-up relies on the soft opt-in.
- **Access and rectification** are handled by hand from the desk in this release.

## Open before sign-off

1. Recorded-call notice wording (PRD section 11).
2. Retention periods above, and the six-year keep for job and financial records.
3. The decision log's free-text rationale (entry 3).
4. Processor agreements and no-training terms (register).
5. Whether marketing must wait for consent, or the soft opt-in stands for enquiry follow-ups.
6. Stripping photo metadata on intake, and deleting Twilio's copy of each recording after the copy.

Reviewed by: _(nobody yet)_ · Date: _(not reviewed)_

Stripe’s missing training prohibition remains open for founder and adviser review before the live trial: obtain a prohibition, accept with justification, or limit what is sent.
