/**
 * The bubble renderer: where a reply goes, the WhatsApp window, and how one reply is laid out for
 * WhatsApp, SMS and email.
 *
 * Lifted from handyservices-app `server/comms-v2/desk/sender.test.ts` (its `chooseChannel`,
 * `windowOf`, `renderWhatsApp`, `shortenBriefFor` and bulleted-list cases) and the email letter's
 * case from `channels/adapters.test.ts`. The cases on delivery, templates and the opt-out ledger
 * stayed behind with the old desk's own exit: here a message leaves through the outbound gate.
 */
import { describe, expect, it } from 'vitest';
import { open, type CaseFile, type Party, type Turn } from './case-file';
import {
  BUBBLE_CEILING,
  BUBBLE_MAX_CHARS,
  GAP_MAX_MS,
  GAP_MIN_MS,
  chooseChannel,
  formReach,
  formReachOf,
  leadReplyChannel,
  countedBubbles,
  firstNameOf,
  render,
  renderEmail,
  renderWhatsApp,
  shortenBriefFor,
  typingGap,
  windowOf,
  type RenderOptions,
} from './render';
import { GSM7_MULTI, SMS_MAX_SEGMENTS, UCS2_MULTI, renderSms } from './sms';

function fixture(): { file: CaseFile; party: Party } {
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
    firstTurn: { at: '2026-09-11T10:00:00.000Z', channel: 'whatsapp', kind: 'text', body: 'hi', media: [] },
  });
  if (!r.ok) throw new Error(r.reason);
  return { file: r.value, party: r.value.parties[0]! };
}

describe('formReach: how a web form lead is first reached', () => {
  it('reaches a UK mobile, or a number outside the UK, on WhatsApp, whatever else they left', () => {
    expect(formReachOf(['+447700900942'])).toBe('whatsapp');
    expect(formReachOf(['sam@example.invalid', '+447700900942'])).toBe('whatsapp');
    // A number outside the UK, from the North American range reserved for fiction (555-0100 to 555-0199).
    expect(formReachOf(['+12025550142'])).toBe('whatsapp');
  });

  it('falls back to email for a lead with no mobile, and to Ben for a landline with no email', () => {
    expect(formReachOf(['sam@example.invalid'])).toBe('email');
    expect(formReachOf(['+441632960123', 'sam@example.invalid'])).toBe('email');
    expect(formReachOf(['+441632960123'])).toBe('ben');
    expect(formReachOf([])).toBe('ben');
  });

  /** Intent: once WhatsApp refuses a number the system stops trying WhatsApp there, and their email stands in. */
  it('reaches a lead whose mobile WhatsApp has refused by email, where they left one and no other mobile', () => {
    const left = ['+447700900942', 'sam@example.invalid'];
    expect(formReachOf(left, ['+447700900942'])).toBe('email');
    expect(formReachOf([...left, '+447700900943'], ['+447700900942'])).toBe('whatsapp');
    // With no email the reply is still prepared for the number: the gate records it unsent, for Ben.
    expect(formReachOf(['+447700900942'], ['+447700900942'])).toBe('whatsapp');
    const { party } = fixture();
    const refused: Party = {
      ...party,
      channels: [
        { kind: 'form', address: '+447700900942', lastInboundAt: null, notOnWhatsApp: true },
        { kind: 'email', address: 'sam@example.invalid', lastInboundAt: null },
      ],
    };
    expect(formReach(refused)).toBe('email');
    expect(leadReplyChannel('form', refused)).toBe('email');
  });

  it("replies to a form by email only where that is the lead's reach; a text or an email is answered where it came", () => {
    const { party } = fixture();
    const landlineAndEmail: Party = {
      ...party,
      channels: [
        { kind: 'form', address: '+441632960123', lastInboundAt: null },
        { kind: 'email', address: 'sam@example.invalid', lastInboundAt: null },
      ],
    };
    expect(formReach(party)).toBe('whatsapp');
    expect(leadReplyChannel('form', party)).toBe('whatsapp');
    expect(formReach(landlineAndEmail)).toBe('email');
    expect(leadReplyChannel('form', landlineAndEmail)).toBe('email');
    expect(leadReplyChannel('call', landlineAndEmail)).toBe('whatsapp');
    expect(leadReplyChannel('sms', landlineAndEmail)).toBe('sms');
    expect(leadReplyChannel('email', party)).toBe('email');
  });
});

describe('chooseChannel', () => {
  it('replies on the channel the party wrote on; a form or a call falls to WhatsApp, then SMS, then email', () => {
    const { party } = fixture();
    expect(chooseChannel(party, 'whatsapp')).toEqual({
      ok: true,
      channel: 'whatsapp',
      address: '+447700900942',
    });
    expect(chooseChannel(party, 'form')).toEqual({ ok: true, channel: 'whatsapp', address: '+447700900942' });
    const emailOnly: Party = {
      ...party,
      channels: [{ kind: 'email', address: 'a@b.invalid', lastInboundAt: null }],
    };
    expect(chooseChannel(emailOnly, 'call')).toEqual({ ok: true, channel: 'email', address: 'a@b.invalid' });
    expect(
      chooseChannel(
        { ...party, channels: [{ kind: 'call', address: '+447700900942', lastInboundAt: null }] },
        'call',
      ).ok,
    ).toBe(false);
  });

  it("a form or a call opens WhatsApp if the number is on it, then SMS, then email, whatever the thread ran on before (the page's `§drift` row 38)", () => {
    const { party } = fixture();
    // Scoped by text; the number is on WhatsApp but has never written there. A form or a call
    // still opens WhatsApp, where a shut window takes an approved template or nothing at all.
    const byText: Party = {
      ...party,
      channels: [
        { kind: 'sms', address: '+447700900942', lastInboundAt: '2026-09-11T10:00:00.000Z' },
        { kind: 'whatsapp', address: '+447700900942', lastInboundAt: null },
      ],
    };
    const at = new Date('2026-09-13T10:00:00.000Z');
    expect(chooseChannel(byText, 'form', at)).toEqual({
      ok: true,
      channel: 'whatsapp',
      address: '+447700900942',
    });
    expect(chooseChannel(byText, 'call', at)).toEqual({
      ok: true,
      channel: 'whatsapp',
      address: '+447700900942',
    });
    expect(
      chooseChannel(byText, { channel: 'form', kind: 'form' } as Pick<Turn, 'channel' | 'kind'>, at),
    ).toEqual({ ok: true, channel: 'whatsapp', address: '+447700900942' });

    // Not on WhatsApp: SMS; neither: email.
    const smsAndEmail: Party = {
      ...party,
      channels: [
        { kind: 'email', address: 'sam@example.invalid', lastInboundAt: null },
        { kind: 'sms', address: '+447700900942', lastInboundAt: null },
      ],
    };
    expect(chooseChannel(smsAndEmail, 'form', at)).toEqual({
      ok: true,
      channel: 'sms',
      address: '+447700900942',
    });
    const emailOnly: Party = {
      ...party,
      channels: [{ kind: 'email', address: 'sam@example.invalid', lastInboundAt: null }],
    };
    expect(chooseChannel(emailOnly, 'form', at)).toEqual({
      ok: true,
      channel: 'email',
      address: 'sam@example.invalid',
    });

    // A quote-page acceptance is recorded on the form channel and takes the same order.
    expect(
      chooseChannel(byText, { channel: 'form', kind: 'portal_action' } as Pick<Turn, 'channel' | 'kind'>, at),
    ).toEqual({ ok: true, channel: 'whatsapp', address: '+447700900942' });
  });

  it("answers an SMS on SMS for an unknown party even with their WhatsApp window open, and on WhatsApp only for a known customer (the page's `§drift` row 34)", () => {
    const { party } = fixture();
    const both: Party = {
      ...party,
      channels: [
        ...party.channels,
        { kind: 'sms', address: '+447700900942', lastInboundAt: '2026-09-11T10:30:00.000Z' },
      ],
    };
    const open = new Date('2026-09-11T11:00:00.000Z');
    expect(windowOf(both, 'whatsapp', open).state).toBe('open');
    expect(chooseChannel({ ...both, role: 'new_person' }, 'sms', open)).toEqual({
      ok: true,
      channel: 'sms',
      address: '+447700900942',
    });
    expect(chooseChannel({ ...both, role: 'known_customer' }, 'sms', open)).toEqual({
      ok: true,
      channel: 'whatsapp',
      address: '+447700900942',
    });
    // A known customer's shut window is never preferred.
    expect(
      chooseChannel({ ...both, role: 'known_customer' }, 'sms', new Date('2026-09-13T11:00:00.000Z')),
    ).toEqual({ ok: true, channel: 'sms', address: '+447700900942' });
  });
});

describe('windowOf', () => {
  it('is open for 24 hours after the customer wrote on WhatsApp, shut after, and shut with no recorded state', () => {
    const { party } = fixture();
    expect(windowOf(party, 'whatsapp', new Date('2026-09-11T20:00:00.000Z')).state).toBe('open');
    expect(windowOf(party, 'whatsapp', new Date('2026-09-12T10:00:01.000Z')).state).toBe('shut');
    expect(
      windowOf(
        { ...party, channels: [{ kind: 'whatsapp', address: 'x', lastInboundAt: null }] },
        'whatsapp',
        new Date(),
      ).state,
    ).toBe('shut');
    expect(windowOf(party, 'sms', new Date('2026-09-20T10:00:00.000Z')).state).toBe('open');
  });
});

describe('renderWhatsApp', () => {
  it("splits at the composer's blank lines with typing gaps of two and a half to seven seconds (answer 91)", () => {
    const r = renderWhatsApp(
      'Hi Sam, a leaking tap, no problem.\n\nWhereabouts are you?\n\nHappy to give you a quick call if easier.',
    );
    expect(r.ok).toBe(true);
    expect(r.bubbles.map((b) => b.text)).toEqual([
      'Hi Sam, a leaking tap, no problem.',
      'Whereabouts are you?',
      'Happy to give you a quick call if easier.',
    ]);
    for (const b of r.bubbles) {
      expect(b.gapMs).toBeGreaterThanOrEqual(GAP_MIN_MS);
      expect(b.gapMs).toBeLessThanOrEqual(GAP_MAX_MS);
    }
    expect(renderWhatsApp('x'.repeat(150)).bubbles[0]!.gapMs).toBeGreaterThan(r.bubbles[1]!.gapMs);
  });
  it('spaces a bubble by roughly its typing time: about five seconds for 160 characters, never over seven', () => {
    expect(typingGap('x'.repeat(160))).toBe(4800);
    expect(typingGap('ok')).toBe(GAP_MIN_MS);
    expect(typingGap('x'.repeat(1000))).toBe(GAP_MAX_MS);
    // A person's own words keep the short gaps they had: he typed them before pressing send.
    for (const b of renderWhatsApp('One.\n\nTwo.', { asTyped: true }).bubbles)
      expect(b.gapMs).toBeLessThanOrEqual(3000);
  });
  it("keeps a bubble to about 160 characters, one or two sentences each, and never cuts a sentence, at a comma or anywhere else (answer 93; the page's `§drift` row 125)", () => {
    const oneLongSentence =
      "Got it, so it's the three new brushed steel coat hooks, one of them the double one for the hallway, going onto the two existing boards along with new screws, and the rail going onto the wall where the plugs are already fitted.";
    expect(oneLongSentence.length).toBeGreaterThan(BUBBLE_MAX_CHARS);
    const r = renderWhatsApp(oneLongSentence);
    expect(r.ok).toBe(true);
    // "Bubbles split at commas" was the drift the page reverses: a sentence over the soft ceiling stays whole.
    expect(r.bubbles.map((b) => b.text)).toEqual([oneLongSentence]);
    const three = renderWhatsApp('One short sentence here. Another short one here. A third short one here.');
    expect(three.bubbles.map((b) => b.text)).toEqual([
      'One short sentence here. Another short one here. A third short one here.',
    ]);
    const long = Array.from(
      { length: 3 },
      (_, i) => `Sentence number ${i} is long enough to count towards the bubble limit here.`,
    ).join(' ');
    expect(renderWhatsApp(long).bubbles.map((b) => b.text)).toEqual([
      'Sentence number 0 is long enough to count towards the bubble limit here. Sentence number 1 is long enough to count towards the bubble limit here.',
      'Sentence number 2 is long enough to count towards the bubble limit here.',
    ]);
    const noComma = `A ${'very '.repeat(40)}long sentence.`;
    expect(renderWhatsApp(noComma).bubbles.map((b) => b.text)).toEqual([noComma]);
  });
  it("caps every reply at three bubbles, a person's words included", () => {
    const four = 'One.\n\nTwo.\n\nThree.\n\nFour.';
    expect(BUBBLE_CEILING).toBe(3);
    for (const opts of [{}, { asTyped: true }]) {
      const r = renderWhatsApp(four, opts);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe('ceiling');
      expect(renderWhatsApp('One.\n\nTwo.\n\nThree.', opts).bubbles).toHaveLength(3);
    }
  });
  it("splits at about 160 only: there is no 200- or 300-character fallback, so a reply over three bubbles is refused, never stretched (the page's `§drift` row 125)", () => {
    const first =
      'Hi Sam, thanks for the message. So a floating shelf, about a metre long, on a plasterboard wall in the living room at NG9 2AB, with parking on the drive there too.';
    expect(first.length).toBeGreaterThan(BUBBLE_MAX_CHARS);
    expect(renderWhatsApp(first).bubbles.map((b) => b.text)).toEqual([
      'Hi Sam, thanks for the message.',
      'So a floating shelf, about a metre long, on a plasterboard wall in the living room at NG9 2AB, with parking on the drive there too.',
    ]);
    const reply = `${first}\n\nWhat sort of things will be going on the shelf?\n\nHappy to give you a quick call if that's easier.`;
    const r = renderWhatsApp(reply);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('ceiling');
    // No render option widens a bubble any more: the options are the typed path alone.
    const options: Array<keyof RenderOptions> = ['asTyped'];
    expect(options).toEqual(['asTyped']);
    const sentence = 'This sentence is exactly long enough to matter for the split rule here.';
    expect(renderWhatsApp(Array.from({ length: 16 }, () => sentence).join(' ')).ok).toBe(false);
  });
  it('splits a bubble over about 160 characters at sentence boundaries, never mid-sentence', () => {
    const sentence = 'This sentence is exactly long enough to matter for the split rule here.';
    const long = Array.from({ length: 6 }, () => sentence).join(' ');
    const r = renderWhatsApp(long);
    expect(r.ok).toBe(true);
    expect(r.bubbles.length).toBeGreaterThan(1);
    for (const b of r.bubbles) {
      expect(b.text.length).toBeLessThanOrEqual(BUBBLE_MAX_CHARS);
      expect(b.text.endsWith('.')).toBe(true);
    }
    expect(r.bubbles.map((b) => b.text).join(' ')).toBe(long);
  });
  it('never ends a bubble on a short form such as "e.g." that the sentence carries on past', () => {
    const reply =
      'Yes we cover SE15 and most of south east London. For the shelves, could you send a photo of the wall and let me know roughly how many there are, e.g. two or three? Thanks.';
    const r = renderWhatsApp(reply);
    expect(r.ok).toBe(true);
    for (const b of r.bubbles) expect(b.text).not.toMatch(/\be\.g\.$/);
    expect(r.bubbles.map((b) => b.text).join(' ')).toBe(reply);
    const approx = `${'This sentence is long enough to push the bubble past its ceiling. '.repeat(2).trim()} It takes approx. 2 hrs and Mr. Patel can let me in.`;
    expect(renderWhatsApp(approx).bubbles.map((b) => b.text)).toContain(
      'It takes approx. 2 hrs and Mr. Patel can let me in.',
    );
    // A short form that does end its sentence still lets the next one start a bubble.
    const etc = `${'This sentence is long enough to push the bubble past its ceiling. '.repeat(2).trim()} Shelves, hooks, etc. Whereabouts are you?`;
    expect(
      renderWhatsApp(etc)
        .bubbles.map((b) => b.text)
        .at(-1),
    ).toBe('Shelves, hooks, etc. Whereabouts are you?');
  });
  it('never leaves a list number, "hrs." or "a.m." on the end of a bubble (round 22)', () => {
    const list =
      "Thanks Sam, that's really helpful and the photos are clear. Two quick things before Ben prices it:\n1. Is the tap a mixer or two separate taps?\n2. Is there an isolation valve under the sink you can reach?";
    const r = renderWhatsApp(list);
    expect(r.ok).toBe(true);
    expect(r.bubbles.map((b) => b.text)).toEqual([
      "Thanks Sam, that's really helpful and the photos are clear. Two quick things before Ben prices it:",
      '1. Is the tap a mixer or two separate taps?',
      '2. Is there an isolation valve under the sink you can reach?',
    ]);
    // A short list that fits one bubble keeps its items on their own lines.
    expect(
      renderWhatsApp('Two quick things:\n1. Is the tap a mixer?\n2. Could you send a photo?').bubbles.map(
        (b) => b.text,
      ),
    ).toEqual(['Two quick things:\n1. Is the tap a mixer?\n2. Could you send a photo?']);
    // The line after the last item stays on its own line: the sign-off never joins the list (live sweep).
    expect(
      renderWhatsApp(
        'Two quick things before Ben prices it:\n1. Is the tap a mixer or two separate taps?\n2. Is there an isolation valve under the sink?\nCheers',
      ).bubbles.map((b) => b.text),
    ).toEqual([
      'Two quick things before Ben prices it:\n1. Is the tap a mixer or two separate taps?\n2. Is there an isolation valve under the sink?\nCheers',
    ]);
    expect(
      renderWhatsApp(
        'Could you tell me:\n1. the size of the mirror\n2. what the wall is made of\nThanks',
      ).bubbles.map((b) => b.text),
    ).toEqual(['Could you tell me:\n1. the size of the mirror\n2. what the wall is made of\nThanks']);
    // A number ending a sentence is not a list item.
    expect(renderWhatsApp('Is that flat 2. Thanks.').bubbles.map((b) => b.text)).toEqual([
      'Is that flat 2. Thanks.',
    ]);
    const hours =
      'Lovely, thanks for the details about the fence panels and the posts along the back of the garden. Our hours are 8 a.m. to 5 p.m. on weekdays, and a visit takes about 2 hrs. at most. Could you make sure the side gate is unlocked?';
    const h = renderWhatsApp(hours);
    expect(h.ok).toBe(true);
    for (const b of h.bubbles) expect(b.text).not.toMatch(/(?:\b[ap]\.m|\bhrs|\b\d)\.$/);
    expect(h.bubbles.map((b) => b.text).join(' ')).toBe(hours);
  });
  it('returns the reply to the composer at the soft ceiling rather than sending a wall', () => {
    const r = renderWhatsApp(
      Array.from({ length: BUBBLE_CEILING + 1 }, (_, i) => `Bubble ${i}.`).join('\n\n'),
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('ceiling');
    expect(renderWhatsApp('   ').ok).toBe(false);
  });
  it("reflows the composer's own line breaks, and keeps a person's (asTyped)", () => {
    const words =
      'Morning Sam, two things:\n- replace the washer\n- check the isolator valve\n\nI will bring both.';
    const composed = renderWhatsApp(words);
    expect(composed.ok).toBe(true);
    // Folded, the list's hyphens would sit between words as dashes, which no customer text carries.
    expect(composed.bubbles.map((b) => b.text)).toEqual([
      'Morning Sam, two things: replace the washer, check the isolator valve',
      'I will bring both.',
    ]);

    const typed = renderWhatsApp(words, { asTyped: true });
    expect(typed.ok).toBe(true);
    expect(typed.bubbles.map((b) => b.text)).toEqual([
      'Morning Sam, two things:\n- replace the washer\n- check the isolator valve',
      'I will bring both.',
    ]);
  });
  it('keeps Ben\'s "Thanks / Ben" sign-off on two lines, so it never reads as the customer thanking Ben', () => {
    const line = "I'm sorry to hear that.\n\nThanks\nBen";
    expect(renderWhatsApp(line).bubbles.map((b) => b.text)).toEqual([
      "I'm sorry to hear that.",
      'Thanks\nBen',
    ]);
    expect(renderSms(line).bubbles[0]!.text).toBe("I'm sorry to hear that.\nThanks\nBen");
  });
  it("carries a closing reply's sign-off on its last bubble, outside the ceiling and the bubble width, on every channel", () => {
    const long =
      'The tap is a mixer, so the washer goes with it and I will bring one along with me on the day for you.';
    // The last bubble's words run close to the width; with the sign-off on them they are over it, and still one bubble.
    const last =
      "Cheers for all the details, Sam. That's all sorted then, I have everything I need about the tap and the shelves, so I'll put it all on one quote for you.";
    expect(last.length + '\nThanks\nBen'.length).toBeGreaterThan(BUBBLE_MAX_CHARS);
    const reply = `The shelves are fine to do the same visit.\n\n${long}\n\n${last}\nThanks\nBen`;
    const wa = renderWhatsApp(reply);
    expect(wa.ok).toBe(true);
    expect(wa.bubbles.map((b) => b.text)).toEqual([
      'The shelves are fine to do the same visit.',
      long,
      `${last}\nThanks\nBen`,
    ]);
    expect(renderSms(reply).bubbles[0]!.text).toBe(
      `The shelves are fine to do the same visit.\n${long}\n${last}\nThanks\nBen`,
    );
    expect(render('email', reply, { name: 'Sam Jones' }).bubbles[0]!.text).toBe(
      `Hi Sam,\n\nThe shelves are fine to do the same visit.\n\n${long}\n\n${last}\n\nThanks,\nBen\nHandy Services`,
    );
  });
  it('renders per channel: WhatsApp bubbles, SMS one message, email one letter with a greeting and a sign-off', () => {
    expect(render('whatsapp', 'Hi Sam.').ok).toBe(true);
    const sms = render('sms', 'Hi Sam.\n\nWhereabouts are you?');
    expect(sms.ok).toBe(true);
    expect(sms.bubbles).toEqual([{ text: 'Hi Sam.\nWhereabouts are you?', gapMs: 0 }]);
    const email = render('email', 'A leaking tap, no problem.\n\nWhereabouts are you?', {
      name: 'Sam Jones',
    });
    expect(email.ok).toBe(true);
    expect(email.bubbles).toHaveLength(1);
    expect(email.bubbles[0]!.text).toBe(
      'Hi Sam,\n\nA leaking tap, no problem.\n\nWhereabouts are you?\n\nThanks,\nBen\nHandy Services',
    );
  });
});

describe('shortenBriefFor', () => {
  it("quotes the refusing text's own encoding: GSM7 gets the GSM7 budget, one character outside it halves the budget", () => {
    const long = Array.from(
      { length: 8 },
      () => 'This sentence is long enough to push the message over two segments.',
    ).join(' ');
    const gsm7 = shortenBriefFor('sms', long, renderSms(long).bubbles);
    expect(gsm7).toMatchObject({
      channel: 'sms',
      ceiling: SMS_MAX_SEGMENTS,
      charBudget: GSM7_MULTI * SMS_MAX_SEGMENTS,
    });
    const ucs2Text = `${long} \u{1F44D}`;
    const ucs2 = shortenBriefFor('sms', ucs2Text, renderSms(ucs2Text).bubbles);
    expect(ucs2).toMatchObject({ channel: 'sms', charBudget: UCS2_MULTI * SMS_MAX_SEGMENTS });
    if (ucs2.channel === 'sms')
      expect(ucs2.charBudget).toBeLessThan(gsm7.channel === 'sms' ? gsm7.charBudget : 0);
    // The characters that cost the room are named, so the retry can drop them (round 25); a GSM7 text names none.
    expect(ucs2).toMatchObject({ wideChars: ['\u{1F44D}'] });
    expect(gsm7).toMatchObject({ wideChars: [] });
    const mixed = 'About 2\u00bd hrs, 1.2m \u00d7 30cm \u{1F44D} \u{1F44D}';
    expect(shortenBriefFor('sms', mixed, renderSms(mixed).bubbles)).toMatchObject({
      wideChars: ['\u00bd', '\u00d7', '\u{1F44D}'],
    });
  });
});

describe('a bulleted list the composer wrote (round 23)', () => {
  const texts = (r: { bubbles: { text: string }[] }) => r.bubbles.map((b) => b.text);

  it('goes out as one sentence of comma-joined items, with no hyphen as punctuation and the words after it a new sentence', () => {
    const reply =
      'Thanks for the photos. Could you send me:\n- a photo of the whole tap\n- the rough size of the cupboard\nCheers';
    const wa = renderWhatsApp(reply);
    const sms = render('sms', reply);
    expect(texts(wa)).toEqual([
      'Thanks for the photos. Could you send me: a photo of the whole tap, the rough size of the cupboard. Cheers',
    ]);
    expect(texts(sms)).toEqual([
      'Thanks for the photos. Could you send me: a photo of the whole tap, the rough size of the cupboard. Cheers',
    ]);
  });

  it('drops dot and star markers, keeps question items whole and leaves a lower-case run-on alone', () => {
    expect(
      texts(
        render(
          'sms',
          'No problem. Just a few bits:\n• the postcode\n• a photo of the door\n• roughly how wide it is',
        ),
      ),
    ).toEqual(['No problem. Just a few bits: the postcode, a photo of the door, roughly how wide it is']);
    expect(
      texts(
        renderWhatsApp(
          'Thanks Sam. A couple of questions:\n* Is the leak from the tap body or underneath?\n* How old is the tap?',
        ),
      ),
    ).toEqual([
      'Thanks Sam. A couple of questions: Is the leak from the tap body or underneath? How old is the tap?',
    ]);
    expect(
      texts(
        renderWhatsApp(
          'Great, that helps.\n- a photo of the fan\n- which room it is in\nand we will get it priced.',
        ),
      ),
    ).toEqual(['Great, that helps. a photo of the fan, which room it is in and we will get it priced.']);
  });

  it("leaves a person's own list as typed", () => {
    expect(texts(render('sms', 'Two things:\n- the washer\n- the valve', { asTyped: true }))).toEqual([
      'Two things:\n- the washer\n- the valve',
    ]);
  });
});

describe('countedBubbles', () => {
  it('measures a reply by its own bubbles: a "Thanks / Ben" bubble of its own is not one of them', () => {
    const bubbles = [
      { text: 'A leaking tap, no problem.', gapMs: 0 },
      { text: 'Whereabouts are you?', gapMs: 0 },
      { text: 'Thanks\nBen', gapMs: 0 },
    ];
    expect(countedBubbles(bubbles)).toBe(2);
    expect(countedBubbles([])).toBe(0);
    // A sign-off riding on a bubble's last line counts with that bubble.
    expect(countedBubbles([{ text: 'Sorted.\nThanks\nBen', gapMs: 0 }])).toBe(1);
  });
});

describe('renderEmail', () => {
  it('renders one letter with a greeting and a sign-off, and threads the reply on the inbound message', () => {
    const r = renderEmail('Thanks for the detail.\n\nWhereabouts are you?', { name: 'Sam Jones' });
    expect(r.ok).toBe(true);
    expect(r.bubbles).toEqual([
      {
        text: 'Hi Sam,\n\nThanks for the detail.\n\nWhereabouts are you?\n\nThanks,\nBen\nHandy Services',
        gapMs: 0,
      },
    ]);
    expect(renderEmail('x', {}).bubbles[0]!.text.startsWith('Hi there,')).toBe(true);
    expect(renderEmail('   ').ok).toBe(false);
    // A reply that already closes with Ben's "Thanks / Ben", as the four fixed lines do, gets the letter's sign-off once.
    expect(
      renderEmail("I'm sorry to hear that.\n\nThanks\nBen", { name: 'Sam Jones' }).bubbles[0]!.text,
    ).toBe("Hi Sam,\n\nI'm sorry to hear that.\n\nThanks,\nBen\nHandy Services");
    // A person's own words: the letter is his, so nothing is put around it and nothing is reflowed.
    const typed = renderEmail('Sam,\nThe part is £40 plus fitting.\nI can do Thursday.', {
      name: 'Sam Jones',
      asTyped: true,
    });
    expect(typed.bubbles).toEqual([
      { text: 'Sam,\nThe part is £40 plus fitting.\nI can do Thursday.', gapMs: 0 },
    ]);
    expect(renderEmail(' \n ', { asTyped: true }).ok).toBe(false);
  });

  /** Intent: approved piece 2, the desk's words that go by email carry none of WhatsApp's formatting. */
  it("takes WhatsApp's bold marks off a composed letter, keeping a size's asterisks and a person's own words", () => {
    const composed = renderEmail('Which *room* are the doors in?\n\nIs the timber 4*2 or 6*2?', {
      name: 'Sam Jones',
    });
    expect(composed.bubbles[0]!.text).toBe(
      'Hi Sam,\n\nWhich room are the doors in?\n\nIs the timber 4*2 or 6*2?\n\nThanks,\nBen\nHandy Services',
    );
    expect(renderEmail('Which *room* is it?', { asTyped: true }).bubbles[0]!.text).toBe(
      'Which *room* is it?',
    );
  });

  it('greets by the first name alone, and by nobody when there is no name', () => {
    expect(firstNameOf('Sam Jones')).toBe('Sam');
    expect(firstNameOf('  Sam  ')).toBe('Sam');
    expect(firstNameOf('')).toBeNull();
    expect(firstNameOf(null)).toBeNull();
  });
});
