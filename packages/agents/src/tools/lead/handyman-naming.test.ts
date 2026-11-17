/**
 * Ruling 276: the customer hears a handyman's name only from his acceptance. In production the lead
 * told a customer "Your job has been offered to <him>, who'll be the one doing it." while the offer
 * was still open. The case the model reads names nobody until he accepts, and send_message refuses
 * a reply naming a handyman who has not accepted. Invented names only.
 */
import { describe, expect, it } from 'vitest';
import { LEAD_TOOLS } from '@handy-os/contracts';
import { renderCase } from '../../turn/prompt';
import { runLeadTool } from './index';
import { configFor, leadCase, thread, toolContext } from './test-case';

const PRODUCTION = "Your job has been offered to Ezekiel, who'll be the one doing it.";
const roster = (accepted: string | null) => async () => ({
  names: ['Ezekiel Testerton', 'Orlando Fakely'],
  accepted,
});
const quoted = (accepted: string | null) =>
  leadCase({
    state: 'quoted',
    jobId: '00000000-0000-4000-8000-0000000000j1',
    quote: { ref: '00000000-0000-4000-8000-0000000000q1', status: 'sent' },
    thread: thread(['customer', 'Hi, who is doing my job?']),
    handyman: { accepted },
  });

describe('the case the lead reads (ruling 276)', () => {
  it('names no handyman and says none has accepted while the offer is open', () => {
    const text = renderCase(quoted(null), 'inbound', configFor('quoted'));
    expect(text).toMatch(/handyman: no handyman has accepted this job yet/);
    expect(text).not.toMatch(/Ezekiel|Orlando/);
  });

  it('names him once he has accepted', () => {
    expect(renderCase(quoted('Ezekiel'), 'inbound', configFor('quoted'))).toMatch(
      /handyman: Ezekiel has accepted this job and is the one doing it/,
    );
  });
});

describe('send_message and a handyman’s name (ruling 276)', () => {
  it('refuses the production reply while the offer is open', async () => {
    const ctx = toolContext(quoted(null), { ports: { knowledge: () => [], handymen: roster(null) } });
    const out = await runLeadTool('send_message', { text: PRODUCTION, template: null }, LEAD_TOOLS, ctx);
    expect(out.refused).toMatch(/"Ezekiel" names a handyman, and no handyman has accepted this job yet/);
    expect(ctx.state.reply).toBeNull();
  });

  it('refuses a handyman who is not the one who accepted', async () => {
    const ctx = toolContext(quoted('Orlando'), {
      ports: { knowledge: () => [], handymen: roster('Orlando Fakely') },
    });
    const out = await runLeadTool('send_message', { text: PRODUCTION, template: null }, LEAD_TOOLS, ctx);
    expect(out.refused).toMatch(/"Ezekiel" is not the handyman who accepted this job/);
  });

  it('allows naming him once he has accepted', async () => {
    const ctx = toolContext(quoted('Ezekiel'), {
      ports: { knowledge: () => [], handymen: roster('Ezekiel Testerton') },
    });
    const out = await runLeadTool(
      'send_message',
      { text: "Ezekiel's doing your job, he'll be in touch.", template: null },
      LEAD_TOOLS,
      ctx,
    );
    expect(out.refused ?? '').not.toMatch(/ruling 276/);
  });
});
