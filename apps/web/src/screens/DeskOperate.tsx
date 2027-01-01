import type { OperateActionId } from '@handy-os/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearch } from 'wouter';
import { LIVE_REFRESH_MS, reasonOf, refusalOf, useApiClient, useRoute } from '../api/hooks';
import { operateProps } from '../r15/desk/operate-live';
import { OperateScreen } from '../r15/desk/OperateScreen';
import { Failed, Loading } from '../ui/states';

const REFUSALS: Record<string, string> = {
  stale: 'That card was settled while you looked. It is gone from the list.',
  bad_request: 'Operate cannot do that one. Use today’s desk for it.',
  forbidden: 'That one is the founder’s to decide.',
};

/** Operate beside today's desk: what needs a person, read live from the commitment record, with Ben's three steps. */
export function DeskOperate() {
  const operate = useRoute('deskOperate', {}, { refetchInterval: LIVE_REFRESH_MS });
  const client = useApiClient();
  const openId = new URLSearchParams(useSearch()).get('open');
  const queries = useQueryClient();
  const [deciding, setDeciding] = useState<string | null>(null);
  const step = useMutation({
    mutationFn: (input: { id: string; action: OperateActionId; note?: string }) =>
      input.action === 'accept'
        ? client.post('deskOperateAccept', { commitmentId: input.id }, {})
        : input.action === 'hand_on'
          ? client.post('deskOperateHandOn', { commitmentId: input.id }, { to: 'founder' })
          : client.post('deskOperateDecide', { commitmentId: input.id }, { note: input.note }),
    onSuccess: () => setDeciding(null),
    onSettled: () =>
      Promise.all(
        ['deskOperate', 'deskExceptions', 'deskOversee'].map((key) =>
          queries.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });
  if (operate.isPending) return <Loading label="Loading what needs you" />;
  if (operate.isError) return <Failed what="what needs you" onRetry={() => void operate.refetch()} />;
  const failure = step.isError
    ? (REFUSALS[refusalOf(step.error) ?? ''] ?? reasonOf(step.error) ?? 'That did not go through. Try again.')
    : undefined;
  return (
    <OperateScreen
      {...operateProps(operate.data, openId)}
      {...(failure ? { failure } : {})}
      onAction={(id, action) => {
        if (action === 'decide') setDeciding(id);
        else step.mutate({ id, action: action as OperateActionId });
      }}
      {...(deciding
        ? {
            decision: {
              obligationId: deciding,
              busy: step.isPending,
              onSave: (note: string) => step.mutate({ id: deciding, action: 'decide', note }),
              onCancel: () => setDeciding(null),
            },
          }
        : {})}
    />
  );
}
