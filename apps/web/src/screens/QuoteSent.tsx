/** Only a confirmed decision can create this session-scoped Work notice. */
import type { QuoteApprovalResult } from '@handy-os/contracts';
import { formatPence } from '@handy-os/domain';
import { Button, OutlineIcon } from '@handy-os/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useLocation } from 'wouter';

interface QuoteSendNotice {
  jobId: string;
  customerName?: string;
  result: QuoteApprovalResult;
}
const noticeKey = ['quote-send-notice'];
export function useQuoteSendNotice() {
  const queries = useQueryClient();
  const { data } = useQuery<QuoteSendNotice | null>({
    queryKey: noticeKey,
    queryFn: async () => null,
    enabled: false,
    initialData: null,
  });
  return {
    notice: data,
    setNotice: (notice: QuoteSendNotice | null) => queries.setQueryData(noticeKey, notice),
  };
}

export function quoteResultWords({
  result,
  customerName,
}: Pick<QuoteSendNotice, 'result' | 'customerName'>): string {
  if (result.status === 'held') return 'Sent to Ben to check';
  return result.sent
    ? `Quote sent to ${customerName ?? 'the customer'}`
    : 'Approved · customer link not sent';
}

export function QuoteSent({ notice }: { notice: QuoteSendNotice }) {
  const [, navigate] = useLocation();
  const { setNotice } = useQuoteSendNotice();
  const confirmed = notice.result.status === 'held' || notice.result.sent;
  useEffect(() => {
    if (!confirmed) return undefined;
    const timer = setTimeout(() => navigate('/work'), 2800);
    return () => clearTimeout(timer);
  }, [confirmed, navigate]);
  return (
    <section className={`hq-sent${confirmed ? ' hq-confirmed' : ''}`} aria-label="Quote decision">
      {confirmed && (
        <span className="hq-sent-doc" aria-hidden="true">
          <svg viewBox="0 0 64 64">
            <path d="M8 30L56 8 44 56 32 38zM32 38L56 8" />
          </svg>
          <svg className="hq-sent-tick" viewBox="0 0 64 64">
            <path d="M18 33l9 9 19-20" />
          </svg>
        </span>
      )}
      <h1>{quoteResultWords(notice)}</h1>
      <p role={confirmed ? 'status' : 'alert'}>
        {notice.result.status === 'held'
          ? 'Sent to Ben to check. The customer does not have it yet.'
          : notice.result.sent
            ? 'Approved. The customer has the link.'
            : 'Approved. The link could not be sent just now.'}
      </p>
      <p className="hs-mut">
        {notice.result.status === 'held'
          ? 'Ben checks the change before it goes to the customer.'
          : `Your pay ${formatPence(notice.result.payPence)}`}
      </p>
      <Button
        variant="ghost"
        autoFocus
        onClick={() => {
          setNotice(notice);
          navigate('/work');
        }}
      >
        Back to my work
      </Button>
    </section>
  );
}

export function QuoteWorkNotice({ quotedJobIds }: { quotedJobIds: readonly string[] }) {
  const { notice, setNotice } = useQuoteSendNotice();
  if (!notice) return null;
  const withCustomer =
    notice.result.status === 'approved' && notice.result.sent && quotedJobIds.includes(notice.jobId);
  return (
    <div className={`hq-work-notice${withCustomer ? ' good' : ''}`} role="status">
      <span>
        {quoteResultWords(notice)}
        {withCustomer
          ? ' · now under With the customer'
          : notice.result.status === 'held'
            ? ' · the customer does not have it yet'
            : ''}
      </span>
      <button type="button" aria-label="Dismiss quote update" onClick={() => setNotice(null)}>
        <OutlineIcon>
          <path d="M6 6l12 12M18 6L6 18" />
        </OutlineIcon>
      </button>
    </div>
  );
}
