/**
 * THE CUSTOMER PRIVACY NOTICE, as published at `/privacy`.
 *
 * Signed off by: the founder (Handy Services) · Date: 10 December 2026 (the paragraph on Your homes accounts is NOT yet signed off: the founder signs it before it merges); 10 December 2026 (the paragraph on which booking option a quote opens on, printed only while the page has three ways to book); 8 December 2026 (the paragraph on prices that follow the customer, printed only while that is switched on); 7 December 2026 (the quote-reminder paragraph); the rest 6 November 2026 · Live on the notice from: first production deploy
 *
 * The wording is this file's. It was made from the two signed drafts
 * (docs/compliance/privacy-notice-customer-context-draft.md, whose paragraph on tailored presentation
 * is printed as signed, and docs/privacy/customer-context-notice-draft.md) and says only what the
 * code does today: a feature that is switched off is not described. Change the wording here and the
 * sign-off line above with it.
 *
 * What is the business's own is read from the API and never typed in: its name, who to write to, the
 * retention periods (printed only while the sweep that applies them is on) and the processors in the
 * register. With no privacy contact set, a request goes through the desk.
 */
import type { PrivacyNoticeView } from '@handy-os/contracts';
import { Body, Button, Card, Screen, TopBar } from '@handy-os/ui';
import { useQuery } from '@tanstack/react-query';
import type { PrivacyClient } from './api';

/** The notice's sign-off, as recorded in the two drafts it was made from. */
export const PRIVACY_NOTICE_SIGN_OFF = {
  by: 'the founder (Handy Services)',
  date: '10 December 2026',
  liveFrom: 'first production deploy',
} as const;

const BOOKING_OPTION_NOTICE =
  'We also use what you tell us about a job to choose the booking option your quote opens on. If the job is urgent or needed within days, that can be the fastest option, which costs more; if you are comparing prices, it can be the cheaper one where we pick the day. You can choose another before you pay.';

const PORTAL_NOTICE =
  'After you have paid for a job you can choose to keep it in Your homes. We then record that you have an account, which is your name and number, the job you kept it from and when, and we text a private link to that number. The link works for 30 days and no password is kept. It opens a page of your jobs, invoices, photos of finished work and the notes you give us about getting in and parking, which your handyman reads before a visit. You can ask for a new link with your number, or close the account from the page. Closing it, or asking us to erase your information, stops the link. Your jobs and invoices stay on our records.';

export const ICO_COMPLAINT_URL = 'https://ico.org.uk/make-a-complaint/';

export interface PrivacyPageProps {
  client: PrivacyClient;
}

export function PrivacyPage({ client }: PrivacyPageProps) {
  const notice = useQuery({ queryKey: ['privacy-notice'], queryFn: () => client.notice() });
  return (
    <Screen surface="customer" layout="column" style={{ minHeight: '100dvh' }}>
      <TopBar surface="customer" logo title="Privacy notice" />
      <Body>
        {notice.isPending ? (
          <p role="status" className="hs-mut">
            Loading
          </p>
        ) : notice.isError ? (
          <Card className="hs-stack">
            <p role="alert">We could not load the privacy notice. Please try again.</p>
            <Button variant="navy" onClick={() => void notice.refetch()}>
              Try again
            </Button>
          </Card>
        ) : (
          <Notice view={notice.data} />
        )}
      </Body>
    </Screen>
  );
}

function Notice({ view }: { view: PrivacyNoticeView }) {
  const { name, legalEntity } = view.business;
  return (
    <Card>
      <article className="hs-prose hs-stack" aria-labelledby="privacy-title">
        <header className="hs-stack">
          <h1 id="privacy-title">How {name} uses your information</h1>
          <p className="hs-mut">Last updated {PRIVACY_NOTICE_SIGN_OFF.date}</p>
        </header>

        <section className="hs-stack" aria-labelledby="privacy-who">
          <h2 id="privacy-who">Who we are</h2>
          <p>
            {legalEntity && legalEntity !== name ? `${name} is the trading name of ${legalEntity}. ` : ''}
            {name} decides how the information described here is used, and is responsible for it. This notice
            covers what happens when you ask us about a job, get a quote, book and pay.
          </p>
        </section>

        <section className="hs-stack" aria-labelledby="privacy-what">
          <h2 id="privacy-what">What we hold</h2>
          <p>
            Your name, phone number and email address, and your WhatsApp name when you message us there. The
            address or postcode of the job. The messages and calls between us, and the photos and videos you
            send. The work you asked about, your quotes, bookings, invoices and payments. Your card details
            are held by our payment provider and never by us.
          </p>
        </section>

        <section className="hs-stack" aria-labelledby="privacy-use">
          <h2 id="privacy-use">How we use what you tell us</h2>
          <p>
            When you call or message us, we keep a record of your enquiry and relevant details about the work,
            your preferences and any account terms we have confirmed with you. Where a call is recorded, we
            will tell you before recording starts. We may transcribe calls and use AI to help summarise calls
            and messages, and an AI assistant may draft and send our replies. This can include details such as
            whether you manage the property for someone else, who needs to approve the work, and how much
            detail you would like in a quote.
          </p>
          <p>
            We use what you tell us about this job, including calls and messages, to keep its details accurate
            and make our replies and quotes clearer. For example, you can ask for a short summary, more detail
            or an invoice. These presentation preferences do not change your price. Tell us if anything is
            wrong or if you want us to use the standard presentation. You can ask to see or correct the
            information we hold about your enquiry through your usual Handy contact.
          </p>
          <p>
            When we send you a reminder about a quote, we write it from what you have told us about the job
            and how far you got on your quote page, and we choose when to send it from how urgent the job
            seems. We send no reminder if you tell us you are not ready, and you can ask us to stop at any
            time.
          </p>
          {view.threeWays ? <p>{BOOKING_OPTION_NOTICE}</p> : null}
          <p>{PORTAL_NOTICE}</p>
        </section>

        <section className="hs-stack" aria-labelledby="privacy-price">
          <h2 id="privacy-price">How your price is worked out</h2>
          <p>
            Our systems work out your price automatically from the work itself: the kind of job and the time
            and materials it needs, the date option you choose, and how full our diary is. A longer visit or a
            more flexible date can lower the price. You can press Refresh my quote to reissue a lapsed quote,
            once, at five per cent above the price that lapsed, rounded up to a whole pound, unless our own
            delay caused it to lapse.{' '}
            {view.customerPrice
              ? 'We do not guess what you can afford.'
              : 'We do not guess what you can afford or what you might be willing to pay.'}
          </p>
          {view.customerPrice ? (
            <p>
              Your price can also depend on a few things about you and your enquiry: whether the job is at
              your own home, at a property you let or manage, or at business premises; whether you have told
              us you are comparing prices or watching cost; and whether you have booked with us before. We
              learn from how our quotes are booked which price suits each of these groups, so two customers
              can be quoted different prices for the same work. We never use your age, health, vulnerability
              or distress, any other protected characteristic, how urgent the job is (other than the Priority
              option, which you choose) or an area's demographics to set a price. The distance we drive to
              your property can add a travel charge to a day you pick, the same for everyone at that distance.
              A quote keeps the price it was sent at. You can ask a person at Handy to look again at the price
              of your quote at any time, by replying to it.
            </p>
          ) : null}
          <p>
            Protected characteristics, including age, sex, race, disability, religion or sexual orientation,
            never affect your price. We do not use other details as substitutes for those characteristics, or
            use vulnerability or distress to charge you more. You do not need to tell us sensitive personal
            details to get a quote.
          </p>
          <p>
            Your quote shows the price and payment choices for the work. With the deposit option, you pay for
            all the materials plus a share of the labour upfront; your quote shows the exact amount. Ask us if
            you would like us to explain the factors used in your quote or if you think we have used incorrect
            information. You can ask a person to review an automated decision and tell us why you disagree
            with it.
          </p>
        </section>

        <section className="hs-stack" aria-labelledby="privacy-basis">
          <h2 id="privacy-basis">Why we are allowed to use it</h2>
          <p>
            To take the steps you ask for before a job and to carry out our contract with you: working out
            what the job is, quoting, booking, doing the work and invoicing it. For our legitimate interests
            in keeping an accurate record of what was asked for, including call recordings, in setting out
            your quote clearly, in keeping a record of the decisions our systems make, and in testing our
            systems before we change them, using conversations with the details that identify a person
            removed. And to meet our legal obligations, such as keeping financial records.
          </p>
        </section>

        <section className="hs-stack" aria-labelledby="privacy-see">
          <h2 id="privacy-see">Who can see this information</h2>
          <p>
            Our desk staff and the people carrying out your work can see information needed to handle your
            enquiry and job. We use the service providers below to handle communications, process payments,
            store records and support our AI systems. Each entry says what the provider is for, what reaches
            it, where it processes information and what covers a transfer outside the United Kingdom. The
            providers of our AI models may keep what is sent to them for up to 30 days.
          </p>
          <ul className="hs-prose-list" aria-label="Service providers">
            {view.processors.map((processor) => (
              <li key={processor.name} className="hs-prose-item">
                <b>{processor.name}</b>
                <span>{processor.purpose}</span>
                <span className="hs-mut">Receives: {processor.data.join('; ')}</span>
                <span className="hs-mut">Where: {processor.location}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="hs-stack" aria-labelledby="privacy-keep">
          <h2 id="privacy-keep">How long we keep it</h2>
          <Retention retention={view.retention} />
        </section>

        <section className="hs-stack" aria-labelledby="privacy-rights">
          <h2 id="privacy-rights">Your choices and rights</h2>
          <p>
            You can ask what information we hold about you, get a copy, correct inaccurate information, or ask
            us to erase it. You may also have rights to restrict or object to its use and to receive portable
            data. Tell us if a preference or account detail has changed so we can correct the record and
            review any affected quote. Some records must be kept to meet legal obligations or deal with legal
            claims; if we cannot erase something, we will explain what we must keep and why.
          </p>
          <Contact view={view} />
          <p>
            You can also complain to the{' '}
            <a href={ICO_COMPLAINT_URL} target="_blank" rel="noopener noreferrer">
              Information Commissioner's Office
            </a>
            .
          </p>
        </section>
      </article>
    </Card>
  );
}

/** A period in the words a person says it in: whole years as years, anything else in days. */
export function periodWords(days: number): string {
  if (days % 365 === 0) return days === 365 ? 'one year' : `${days / 365} years`;
  return days === 1 ? 'one day' : `${days} days`;
}

/**
 * The periods the retention sweep applies, and only while it is on. Off, nothing is removed on a
 * clock, so no period is promised.
 */
function Retention({ retention }: { retention: PrivacyNoticeView['retention'] }) {
  const longer = (
    <p>
      We keep job and financial records, such as quotes, invoices and payments, for longer where that is
      needed for accounting, legal obligations or a dispute.
    </p>
  );
  if (!retention)
    return (
      <>
        <p>
          We keep the record of your enquiry and job for as long as we need it to do the work, answer
          questions about it afterwards and meet our legal obligations. We do not remove it automatically
          after a set period. You can ask us to erase your information at any time.
        </p>
        {longer}
      </>
    );
  return (
    <>
      <p>
        We remove our copy of a call recording after {periodWords(retention.callRecordingDays)}, a call
        transcript after {periodWords(retention.transcriptDays)}, the photos and videos you send after{' '}
        {periodWords(retention.customerMediaDays)}, and messages and the record of a closed conversation after{' '}
        {periodWords(retention.conversationDays)}. Our phone provider also holds a copy of each recording, for
        the period set on our account with it.
      </p>
      {longer}
    </>
  );
}

/** A number as a link the phone can ring, shown as it is held. */
const digits = (e164: string) => e164.replace(/\D/g, '');

/**
 * Who to write to. The business's own privacy contact when it has set one; until then the desk's
 * numbers, and always the desk as a route. No address is ever made up here.
 */
function Contact({ view }: { view: PrivacyNoticeView }) {
  const { contact, desk } = view;
  if (contact)
    return (
      <div className="hs-stack" role="group" aria-label="Privacy contact">
        <p>To use any of these rights, contact us:</p>
        {contact.email ? (
          <p>
            Email <a href={`mailto:${contact.email}`}>{contact.email}</a>
          </p>
        ) : null}
        {contact.postalAddress ? (
          <div>
            <p>Write to {view.business.name}</p>
            <address>{contact.postalAddress}</address>
          </div>
        ) : null}
        <p>Or ask our desk, on the number you already use for us, to pass on your request.</p>
      </div>
    );
  return (
    <div className="hs-stack" role="group" aria-label="Privacy contact">
      <p>
        To use any of these rights, ask our desk and it will pass on your request. Reply to any message from
        us
        {desk.whatsapp ? (
          <>
            , <a href={`https://wa.me/${digits(desk.whatsapp)}`}>message us on WhatsApp</a>
          </>
        ) : null}
        {desk.phone ? (
          <>
            {' '}
            or call <a href={`tel:${desk.phone}`}>{desk.phone}</a>
          </>
        ) : null}
        .
      </p>
    </div>
  );
}
