/**
 * Who is a new quote for: the customers with a job that can be quoted, found by name or phone number.
 * One with several such jobs then says which.
 */
import type { DeskJobCard, JobStage } from '@handy-os/contracts';
import { OutlineIcon } from '@handy-os/ui';
import { useEffect, useRef, useState } from 'react';
import { useRoute } from '../api/hooks';
import { spanLabel, STAGE_LABELS } from '../lib/format';

const QUOTABLE: ReadonlySet<JobStage> = new Set(['enquiry', 'scoping', 'chat_scoping', 'quoted']);

/** More than this is a list to search, not to read. */
const SHOWN = 20;

interface Customer {
  partyId: string;
  name: string;
  phone: string | undefined;
  area: string | null;
  heard: string | undefined;
  jobs: DeskJobCard[];
}

function customersOf(jobs: readonly DeskJobCard[]): Customer[] {
  const found = new Map<string, Customer>();
  for (const job of jobs) {
    if (!QUOTABLE.has(job.stage)) continue;
    const customer = found.get(job.customerPartyId);
    if (customer) customer.jobs.push(job);
    else
      found.set(job.customerPartyId, {
        partyId: job.customerPartyId,
        name: job.customerName,
        phone: job.customerPhone,
        area: job.area,
        heard: job.lastContactAt,
        jobs: [job],
      });
  }
  return [...found.values()].sort((a, b) => (b.heard ?? '').localeCompare(a.heard ?? ''));
}

/** A number as typed against one as stored: spaces aside, and a leading 0 standing for the country. */
function matches(customer: Customer, words: string): boolean {
  const text = words.trim().toLowerCase();
  if (!text) return true;
  if (customer.name.toLowerCase().includes(text)) return true;
  if (!/^\+?[\d\s()-]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, '').replace(/^0/, '');
  return digits.length >= 3 && !!customer.phone?.replace(/\D/g, '').includes(digits);
}

function heardWords(at: Date, now: Date): string {
  const span = spanLabel(at, now);
  return span === 'now' ? 'In touch just now' : `Last in touch ${span} ago`;
}

export function DeskWhoFor({
  now,
  onPick,
  onClose,
}: {
  now: Date;
  onPick: (jobId: string) => void;
  onClose: () => void;
}) {
  const list = useRoute('deskJobs');
  const [words, setWords] = useState('');
  const [which, setWhich] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  const found = list.data ? customersOf(list.data.jobs).filter((one) => matches(one, words)) : [];
  return (
    <section aria-label="Who is it for?" className="hb-card hq-card">
      <div className="hb-card-meta">
        <span className="hb-chip">Quote</span>
        <button type="button" className="hb-icon" onClick={onClose} aria-label="Close quote">
          <OutlineIcon>
            <path d="M18 6 6 18M6 6l12 12" />
          </OutlineIcon>
        </button>
      </div>
      <header className="hb-card-head">
        <span className="hb-card-title">
          <h2>Who is it for?</h2>
        </span>
      </header>
      <div className="hb-card-body">
        <input
          ref={field}
          type="search"
          className="hs-field"
          aria-label="Name or phone number"
          placeholder="Name or phone number"
          value={words}
          onChange={(event) => setWords(event.target.value)}
        />
        {list.isPending && <p className="dk-quiet">Loading your customers</p>}
        {list.isError && (
          <p className="dk-quiet" role="alert">
            Your customers could not be loaded.{' '}
            <button type="button" className="dk-link" onClick={() => void list.refetch()}>
              Try again
            </button>
          </p>
        )}
        {list.data && !found.length && <p className="dk-quiet">No customer with a job to quote matches.</p>}
        <ul className="dv-list" aria-label="Customers">
          {found.slice(0, SHOWN).map((customer) => (
            <li key={customer.partyId} className="dv-card">
              <button
                type="button"
                className="dv-row"
                aria-expanded={customer.jobs.length > 1 ? which === customer.partyId : undefined}
                onClick={() => {
                  if (customer.jobs.length === 1) onPick(customer.jobs[0]!.jobId);
                  else setWhich(which === customer.partyId ? null : customer.partyId);
                }}
              >
                <span className="dv-row-main">
                  <b>{customer.name}</b>
                  <small>
                    {[
                      customer.area,
                      customer.heard ? heardWords(new Date(customer.heard), now) : 'No messages yet',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </span>
                {customer.jobs.length > 1 && (
                  <span className="dk-tag dk-wait">{customer.jobs.length} jobs</span>
                )}
              </button>
              {which === customer.partyId && (
                <ul className="hq-which" aria-label={`Which job for ${customer.name}`}>
                  {customer.jobs.map((job) => (
                    <li key={job.jobId}>
                      <button type="button" className="hb-btn" onClick={() => onPick(job.jobId)}>
                        {job.title}
                        <small>{STAGE_LABELS[job.stage]}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
        {found.length > SHOWN && <p className="dk-quiet">Type to find anyone else.</p>}
      </div>
    </section>
  );
}
