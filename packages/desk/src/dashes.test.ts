/**
 * The house rule on dashes (brand-voice/whatsapp-comms.md): no dash used as punctuation reaches a
 * customer, whether the composer wrote it, a fixed line carries it or the renderer folded a list
 * into one. A hyphenated word stays, a person's own words go as typed, and a reviewed row whose
 * dash went out as a comma still counts as carried word for word.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/dashes.test.ts`. Its two cases that drive the
 * composer are with the composer's own tests (@handy-os/agents), which this package cannot import.
 */
import { describe, expect, it } from 'vitest';
import { open, type CaseFile } from './case-file';
import { hasDashPunctuation, withoutDashPunctuation } from './dashes';
import { runGuards } from './guards';
import { render } from './render';

function fixture(): CaseFile {
  const r = open({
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
    channel: 'whatsapp',
    address: '+447700900942',
    firstTurn: {
      at: '2026-09-11T10:00:00.000Z',
      channel: 'whatsapp',
      kind: 'text',
      body: 'Hi, my kitchen tap is leaking',
      media: [],
    },
  });
  if (!r.ok) throw new Error(r.reason);
  return r.value;
}

describe('withoutDashPunctuation', () => {
  it('preserves URL credentials, queries and fragments while normalizing surrounding prose', () => {
    for (const url of [
      'https://quotes.invalid/quote/ab--cd#change-date',
      'http://quotes.invalid/ab---cd?token=ef--gh#ij--kl',
    ]) {
      const text = `Choose here -- ${url}\nThanks--see you soon.`;
      const expected = `Choose here, ${url}\nThanks, see you soon.`;
      expect(withoutDashPunctuation(text)).toBe(expected);
      expect(withoutDashPunctuation(expected)).toBe(expected);
      expect(hasDashPunctuation(url)).toBe(false);
      for (const channel of ['whatsapp', 'sms', 'email'] as const) {
        const result = render(channel, text);
        expect(result.ok).toBe(true);
        expect(result.bubbles.map((bubble) => bubble.text).join('\n')).toContain(url);
      }
    }
  });

  it('makes the dashes in the first live replies commas', () => {
    expect(withoutDashPunctuation('thanks for getting in touch - sorry to hear about the tap')).toBe(
      'thanks for getting in touch, sorry to hear about the tap',
    );
    expect(withoutDashPunctuation('NG9 2AB - got that')).toBe('NG9 2AB, got that');
    expect(withoutDashPunctuation("Whereabouts are you - what's your postcode?")).toBe(
      "Whereabouts are you, what's your postcode?",
    );
  });

  it('treats an em dash, an en dash and a double hyphen the same, spaced or not', () => {
    for (const text of [
      'a leaking tap — no problem',
      'a leaking tap—no problem',
      'a leaking tap – no problem',
      'a leaking tap -- no problem',
      'a leaking tap--no problem',
      'a leaking tap --no problem',
      'a leaking tap-- no problem',
      'a leaking tap --- no problem',
    ]) {
      expect(withoutDashPunctuation(text), text).toBe('a leaking tap, no problem');
    }
  });

  it('drops a dash that follows punctuation already there or ends a line', () => {
    expect(withoutDashPunctuation('Thanks Sam. - Whereabouts are you?')).toBe(
      'Thanks Sam. Whereabouts are you?',
    );
    expect(withoutDashPunctuation('Got it -\n\nWhereabouts are you?')).toBe('Got it\n\nWhereabouts are you?');
    expect(withoutDashPunctuation('--Hello--')).toBe('Hello');
  });

  it('leaves hyphenated words, a range and a hyphen opening a line alone', () => {
    const kept = 'A follow-up visit for the set-up, 2-3 panels.\n- the washer';
    expect(withoutDashPunctuation(kept)).toBe(kept);
    expect(hasDashPunctuation(kept)).toBe(false);
    expect(withoutDashPunctuation('panels 2–3')).toBe('panels 2-3');
    expect(hasDashPunctuation('NG9 2AB - got that')).toBe(true);
  });
});

describe('no dash reaches a customer', () => {
  it("renders none on any channel, and sends a person's own words as typed", () => {
    for (const channel of ['whatsapp', 'sms', 'email'] as const) {
      const r = render(channel, 'NG9 2AB - got that.\n\nWhereabouts are you — roughly?', { name: 'Sam' });
      expect(r.ok, channel).toBe(true);
      for (const b of r.bubbles) expect(hasDashPunctuation(b.text), `${channel}: ${b.text}`).toBe(false);
    }
    expect(render('whatsapp', 'NG9 2AB - got that.', { asTyped: true }).bubbles[0]!.text).toBe(
      'NG9 2AB - got that.',
    );
  });

  it("Ben's signed words keep their dashes on every channel, and the desk's words around them lose theirs (answer 205)", () => {
    const his = 'Sorry to hear that - leave it with me.\n\nThanks\nBen';
    for (const channel of ['whatsapp', 'sms', 'email'] as const) {
      const r = render(channel, `NG9 2AB - got that.\n\n${his}`, { name: 'Sam', verbatim: [his] });
      expect(r.ok, channel).toBe(true);
      const text = r.bubbles.map((b) => b.text).join('\n\n');
      expect(text, channel).toContain('Sorry to hear that - leave it with me.');
      expect(text, channel).toContain('NG9 2AB, got that.');
    }
    expect(withoutDashPunctuation(`Got it - ${his}`, [his])).toBe(`Got it, ${his}`);
    expect(withoutDashPunctuation('No kept words - so a comma.', ['not in the text - at all'])).toBe(
      'No kept words, so a comma.',
    );
  });

  it('a reviewed row whose dash went out as a comma still passes the verbatim rail and the claim check', () => {
    const file = fixture();
    const words = "We're fully insured - public liability cover.";
    const g = runGuards({
      file,
      party: file.parties[0]!,
      turn: file.turns[0]!,
      reply: withoutDashPunctuation(words),
      factIds: [],
      kbIds: ['kb-insured'],
      kbRows: [{ id: 'kb-insured', approvedWords: words, reviewed: true }],
      fixedLines: [],
      proposedSubject: null,
      liveQuoteRefs: new Set(),
    });
    expect(g.guards.business_claim).toEqual({ result: 'pass', note: null });
  });
});
