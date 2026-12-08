# Privacy notice section: conversation context and quotes

**Signed off by: the founder (Handy Services) · Date: 6 November 2026 · Live on the notice from: first production deploy**

No longer a draft. This is the wording the customer privacy notice was made from; the notice itself
is the page the web app serves at `/privacy`
([its source](../../apps/web/src/privacy/PrivacyPage.tsx)), and where the two differ the page is what
customers are shown. The sign-off is the founder's; no professional review is recorded, and it is not
a statement that any pricing feature beyond those described is live.

## Customer text

### How we use what you tell us

When you call or message us, we keep a record of your enquiry and relevant details about the work,
your preferences and any account terms we have confirmed with you. Where a call is recorded, we
will tell you before recording starts. We may transcribe calls and use AI to help summarise calls
and messages, and an AI assistant may draft and send our replies. This can include details such as
whether you manage the property for someone else, who needs to approve the work, and how much detail
you would like in a quote.

We use what you tell us about this job, including calls and messages, to keep its details accurate
and make our replies and quotes clearer. For example, you can ask for a short summary, more detail
or an invoice. These presentation preferences do not change your price. Tell us if anything is wrong
or if you want us to use the standard presentation. You can ask to see or correct the information
we hold about your enquiry through your usual Handy contact.

Our systems work out your price automatically from the work itself: the kind of job and the time
and materials it needs, the date option you choose, and how full our diary is. A longer visit or a
more flexible date can lower the price. You can press Refresh my quote to reissue a lapsed quote, once,
at five per cent above the price that lapsed, rounded up to a whole pound, unless our own delay caused
it to lapse. We do not guess what you can afford.

Your price can also depend on a few things about you and your enquiry: whether the job is at your
own home or at a property you let or manage, whether you have told us you are comparing prices or
watching cost, and whether you have booked with us before. We learn from how our quotes are booked
which price suits each of these groups, so two customers can be quoted different prices for the
same work. We never use your age, health, vulnerability or distress, any other protected
characteristic, how urgent the job is (other than the Priority option, which you choose), your
postcode or an area's demographics to set a price. A quote keeps the price it was sent at. You can
ask a person at Handy to look again at the price of your quote at any time, by replying to it.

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
enquiry and job. We use the service providers below to handle communications, process payments,
store records and support our AI systems. Each entry says what the provider is for, what reaches it,
where it processes information and what covers a transfer outside the United Kingdom. The providers
of our AI models may keep what is sent to them for up to 30 days.

_The page prints here every processor the [register](../compliance/processors.md) records as in use,
from its data (`packages/compliance/src/processors.ts`): name, purpose, personal data and location._

### How long we keep it

_While the retention sweep is switched on (`compliance.retention_enabled`), with the periods read from
the business's settings (the defaults are shown):_

We remove our copy of a call recording after 90 days, a call transcript after one year, the photos
and videos you send after 2 years, and messages and the record of a closed conversation after 2
years. Our phone provider also holds a copy of each recording, for the period set on our account
with it.

_While it is off, no period is promised:_

We keep the record of your enquiry and job for as long as we need it to do the work, answer questions
about it afterwards and meet our legal obligations. We do not remove it automatically after a set
period. You can ask us to erase your information at any time.

_Either way:_

We keep job and financial records, such as quotes, invoices and payments, for longer where that is
needed for accounting, legal obligations or a dispute.

### Your choices and rights

You can ask what information we hold about you, get a copy, correct inaccurate information, or ask
us to erase it. You may also have rights to restrict or object to its use and to receive portable
data. Tell us if a preference or account detail has changed so we can correct the record and review
any affected quote. Some records must be kept to meet legal obligations or deal with legal claims;
if we cannot erase something, we will explain what we must keep and why.

_The page prints here the business's privacy contact, the email address and the postal address held
in the `compliance.privacy_contact` setting, and "Or ask our desk, on the number you already use for
us, to pass on your request." While the setting is unset it gives the desk's own numbers instead; no
address is written into the page._

You can also complain to the [Information Commissioner's Office](https://ico.org.uk/make-a-complaint/).

## What was changed to publish it, and what is still open

Four things stopped the draft of 4 November 2026 being published as it stood. Each was changed so the
notice says what the code does:

- **The contact** was a placeholder. It is now read from the business's `compliance.privacy_contact`
  setting, with the desk as the route until that is set ([deploy.md](../deploy.md#the-privacy-notice)).
- **The pricing paragraph** described commercial pricing (demand, timing and verified account
  factors), which is switched off. It now describes only what prices a quote today. Commercial
  factors need their own truthful paragraph in the notice in the same change that switches them on.
- **The retention paragraph** promised periods the sweep does not apply while it is off. The page
  now prints the periods only while `compliance.retention_enabled` is on, read from the settings the
  sweep itself reads. The legal-hold sentence was dropped: nothing in the code holds a record back.
- **"The full privacy notice"** did not exist. The page is that notice, and lists the processors from
  the register.

Also added from the rulings record: that an AI assistant may draft and send replies (answer 24), the
model providers' 30 days (answer 30), and the automatic five per cent on a reissued quote (answer 229).

Still open, and not signed by this sign-off:

- The [DPIA](../compliance/dpia.md) has no reviewer, and no processor agreement in the
  [register](../compliance/processors.md) is recorded as signed.
- The lawful bases in the notice are the ones the DPIA records; an adviser has not confirmed them, nor
  the periods for job and financial records, backups and legal holds.
- The event and ledger records are immutable: erasure removes personal content from the rows they
  point at and keeps identifiers and audit facts. The notice does not promise that every identifier
  disappears.
- Automated pricing has not been assessed for whether its effects require further safeguards under
  the law in force.

Review reference: the ICO's [privacy information guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/the-right-to-be-informed/what-privacy-information-should-we-provide/)
and its [individual rights guidance](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/individual-rights/individual-rights/),
consulted 4 November 2026.
