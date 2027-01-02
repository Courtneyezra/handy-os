/**
 * A quote the handyman made on site, after his words: whose it is, where it stands and the words he
 * gave. The view carries no price, so there is none to show, and nothing here reaches the customer.
 */
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';

const STANDING = {
  filming: 'Waiting for your words.',
  with_ben: 'Ben has this one. Nothing has gone to the customer.',
} as const;

export function SiteQuote({ jobId }: { jobId: string }) {
  const quote = useRoute('handymanSiteQuote', { jobId });
  const data = quote.data;
  if (!data)
    return quote.isError ? (
      <p role="alert">This quote did not load. Try again.</p>
    ) : (
      <p role="status">Loading</p>
    );
  return (
    <section className="hs-stack" aria-label="Quote made on site">
      <h1 className="hs-title">Quote for {data.customerName}</h1>
      {data.address && <p className="hs-mut">{data.address}</p>}
      <p role="status">{STANDING[data.status]}</p>
      {data.work.length > 0 && (
        <ul className="hs-stack" aria-label="Your words">
          {data.work.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <Link href="/day">Back to today</Link>
    </section>
  );
}
