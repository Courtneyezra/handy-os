/**
 * A quote the handyman made on site, after his recording: whose it is, where it stands and what Handy
 * made of the work. The view carries no price, so there is none to show. Once the customer has paid, it
 * says where the job really stands: offered to him first, on the Feed, his or another's.
 */
import { Link } from 'wouter';
import { useRoute } from '../api/hooks';

/** How often the screen looks again while Handy is reading and pricing: about a minute. */
const POLL_MS = 5_000;

const STANDING = {
  filming: 'Waiting for your recording.',
  pricing: 'Handy is pricing the work.',
  priced: 'Handy has priced it. Ben reads it before anything goes to the customer.',
  with_ben: 'Ben has this one. Nothing has gone to the customer.',
} as const;

export function SiteQuote({ jobId }: { jobId: string }) {
  const quote = useRoute('handymanSiteQuote', { jobId }, { refetchInterval: POLL_MS });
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
        <ul className="hs-stack" aria-label="The work">
          {data.work.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      <Link href="/day">Back to today</Link>
    </section>
  );
}
