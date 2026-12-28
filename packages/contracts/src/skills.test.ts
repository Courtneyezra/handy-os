/**
 * Intent: HAO-1113's foundation done-list: a closed skill register where every card kind has an owner,
 * every lead state belongs to one skill, and every rule-run piece of queued work names its skill.
 */
import { describe, expect, it } from 'vitest';
import { EXCEPTION_KINDS } from './exceptions';
import { LEAD_STATES } from './lead-agent';
import {
  SEAT_CARD_KINDS,
  SKILLS,
  SKILL_IDS,
  STAGE_SKILL,
  WATCH_HELD_REASONS,
  cardKindOwner,
  cardOwner,
  jobOwner,
  skillOfState,
} from './skills';
import { JOB_STAGES } from './vocabulary';

describe('the skill register', () => {
  it('gives every exception kind exactly one owner', () => {
    for (const kind of EXCEPTION_KINDS) {
      const owners = [
        ...SKILL_IDS.filter((id) => (SKILLS[id].cardKinds as readonly string[]).includes(kind)),
        ...(kind in SEAT_CARD_KINDS ? ['seat'] : []),
      ];
      expect(owners, kind).toHaveLength(1);
      expect(() => cardKindOwner(kind)).not.toThrow();
    }
  });

  it('keeps the plan split: four kinds stay with people, twelve go to skills', () => {
    const seatKinds = EXCEPTION_KINDS.filter((kind) => kind in SEAT_CARD_KINDS);
    expect(seatKinds.sort()).toEqual(['below_paid', 'call_to_reconcile', 'complaint', 'refund']);
    expect(EXCEPTION_KINDS.length - seatKinds.length).toBe(12);
  });

  it('puts every lead state in one skill, and builds the skills that hold one', () => {
    for (const state of LEAD_STATES) {
      const holders = SKILL_IDS.filter((id) => (SKILLS[id].stages as readonly string[]).includes(state));
      expect(holders, state).toHaveLength(1);
      expect(SKILLS[skillOfState(state)].built).toBe(true);
    }
    for (const id of SKILL_IDS) if (SKILLS[id].stages.length) expect(SKILLS[id].built).toBe(true);
  });

  it('names each of the plan’s seven pieces', () => {
    expect(new Set(SKILL_IDS.map((id) => SKILLS[id].piece))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7]));
  });
});

describe('a job’s owner', () => {
  it('is its stage’s skill, and none once the job is over', () => {
    for (const stage of JOB_STAGES) {
      const skill = STAGE_SKILL[stage];
      expect(jobOwner({ stage, openCardKinds: [] })).toBe(
        skill === null ? null : SKILLS[skill].built ? skill : 'rules',
      );
    }
    // Booking and money are not built: the rules keep a job there.
    expect(jobOwner({ stage: 'accepted', openCardKinds: [] })).toBe('rules');
    expect(jobOwner({ stage: 'done', openCardKinds: [] })).toBe('rules');
    expect(jobOwner({ stage: 'quoted', openCardKinds: [] })).toBe('quoted');
    expect(jobOwner({ stage: 'cancelled', openCardKinds: ['complaint'] })).toBeNull();
  });

  it('is the seat while a card only a person keeps is open, and the skill for any other card', () => {
    expect(jobOwner({ stage: 'in_progress', openCardKinds: ['found_work', 'complaint'] })).toBe(
      'seat:complaints',
    );
    expect(jobOwner({ stage: 'done', openCardKinds: ['refund'] })).toBe('seat:sign_offs');
    expect(jobOwner({ stage: 'in_progress', openCardKinds: ['found_work'] })).toBe('job_day');
    // A card an unbuilt skill will resolve still goes to a person, so the skill's seat holds the job.
    expect(jobOwner({ stage: 'accepted', openCardKinds: ['paid_without_date'] })).toBe('seat:calls');
    expect(jobOwner({ stage: 'done', openCardKinds: ['payment_failed'] })).toBe('seat:sign_offs');
  });
});

describe('the watch skill’s held cards', () => {
  it('owns a held card only for a reason it clears, and a seat owns every other', () => {
    for (const reason of WATCH_HELD_REASONS)
      expect(cardOwner({ kind: 'held', reason }), reason).toEqual({ skill: 'watch' });
    expect(cardOwner({ kind: 'held', reason: 'late_no_day' })).toEqual({ seat: 'calls' });
    expect(cardOwner({ kind: 'held', reason: null })).toEqual({ seat: 'calls' });
    expect(cardOwner({ kind: 'refund', reason: 'no_bookable_dates' })).toEqual({ seat: 'sign_offs' });
  });

  it('leaves a job with its stage’s skill for a watch card and with the seat for any other held card', () => {
    const quoted = { stage: 'quoted', openCardKinds: ['held'] } as const;
    expect(jobOwner({ ...quoted, openCardReasons: ['no_bookable_dates'] })).toBe('quoted');
    expect(jobOwner({ ...quoted, openCardReasons: ['late_no_day'] })).toBe('seat:calls');
    expect(
      jobOwner({
        stage: 'quoted',
        openCardKinds: ['held', 'held'],
        openCardReasons: ['no_bookable_dates', 'late_no_day'],
      }),
    ).toBe('seat:calls');
    // A caller that cannot say why a card is open gets the safe answer: a person.
    expect(jobOwner(quoted)).toBe('seat:calls');
  });
});
