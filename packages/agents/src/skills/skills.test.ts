/**
 * Intent: HAO-1300's growth entry on the register (the eleventh skill); HAO-1113's foundation: LEAD_SYSTEM and the stage blocks live in skill folders, and each
 * stage keeps exactly its tools. The register in @handy-os/contracts is the source of which skill
 * reads which state and which tools it has, at what level.
 */
import { LEAD_STATES, RULE_RUN_ACTIONS, SKILLS, SKILL_IDS, skillOfState } from '@handy-os/contracts';
import { describe, expect, it } from 'vitest';
import { loadStateConfigFile } from '../turn/config';
import { LEAD_SYSTEM as FOLDER_SYSTEM, SKILL_STAGES } from './index';

describe('the skill folders', () => {
  it('have a folder for every built skill and none for an unbuilt one', () => {
    for (const id of SKILL_IDS) expect(id in SKILL_STAGES, id).toBe(SKILLS[id].built);
  });

  it('hold exactly the states the register gives each skill', () => {
    for (const [id, stages] of Object.entries(SKILL_STAGES))
      expect(stages.map((s) => s.state).sort(), id).toEqual(
        [...SKILLS[id as keyof typeof SKILLS].stages].sort(),
      );
    const file = loadStateConfigFile();
    expect(file.entries.map((e) => e.state).sort()).toEqual([...LEAD_STATES].sort());
  });

  it('mount, at each stage, only tools that are the skill’s own', () => {
    for (const entry of loadStateConfigFile().entries) {
      const skill = SKILLS[skillOfState(entry.state)];
      for (const tool of entry.tools) {
        expect(Object.keys(skill.tools), `${entry.state} ${tool}`).toContain(tool);
      }
    }
  });

  it('give a skill no tool that none of its stages mounts, unless the clock wakes it', () => {
    for (const [id, stages] of Object.entries(SKILL_STAGES)) {
      // The watch, growth, outreach prep and team skills read no chat stage: the clock wakes them, so their tools mount nowhere in a turn.
      if (id === 'watch' || id === 'growth' || id === 'outreach_prep' || id === 'team') continue;
      const mounted = new Set(stages.flatMap((s) => s.tools));
      // A tool the clock runs as a rule mounts in no turn, so it is the register's alone.
      const clock = Object.keys(SKILLS[id as keyof typeof SKILLS].tools).filter((tool) =>
        RULE_RUN_ACTIONS.includes(tool),
      );
      expect(new Set(Object.keys(SKILLS[id as keyof typeof SKILLS].tools)), id).toEqual(
        new Set([...mounted, ...clock]),
      );
    }
  });

  it('hold no stage for a built skill that only the clock wakes', () => {
    expect(SKILL_STAGES.watch).toEqual([]);
    expect(SKILLS.watch.wakes).toEqual(['clock']);
    expect(Object.keys(SKILLS.watch.tools).sort()).toEqual(['clear_moot_hold', 'close_quiet_chat']);
    // HAO-1848: the money skill matches held money on the clock, with no chat stage.
    expect(SKILL_STAGES.money).toEqual([]);
  });

  it('register growth as the clock-woken skill with no stage and no card, reading at auto and drafting at approve', () => {
    expect(SKILL_STAGES.growth).toEqual([]);
    expect(SKILLS.growth).toMatchObject({
      piece: 8,
      built: true,
      stages: [],
      cardKinds: [],
      wakes: ['clock'],
      seat: 'sign_offs',
      tools: { read_growth: 'auto', draft_page: 'approve', draft_offer: 'approve' },
    });
  });

  it('register outreach prep as the clock-woken skill with no stage and no card, its four tools at approve', () => {
    expect(SKILL_STAGES.outreach_prep).toEqual([]);
    expect(SKILLS.outreach_prep).toMatchObject({
      piece: 7,
      built: true,
      stages: [],
      cardKinds: [],
      wakes: ['clock'],
      seat: 'outreach',
      tools: {
        add_prospect: 'approve',
        message_prospect: 'approve',
        hand_over_call: 'approve',
        close_prospect: 'approve',
      },
    });
  });

  it('register the team skill as the skill with no stage and no card, its five tools at approve', () => {
    expect(SKILL_STAGES.team).toEqual([]);
    expect(SKILLS.team).toMatchObject({
      piece: 6,
      built: true,
      stages: [],
      cardKinds: [],
      tools: {
        keep_paperwork_status: 'approve',
        ask_for_paperwork: 'approve',
        score_handyman: 'approve',
        give_feedback: 'approve',
        take_returned_paper: 'approve',
      },
    });
  });

  it('lists the state config in the lead states’ order, which the sync takes its row locks in', () => {
    expect(loadStateConfigFile().entries.map((entry) => entry.state)).toEqual([...LEAD_STATES]);
  });

  it('keep the standing instructions whole in the handy folder', () => {
    expect(FOLDER_SYSTEM.startsWith('You are the desk of Handy Services')).toBe(true);
    expect(FOLDER_SYSTEM.length).toBeGreaterThan(30_000);
  });
});
