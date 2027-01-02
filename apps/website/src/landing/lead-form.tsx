import { type FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Camera, Loader2 } from 'lucide-react';
// The subpath, not the package: the landing server bundle leaves packages external and Node loads this file alone.
import { REMINDER_OPT_OUT_LABEL, REMINDER_USE_NOTE } from '@handy-os/contracts/send-lines';
import { firstTouch, useLanding, whatsappUrl } from './context';
import { BUTTON, SUBMIT_BUTTON } from './parts';

const FIELD =
  'flex w-full rounded-xl border border-slate-700 bg-slate-800/50 px-3 py-2 text-lg text-white ring-offset-background placeholder:text-slate-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2';

/** The form takes a postcode of at most this many characters; a longer answer is an address. */
const POSTCODE_MAX = 12;

interface Notice {
  title: string;
  text: string;
  bad: boolean;
}

/** What the job is, when a link carried it here (`?service=gutter-cleaning&city=derby`). */
function jobFromLink(search: string): string {
  const params = new URLSearchParams(search);
  const words = (slug: string) => slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const service = params.get('service');
  const city = params.get('city');
  if (!service) return '';
  return city ? `${words(service)} in ${words(city)}` : words(service);
}

export function LeadForm() {
  const { phoneE164, phoneDisplay, whatsappDigits, enquiryPath, currentOffer, tree, city } = useLanding();
  const words = tree?.form;
  const [job, setJob] = useState('');
  const [postcode, setPostcode] = useState('');
  const [phone, setPhone] = useState('');
  const [noReminders, setNoReminders] = useState(false);
  const [trap, setTrap] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const opened = useRef(0);
  // One id for every try at the same request, so a retry after a lost answer is not a second enquiry.
  const submission = useRef<string | null>(null);

  useEffect(() => {
    opened.current = Date.now();
    const linked = jobFromLink(window.location.search);
    if (linked) setJob(linked);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const gone = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(gone);
  }, [notice]);

  const send = async (): Promise<void> => {
    if (!job.trim() || !phone.trim() || !postcode.trim()) {
      setNotice({
        title: 'Missing details',
        text: words?.missing ?? 'Please describe your job, enter your postcode, and provide a phone number.',
        bad: true,
      });
      return;
    }
    setSending(true);
    try {
      const place = postcode.trim();
      const isPostcode = place.length <= POSTCODE_MAX;
      submission.current ??= crypto.randomUUID();
      const request = {
        submissionId: submission.current,
        message: `${tree?.enquiryPrefix ?? ''}${isPostcode ? job.trim() : `${job.trim()}\nAddress: ${place}`}`,
        phone: phone.trim(),
        ...(isPostcode ? { postcode: place } : {}),
        ...(trap ? { honeypot: trap } : {}),
        ...(currentOffer ? { offer: currentOffer.key } : {}),
        ...(firstTouch() ? { touch: firstTouch() } : {}),
        elapsedMs: Date.now() - opened.current,
      };
      const post = (body: object) =>
        fetch(enquiryPath, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      // A route deployed before the box refuses its field with a 422. An unticked box asks for nothing,
      // so the enquiry goes again without it; a ticked one is a refusal, never dropped to send.
      let reply = await post({ ...request, noReminders });
      if (reply.status === 422 && !noReminders) reply = await post(request);
      if (!reply.ok) throw new Error(String(reply.status));
      setSent(true);
      setNotice({
        title: 'Request Received!',
        text: "We'll be in touch shortly with your free quote.",
        bad: false,
      });
    } catch {
      setNotice({
        title: 'Error',
        text: 'Something went wrong. Please try calling us instead.',
        bad: true,
      });
    } finally {
      setSending(false);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    void send();
  };

  const another = (): void => {
    submission.current = null;
    opened.current = Date.now();
    setJob('');
    setPostcode('');
    setPhone('');
    setNoReminders(false);
    setSent(false);
  };

  // Into the body: inside the form's blurred panel, "fixed" would mean fixed to the panel.
  const toast =
    notice &&
    createPortal(
      <div className="fixed bottom-0 right-0 z-[100] w-full max-w-[420px] p-4 pointer-events-none">
        <div
          role="alert"
          className={`rounded-md border p-6 pr-8 shadow-lg animate-enter-up ${
            notice.bad
              ? 'border-red-500 bg-red-500 text-slate-50'
              : 'border-slate-200 bg-white text-slate-950'
          }`}
        >
          <p className="text-sm font-semibold">{notice.title}</p>
          <p className="text-sm opacity-90 mt-1">{notice.text}</p>
        </div>
      </div>,
      document.body,
    );

  if (sent)
    return (
      <div className="bg-slate-900/50 backdrop-blur-sm border border-emerald-500/30 p-8 rounded-2xl max-w-lg">
        <div className="text-center space-y-4">
          <div className="w-16 h-16 bg-emerald-500/20 rounded-full flex items-center justify-center mx-auto">
            <ArrowRight className="w-8 h-8 text-emerald-500" />
          </div>
          <h3 className="text-2xl font-bold text-white">Request Received!</h3>
          <p className="text-slate-300">
            {words?.sent ?? 'Thanks! One of our team will review your request and contact you at'}{' '}
            <span className="text-emerald-400 font-mono">{phone}</span> shortly.
          </p>
          <button
            type="button"
            onClick={another}
            className={`${BUTTON} rounded-md border border-slate-600 bg-white hover:bg-slate-100 px-4 py-2 text-sm font-medium text-slate-500 hover:text-slate-900 mt-4`}
          >
            Send another request
          </button>
        </div>
        {toast}
      </div>
    );

  return (
    <>
      <div className="bg-slate-900/90 backdrop-blur-xl border border-white/10 p-8 rounded-3xl shadow-2xl max-w-lg w-full relative overflow-hidden">
        <div className="absolute top-0 right-0 w-32 h-32 bg-emerald-500/20 rounded-full blur-3xl -mr-16 -mt-16 pointer-events-none" />

        <div className="mb-6 relative z-10">
          <div className="flex items-center gap-2 mb-2">
            <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span className="text-emerald-400 text-xs font-bold uppercase tracking-wider">
              {words?.badge ?? 'Available Now'}
            </span>
          </div>
          <h3 className="text-2xl font-bold text-white mb-2">{words?.heading ?? 'Request a call back'}</h3>
          <p className="text-slate-300 text-sm">
            {words?.lead ?? "We'll check availability and call you with a fixed price."}
          </p>
          {currentOffer && (
            <p className="mt-3 text-sm font-semibold text-amber-300">
              {currentOffer.snow ? '❄ ' : ''}The {currentOffer.name} goes with this request
            </p>
          )}
        </div>

        <form onSubmit={submit} className="space-y-4 relative z-10">
          <label className="block">
            {!tree && <span className="block mb-1 text-sm text-slate-200">What needs doing?</span>}
            <textarea
              aria-label={words?.label ?? 'What needs doing?'}
              placeholder={words?.placeholder ?? 'For example, the kitchen tap is dripping'}
              className={`${FIELD} min-h-[100px] resize-none`}
              value={job}
              onChange={(event) => setJob(event.target.value)}
              maxLength={3500}
              required
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label>
              {!tree && <span className="block mb-1 text-sm text-slate-200">Postcode or address</span>}
              <input
                type="text"
                aria-label="Postcode or address"
                placeholder={words?.postcode ?? (city === 'derby' ? 'e.g. DE1 1AA' : 'e.g. NG1 1AA')}
                autoComplete="postal-code"
                className={`${FIELD} h-12`}
                value={postcode}
                onChange={(event) => setPostcode(event.target.value)}
                maxLength={200}
              />
            </label>
            <label>
              {!tree && <span className="block mb-1 text-sm text-slate-200">Phone number</span>}
              <input
                type="tel"
                aria-label="Phone number"
                placeholder={tree ? 'Phone Number' : undefined}
                autoComplete="tel"
                className={`${FIELD} h-12 md:text-sm`}
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                maxLength={40}
              />
            </label>
          </div>

          <label className="flex items-center gap-3 min-h-11 text-sm text-slate-300">
            <input
              type="checkbox"
              name="noReminders"
              className="w-5 h-5"
              checked={noReminders}
              onChange={(event) => setNoReminders(event.target.checked)}
            />
            <span>{REMINDER_OPT_OUT_LABEL}</span>
          </label>

          {/* Only a bot sees this field, and fills it in. */}
          <input
            type="text"
            name="hp"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            className="absolute w-px h-px opacity-0 pointer-events-none"
            value={trap}
            onChange={(event) => setTrap(event.target.value)}
            maxLength={200}
          />

          {/* The enquiry form takes no files, so a photo goes where the desk does take one: WhatsApp. */}
          <a
            href={whatsappUrl(
              whatsappDigits,
              tree
                ? `${tree.enquiryPrefix.trim()} here is a photo of the tree`
                : 'Hi, here is a photo of the job',
            )}
            target="_blank"
            rel="noopener noreferrer"
            className="group flex items-center gap-2 w-fit"
          >
            <span className="w-14 h-14 rounded-xl bg-slate-800/50 border border-dashed border-slate-600 flex items-center justify-center text-slate-400 group-hover:text-emerald-400 group-hover:border-emerald-500 transition-colors">
              <Camera className="w-5 h-5" />
            </span>
            <span className="text-sm text-slate-400">
              {words?.photo ?? 'Add a photo on WhatsApp (optional)'}
            </span>
          </a>

          <button
            type="submit"
            disabled={sending}
            className={`${SUBMIT_BUTTON} w-full text-xl font-bold rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-900 shadow-lg shadow-amber-400/20`}
          >
            {sending ? <Loader2 className="animate-spin" /> : (words?.button ?? 'Request Call Back')}
          </button>

          <p className="text-xs text-slate-400 text-center">{REMINDER_USE_NOTE}</p>

          <div className="text-center pt-4 border-t border-white/5 mt-4">
            <p className="text-sm text-slate-400 mb-1">In a hurry? Call us directly:</p>
            <a
              href={`tel:${phoneE164}`}
              className="text-xl font-bold text-white tracking-wide hover:text-emerald-400 transition-colors"
            >
              {phoneDisplay}
            </a>
          </div>
        </form>
      </div>
      {toast}
    </>
  );
}
