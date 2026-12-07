/**
 * What a home's tenants reported that needed no call-out: the issues they put right with a safe fix,
 * and the requests that can wait, each one put in the next visit's hour or priced as a repair. No
 * figure here is money: only what the record counts.
 */
import type { MyLandlordView, MySortedIssue, MyWish } from '@handy-os/contracts';
import { Button, Card, Chip } from '@handy-os/ui';
import { refusalOf, usePost } from '../../api/hooks';
import { Address } from './Address';
import { instantDate } from './words';

const NOT_SAVED = 'That was not saved. Check your connection and try again.';

/** Sorted issues in the calendar year of `now` that held: a reopened one is no longer sorted. */
export const sortedThisYear = (sorted: readonly MySortedIssue[], now: Date = new Date()): MySortedIssue[] =>
  sorted.filter(
    (issue) => !issue.reopened && new Date(issue.sortedAt).getUTCFullYear() === now.getUTCFullYear(),
  );

const whoAndWhen = (tenant: string | null, iso: string) =>
  [tenant, instantDate(iso)].filter(Boolean).join(' · ');

function SortedRow({ issue, showAddress }: { issue: MySortedIssue; showAddress: boolean }) {
  const reopen = usePost('myIssueRepair', { issueId: issue.issueId }, ['myLandlord']);
  return (
    <li className="hs-mine-row">
      <span className="hs-mine-issue">
        <b>{issue.title}</b>
        <span className="hs-mine-sub">
          {showAddress && (
            <>
              <Address address={issue.address} /> ·{' '}
            </>
          )}
          {whoAndWhen(issue.tenant, issue.sortedAt)}
        </span>
        {reopen.isError && <span role="alert">{NOT_SAVED}</span>}
      </span>
      {issue.reopened ? (
        <Chip tone="a">Now a repair</Chip>
      ) : (
        <Button variant="line" block={false} busy={reopen.isPending} onClick={() => reopen.mutate({})}>
          Not fixed? Get a price
        </Button>
      )}
    </li>
  );
}

/** Home's panel: how many this year, and the newest. Absent while there is nothing to show. */
export function SortedPanel({ view, now }: { view: MyLandlordView; now?: Date }) {
  const held = sortedThisYear(view.sorted, now);
  if (!held.length) return null;
  const homes = view.homes.length;
  return (
    <section aria-label="Sorted without a call-out" className="hs-stack">
      <h2 className="hs-mine-heading">
        {held.length} sorted without a call-out this year
        {homes > 1 ? `, across your ${homes} homes` : ''}
      </h2>
      <Card className="hs-mine-card">
        <ul>
          {held.slice(0, 5).map((issue) => (
            <SortedRow key={issue.issueId} issue={issue} showAddress={homes > 1} />
          ))}
        </ul>
      </Card>
    </section>
  );
}

const WISH_REFUSALS: Readonly<Record<string, string>> = {
  no_visit: 'There is no visit planned for this home yet. Pick a day for it, or get a price.',
  hour_full: "The next visit's hour is full. Get a price, or wait for the visit after.",
  wrong_state: 'That request has changed. Reload the page.',
};

function WishRow({ wish }: { wish: MyWish }) {
  const nextVisit = usePost('myWishNextVisit', { issueId: wish.issueId }, ['myLandlord']);
  const price = usePost('myIssueRepair', { issueId: wish.issueId }, ['myLandlord']);
  const dismiss = usePost('myWishDismiss', { issueId: wish.issueId }, ['myLandlord']);
  const failed = [nextVisit, price, dismiss].find((action) => action.isError);
  const said = failed ? (WISH_REFUSALS[refusalOf(failed.error) ?? ''] ?? NOT_SAVED) : null;
  return (
    <li className="hs-stack">
      <span className="hs-mine-issue">
        <b>{wish.title}</b>
        <span className="hs-mine-sub">{whoAndWhen(wish.tenant, wish.askedAt)}</span>
      </span>
      {wish.state === 'wished' && (
        <span className="hs-mine-actions">
          <Button variant="hy" busy={nextVisit.isPending} onClick={() => nextVisit.mutate({})}>
            Next visit
          </Button>
          <Button variant="line" busy={price.isPending} onClick={() => price.mutate({})}>
            Get a price
          </Button>
          <Button variant="line" busy={dismiss.isPending} onClick={() => dismiss.mutate({})}>
            Not needed
          </Button>
        </span>
      )}
      {wish.state === 'next_visit' && <Chip tone="s">On the next visit</Chip>}
      {wish.state === 'priced' && <Chip tone="g">Priced as a repair</Chip>}
      {said && <span role="alert">{said}</span>}
    </li>
  );
}

/** One home's page: what tenants there put right themselves, and what they would like done. */
export function HomeIssues({ view, propertyId }: { view: MyLandlordView; propertyId: string }) {
  const sorted = view.sorted.filter((issue) => issue.propertyId === propertyId);
  const wishes = view.wishes.filter((wish) => wish.propertyId === propertyId);
  return (
    <>
      <section aria-label="Wish list" className="hs-stack">
        <h2 className="hs-mine-heading">Wish list</h2>
        {wishes.length ? (
          <Card className="hs-mine-card">
            <ul className="hs-stack">
              {wishes.map((wish) => (
                <WishRow key={wish.issueId} wish={wish} />
              ))}
            </ul>
          </Card>
        ) : (
          <p className="hs-mine-sub">Nothing is waiting. Tenants can message Handy about what can wait.</p>
        )}
      </section>
      <section aria-label="Sorted without a call-out" className="hs-stack">
        <h2 className="hs-mine-heading">Sorted without a call-out</h2>
        {sorted.length ? (
          <Card className="hs-mine-card">
            <ul>
              {sorted.map((issue) => (
                <SortedRow key={issue.issueId} issue={issue} showAddress={false} />
              ))}
            </ul>
          </Card>
        ) : (
          <p className="hs-mine-sub">Nothing yet.</p>
        )}
      </section>
    </>
  );
}
