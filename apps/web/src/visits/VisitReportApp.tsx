/**
 * A home visit's report, as the landlord's link opens it. Nobody is signed in: the token in the
 * address is the credential.
 */
import { VISIT_REPORT_API_PATH, VisitReportView } from '@handy-os/contracts';
import { Button, Card, Chip, CustomerPage } from '@handy-os/ui';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { VisitNote } from '../analytics/VisitNote';
import { PrivacyLink } from '../privacy/PrivacyLink';
import { VisitRecapCard } from './VisitRecapCard';
import { dateWords, monthWords, reportStateWords, STATE_TONE } from './words';

export interface VisitReportAppProps {
  token: string;
  api?: { baseUrl?: string; fetch?: typeof fetch };
}

class Gone extends Error {}

type Line = VisitReportView['checks'][number];

const PHOTO_WORDS = { photo: 'Photo', before: 'Before', after: 'After' } as const;

function Row({ line }: { line: Line }) {
  return (
    <li>
      <Card className="hs-stack">
        <div className="hs-report-head">
          <h2>{line.name}</h2>
          <Chip
            tone={STATE_TONE[line.state]}
            className={line.state === 'needs_work' ? 'hs-chip-warn' : undefined}
          >
            {reportStateWords(line)}
          </Chip>
        </div>
        {line.note && <p>{line.note}</p>}
        {line.video && (
          <video
            src={line.video}
            controls
            playsInline
            preload="metadata"
            aria-label={`Video of ${line.name}`}
          />
        )}
        {line.photos.length > 0 && (
          <div className="hs-report-photos">
            {line.photos.map((photo) => (
              <figure key={photo.of}>
                <img src={photo.url} alt={`${PHOTO_WORDS[photo.of]}: ${line.name}`} />
                <figcaption className="hs-tiny hs-mut">{PHOTO_WORDS[photo.of]}</figcaption>
              </figure>
            ))}
          </div>
        )}
      </Card>
    </li>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <CustomerPage>
      {children}
      <PrivacyLink />
      <VisitNote />
    </CustomerPage>
  );
}

function VisitReport({ token, api }: VisitReportAppProps) {
  const report = useQuery({
    queryKey: ['visitReport', token],
    queryFn: async () => {
      const response = await (api?.fetch ?? fetch)(`${api?.baseUrl ?? ''}${VISIT_REPORT_API_PATH}/${token}`, {
        headers: { accept: 'application/json' },
      });
      if (response.status === 404) throw new Gone();
      if (!response.ok) throw new Error(`the report answered ${response.status}`);
      return VisitReportView.parse(await response.json());
    },
  });
  if (report.isPending)
    return (
      <Frame>
        <p role="status">Opening the report</p>
      </Frame>
    );
  if (report.isError) {
    const gone = report.error instanceof Gone;
    return (
      <Frame>
        <Card className="hs-stack">
          <h1>{gone ? 'This link has run out' : 'We could not open this page'}</h1>
          <p>{gone ? 'Ask us for a new one.' : 'Check your connection and try again.'}</p>
          {!gone && (
            <Button variant="navy" onClick={() => void report.refetch()}>
              Try again
            </Button>
          )}
        </Card>
      </Frame>
    );
  }
  const view = report.data;
  const toPrice = view.checks.some((line) => line.state === 'needs_work');
  return (
    <Frame>
      <header className="hs-stack">
        <p>
          <Chip tone="s">Visited {dateWords(view.visitedOn)}</Chip>
        </p>
        <h1 className="hs-balance">{view.address}</h1>
        <p>
          Checked by {view.business}.{view.nextVisitDue && ` Next visit: ${monthWords(view.nextVisitDue)}.`}
        </p>
        {view.upkeep !== null && (
          <p>
            <Chip tone="a">Upkeep {view.upkeep} of 5</Chip> How well the home has been kept since the last
            visit.
          </p>
        )}
        {toPrice && <p>We will send you a price for anything marked as needing work.</p>}
      </header>
      <VisitRecapCard checks={view.checks} />
      <ul aria-label="What was checked" className="hs-stack">
        {view.checks.map((line, index) => (
          <Row key={index} line={line} />
        ))}
      </ul>
    </Frame>
  );
}

export function VisitReportApp(props: VisitReportAppProps) {
  const [queries] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <QueryClientProvider client={queries}>
      <VisitReport {...props} />
    </QueryClientProvider>
  );
}
