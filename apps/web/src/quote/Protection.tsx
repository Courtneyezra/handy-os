/**
 * What booking through the business means, as three promises she can take in at a glance: a fixed
 * price, the 12-month guarantee, and the business's insurance. The full words (one Handy record,
 * the review-and-fix promise, revised quotes, her legal rights) stay one tap away under "Read more".
 *
 * The insurance claim is the business's own: its insured line and, when it has entered current
 * proof, its insurer. Nothing here names an insurer or an amount the view does not carry, and with
 * no cover set the insurance promise is left out rather than written.
 */
import type { QuotePageView } from '@handy-os/contracts';
import { BadgePoundSterling, ChevronDown, ShieldCheck, Wrench } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

const AMOUNT = /£\s?\d+(?:\.\d+)?\s?(?:million|m|k)\b/i;

/**
 * The cover in a few words: "£2M insured, underwritten by AXA". The amount is the one the business
 * wrote in its insured line or its policy's limits; without one, its insured line as it set it.
 */
export function insuredWords(trust: QuotePageView['trust']): string | null {
  if (!trust?.insured && !trust?.insurance) return null;
  const amount = [trust.insured, ...(trust.insurance?.limits ?? [])]
    .map((text) => text?.match(AMOUNT)?.[0])
    .find((found): found is string => Boolean(found));
  const head = amount
    ? `${amount.replace(/\s/g, '').replace(/(million|m)$/i, 'M')} insured`
    : (trust.insured ?? 'Insured');
  return trust.insurance ? `${head}, underwritten by ${trust.insurance.insurer}` : head;
}

export function Protection({ businessName, trust }: { businessName: string; trust: QuotePageView['trust'] }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const insured = insuredWords(trust);
  return (
    <section
      aria-label="Handy booking protection"
      className="rounded-xl p-3 bg-white/[0.03] border border-white/10"
    >
      <p className="text-[11px] font-semibold uppercase tracking-wide mb-2.5 text-slate-400">
        What booking through {businessName} means
      </p>
      <ul
        aria-label="Your booking includes"
        className={`grid gap-2 ${insured ? 'grid-cols-3' : 'grid-cols-2'}`}
      >
        <Pledge icon={<BadgePoundSterling />} title="Fixed price">
          Fixed price, agreed before we start
        </Pledge>
        <Pledge icon={<Wrench />} title="12-month guarantee">
          Not right? We fix it free for 12 months
        </Pledge>
        {insured && (
          <Pledge icon={<ShieldCheck />} title="Insured">
            {insured}
          </Pledge>
        )}
      </ul>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={id}
        className="mt-2 mx-auto flex items-center gap-1 min-h-[32px] px-1 text-[11px] font-semibold text-slate-300 underline-offset-2 hover:underline"
      >
        {open ? 'Read less' : 'Read more'}
        <ChevronDown
          className={`w-3.5 h-3.5 transition-transform duration-200 motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>
      <p id={id} hidden={!open} className="mt-1 text-[11px] leading-relaxed text-slate-400">
        Your job and payment stay on one Handy record. If the work is not right, tell us and we will review it
        and put it right at no charge within 12 months of the job. Any agreed fix or return visit is recorded
        against your job. If extra work is needed, you accept a revised quote before it starts. Your legal
        rights still apply.
      </p>
    </section>
  );
}

function Pledge({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex flex-col items-center text-center gap-1">
      <span
        className="w-9 h-9 rounded-full flex items-center justify-center bg-[#7DB00E]/15 text-[#a3d65f] [&>svg]:w-[18px] [&>svg]:h-[18px]"
        aria-hidden="true"
      >
        {icon}
      </span>
      <span className="text-[11.5px] font-bold leading-tight text-white">{title}</span>
      <span className="text-[10.5px] leading-snug text-slate-300">{children}</span>
    </li>
  );
}
