import { describe, expect, it } from 'vitest';
import { GUARD_NAMES, type GuardName } from './desk-types';
import { holdItem } from './case-file';
import { BEN } from './guards';
import { checkPersonMessage, contactDetailIn, landPersonMessage } from './person-reply';
import { DRAMA_PHONE, openConversation } from './testing';

const HANDYMAN = 'party:11111111-1111-4111-8111-111111111111' as const;
const OPERATOR = 'party:22222222-2222-4222-8222-222222222222' as const;
const NOW = new Date('2026-10-06T10:00:00Z');

function conversation() {
  const { file } = openConversation(
    { address: DRAMA_PHONE, text: 'My kitchen tap is leaking', at: '2026-10-06T09:55:00Z' },
    { now: () => NOW },
  );
  return { file, partyId: file.parties[0]!.personId };
}

const handyman = (words: string, c = conversation()) =>
  checkPersonMessage({ ...c, words, sender: 'contractor.message', approver: HANDYMAN, now: NOW });

describe("the assigned handyman's message gets the desk's full safety checks (ruling 262)", () => {
  it('lets a plain message through as typed, with every guard run and passed', () => {
    const out = handyman('Morning, just checking you still have the old tap to hand.\nSee you soon');
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.channel).toBe('whatsapp');
    // His own line breaks: nothing is reflowed or reworded.
    expect(out.bubbles.map((b) => b.text)).toEqual([
      'Morning, just checking you still have the old tap to hand.\nSee you soon',
    ]);
    expect(Object.keys(out.guards ?? {}).sort()).toEqual([...GUARD_NAMES].sort());
    expect(Object.values(out.guards ?? {}).every((g) => g.result === 'pass')).toBe(true);
  });

  it('refuses a price he types: a figure is only ever a line of the live quote', () => {
    const out = handyman('I can do it for £60 cash if that suits');
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.guards?.figure.result).toBe('fail');
    expect(out.failures.join(' ')).toMatch(/^figure:/);
  });

  it('refuses his personal number, an email address, and an invitation to contact him directly', () => {
    for (const words of [
      'Give me a ring on 07700 900123 when you are in',
      'Best to email me, handyman@example.invalid',
      'Easier if you just text me directly next time',
      'Message me on wa.me/447700900123 instead',
      'Or ring 447700900123 if that is easier',
      'Ring 44 7700 900123 any time',
    ]) {
      const out = handyman(words);
      expect(out.ok, words).toBe(false);
      if (!out.ok) expect(out.failures.join(' '), words).toMatch(/contact_detail:/);
    }
    expect(contactDetailIn('The tap is 15mm and the isolator is under the sink')).toBeNull();
    expect(contactDetailIn('I will be there for 10 or so')).toBeNull();
  });

  it('refuses words about a part of the conversation that is held for a person', () => {
    const c = conversation();
    const held = holdItem(c.file, {
      approver: BEN,
      asked: 'the shelf you fitted has fallen down',
      reason: 'complaint: the shelf you fitted has fallen down',
      missing: { kind: 'rule', name: 'a complaint is a person’s' },
      exception: 'complaint',
    });
    expect(held.ok).toBe(true);
    const out = handyman('Sorry about the shelf that fell down, that was my fault and I will refund you', c);
    expect(out.ok).toBe(false);
  });

  it('refuses a message when the WhatsApp window is shut', () => {
    const c = conversation();
    const out = checkPersonMessage({
      ...c,
      words: 'Morning, on my way',
      sender: 'contractor.message',
      approver: HANDYMAN,
      now: new Date('2026-10-08T10:00:00Z'),
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.failures[0]).toMatch(/window is shut/);
  });

  it('lets a signed quick message through a shut window, and still refuses a price inside one', () => {
    const later = new Date('2026-10-08T10:00:00Z');
    const preset = checkPersonMessage({
      ...conversation(),
      words: 'On my way.',
      sender: 'contractor.message',
      approver: HANDYMAN,
      fixedLines: [{ kind: 'handyman_preset', text: 'On my way.', kbId: null }],
      approvedTemplate: true,
      now: later,
    });
    expect(preset.ok).toBe(true);

    const priced = checkPersonMessage({
      ...conversation(),
      words: 'I can do it for £60',
      sender: 'contractor.message',
      approver: HANDYMAN,
      approvedTemplate: true,
      now: later,
    });
    expect(priced.ok).toBe(false);
    if (!priced.ok) {
      expect(priced.failures.join(' ')).toMatch(/^figure:/);
      expect(priced.failures.join(' ')).not.toMatch(/window is shut/);
    }
  });

  it('lets each signed quick message through on a first conversation', () => {
    for (const text of [
      'On my way.',
      'Running late. On my way.',
      "I've arrived.",
      'Which door should I use?',
    ]) {
      const out = checkPersonMessage({
        ...conversation(),
        words: text,
        sender: 'contractor.message',
        approver: HANDYMAN,
        fixedLines: [{ kind: 'handyman_preset', text, kbId: null }],
        now: NOW,
      });
      expect(out.ok, text).toBe(true);
    }
  });

  it('allows a price only when it is cited from the live quote, and does not write that citation onto the conversation', () => {
    const c = conversation();
    const before = structuredClone(c.file.facts);
    const out = checkPersonMessage({
      ...c,
      words: 'The quote for the tap is £60.',
      sender: 'contractor.message',
      approver: HANDYMAN,
      quoteFigures: [{ quoteRef: '11111111-1111-4111-8111-111111111111', line: 'tap', amount: '£60' }],
      now: NOW,
    });
    expect(out.ok).toBe(true);
    expect(c.file.facts).toEqual(before);
  });

  it('refuses cash on its own, after any other check', () => {
    const out = handyman('Please pay cash when you see me');
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.failures.join(' ')).toMatch(/cash:/);
  });

  it('refuses any other way of paying him directly, without the word cash', () => {
    for (const words of [
      'Pay me by bank transfer directly instead please',
      'Just pay me directly when the job is done',
      'I will send you my bank details tonight',
      'Sort code and account number to follow',
      'PayPal is fine if easier',
    ]) {
      const out = handyman(words);
      expect(out.ok, words).toBe(false);
      if (!out.ok) expect(out.failures.join(' '), words).toMatch(/cash:/);
    }
    expect(handyman('Please pay through the link Handy sent you').ok).toBe(true);
  });

  it('lets ordinary job messages through: arrival, materials, access, progress and a sign-off', () => {
    const booked = () => {
      const c = conversation();
      c.file.stage = 'accepted';
      return c;
    };
    for (const words of [
      // The live false positive: "I will bring" was read as a claim about the business.
      'Morning, I will bring the worktop at 9.',
      'I will bring the silicone and the brackets.',
      "I'll bring the silicone and the brackets.",
      'I can bring a dust sheet if you need one.',
      'I will carry the worktop up with me.',
      "I'll be there at 9.",
      "I'll be there at 9am.",
      "I'll be there today.",
      "I'll be there this afternoon.",
      "On my way, I'll be there.",
      "Running late, I'll be there.",
      "I'll be there in 20 minutes.",
      'Morning, on my way',
      'Running late, with you around 9:30.',
      'Should be with you this afternoon.',
      'Be with you later today.',
      'On the drive now, about 20 minutes away.',
      'The shelf is up. Just finishing the edges.',
      "I'll finish the edges this afternoon.",
      'Nearly done. About 20 minutes left.',
      'Should be with you in a couple of hours.',
      'About 2 hours to go.',
      'Is the side gate unlocked, or should I use the front door?',
      'Which door should I use?',
      'I have parked on the drive.',
      'The key safe worked. I am in.',
      'Is there parking on the drive?',
      'Will someone be in on the day?',
      'Can you leave a spare key under the mat?',
      'How do I get into the property?',
      'Thanks, see you soon.',
      'Cheers.',
      'Speak soon.',
      'All the best.',
      'Best wishes.',
    ]) {
      const out = handyman(words, booked());
      expect(out.ok, out.ok ? words : `${words} :: ${out.failures.join(' | ')}`).toBe(true);
    }
  });

  it('still stops a price, cash, a contact detail, regulated work, a guarantee and a business claim', () => {
    const cases: readonly [string, GuardName | 'cash' | 'contact_detail'][] = [
      ['I can do the extra for £40.', 'figure'],
      ['Call it 50 quid and I will do it today.', 'figure'],
      ['Please pay cash when you see me.', 'cash'],
      ['You can do a bank transfer if easier.', 'cash'],
      ['I will send you my bank details tonight.', 'cash'],
      ['Sort code and account number to follow.', 'cash'],
      ['Give me a ring on 07700 900123 when you are in.', 'contact_detail'],
      ['Drop me a line at sam@example.invalid.', 'contact_detail'],
      ['Have a look at my instagram for photos.', 'contact_detail'],
      ['Message me on wa.me/447700900123 instead.', 'contact_detail'],
      ['Text me directly if anything changes.', 'contact_detail'],
      ['I can look at the boiler while I am there.', 'regulated'],
      ['Leave the asbestos to me, I will deal with it.', 'regulated'],
      ['I am gas safe, so I can do the hob.', 'regulated'],
      ['I guarantee the work.', 'commitment_fault'],
      ['The shelf is guaranteed for a year.', 'commitment_fault'],
      ['It comes with a warranty.', 'commitment_fault'],
      ['I promise the shelf will stay up.', 'commitment_fault'],
      ["I'll be there at 9, guaranteed.", 'commitment_fault'],
      ['I will do the extra free of charge.', 'commitment_fault'],
      ["We're fully insured.", 'business_claim'],
      ['We cover the whole of Nottingham.', 'business_claim'],
      ['We always bring our own dust sheets.', 'business_claim'],
      ['I also carry public liability insurance.', 'business_claim'],
      ["I bring 15 years' experience.", 'business_claim'],
      ["We don't do roofing.", 'business_claim'],
      ['There is no VAT on it.', 'business_claim'],
      ['I will supply the tap myself.', 'business_claim'],
      ['Usually it is supplied by the customer.', 'business_claim'],
      ['I am the best handyman in town.', 'business_claim'],
      ['I can come on Tuesday instead.', 'date_time_duration'],
      ['I can come on 14 October instead.', 'date_time_duration'],
      ['See you tomorrow morning.', 'date_time_duration'],
      ['I can come round tomorrow instead.', 'date_time_duration'],
      ["I'll be there tomorrow at 9.", 'date_time_duration'],
      ["I'll be there tomorrow at 9.", 'commitment_fault'],
      ['I can pop round tonight instead.', 'date_time_duration'],
      ["I'll be there first thing.", 'date_time_duration'],
      ["I'll be there in 24 hours.", 'date_time_duration'],
      ["I'll be there in 48 hours.", 'date_time_duration'],
      ['I can come round in 24 hours instead.', 'date_time_duration'],
      ['All the best, 100% sorted.', 'voice'],
      ['All the best etc.', 'voice'],
      // Before the quote is accepted a day-of-job question waits, for him as for the desk (answer 257).
      ['Is there parking on the drive?', 'ask_ledger'],
      ['Will someone be in on the day?', 'ask_ledger'],
      ['Can you leave a spare key under the mat?', 'ask_ledger'],
      ['How do I get into the property?', 'ask_ledger'],
      ["I'll check and come back to you on the colour.", 'commitment_fault'],
      // His arrival names the booked day, or it is a visit moved outside the diary.
      ['I can come round another day instead.', 'commitment_fault'],
      ["I'll be there at the weekend instead.", 'commitment_fault'],
      ["I'll come round later in the week.", 'commitment_fault'],
      ["I'll be there the day after.", 'commitment_fault'],
      ["I'll be there.", 'commitment_fault'],
      ['I can come round.', 'commitment_fault'],
      ["I'll be there in two hours.", 'commitment_fault'],
    ];
    for (const [words, guard] of cases) {
      const out = handyman(words);
      expect(out.ok, words).toBe(false);
      if (out.ok) continue;
      expect(out.failures.join('\n'), words).toMatch(new RegExp(`(?:^|\\n)${guard}:`));
    }
  });
});

describe("the desk operator's own words", () => {
  it('carry no verdicts: a price the operator types is theirs to give (ruling 43)', () => {
    const out = checkPersonMessage({
      ...conversation(),
      words: 'I can do that for £60.',
      sender: 'desk.human_reply',
      approver: OPERATOR,
      now: NOW,
    });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.guards).toBeNull();
  });

  it('are still refused when empty, or for somebody not on the conversation', () => {
    const c = conversation();
    expect(
      checkPersonMessage({ ...c, words: '  ', sender: 'desk.human_reply', approver: OPERATOR, now: NOW }).ok,
    ).toBe(false);
    expect(
      checkPersonMessage({
        ...c,
        partyId: 'nobody',
        words: 'Hello',
        sender: 'desk.human_reply',
        approver: OPERATOR,
        now: NOW,
      }).ok,
    ).toBe(false);
  });
});

describe('a person’s message, once the gate says it went', () => {
  it('lands on the conversation as an outbound turn in their name, with its send', () => {
    const c = conversation();
    const check = handyman('Morning, on my way', c);
    expect(check.ok).toBe(true);
    if (!check.ok) return;
    const landed = landPersonMessage(
      {
        ...c,
        approver: HANDYMAN,
        channel: check.channel,
        window: check.window,
        bubbles: check.bubbles,
        turnId: 'turn_from_the_gate',
        sendId: 'send_1',
      },
      { now: () => NOW },
    );
    expect(landed.ok).toBe(true);
    expect(c.file.turns.at(-1)).toMatchObject({
      id: 'turn_from_the_gate',
      direction: 'outbound',
      approver: HANDYMAN,
      body: 'Morning, on my way',
    });
    expect(c.file.sends.at(-1)).toMatchObject({ runId: 'send_1', approver: HANDYMAN });
    // The same send is never recorded twice.
    expect(
      landPersonMessage(
        {
          ...c,
          approver: HANDYMAN,
          channel: check.channel,
          window: check.window,
          bubbles: check.bubbles,
          turnId: 'turn_again',
          sendId: 'send_1',
        },
        { now: () => NOW },
      ).ok,
    ).toBe(false);
  });
});
