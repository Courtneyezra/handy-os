/**
 * What a handyman can do about a job on the Feed under customer picks: put himself forward with his
 * own price inside Handy's range, claim a paid job, see what became of it, or drop a claim.
 *
 * A job he can price or claim is the job card's (`feed/JobCard.tsx`): he times its parts, then sends
 * his price or claims it from the card's last slide. What is here is everything after that: the one
 * bar that says where his offer or claim stands, the drop warning as a sheet over the post, and the
 * materials at cost, read and edited, which the card uses too. Only a handyman eligible for the job
 * has a `picks` on his post, so for everyone else this renders nothing and the post is the timing
 * post it always was. The answers and refusals come from the API; nothing here decides who wins.
 *
 * Routes and the `picks` block are the contract's (`api-picks.ts`, `feedPutForward`, `feedClaim`,
 * `feedDrop`). A paid job shows his pay, never the job's price (the founder's decision).
 */
import type {
  FeedOfferMaterial,
  FeedPostView,
  JobOfferOutcome,
  PicksMaterialItem,
  PicksMaterials,
} from '@handy-os/contracts';
import { lineMaterialsAtMarkup } from '@handy-os/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiFailure } from '../api/client';
import { useApiClient } from '../api/hooks';
import { dayTimeLabel, dayWords } from '../lib/format';

/** The customer's reason, in a word. */
export const REASON_WORDS: Record<JobOfferOutcome, string> = {
  won: 'Customer chose you',
  sooner_date: 'Customer chose a sooner date',
  price: 'Customer chose a lower price',
  rating: 'Customer chose a higher rating',
  lapsed: 'Customer did not pick in time',
};

/** What a refused put-forward says, by the API's code. */
export const OFFER_REFUSALS: Record<string, string> = {
  offers_full: 'Three offers are in already.',
  already_offered: 'You have already put yourself forward.',
  outside_band: 'Your price is outside Handy’s range.',
  day_unavailable: 'Your diary cannot take that day any more.',
  closed: 'The job has closed.',
  barred: 'You cannot take part just now.',
  not_eligible: 'This job is not one you can take.',
  unknown_material: 'That material is not on the price list.',
  material_needs_cost: 'Give an estimated cost for the part you added.',
  part_times_mismatch: 'The job has changed since you timed it. Pull down to refresh and send again.',
};

export const pounds = (pence: number) => `£${(pence / 100).toFixed(pence % 100 ? 2 : 0)}`;
/** A day and the part of it: "Thu 3 Dec, morning". */
export const SLOT_WORDS = { am: 'morning', pm: 'afternoon', full_day: 'all day' } as const;
export const dayOf = (date: string) => dayWords(new Date(`${date}T12:00:00Z`));

/** He gives a claimed job back; the Feed and his own list are read again whatever the answer. */
function useDrop(postId: string) {
  const client = useApiClient();
  const queries = useQueryClient();
  const run = useMutation({
    mutationFn: () => client.post('feedDrop', { postId }, {}),
    // Done, or the job moved on: read what is true now.
    onSettled: () =>
      Promise.all([
        queries.invalidateQueries({ queryKey: ['feed'] }),
        queries.invalidateQueries({ queryKey: ['feedMine'] }),
      ]),
  });
  const refused = run.error instanceof ApiFailure ? run.error.code : null;
  return { run, refused };
}

function Sheet({
  label,
  onClose,
  children,
}: {
  label: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  return (
    <div
      className="hf-sheetwrap"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
    >
      <div className="hf-sheet hp-sheet" role="dialog" aria-modal="true" aria-label={label}>
        <header>
          <span>{label}</span>
          <button ref={close} type="button" aria-label={`Close ${label.toLowerCase()}`} onClick={onClose}>
            ×
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

type MaterialLine = PicksMaterials['lines'][number];
/** His edited lists, by line key: only the lines he has touched. */
export type MaterialEdits = Record<string, PicksMaterialItem[]>;

const itemsOf = (line: MaterialLine, edits: MaterialEdits) => edits[line.lineKey] ?? line.items;
const sameItems = (a: readonly PicksMaterialItem[], b: readonly PicksMaterialItem[]) =>
  JSON.stringify(a) === JSON.stringify(b);
const atCost = (items: readonly PicksMaterialItem[]) =>
  items.reduce((sum, m) => sum + (m.customerSupplies ? 0 : m.unitCostPence * m.quantity), 0);

/** What the materials cost him as the list stands, his changes included: what he buys, at cost. */
export const costAsEdited = (lines: readonly MaterialLine[], edits: MaterialEdits) =>
  lines.reduce((sum, line) => sum + atCost(itemsOf(line, edits)), 0);

/** What the customer pays for materials as the list stands: the price rule, worked over every line. */
export function chargedFor(lines: readonly MaterialLine[], edits: MaterialEdits, markupBps: number) {
  return lines.reduce(
    (sum, line) =>
      sum +
      lineMaterialsAtMarkup(
        itemsOf(line, edits).map((m) => ({
          ref: m.ref ?? m.name,
          quantity: m.quantity,
          unitCostPence: m.unitCostPence,
          customerSupplies: m.customerSupplies,
        })),
        markupBps,
      ),
    0,
  );
}

/** The lines he changed, each in full, as the API takes them. */
export function changedLines(lines: readonly MaterialLine[], edits: MaterialEdits) {
  return lines
    .filter((line) => edits[line.lineKey] && !sameItems(edits[line.lineKey]!, line.items))
    .map((line) => ({
      lineKey: line.lineKey,
      items: edits[line.lineKey]!.map((m): FeedOfferMaterial =>
        m.ref != null
          ? { ref: m.ref, quantity: m.quantity, customerSupplies: m.customerSupplies }
          : {
              name: m.name,
              unitCostPence: m.unitCostPence,
              quantity: m.quantity,
              customerSupplies: m.customerSupplies,
            },
      ),
    }));
}

/** One material, read only: quantity and cost, or the customer's own. Never a price to the customer. */
function MaterialRow({ item }: { item: PicksMaterialItem }) {
  return (
    <li className="hp-line">
      {item.quantity} × {item.name}
      {item.estimate && <span> (estimate)</span>}{' '}
      {item.customerSupplies ? (
        <span>Customer supplies</span>
      ) : (
        <b>{pounds(item.unitCostPence * item.quantity)}</b>
      )}
    </li>
  );
}

/** The job's materials at cost, on every post that has them. Cost only: no charged figure is ever worked here. */
export function MaterialsBlock({ materials, paid }: { materials: PicksMaterials; paid: boolean }) {
  if (materials.lines.length === 0) return null;
  return (
    <section className="hp-bar quiet" aria-label="Materials">
      <p className="hp-cap">Materials</p>
      {materials.lines.map((line) => (
        <div key={line.lineKey}>
          <p className="hp-note">{line.description}</p>
          <ul>
            {line.items.map((item, i) => (
              <MaterialRow key={`${item.ref ?? item.name}-${i}`} item={item} />
            ))}
          </ul>
        </div>
      ))}
      <p className="hp-line">
        Total at cost <b>{pounds(materials.costPence)}</b>
      </p>
      {paid && <p className="hp-note">You buy these and are repaid at cost from your receipt.</p>}
    </section>
  );
}

/** Add a material to a line: search the price list, or name a part with an estimated cost. */
function AddMaterial({
  onAdd,
  foldOwn = false,
}: {
  onAdd: (item: PicksMaterialItem) => void;
  /** Keep the fields for a part that is not on the list behind a tap on "Not on the list?". */
  foldOwn?: boolean;
}) {
  const client = useApiClient();
  const [own, setOwn] = useState(!foldOwn);
  const [words, setWords] = useState('');
  const [found, setFound] = useState<{ ref: string; name: string; unit: string; unitCostPence: number }[]>(
    [],
  );
  const [searched, setSearched] = useState(false);
  const [name, setName] = useState('');
  const [cost, setCost] = useState('');
  const costPence = Math.round(Number(cost) * 100);
  const ownOk = name.trim() !== '' && cost.trim() !== '' && Number.isFinite(costPence) && costPence >= 0;
  const search = async () => {
    if (!words.trim()) return;
    try {
      const view = await client.get('feedMaterialSearch', {}, { q: words.trim() });
      setFound(view.items);
    } catch {
      setFound([]);
    }
    setSearched(true);
  };
  return (
    <div className="hp-form">
      <label className="hp-cap" htmlFor="hp-material-search">
        Add a material
      </label>
      <input
        id="hp-material-search"
        type="search"
        value={words}
        placeholder="Search the price list"
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void search();
          }
        }}
      />
      <button type="button" className="hp-keep" onClick={() => void search()}>
        Search
      </button>
      {found.map((item) => (
        <button
          key={item.ref}
          type="button"
          className="hp-chip"
          onClick={() => {
            onAdd({
              ref: item.ref,
              name: item.name,
              quantity: 1,
              unitCostPence: item.unitCostPence,
              estimate: false,
              customerSupplies: false,
            });
            setFound([]);
            setWords('');
            setSearched(false);
          }}
        >
          {item.name} · {pounds(item.unitCostPence)}
        </button>
      ))}
      {searched && found.length === 0 && <p className="hp-note">Nothing on the list for that.</p>}
      {foldOwn ? (
        <button type="button" className="fm-own" aria-expanded={own} onClick={() => setOwn(!own)}>
          Not on the list?
        </button>
      ) : (
        <p className="hp-cap">Not on the list?</p>
      )}
      {own && (
        <>
          <input
            aria-label="Part name"
            value={name}
            placeholder="Part name"
            onChange={(event) => setName(event.target.value)}
          />
          <input
            aria-label="Estimated cost in pounds"
            inputMode="decimal"
            value={cost}
            placeholder="Estimated cost, £"
            onChange={(event) => setCost(event.target.value)}
          />
          <button
            type="button"
            className="hp-keep"
            disabled={!ownOk}
            onClick={() => {
              onAdd({
                ref: null,
                name: name.trim(),
                quantity: 1,
                unitCostPence: costPence,
                estimate: true,
                customerSupplies: false,
              });
              setName('');
              setCost('');
            }}
          >
            Add this part
          </button>
        </>
      )}
    </div>
  );
}

/** His materials for the offer: change a quantity, remove one, hand one to the customer, or add one. */
export function MaterialsEditor({
  materials,
  edits,
  setEdits,
  compact = false,
}: {
  materials: PicksMaterials;
  edits: MaterialEdits;
  setEdits: (next: MaterialEdits) => void;
  /** Inside his quote on the Feed job card: one tidy row a part, and adding one kept behind a tap. */
  compact?: boolean;
}) {
  const change = (line: MaterialLine, next: PicksMaterialItem[]) =>
    setEdits({ ...edits, [line.lineKey]: next });
  if (compact)
    return (
      <section className="fm" aria-label="Your materials">
        {materials.lines.map((line) => {
          const items = itemsOf(line, edits);
          const patch = (i: number, over: Partial<PicksMaterialItem>) =>
            change(
              line,
              items.map((m, j) => (j === i ? { ...m, ...over } : m)),
            );
          return (
            <div key={line.lineKey} className="fm-line" role="group" aria-label={line.description}>
              {materials.lines.length > 1 && <p className="fm-for">{line.description}</p>}
              {items.map((item, i) => (
                <div key={`${item.ref ?? item.name}-${i}`} className="fm-item">
                  <p className="fm-name">
                    <span>
                      {item.name}
                      {item.estimate && <small> estimate</small>}
                    </span>
                    <b>{item.customerSupplies ? 'Customer' : pounds(item.unitCostPence * item.quantity)}</b>
                  </p>
                  <div className="fm-tools">
                    <span className="fm-step">
                      <button
                        type="button"
                        aria-label={`Fewer ${item.name}`}
                        disabled={item.quantity <= 1}
                        onClick={() => patch(i, { quantity: item.quantity - 1 })}
                      >
                        −
                      </button>
                      <span aria-label={`Quantity of ${item.name}`}>{item.quantity}</span>
                      <button
                        type="button"
                        aria-label={`More ${item.name}`}
                        disabled={item.quantity >= 500}
                        onClick={() => patch(i, { quantity: item.quantity + 1 })}
                      >
                        +
                      </button>
                    </span>
                    <label className="fm-toggle">
                      <input
                        type="checkbox"
                        aria-label={`Customer supplies ${item.name}`}
                        checked={item.customerSupplies}
                        onChange={(event) => patch(i, { customerSupplies: event.target.checked })}
                      />
                      <span>Customer brings</span>
                    </label>
                    <button
                      type="button"
                      className="fm-bin"
                      aria-label={`Remove ${item.name}`}
                      onClick={() =>
                        change(
                          line,
                          items.filter((_, j) => j !== i),
                        )
                      }
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
                      </svg>
                    </button>
                  </div>
                </div>
              ))}
              {items.length === 0 && <p className="fm-none">Nothing to bring</p>}
              <details className="fm-add">
                <summary>+ Add a part</summary>
                <AddMaterial foldOwn onAdd={(item) => change(line, [...items, item])} />
              </details>
            </div>
          );
        })}
        <p className="fm-foot">You buy, we repay from your receipt.</p>
      </section>
    );
  return (
    <section aria-label="Your materials">
      <p className="hp-cap">Materials at cost</p>
      {materials.lines.map((line) => {
        const items = itemsOf(line, edits);
        const patch = (i: number, over: Partial<PicksMaterialItem>) =>
          change(
            line,
            items.map((m, j) => (j === i ? { ...m, ...over } : m)),
          );
        return (
          <div key={line.lineKey} role="group" aria-label={line.description}>
            <p className="hp-note">{line.description}</p>
            {items.map((item, i) => (
              <div key={`${item.ref ?? item.name}-${i}`} className="hp-line">
                <span>
                  {item.name}
                  {item.estimate && <span> (estimate)</span>}{' '}
                  {item.customerSupplies ? (
                    <span>Customer supplies</span>
                  ) : (
                    <b>{pounds(item.unitCostPence * item.quantity)}</b>
                  )}
                </span>
                <button
                  type="button"
                  className="hp-chip"
                  aria-label={`Fewer ${item.name}`}
                  disabled={item.quantity <= 1}
                  onClick={() => patch(i, { quantity: item.quantity - 1 })}
                >
                  −
                </button>
                <span aria-label={`Quantity of ${item.name}`}>{item.quantity}</span>
                <button
                  type="button"
                  className="hp-chip"
                  aria-label={`More ${item.name}`}
                  disabled={item.quantity >= 500}
                  onClick={() => patch(i, { quantity: item.quantity + 1 })}
                >
                  +
                </button>
                <label>
                  <input
                    type="checkbox"
                    aria-label={`Customer supplies ${item.name}`}
                    checked={item.customerSupplies}
                    onChange={(event) => patch(i, { customerSupplies: event.target.checked })}
                  />{' '}
                  Customer supplies
                </label>
                <button
                  type="button"
                  className="hp-keep"
                  aria-label={`Remove ${item.name}`}
                  onClick={() =>
                    change(
                      line,
                      items.filter((_, j) => j !== i),
                    )
                  }
                >
                  Remove
                </button>
              </div>
            ))}
            <p className="hp-line">
              Line at cost <b>{pounds(atCost(items))}</b>
            </p>
            <AddMaterial onAdd={(item) => change(line, [...items, item])} />
          </div>
        );
      })}
      <p className="hp-note">You buy these and are repaid at cost from your receipt.</p>
    </section>
  );
}

function DropSheet({
  postId,
  dropBars = true,
  onClose,
}: {
  postId: string;
  dropBars?: boolean;
  onClose: () => void;
}) {
  const { run, refused } = useDrop(postId);
  return (
    <Sheet label="Drop this job" onClose={onClose}>
      <div className="hp-form">
        <p className="hp-warn" role="note">
          {dropBars
            ? 'Drop this job within 48 hours of the visit and you cannot claim jobs for a week. The job goes back up as urgent.'
            : 'The job goes back up as urgent. Dropping within 48 hours of the visit would bar you from claiming for a week.'}
        </p>
        <button
          type="button"
          className="hp-go danger"
          disabled={run.isPending}
          onClick={() => run.mutate(undefined, { onSuccess: onClose })}
        >
          Drop it
        </button>
        <button type="button" className="hp-keep" onClick={onClose}>
          Keep the job
        </button>
        {refused && (
          <p className="hp-err" role="alert">
            That did not go through. Try again.
          </p>
        )}
      </div>
    </Sheet>
  );
}

function PicksBar({ post }: { post: FeedPostView }) {
  const picks = post.picks;
  const [sheet, setSheet] = useState<'drop' | null>(null);
  // Not eligible, or nothing to do with picks: the post is the timing post it always was.
  if (!picks || picks.why === 'not_eligible') return null;
  const offer = picks.yourOffer;

  // Paid, but no handyman goes before the customer's full address is in (23 Nov 2026).
  if (picks.why === 'awaiting_address')
    return (
      <div className="hp-bar" role="status" aria-label="Claim this job">
        <p>
          <span className="hp-paid">Paid</span>
          <b>{pounds(picks.handyPayPence)}</b> for you
          {picks.day ? ` · ${dayOf(picks.day)}` : ''}
        </p>
        <small>Waiting for the customer&apos;s address</small>
      </div>
    );

  if (picks.state === 'put_forward' && offer)
    return (
      <div className="hp-bar in" role="status" aria-label="Your offer">
        <p>
          <b>You are in.</b> {pounds(offer.pricePence)} to the customer · <b>{pounds(offer.payPence)}</b> for
          you · {dayOf(offer.day)}, {SLOT_WORDS[offer.slot]} · free: {offer.extra}
        </p>
        <small>
          Holds until {dayTimeLabel(offer.expiresAt)}. We will tell you if the customer picks you.
        </small>
      </div>
    );

  if (picks.barredUntil)
    return (
      <div className="hp-bar quiet" role="status">
        <p>You can claim jobs again from {dayTimeLabel(picks.barredUntil)}.</p>
      </div>
    );

  if (picks.state === 'claimed' && picks.yourClaim)
    return (
      <div className="hp-bar won" role="status" aria-label="Booked">
        <p>
          {picks.priority && <span className="hp-paid">Priority</span>}
          <b>You claimed it.</b> Booked for {dayOf(picks.yourClaim.day)}, {SLOT_WORDS[picks.yourClaim.slot]} ·{' '}
          {pounds(picks.handyPayPence)} for you
        </p>
        <button type="button" className="hp-drop" onClick={() => setSheet('drop')}>
          Drop this job
        </button>
        {sheet === 'drop' && <DropSheet postId={post.id} onClose={() => setSheet(null)} />}
      </div>
    );

  if (picks.state === 'won' && offer)
    return (
      <div className="hp-bar won" role="status" aria-label="Booked">
        <p>
          <b>The customer picked you.</b> Booked for {dayOf(offer.day)}, {SLOT_WORDS[offer.slot]} ·{' '}
          {pounds(offer.pricePence)}
        </p>
      </div>
    );

  if (picks.state === 'not_picked' || picks.state === 'lapsed') {
    const outcome = offer?.outcome ?? (picks.state === 'lapsed' ? 'lapsed' : null);
    return (
      <div className="hp-bar quiet" role="status">
        <p>
          <b>{picks.state === 'lapsed' ? 'Your offer ran out' : 'Not picked'}</b>
          {offer?.wonBy ? ` · ${offer.wonBy} got it` : ''}
        </p>
        {outcome && <small>{REASON_WORDS[outcome]}</small>}
      </div>
    );
  }

  if (picks.state === 'taken')
    return (
      <div className="hp-bar quiet" role="status">
        <p>
          <b>Taken</b> · another handyman has it
        </p>
      </div>
    );

  return null;
}

/**
 * "Drop this job" for a job he claimed, with the same warning wherever it is: on the Feed card and on
 * the job's own page. `postId` is the Feed post the claim was made on.
 */
export function DropClaim({ postId, dropBars }: { postId: string; dropBars: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="hp-drop" onClick={() => setOpen(true)}>
        Drop this job
      </button>
      {open && <DropSheet postId={postId} dropBars={dropBars} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The bar for his state, with the job's materials at cost beneath it. */
export function FeedPicksBar({ post }: { post: FeedPostView }) {
  const picks = post.picks;
  if (!picks || picks.why === 'not_eligible') return null;
  return (
    <>
      <PicksBar post={post} />
      <MaterialsBlock
        materials={picks.materials}
        paid={picks.action === 'claim' || picks.state === 'claimed'}
      />
    </>
  );
}
