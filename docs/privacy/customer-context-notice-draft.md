# Draft privacy notice section: conversation context and quotes

**DRAFT — 4 November 2026. For professional privacy and consumer-law review. Not published,
not a release approval, and not a statement that the proposed pricing features are already live.**

## Proposed customer text

### How we use what you tell us

When you call or message us, we keep a record of your enquiry and relevant details about the work,
your preferences and any account terms we have confirmed with you. Where a call is recorded, we
will tell you before recording starts. We may transcribe calls and use AI to help summarise calls
and messages. This can include details such as whether you manage the property for someone else,
who needs to approve the work, and how much detail you would like in a quote.

We use this context to make our messages and quotes easier for you to use — for example, by
starting with a short summary or showing more detail about each task. Changing how we present a
quote does not itself change its price, the work included or your payment terms.

When approved pricing features are in use, our systems can also calculate prices automatically
from the work, current demand and availability, your chosen timing or date option, and verified
account terms, such as an agreed property-management account arrangement. These factors can
raise or lower a price within our pricing limits. We record the factors and reasons behind each
price change. We use confirmed facts for account pricing; where the relevant context is unknown,
we use the standard option. We do not guess what you can afford or what you might be willing to pay.

Protected characteristics, including age, sex, race, disability, religion or sexual orientation,
never affect your price. We do not use other details as substitutes for those characteristics, or
use vulnerability or distress to charge you more. You do not need to tell us sensitive personal
details to get a quote.

Your quote shows the price and payment choices for the work. With the deposit option, you pay for
all the materials plus a share of the labour upfront; your quote shows the exact amount. Ask us
if you would like us to explain the factors used in your quote or if you think we have used
incorrect information. You can ask a person to review an automated decision and tell us why you
disagree with it.

### Who can see this information

Our desk staff and the people carrying out your work can see information needed to handle your
enquiry and job. We use service providers to handle communications, process payments and support
our AI systems. The full privacy notice will identify these providers or categories, where they
process information and the safeguards for any international transfers.

### How long we keep it

Our proposed routine retention periods are up to 90 days for call recordings, one year for call
transcripts, and two years for messages, customer photos and videos and closed conversation
records. Context summaries should be removed with the conversation or source record they relate
to. We may keep job and financial records longer where needed for accounting, legal obligations
or a dispute. If a legal hold requires us to keep something longer, we restrict it to that purpose
and explain the reason when responding to your request, where permitted.

### Your choices and rights

You can ask what information we hold about you, get a copy, correct inaccurate information, or ask
us to erase it. You may also have rights to restrict or object to its use and to receive portable
data. Tell us if a preference or account detail has changed so we can correct the record and review
any affected quote. Some records must be kept to meet legal obligations or deal with legal claims;
if we cannot erase something, we will explain what we must keep and why.

Contact **[confirmed business privacy contact and address]** or ask our desk to pass on your request.
You can also complain to the [Information Commissioner's Office](https://ico.org.uk/make-a-complaint/).

## Review and implementation notes — not customer copy

This is a proposed section for the full privacy notice, not a complete notice. Confirm the legal
entity/controller, contact details, purposes and lawful bases (and legitimate-interest assessment
where relevant), recipients/processors, transfers, and how this section reaches customers before
context collection and before presentation is tailored. Do not publish placeholders or the
conditional pricing paragraph as a substitute for an accurate description of the released features.
The [presentation notice draft](../compliance/privacy-notice-customer-context-draft.md) owns
the wording for the current presentation release and its publication status. Commercial factors
need their own truthful disclosure when released.

Assess automated pricing under the law in force at release, including whether its effects require
additional safeguards. Confirm the promised explanation, objection and human-review route, the
DPIA, and correction propagation into summaries, future decisions and affected quotes. A normal
price calculation within approved limits does not require Ben's approval; a customer's request to
challenge a decision is a separate review route.

The retention periods above match defaults in `packages/compliance/src/retention-policy.ts`, not
verified live settings. Its sweep defaults to **off**. Confirm that it is enabled, that configured
periods match the published notice, and that context summaries and derived records are covered
before promising automatic deletion. The current sweep excludes job and financial records; obtain
professional confirmation of the required periods and treatment of backups and legal holds. The
event and ledger records are immutable: erase personal content in source rows where permitted,
retain only necessary identifiers/audit facts, and assess any remaining linkability. Do not promise
that all identifiers disappear.

The approved commercial policy allows demand, timing and verified account factors, with no protected
characteristics or proxies, unknown context using the standard option, and only confirmed facts
moving money. This draft does not authorize implementation of additional pricing factors.

Review reference: the ICO's [privacy information guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/the-right-to-be-informed/what-privacy-information-should-we-provide/)
covers retention, rights, recipients and automated decisions. Its [individual rights guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/)
provides the review starting point. Consulted 4 November 2026; professional review must check current
law and commencement provisions before publication.
