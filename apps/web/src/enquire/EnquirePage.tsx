/**
 * The web form: a homeowner describes the work. Channel eligibility and holding replies belong
 * to the channel policy in packages/comms/README.md. The page decides nothing. Posting asks the
 * existing form route to record the enquiry.
 *
 * A missing postcode or an empty description is said in plain words, and what she typed stays.
 * The success view does not read her number back.
 *
 * The submit area and the page's foot both link to the privacy notice, so it can be read before
 * anything is sent.
 *
 * One field is hidden from people and left empty: a bot that fills in every field fills it in, and
 * the form route drops the submission without saying so (the router's pre-filter, WP1).
 */
import { REMINDER_OPT_OUT_LABEL, type FormEnquiryRequest } from '@handy-os/contracts';
import { Body, Button, Card, Screen, TopBar } from '@handy-os/ui';
import { useMutation } from '@tanstack/react-query';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { PrivacyLink } from '../privacy/PrivacyLink';
import { EnquiryFailure, type EnquiryClient } from './api';

export interface EnquiryPageProps {
  client: EnquiryClient;
  /** What the description starts with. */
  message?: string;
}

const FIELD = {
  name: 'enquiry-name',
  phone: 'enquiry-phone',
  email: 'enquiry-email',
  postcode: 'enquiry-postcode',
  message: 'enquiry-message',
} as const;

export function EnquiryPage({ client, message: initialMessage = '' }: EnquiryPageProps) {
  const submissionId = useRef(globalThis.crypto.randomUUID());
  const honeypot = useRef<HTMLInputElement>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [postcode, setPostcode] = useState('');
  const [message, setMessage] = useState(initialMessage);
  const [noReminders, setNoReminders] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [invalid, setInvalid] = useState<string[]>([]);
  const [sent, setSent] = useState<FormEnquiryRequest | null>(null);

  const send = useMutation({
    mutationFn: (request: FormEnquiryRequest) => client.submit(request),
    onSuccess: (_, request) => setSent(request),
    onError: (error: unknown) => {
      const failure = error instanceof EnquiryFailure ? error : new EnquiryFailure(0, 'unreachable', []);
      setInvalid(failure.fields);
      setProblems(wordsFor(failure));
    },
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    const missing: string[] = [];
    const lines: string[] = [];
    if (!postcode.trim()) {
      missing.push('postcode');
      lines.push('Add the postcode, so we know where the job is.');
    }
    if (!message.trim()) {
      missing.push('message');
      lines.push('Tell us what the work is.');
    }
    if (!phone.trim() && !email.trim()) {
      missing.push('phone', 'email');
      lines.push('Add a phone number or an email address, so we can reply.');
    }
    if (lines.length > 0) {
      setInvalid(missing);
      setProblems(lines);
      return;
    }
    setInvalid([]);
    setProblems([]);
    const request: FormEnquiryRequest = {
      submissionId: submissionId.current,
      message: message.trim(),
      postcode: postcode.trim(),
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(phone.trim() ? { phone: phone.trim() } : {}),
      ...(email.trim() ? { email: email.trim() } : {}),
      noReminders,
      ...(honeypot.current?.value.trim() ? { honeypot: honeypot.current.value.trim() } : {}),
    };
    send.mutate(request);
  }

  return (
    <Screen surface="customer" layout="column" style={{ minHeight: '100dvh' }}>
      <TopBar surface="customer" logo title="Tell us about the job" />
      <Body>
        {sent ? (
          <Card className="hs-stack">
            <h1>We've got it</h1>
            <p role="status">
              {sent.phone
                ? "We'll reply on WhatsApp. If we can't reach you there, a member of the team will be in touch."
                : "We'll reply by email."}
            </p>
          </Card>
        ) : (
          <Card>
            <form className="hs-stack" aria-label="Tell us about the job" noValidate onSubmit={onSubmit}>
              <header className="hs-stack">
                <h1>What needs doing?</h1>
                <p>
                  Tell us the work and the postcode. We'll reply on WhatsApp, or a member of the team will be
                  in touch.
                </p>
              </header>
              <Field label="Your name" id={FIELD.name} hint="If you like">
                <input
                  id={FIELD.name}
                  className="hs-field"
                  autoComplete="name"
                  maxLength={120}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field label="Phone" id={FIELD.phone}>
                <input
                  id={FIELD.phone}
                  className="hs-field"
                  type="tel"
                  autoComplete="tel"
                  maxLength={40}
                  value={phone}
                  aria-invalid={invalid.includes('phone') || undefined}
                  onChange={(event) => setPhone(event.target.value)}
                />
              </Field>
              <label className="hs-mine-choice">
                <input
                  type="checkbox"
                  name="noReminders"
                  checked={noReminders}
                  onChange={(event) => setNoReminders(event.target.checked)}
                />
                <span>{REMINDER_OPT_OUT_LABEL}</span>
              </label>
              <Field label="Email" id={FIELD.email}>
                <input
                  id={FIELD.email}
                  className="hs-field"
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  value={email}
                  aria-invalid={invalid.includes('email') || undefined}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </Field>
              <Field label="Postcode" id={FIELD.postcode}>
                <input
                  id={FIELD.postcode}
                  className="hs-field"
                  autoComplete="postal-code"
                  maxLength={12}
                  required
                  value={postcode}
                  aria-invalid={invalid.includes('postcode') || undefined}
                  onChange={(event) => setPostcode(event.target.value)}
                />
              </Field>
              <Field label="What needs doing" id={FIELD.message}>
                <textarea
                  id={FIELD.message}
                  className="hs-field"
                  rows={4}
                  maxLength={4000}
                  required
                  value={message}
                  aria-invalid={invalid.includes('message') || undefined}
                  onChange={(event) => setMessage(event.target.value)}
                />
              </Field>
              <input
                ref={honeypot}
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
                defaultValue=""
                style={{ position: 'absolute', left: '-10000px', width: '1px', height: '1px', opacity: 0 }}
              />
              {problems.length > 0 && (
                <div role="alert" className="hs-alert">
                  {problems.map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </div>
              )}
              <p className="hs-tiny hs-mut">
                We use what you send to reply to you, quote for the job and remind you about your quote.{' '}
                <PrivacyLink />
              </p>
              <Button type="submit" variant="hy" busy={send.isPending}>
                {send.isPending ? 'Sending' : 'Send'}
              </Button>
            </form>
          </Card>
        )}
        <footer className="hs-tiny hs-mut" style={{ textAlign: 'center' }}>
          <PrivacyLink>How we use your information</PrivacyLink>
        </footer>
      </Body>
    </Screen>
  );
}

function Field({
  label,
  id,
  hint,
  children,
}: {
  label: string;
  id: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="hs-stack">
      <label htmlFor={id}>{label}</label>
      {hint ? <span className="hs-tiny hs-mut">{hint}</span> : null}
      {children}
    </div>
  );
}

/** Plain words for a refusal. Never the number or the address she typed. */
function wordsFor(failure: EnquiryFailure): string[] {
  if (failure.code === 'unparseable_phone') return ['Check the phone number and try again.'];
  if (failure.code === 'unparseable_email') return ['Check the email address and try again.'];
  if (failure.code === 'no_reply_address')
    return ['Add a phone number or an email address, so we can reply.'];
  if (failure.code === 'invalid') {
    const lines: string[] = [];
    if (failure.fields.includes('postcode')) lines.push('Check the postcode and try again.');
    if (failure.fields.includes('message')) lines.push('Tell us what the work is.');
    if (failure.fields.includes('phone')) lines.push('Check the phone number and try again.');
    if (failure.fields.includes('email')) lines.push('Check the email address and try again.');
    if (lines.length > 0) return lines;
  }
  if (failure.status === 404) return ['This page is not for a business we know.'];
  return ['We could not send that. Please try again.'];
}
