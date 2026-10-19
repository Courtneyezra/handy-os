import { describe, expect, it } from 'vitest';
import {
  allowedMoves,
  isTerminalStage,
  JOB_STAGE_MOVES,
  JOB_STAGE_ORDER,
  LEAD_STATE_MOVES,
  LEAD_STATE_ORDER,
  leadTransition,
  stageMoveAllowed,
  transition,
  validateMove,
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

describe('the lead agent’s state machine', () => {
  it('names every state once, and every move names a state', () => {
    expect(Object.keys(LEAD_STATE_MOVES).sort()).toEqual([...LEAD_STATE_ORDER].sort());
    for (const moves of Object.values(LEAD_STATE_MOVES))
      for (const to of moves) expect(LEAD_STATE_ORDER).toContain(to);
  });

  it('walks a case from scoping to after the job', () => {
    const walk = ['chat_scoping', 'ready', 'quoted', 'booked', 'post_job'] as const;
    for (let i = 0; i + 1 < walk.length; i++) {
      const out = leadTransition({ state: walk[i]! }, walk[i + 1]!, ACTOR, 'test:walk');
      expect(out.ok, `${walk[i]} -> ${walk[i + 1]}`).toBe(true);
    }
  });

  it('goes back to scoping from ready and quoted, and closes as not serviceable only before a quote', () => {
    expect(leadTransition({ state: 'ready' }, 'chat_scoping', ACTOR, 'test:back').ok).toBe(true);
    expect(leadTransition({ state: 'quoted' }, 'chat_scoping', ACTOR, 'test:back').ok).toBe(true);
    expect(leadTransition({ state: 'chat_scoping' }, 'not_serviceable', ACTOR, 'test:close').ok).toBe(true);
    expect(leadTransition({ state: 'ready' }, 'not_serviceable', ACTOR, 'test:close').ok).toBe(true);
    expect(leadTransition({ state: 'quoted' }, 'not_serviceable', ACTOR, 'test:close')).toMatchObject({
      ok: false,
      reason: 'move_not_allowed',
    });
    expect(leadTransition({ state: 'chat_scoping' }, 'booked', ACTOR, 'test:skip')).toMatchObject({
      ok: false,
      reason: 'move_not_allowed',
      message:
        'chat_scoping -> booked is not a move the case makes; from chat_scoping it may go to ready, not_serviceable',
    });
  });

  it('refuses a move out of a terminal state, the same state, bad evidence and a bad actor', () => {
    for (const state of ['post_job', 'not_serviceable'] as const)
      expect(leadTransition({ state }, 'chat_scoping', ACTOR, 'test:terminal')).toMatchObject({
        ok: false,
        reason: 'terminal_stage',
        message: `a ${state} case does not move; chat_scoping is refused`,
      });
    expect(leadTransition({ state: 'ready' }, 'ready', ACTOR, 'test:same')).toMatchObject({
      reason: 'same_stage',
      message: 'the case is already ready',
    });
    expect(leadTransition({ state: 'ready' }, 'quoted', ACTOR, 'the customer said yes')).toMatchObject({
      reason: 'bad_evidence',
    });
    expect(leadTransition({ state: 'ready' }, 'quoted', 'ben', 'test:actor')).toMatchObject({
      reason: 'bad_actor',
    });
    expect(leadTransition({ state: 'chat_scoping' }, 'ready', 'agent:lead', 'casefile:1')).toEqual({
      ok: true,
      change: { from: 'chat_scoping', to: 'ready', actor: 'agent:lead', evidence: 'casefile:1' },
    });
  });

  it('validates the job’s moves with the same rule and the same words', () => {
    expect(validateMove(JOB_STAGE_MOVES, 'closed', 'done', ACTOR, 'test:terminal')).toEqual(
      transition({ stage: 'closed' }, 'done', ACTOR, 'test:terminal'),
    );
    expect(transition({ stage: 'closed' }, 'done', ACTOR, 'test:terminal')).toMatchObject({
      message: 'a closed job does not move; done is refused',
    });
  });
});
