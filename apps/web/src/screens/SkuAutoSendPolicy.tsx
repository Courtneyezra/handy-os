import { useState } from 'react';
import type { SkuAutoSendPolicy as Policy } from '@handy-os/contracts';
import { Button, Card } from '@handy-os/ui';
import { usePost } from '../api/hooks';
import { Section } from '../ui/chrome';

export function SkuAutoSendPolicy({ policy }: { policy: Policy }) {
  const [draft, setDraft] = useState(policy);
  const save = usePost('opsSkuAutoSendPolicyChange', {}, ['opsLadder']);
  return (
    <Section title="Catalogue quote auto-send">
      <Card className="hs-stack">
        <p>
          Only proven catalogue services qualify. The handyman still accepts the fixed scope and pay before
          booking.
        </p>
        <label>
          <input
            type="checkbox"
            checked={draft.enabled}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          />{' '}
          Enable auto-send
        </label>
        <label>
          Maximum job value (£)
          <input
            type="number"
            min={0.01}
            max={300}
            step={0.01}
            value={draft.maxValuePence / 100}
            onChange={(e) => setDraft({ ...draft, maxValuePence: Math.round(Number(e.target.value) * 100) })}
          />
        </label>
        <label>
          Reviewed cases per SKU
          <input
            type="number"
            min={50}
            max={1000}
            value={draft.reviewedCases}
            onChange={(e) => setDraft({ ...draft, reviewedCases: Number(e.target.value) })}
          />
        </label>
        <label>
          Review one in every
          <input
            type="number"
            min={1}
            max={5}
            value={draft.reviewEvery}
            onChange={(e) => setDraft({ ...draft, reviewEvery: Number(e.target.value) })}
          />
        </label>
        <Button block={false} disabled={save.isPending} onClick={() => save.mutate(draft)}>
          Save auto-send policy
        </Button>
        {save.isError && <p role="alert">The policy did not save. Check the limits and try again.</p>}
        {save.isSuccess && <p role="status">Auto-send policy saved.</p>}
      </Card>
    </Section>
  );
}
