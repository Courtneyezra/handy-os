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
  pricing: 'Handy is pricing the work. It goes to the customer as soon as it is ready.',
  priced: 'Handy has priced it. The link is on its way to the customer, and it has not gone yet.',
  sent: 'The quote has gone to the customer on their quote link.',
  with_ben: 'Ben has this one. Nothing has gone to the customer yet.',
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
      {data.offer === 'offered_to_you' && (
        <p role="status">
          They have paid. The job is yours to take first
          {data.offerEndsAt
            ? `, until ${new Date(data.offerEndsAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })}`
            : ''}
          , then it goes out to the other handymen.
        </p>
      )}
      {data.offer === 'posted' && <p role="status">They have paid. The job is on the Feed.</p>}
      {data.offer === 'yours' && <p role="status">They have paid and the job is yours.</p>}
      {data.offer === 'taken' && <p role="status">They have paid. Another handyman took the job.</p>}
      <Link href="/day">Back to today</Link>
    </section>
  );
}
