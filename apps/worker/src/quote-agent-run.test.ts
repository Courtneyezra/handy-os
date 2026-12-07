// Intent: HAO-611 piece 8 — the measuring agent runs once a week, on Monday morning, and each run puts
// the next Monday on the queue before it reads, so one failed week does not end the clock.
import { describe, expect, it } from 'vitest';
import { nextAgentRun } from './quote-agent-run';

describe('nextAgentRun', () => {
  it('is the next Monday at six in the morning UTC', () => {
    // 2026-12-07 is a Monday.
    expect(nextAgentRun(new Date('2026-12-07T05:59:00Z'))).toEqual({
      runOn: '2026-12-07',
      at: new Date('2026-12-07T06:00:00Z'),
    });
    expect(nextAgentRun(new Date('2026-12-07T06:00:00Z')).runOn).toBe('2026-12-14');
    expect(nextAgentRun(new Date('2026-12-10T12:00:00Z')).runOn).toBe('2026-12-14');
  });
});
