/**
 * The staff-call route of the scoping skill (HAO-1988 part scoping-staff-call). The ask: an explicit
 * eligible request, an accepted offer or a recorded callback commitment takes the call route, once;
 * text-only customers never do, an offer nobody accepted is no trigger, and staff get the one gap
 * the quote gate still names. Everyone is invented.
 */
import { describe, expect, it } from 'vitest';
import type { ScopingAssessment } from '@handy-os/contracts';
import { recordOffer } from './call-offer';
import { recordCallbackOwed } from './call-situation';
import { open, recordFact, type CaseFile, type Turn } from './case-file';
import { quoteReadiness, scopeRevision } from './quote-readiness';
import { scopingCallRoute } from './scoping-call-route';
import { SCOPING_ASSESSMENT_KEY, scopeFactIds } from './scoping';

const AT = new Date('2026-10-09T10:30:00.000Z');
const none = { explicitRequest: false, acceptedOffer: false };

const lowConfidence: ScopingAssessment = {
  decision: 'ready_to_draft',
  reasons: ['One tap, drips'],
  lines: [
    {
      task: 'Replace one kitchen mixer tap',
      category: 'plumbing_minor',
      minutesLow: 45,
      minutesHigh: 80,
      confidence: 'low',
      basis: 'One mixer tap',
      assumptions: [],
    },
  ],
  unknowns: [],
};

function fixture(channel: 'whatsapp' | 'sms' | 'email' = 'whatsapp'): CaseFile {
  const opened = open({
    identity: {
      ok: true,
      personId: 'p1',
      customerId: null,
      role: 'new_person',
      isNew: true,
      canonical: 'phone:+447700900942',
      propertyId: null,
      landlordId: null,
      name: 'Sam',
    },
    channel,
    address: '+447700900942',
    firstTurn: {
      at: '2026-10-09T10:00:00.000Z',
      channel,
      kind: 'text',
      body: 'Replace one kitchen mixer tap, NG9 2AB. Can someone ring me?',
      media: [],
    },
  });
  if (!opened.ok) throw new Error(opened.reason);
  const file = opened.value;
  const source = { kind: 'thread' as const, turnId: file.turns[0]!.id };
  for (const [key, value] of [
    ['job_type', 'Replace one kitchen mixer tap'],
    ['location', 'NG9 2AB'],
  ] as const)
    recordFact(file, { key, value, source, by: 'scoping' });
  recordFact(file, {
    key: SCOPING_ASSESSMENT_KEY,
    value: JSON.stringify({
      assessment: lowConfidence,
      scopeFactIds: scopeFactIds(file),
      evaluatedTurnId: file.turns[0]!.id,
    }),
    source,
    by: 'scoping',
  });
  return file;
}

const turnOf = (file: CaseFile): Turn => file.turns[0]!;
const partyOf = (file: CaseFile) => file.parties[0]!;

describe('scoping takes the staff-call route', () => {
  it('takes it on an explicit request and records the one gap the quote gate names', () => {
    const file = fixture();
    const decision = scopingCallRoute(
      file,
      partyOf(file),
      turnOf(file),
      { ...none, explicitRequest: true },
      AT,
    );
    expect(decision).toEqual({
      route: 'call',
      record: {
        trigger: 'explicit_request',
        at: AT.toISOString(),
        turnId: turnOf(file).id,
        gap: { key: 'line:1:confidence', detail: 'more evidence on Replace one kitchen mixer tap' },
      },
    });
  });

  it('takes it on an accepted offer and on a recorded callback commitment', () => {
    const accepted = fixture();
    expect(
      scopingCallRoute(accepted, partyOf(accepted), turnOf(accepted), { ...none, acceptedOffer: true }, AT),
    ).toMatchObject({ route: 'call', record: { trigger: 'accepted_offer' } });
    const owed = fixture();
    recordCallbackOwed(owed, new Date('2026-10-09T10:20:00.000Z'));
    expect(scopingCallRoute(owed, partyOf(owed), turnOf(owed), none, AT)).toMatchObject({
      route: 'call',
      record: { trigger: 'callback_commitment' },
    });
  });

  it('takes it only once a case', () => {
    const file = fixture();
    const first = scopingCallRoute(file, partyOf(file), turnOf(file), { ...none, explicitRequest: true }, AT);
    if (first.route !== 'call') throw new Error('expected the call route');
    file.scopingCall = first.record;
    expect(
      scopingCallRoute(file, partyOf(file), turnOf(file), { ...none, explicitRequest: true }, AT),
    ).toEqual({ route: 'chat', why: 'already_routed' });
  });

  it('never routes a customer who wants text only, or a turn that is not text', () => {
    const textOnly = fixture();
    partyOf(textOnly).prefersText = true;
    expect(
      scopingCallRoute(textOnly, partyOf(textOnly), turnOf(textOnly), { ...none, explicitRequest: true }, AT),
    ).toEqual({ route: 'chat', why: 'text_only' });
    const mail = fixture('email');
    expect(
      scopingCallRoute(mail, partyOf(mail), turnOf(mail), { ...none, explicitRequest: true }, AT),
    ).toEqual({ route: 'chat', why: 'not_a_text_channel' });
  });

  it('is not triggered by an offer nobody has accepted, and leaves the quote gate alone', () => {
    const file = fixture();
    recordOffer(file, { at: AT, turnId: turnOf(file).id, nowOffered: true });
    const before = quoteReadiness(file);
    expect(scopingCallRoute(file, partyOf(file), turnOf(file), none, AT)).toEqual({
      route: 'chat',
      why: 'no_trigger',
    });
    expect(quoteReadiness(file)).toEqual(before);
    expect(file.scopingCall).toBeUndefined();
  });

  it('reads what a call transcript adds through the same gate', () => {
    const file = fixture();
    const before = scopeRevision(file);
    file.turns.push({
      ...turnOf(file),
      id: 'call-1',
      channel: 'call',
      kind: 'call_transcript',
      body: 'Customer: it is the tap over the sink, a leaking mixer',
      at: '2026-10-09T10:45:00.000Z',
    });
    recordFact(file, {
      key: 'job_detail',
      value: 'leaking mixer over the sink',
      source: { kind: 'thread', turnId: 'call-1', callConfirmed: true },
      by: 'scoping',
    });
    expect(scopeRevision(file)).not.toBe(before);
    expect(quoteReadiness(file)).toMatchObject({ verdict: 'refuse', gap: { key: 'assessment' } });
  });
});
