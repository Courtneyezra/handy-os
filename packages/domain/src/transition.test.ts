import { describe, expect, it } from 'vitest';
import {
  allowedMoves,
  isTerminalStage,
  JOB_STAGE_MOVES,
  JOB_STAGE_ORDER,
  stageMoveAllowed,
  transition,
} from './transition';

const ACTOR = 'system:test';

describe('the job state machine', () => {
  it('names every stage once, and every move names a stage', () => {
    expect(Object.keys(JOB_STAGE_MOVES).sort()).toEqual([...JOB_STAGE_ORDER].sort());
    for (const moves of Object.values(JOB_STAGE_MOVES))
      for (const to of moves) expect(JOB_STAGE_ORDER).toContain(to);
    expect(isTerminalStage('closed')).toBe(true);
    expect(isTerminalStage('cancelled')).toBe(true);
    expect(isTerminalStage('done')).toBe(false);
  });

  it('walks the journey forward and refuses a move it does not allow', () => {
    const walk = [
      'enquiry',
      'scoping',
      'quoted',
      'accepted',
      'scheduled',
      'in_progress',
      'verifying',
      'done',
      'closed',
    ] as const;
    for (let i = 0; i + 1 < walk.length; i++) {
      const out = transition({ stage: walk[i]! }, walk[i + 1]!, ACTOR, 'test:walk');
      expect(out.ok, `${walk[i]} -> ${walk[i + 1]}`).toBe(true);
    }
    expect(transition({ stage: 'enquiry' }, 'done', ACTOR, 'test:skip')).toMatchObject({
      ok: false,
      reason: 'move_not_allowed',
    });
    expect(transition({ stage: 'done' }, 'scoping', ACTOR, 'test:back')).toMatchObject({
      ok: false,
      reason: 'move_not_allowed',
    });
    expect(stageMoveAllowed('scheduled', 'accepted')).toBe(true);
    expect(stageMoveAllowed('verifying', 'in_progress')).toBe(true);
    expect(allowedMoves('closed')).toEqual([]);
  });

  it('refuses the same stage, a terminal stage, bad evidence and a bad actor, each with its reason', () => {
    expect(transition({ stage: 'scoping' }, 'scoping', ACTOR, 'test:same')).toMatchObject({
      reason: 'same_stage',
    });
    expect(transition({ stage: 'closed' }, 'done', ACTOR, 'test:terminal')).toMatchObject({
      reason: 'terminal_stage',
    });
    expect(transition({ stage: 'cancelled' }, 'scoping', ACTOR, 'test:terminal')).toMatchObject({
      reason: 'terminal_stage',
    });
    expect(transition({ stage: 'scoping' }, 'quoted', ACTOR, 'the customer said yes')).toMatchObject({
      reason: 'bad_evidence',
    });
    expect(transition({ stage: 'scoping' }, 'quoted', 'ben', 'quote.version_approved:1')).toMatchObject({
      reason: 'bad_actor',
    });
    const ok = transition(
      { stage: 'scoping' },
      'quoted',
      'party:5b7e1a2c-0d4e-4f9a-8b1c-2d3e4f5a6b7c',
      'quote.version_approved:5b7e1a2c-0d4e-4f9a-8b1c-2d3e4f5a6b7c',
    );
    expect(ok).toEqual({
      ok: true,
      change: {
        from: 'scoping',
        to: 'quoted',
        actor: 'party:5b7e1a2c-0d4e-4f9a-8b1c-2d3e4f5a6b7c',
        evidence: 'quote.version_approved:5b7e1a2c-0d4e-4f9a-8b1c-2d3e4f5a6b7c',
      },
    });
  });
});
