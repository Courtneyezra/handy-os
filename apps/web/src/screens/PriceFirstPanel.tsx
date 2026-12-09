/**
 * The price-first test's weekly comparison on the who-books screen (the captain, HAO-846): at 5%, 10% and
 * 20% of a quote's total, the questions price-first would ask against the ones the desk asked, the
 * ones it would skip and whether a later version moved the price, and how many quotes went out with
 * only minor edits. The test records only; it asks and changes nothing.
 */
import type { PriceFirstReport } from '@handy-os/contracts';
import { useRoute } from '../api/hooks';
import { Muted } from '../ui/chrome';
import { Failed, Loading } from '../ui/states';

type Window = PriceFirstReport['week'];

function Table({ caption, window }: { caption: string; window: Window }) {
  return (
    <div className="hs-stack">
      <p>
        <strong>{caption}</strong> ({window.from.slice(0, 10)} to {window.to.slice(0, 10)}): {window.drafts}{' '}
        {window.drafts === 1 ? 'quote draft' : 'quote drafts'} recorded.{' '}
        {window.minorEditShare === null
          ? 'No quote sent yet to judge minor edits.'
          : `${Math.round(window.minorEditShare * 100)}% of ${window.quotesSent} quotes sent went with only minor edits.`}
      </p>
      {window.drafts === 0 ? (
        <Muted>Nothing recorded in this period.</Muted>
      ) : (
        <table>
          <caption className="hs-tiny">{caption}: questions by line</caption>
          <thead>
            <tr>
              <th scope="col">Line</th>
              <th scope="col">Questions</th>
              <th scope="col">Price-first would ask</th>
              <th scope="col">Desk asked</th>
              <th scope="col">Skipped by price-first</th>
              <th scope="col">Skipped, price later moved</th>
              <th scope="col">Skipped, not yet read</th>
            </tr>
          </thead>
          <tbody>
            {window.lines.map((l) => (
              <tr key={l.line}>
                <th scope="row">{Math.round(l.line * 100)}% of the total</th>
                <td>{l.questions}</td>
                <td>{l.wouldAsk}</td>
                <td>{l.asked}</td>
                <td>{l.skipped}</td>
                <td>
                  {l.skippedMoved} of {l.skippedDrafts}
                </td>
                <td>{l.skippedUnread}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function PriceFirstPanel() {
  const view = useRoute('priceFirstReport');
  if (view.isPending) return <Loading label="Loading the price-first comparison" />;
  if (view.isError) return <Failed what="the price-first comparison" onRetry={() => void view.refetch()} />;
  return (
    <section className="hs-stack" aria-label="Price-first test">
      <h3 className="hs-ey">Price-first test</h3>
      <Muted>
        Runs beside live quotes for four weeks and sends nothing. Each open question is recorded with how far
        the total would move if its assumption were wrong. A question is skipped when that is under the line;
        "price later moved" counts quotes a later version moved by at least the line.
      </Muted>
      <Table caption="This week" window={view.data.week} />
      <Table caption="The four weeks of the test" window={view.data.test} />
    </section>
  );
}
