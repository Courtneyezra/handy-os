/**
 * The Services chip in both staff headers: one dot per prepaid service, amber when low and red when
 * very low or out. The lowest one's name and amount sit beside the dots while it is low; a press opens
 * every balance with its top-up link. It reads `deskServices`, which the API caches for 5 minutes.
 */
import { routeOpenTo, type ApiResponse, type MeView, type ServiceHealthState } from '@handy-os/contracts';
import { useRoute } from '../api/hooks';
import './services-chip.css';

type Row = ApiResponse<'deskServices'>['services'][number];

const FIVE_MINUTES = 5 * 60_000;
const SEVERITY: Record<ServiceHealthState, number> = { fine: 0, cannot_read: 1, low: 2, very_low: 3, out: 4 };
const WORDS: Record<ServiceHealthState, string> = {
  fine: 'fine',
  low: 'low',
  very_low: 'very low',
  out: 'out',
  cannot_read: 'cannot be read',
};

const SIGNS: Record<string, string> = { USD: '$', GBP: '£', EUR: '€' };
export const amountOf = (row: Row): string => {
  if (row.amount === null || row.currency === null) return 'unknown';
  const sign = SIGNS[row.currency];
  const value = Math.abs(row.amount).toFixed(2);
  return sign ? `${row.amount < 0 ? '-' : ''}${sign}${value}` : `${row.amount.toFixed(2)} ${row.currency}`;
};

export function ServicesChipView({ services, billedByPlan }: ApiResponse<'deskServices'>) {
  if (services.length === 0) return null;
  const worst = services.reduce((a, b) => (SEVERITY[b.state] > SEVERITY[a.state] ? b : a));
  const trouble = worst.state !== 'fine';
  return (
    <details className="hs-services" data-state={worst.state}>
      <summary aria-label={trouble ? `Services: ${worst.name} ${WORDS[worst.state]}` : 'Services: all fine'}>
        <span className="hs-services-dots" aria-hidden="true">
          {services.map((row) => (
            <i key={row.name} data-state={row.state} />
          ))}
        </span>
        <span className="hs-services-lowest">
          {trouble ? `${worst.name} ${worst.state === 'out' ? 'out' : amountOf(worst)}` : 'Services'}
        </span>
      </summary>
      <div className="hs-services-panel">
        <ul>
          {services.map((row) => (
            <li key={row.name} data-state={row.state}>
              <i data-state={row.state} aria-hidden="true" />
              <b>{row.name}</b>
              <span>
                {amountOf(row)}, {WORDS[row.state]}
              </span>
              <a href={row.topUpUrl} target="_blank" rel="noreferrer">
                Top up
              </a>
            </li>
          ))}
        </ul>
        {billedByPlan.length > 0 && <p>Billed by plan, nothing to top up: {billedByPlan.join(', ')}.</p>}
      </div>
    </details>
  );
}

export function ServicesChip({ me }: { me: MeView }) {
  const allowed = routeOpenTo('deskServices', me.capabilities);
  const read = useRoute('deskServices', undefined, { enabled: allowed, refetchInterval: FIVE_MINUTES });
  if (!allowed || !read.data || read.isError) return null;
  return <ServicesChipView {...read.data} />;
}
