// @vitest-environment jsdom
/**
 * The playground's Write as switch and the turn view's party and skill (HAO-1855, part
 * playground-property-chats, acceptances 2 and 4). The tenant's turns come from a recorded scripted
 * play of golden conversation 284 (journey tenant-repair-landlord-approves).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { NEW_CUSTOMER, switchOptions, totalUnread, unreadOf, whoWrites, type Party } from './parties';
import { renderTurns, turnsOf, type RecordedInspection } from './turns';

const recorded = (name: string) =>
  JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8')) as RecordedInspection;

const parties: Party[] = [
  { phone: '+447700900701', role: 'customer', label: 'Customer 1', home: null, sent: 2 },
  { phone: '+447700900702', role: 'landlord', label: 'Landlord Robin Example 1', home: null, sent: 3 },
  {
    phone: '+447700900703',
    role: 'tenant',
    label: 'Tenant Maya Example 1',
    home: '10 Test Road, Beeston, NG9 2AB',
    sent: 1,
  },
];

it('offers a new customer, each tenant by home and the landlord, and counts what Handy sent the others', () => {
  document.body.innerHTML = `<select>${switchOptions(parties, '+447700900703', { '+447700900701': 2, '+447700900702': 1 })}</select>`;
  const options = Array.from(document.querySelectorAll('option'));
  expect(options.map((o) => o.textContent)).toEqual([
    'New customer',
    'Customer 1',
    'Landlord Robin Example 1 (2 new)',
    'Tenant Maya Example 1, 10 Test Road',
  ]);
  expect(options[0]!.value).toBe(NEW_CUSTOMER);
  expect(options.find((o) => o.selected)!.value).toBe('+447700900703');
});

it('counts only messages not yet read in a thread that is not open', () => {
  const seen = { '+447700900701': 2 };
  expect(unreadOf(parties[1]!, parties[0]!.phone, seen)).toBe(3);
  expect(unreadOf(parties[1]!, parties[1]!.phone, seen)).toBe(0);
  expect(totalUnread(parties, parties[0]!.phone, seen)).toBe(4);
  expect(totalUnread(parties, parties[1]!.phone, seen)).toBe(1);
});

it('says whose number writes', () => {
  expect(whoWrites(parties[2], parties[2]!.phone)).toBe(
    'Writing as Tenant Maya Example 1, 10 Test Road from +447700900703',
  );
});

it("names the tenant and reads the tenant's scoping as scoping with tenant context", () => {
  const turns = turnsOf(recorded('tenant-repair'));
  expect(turns.map((t) => t.party)).toEqual(['tenant', 'tenant']);
  document.body.innerHTML = renderTurns(turns, '{}', whoWrites(parties[2], parties[2]!.phone));
  expect(document.querySelector('.who-writes')!.textContent).toContain('Tenant Maya Example 1');
  const head = document.querySelector('.turn-head')!;
  expect(head.querySelector('.party')!.textContent).toBe('tenant');
  expect(head.textContent).toContain('Skill: scoping with tenant context');
});

// A scripted play cannot route to the landlord skill (its router reads every message as an enquiry),
// so the landlord's turn is the recorded scripted turn with the landlord's case file and skill, and the
// landlord tools' spans carry the result each tool returns (packages/agents/src/tools/lead).
it("names the landlord and shows the landlord skill's tools with their effects", () => {
  const inspection = recorded('landlord-asks');
  const checkpoint = inspection.checkpoints[0]!;
  const landlordCase = checkpoint.state.cases[0]!;
  landlordCase.file = { landlord: {} };
  for (const d of landlordCase.decisions) d.skill = 'landlord';
  const tool = (seq: number, name: string, input: unknown, result: unknown) => ({
    id: `t${seq}`,
    seq,
    kind: 'tool',
    name,
    parentId: null,
    input,
    output: { name, args: input, result },
  });
  inspection.spans.push(
    tool(
      100,
      'visit_days',
      { property_id: 'p1' },
      { days: [{ day: '2026-12-08', half: 'am', say_as: 'Tuesday 8 December morning' }] },
    ),
    tool(
      101,
      'ask_visit_day',
      { property_id: 'p1', day: '2026-12-08', half: 'am' },
      { changed: 'nothing yet', say: 'Shall I book Tuesday morning?' },
    ),
    tool(102, 'read_paper', { back: 0 }, { printed: 'Gas safety record, runs out 30 September 2027' }),
    tool(
      103,
      'ask_file_paper',
      { back: 0, property_id: 'p1' },
      { changed: 'nothing yet', say: 'File the gas record, runs out 30 September 2027?' },
    ),
    tool(
      104,
      'send_homes_link',
      { tab: 'papers', property_id: 'p1' },
      { link: 'sent as its own message to their phone after your reply' },
    ),
  );
  const [turn] = turnsOf(inspection);
  expect(turn!.party).toBe('landlord');
  const byName = Object.fromEntries(turn!.calls.map((c) => [c.name, c.effect]));
  expect(byName).toMatchObject({
    visit_days: 'Free half days offered: Tuesday 8 December morning',
    ask_visit_day: 'Nothing changed yet, asked for their yes: Shall I book Tuesday morning?',
    read_paper: 'Paper read: Gas safety record, runs out 30 September 2027',
    ask_file_paper:
      'Nothing changed yet, asked for their yes: File the gas record, runs out 30 September 2027?',
    send_homes_link: 'Their papers page link follows as its own message',
  });
  document.body.innerHTML = renderTurns([turn!], '{}');
  expect(document.querySelector('.turn-head')!.textContent).toContain('Skill: landlord');
});
