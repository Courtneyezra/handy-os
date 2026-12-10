/**
 * A landlord asking about their own record is no new piece of work, and nobody else has a record to
 * ask about. The intent is part 1 of the approved landlord-chat plan (the desk knows the landlord).
 * Scripted readings.
 */
import { describe, expect, it } from 'vitest';
import { FakeModelClient } from '../../models/clients';
import { routeCase, type CaseRouterInput, type OpenCase } from '.';

const AT = new Date('2026-10-18T10:00:00Z');

const account: OpenCase = {
  ref: 'case:account',
  label: 'questions about their own homes',
  stage: 'enquiry',
  lastActivityAt: AT,
  account: true,
};
const tap: OpenCase = { ref: 'case:tap', label: 'kitchen tap', stage: 'quoted', lastActivityAt: AT };

const route = (
  intent: 'landlord_account' | 'new_enquiry',
  kind: CaseRouterInput['contact']['kind'],
  openCases: OpenCase[],
) =>
  routeCase(
    {
      channel: 'whatsapp',
      text: 'When is my visit?',
      mediaCount: 0,
      contact: { known: true, kind },
      openCases,
      at: AT,
    },
    new FakeModelClient({
      router: () => ({
        intent,
        case_id: null,
        urgency: 'none',
        confidence: 0.9,
        entities: { job: null, location: null, when: null },
      }),
    }),
  );

describe('a question about a landlord’s own record', () => {
  it('attaches to their standing conversation, and not to a job of theirs', async () => {
    expect(await route('landlord_account', 'landlord', [tap, account])).toMatchObject({
      caseId: 'case:account',
      intent: 'landlord_account',
    });
  });

  it('opens that conversation when there is none, though a job is open', async () => {
    expect(await route('landlord_account', 'landlord', [tap])).toMatchObject({
      caseId: null,
      attachment: 'new',
    });
  });

  it('leaves new work from the landlord to be its own case', async () => {
    expect(await route('new_enquiry', 'landlord', [account])).toMatchObject({
      caseId: null,
      attachment: 'new',
      intent: 'new_enquiry',
    });
  });

  it('read from somebody who is no landlord, is a new enquiry', async () => {
    expect(await route('landlord_account', 'customer', [])).toMatchObject({ intent: 'new_enquiry' });
  });
});
