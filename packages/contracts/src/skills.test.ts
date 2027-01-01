/**
 * Intent: HAO-1113's foundation done-list: a closed skill register where every card kind has an owner,
 * every lead state belongs to one skill, and every rule-run piece of queued work names its skill.
 */
import { describe, expect, it } from 'vitest';
import { EXCEPTION_KINDS } from './exceptions';
import { LAUNCH_AUTONOMY } from './agent-tools';
import { LEAD_STATES } from './lead-agent';
import {
  MONEY_KINDS_WITH_A_PERSON,
  RULE_RUN_ACTIONS,
  SEAT_CARD_KINDS,
  SKILLS,
  SKILL_IDS,
  STAGE_SKILL,
  cardKindOwner,
  cardOwner,
  jobOwner,
  seatReachedBy,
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

  it('names each of the plan’s eight pieces', () => {
    expect(new Set(SKILL_IDS.map((id) => SKILLS[id].piece))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8]));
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
    // Booking is not built, so the rules keep an accepted job; a done job is the money skill's.
    expect(jobOwner({ stage: 'accepted', openCardKinds: [] })).toBe('rules');
    expect(jobOwner({ stage: 'done', openCardKinds: [] })).toBe('money');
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
    // B16 leaves the unassigned commitment with calls after the dispatch attempt.
    expect(jobOwner({ stage: 'accepted', openCardKinds: ['unassigned'] })).toBe('seat:calls');
    expect(jobOwner({ stage: 'done', openCardKinds: ['payment_failed'] })).toBe('seat:sign_offs');
  });
});

describe('the money skill', () => {
  // Intent: HAO-1848, "land the money skill's resolution of unallocated_payment ... removing each from
  // MONEY_KINDS_WITH_A_PERSON as it lands ... Each needs its own ... approve-level tool."
  it('matches held money with one rule-run tool at approve, woken by the clock', () => {
    expect(SKILLS.money.built).toBe(true);
    expect(SKILLS.money.wakes).toEqual(['clock']);
    expect(SKILLS.money.tools).toEqual({ match_payment: 'approve' });
    expect(LAUNCH_AUTONOMY.match_payment).toBe('approve');
    expect(RULE_RUN_ACTIONS).toContain('match_payment');
  });

  it('resolves unallocated payments, and every other money kind still reaches a person', () => {
    expect([...MONEY_KINDS_WITH_A_PERSON].sort()).toEqual([
      'anomaly',
      'payment_failed',
      'payout_failed',
      'receipt_to_check',
    ]);
    expect(seatReachedBy('unallocated_payment')).toBeNull();
    for (const kind of MONEY_KINDS_WITH_A_PERSON) expect(seatReachedBy(kind), kind).toBe('sign_offs');
    // A money card still open is one the skill left, so a person holds the job until it closes.
    expect(cardOwner({ kind: 'unallocated_payment' })).toEqual({ seat: 'sign_offs' });
    expect(jobOwner({ stage: 'done', openCardKinds: ['unallocated_payment'] })).toBe('seat:sign_offs');
  });
});

describe('the watch skill’s held cards', () => {
  it('leave every held card with a seat, since the watch clears only a card on an ended job', () => {
    expect(cardOwner({ kind: 'held' })).toEqual({ seat: 'calls' });
    expect(cardOwner({ kind: 'refund' })).toEqual({ seat: 'sign_offs' });
  });

  it('keep a live job with the seat while any held card is open on it', () => {
    expect(jobOwner({ stage: 'quoted', openCardKinds: ['held'] })).toBe('seat:calls');
    expect(jobOwner({ stage: 'quoted', openCardKinds: [] })).toBe('quoted');
  });
});

describe('the aftercare skill', () => {
  // Intent: HAO-1119, new tools of a piece start at approve (the HAO-1113 plan).
  it('owns the stage after a done job, with its three new tools at approve and none at auto', () => {
    expect(SKILLS.aftercare.built).toBe(true);
    expect(SKILLS.aftercare.stages).toEqual(['post_job']);
    expect(skillOfState('post_job')).toBe('aftercare');
    for (const tool of ['check_in_after_job', 'ask_for_review', 'chase_complaint'] as const) {
      expect(SKILLS.aftercare.tools[tool]).toBe('approve');
      expect(LAUNCH_AUTONOMY[tool]).toBe('approve');
      expect(RULE_RUN_ACTIONS).toContain(tool);
    }
  });

  it('leaves the complaint card with its seat, since a person answers a complaint', () => {
    expect(SKILLS.aftercare.cardKinds).toEqual([]);
    expect(cardOwner({ kind: 'complaint' })).toEqual({ seat: 'complaints' });
  });
});

describe('the outreach prep skill', () => {
  // Intent: the captain's direction that the agent does outreach itself and a person gets only the call; HAO-1113 piece 7.
  it('starts every new tool at approve and has the clock wake it', () => {
    expect(SKILLS.outreach_prep.built).toBe(true);
    expect(SKILLS.outreach_prep.wakes).toEqual(['clock']);
    for (const tool of ['add_prospect', 'message_prospect', 'hand_over_call', 'close_prospect'] as const) {
      expect(SKILLS.outreach_prep.tools[tool]).toBe('approve');
      expect(LAUNCH_AUTONOMY[tool]).toBe('approve');
      expect(RULE_RUN_ACTIONS).toContain(tool);
    }
  });

  it('keeps the call it hands over with the outreach seat, and every other held card with the calls seat', () => {
    expect(cardOwner({ kind: 'held', reason: 'outreach_call_ready' })).toEqual({ seat: 'outreach' });
    expect(cardOwner({ kind: 'held', reason: 'no_bookable_dates' })).toEqual({ seat: 'calls' });
  });
});

// Intent: B16 launches the round as a decision reviewed after it acts, not at auto.
it('starts the booking dispatch tool at approve', () => {
  expect(SKILLS.booking.tools.offer_job_round).toBe('approve');
  expect(LAUNCH_AUTONOMY.offer_job_round).toBe('approve');
});

describe('the team skill', () => {
  // Intent: HAO-1113 piece 6 and HAO-1128's ticked journeys: paperwork kept as a status, feedback and a quality
  // score; and HAO-2039: a paper a handyman sends back is read.
  it('starts every new tool at approve, runs as a rule and takes no card kind from Ben', () => {
    expect(SKILLS.team.built).toBe(true);
    expect(SKILLS.team.cardKinds).toEqual([]);
    for (const tool of [
      'keep_paperwork_status',
      'ask_for_paperwork',
      'score_handyman',
      'give_feedback',
      'take_returned_paper',
    ] as const) {
      expect(SKILLS.team.tools[tool]).toBe('approve');
      expect(LAUNCH_AUTONOMY[tool]).toBe('approve');
      expect(RULE_RUN_ACTIONS).toContain(tool);
    }
  });
});
