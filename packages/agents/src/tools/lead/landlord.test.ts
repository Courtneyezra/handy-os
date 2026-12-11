/**
 * What a landlord writing about their own homes is told: the desk answers from their record, says
 * once that the plan covers it, and sends their page. The intent is part 1 of the approved
 * landlord-chat plan (the desk knows the landlord). Everyone here is invented.
 */
import type { LandlordSummary } from '@handy-os/desk';
import { describe, expect, it } from 'vitest';
import { runLeadTool } from './index';
import { configFor, leadCase, thread, toolContext } from './test-case';
import type { LeadCase } from './types';
import { renderCase } from '../../turn/prompt';
import { PLAN_COVERS_LINE } from './landlord';

const record: LandlordSummary = {
  homes: [
    {
      propertyId: '00000000-0000-4000-8000-0000000000a1',
      address: '14 Test Road, Beeston, NG9 2AB',
      onPlan: true,
      tenants: ['Sam'],
      nextVisit: { day: '2026-11-04', dueOn: '2026-11-01', half: 'am', handyman: 'Marlon', booked: true },
      lastVisit: { day: '2026-05-06', needsWork: ['Smoke alarm'], reportSent: true },
      repairs: [{ title: 'Leaking tap', stands: 'booked', day: '2026-10-27' }],
      papers: [{ kind: 'gas_safety', dueOn: '2026-11-30', state: 'runs out soon' }],
      missingPapers: ['energy'],
      wishes: ['Paint the hall'],
    },
  ],
  moreHomes: [],
  plan: {
    open: true,
    status: 'active',
    monthlyFeePence: 3000,
    homesOnPlan: 1,
    nextCharge: { on: '2026-11-02', pence: 3000 },
    owedPence: null,
    spendingLimitPence: 25000,
    emergencyLimitPence: 40000,
    cardSaved: true,
    foundingHomesLeft: 0,
    endsOn: null,
  },
};

const asking = (over: Partial<LeadCase> = {}) =>
  leadCase({
    state: 'landlord',
    thread: thread(['customer', 'When is my visit, and when does the gas record run out?']),
    landlord: record,
    ...over,
  });

const config = configFor('landlord');
const prompt = (c: LeadCase) => renderCase(c, 'inbound', config);

describe("a landlord's record in the reply's brief", () => {
  it('sets out each home and the plan in the words the record holds', () => {
    const text = prompt(asking());

    for (const fact of [
      'their home: 14 Test Road, Beeston, NG9 2AB',
      'tenants: Sam',
      'next visit booked for Wednesday 4 November 2026 morning, Marlon is coming',
      'last visit Wednesday 6 May 2026, needing work: "Smoke alarm", report sent to them',
      '"Leaking tap" (booked Tuesday 27 October 2026)',
      'gas safety record runs out Monday 30 November 2026 (runs out soon)',
      'not on file: energy certificate',
      'tenants asked for at the next visit: "Paint the hall"',
      'active, 1 home on it at £30 a month a home',
      'next charge £30 on Monday 2 November 2026',
      'repairs up to £250 go ahead without asking them, and up to £400 in an emergency',
    ])
      expect(text).toContain(fact);
  });

  // The approved plan's question was about a landlord not on the plan.
  const off: LandlordSummary = { ...record, plan: { ...record.plan, status: 'none', nextCharge: null } };

  it('asks for the plan to be offered once to a landlord not on it, and not again', () => {
    expect(prompt(asking({ landlord: off }))).toContain(JSON.stringify(PLAN_COVERS_LINE));
    const again = prompt(asking({ landlord: off, planMentioned: true }));
    expect(again).toContain('do not offer the plan again');
    expect(again).not.toContain(PLAN_COVERS_LINE);
  });

  it('offers no plan to a landlord already on it, or while nobody can join', () => {
    const closed = { ...off, plan: { ...off.plan, open: false } };

    expect(prompt(asking())).not.toContain(PLAN_COVERS_LINE);
    expect(prompt(asking({ landlord: closed }))).not.toContain(PLAN_COVERS_LINE);
  });
});

const send = (c: LeadCase, text: string) =>
  runLeadTool(
    'send_message',
    { text, template: null },
    config.tools,
    toolContext(c, {
      ports: {
        knowledge: () => [],
        handymen: async () => ({ names: ['Marlon Testman'], accepted: null, customer: null }),
      },
    }),
  );

describe('what a reply to a landlord may say', () => {
  it.each([
    PLAN_COVERS_LINE,
    'Your visit is booked for Wednesday 4 November in the morning.',
    'The gas safety record runs out on 30 November.',
    'The next charge is £30 on 2 November.',
    'Marlon is coming to 14 Test Road.',
  ])('lets the reply say what their record holds: %s', async (text) => {
    const result = await send(asking(), text);

    expect(result.result).toMatchObject({ staged: 'reply' });
  });

  it.each(['The next charge is £45.', 'Your visit is booked for Friday 13 November.'])(
    'still refuses what their record does not hold: %s',
    async (text) => {
      const result = await send(asking(), text);

      expect(result.result).not.toMatchObject({ staged: 'reply' });
    },
  );
});

describe('send_homes_link', () => {
  const link = (c: LeadCase, property_id: string) => {
    const ctx = toolContext(c);
    return runLeadTool('send_homes_link', { tab: 'papers', property_id }, config.tools, ctx).then(
      (result) => ({ result, effects: ctx.effects }),
    );
  };

  it('asks for the link to the page and home named', async () => {
    const { effects } = await link(asking(), record.homes[0]!.propertyId);

    expect(effects).toEqual([{ kind: 'homes_link', tab: 'papers', propertyId: record.homes[0]!.propertyId }]);
  });

  it('is refused for a home that is not theirs, and for anyone with no record', async () => {
    expect((await link(asking(), '00000000-0000-4000-8000-0000000000b2')).effects).toEqual([]);
    expect((await link(asking({ landlord: undefined }), '')).effects).toEqual([]);
  });
});
