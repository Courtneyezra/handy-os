/**
 * The safety emergencies read in code, and the fixed safety lines (ruling 256): each emergency kind
 * is found in a customer's words and an ordinary or merely urgent job is not; each line passes every
 * `send_message` guard; and the official emergency numbers and "now" are allowed in a safety line
 * only, never in a reply the model wrote. Invented words only.
 */
import { describe, expect, it } from 'vitest';
import {
  NATIONAL_GAS_EMERGENCY_NUMBER,
  SAFETY_LINES,
  isSafetyLine,
  type SafetyEmergencyKind,
} from '@handy-os/desk';
import { safetyEmergencyIn } from '../../router/case/belts';
import { runLeadTool } from './index';
import { configFor, leadCase, toolContext } from './test-case';

const send = (text: string) => {
  const ctx = toolContext();
  return runLeadTool('send_message', { text, template: null }, configFor('chat_scoping').tools, ctx);
};

describe('a safety emergency in the customer’s words', () => {
  it.each<[string, SafetyEmergencyKind]>([
    ["I can smell gas in the kitchen, it's quite strong", 'gas'],
    ['I think there is a gas leak by the cooker', 'gas'],
    ['The carbon monoxide alarm keeps going off in the hall', 'carbon_monoxide'],
    ['The socket is sparking in the lounge', 'electrical'],
    ["There's a burning smell from the fuse box", 'electrical'],
    ['There are bare wires hanging out of the wall where the light switch was, and they spark', 'electrical'],
    ['Water is pouring through the kitchen ceiling from upstairs', 'water'],
    ['Water is coming through the bathroom ceiling', 'water'],
    ['The kitchen is flooding, the pipe under the sink burst', 'water'],
    ['The bedroom ceiling is coming down after the leak', 'structural'],
    ['The garden wall is leaning over the path and about to fall', 'structural'],
    // The hold audit (28 Oct 2026): danger in words the belts used to leave to the model.
    ['smells like gas in the hallway', 'gas'],
    ['There was a whiff of gas when I came in', 'gas'],
    ['The plug socket is smoking', 'electrical'],
    ['My daughter got a shock off the light switch', 'electrical'],
    ['Part of the bathroom ceiling has fallen down', 'structural'],
    ['The garden wall is bulging and I think it might collapse onto the path', 'structural'],
    ['The tree has fallen on the shed and is leaning on the house', 'structural'],
    ['A pipe has burst in the loft', 'water'],
    ["I can't turn the stopcock and the water won't stop coming out of the pipe", 'water'],
    // Ruling 285: someone hurt.
    ['My son cut his hand on the broken glass in the back door, it needs boarding up', 'injury'],
    ['My husband fell off the ladder and hurt his back', 'injury'],
    ["The wall isn't going to fall but is leaning on the house", 'structural'],
    ["The wall isn't leaning on the house but could collapse", 'structural'],
    ["The wall isn't going to fall but might collapse and is leaning on the house", 'structural'],
    ["The leak won't stop and it's spreading across the floor", 'water'],
    ["The leak can't stop and it's spreading across the floor", 'water'],

    ["The fence isn't damaged but the tree could fall", 'structural'],
    ["I don't know what to do, the tree is leaning on the house", 'structural'],
    ["The fence isn't going to fall but the wall might collapse", 'structural'],
    ['There is no burst pipe here but a pipe has burst upstairs', 'water'],
    ["I haven't checked upstairs but the water won't stop", 'water'],
    ['There is no water that cannot stop but I cannot stop the leak', 'water'],
    ['I never got a shock from the switch but she got a shock off the socket', 'electrical'],
    ['There is no whiff of gas', 'gas'],

    ["He hasn't moved since he fell off the ladder", 'injury'],
    ["I don't know what to do, my son cut his hand", 'injury'],
    ['The fence blew down but my son was badly hurt', 'injury'],
    ['My son cut his hand', 'injury'],
    ['he is badly hurt', 'injury'],
    ['Nobody was seriously injured but my son cut his hand', 'injury'],
    ['Nobody has been hurt; he is badly hurt', 'injury'],
    ["He wasn't badly hurt before he fell off the ladder", 'injury'],
  ])('%s: %s', (text, kind) => {
    expect(safetyEmergencyIn(text)?.kind).toBe(kind);
  });

  it.each([
    'My kitchen tap drips all the time. NG9 2AB',
    "I'm locked out, the front door latch has jammed and I'm outside with the kids",
    'Need a boiler service and a shelf putting up in the kitchen',
    'Two fence panels came down in the wind last night',
    'The back door will not lock properly',
    'We have no hot water since this morning',
    'The bathroom tap water will not stop dripping',
    'The toilet keeps running and the water will not stop running',
    'The stopcock will not turn, can you replace it?',
    'The radiators need bleeding, the top is cold',
    'The fence blew over last night but no one got hurt',
    'The leak will not stop dripping',
    'The leak cannot stop running',
    "The leak won't stop trickling",

    "The fence isn't going to fall, it just needs a panel replacing",
    'The tree is not leaning on the house',
    'There is no burst pipe',
    "There isn't water that won't stop",
    'I never got a shock from the switch',

    'The fence blew down, but nobody has been hurt',
    'Nobody was seriously injured',
    'no one got hurt',
    "he isn't hurt",
    'noone has been hurt',
    "he wasn't badly hurt",
    'he was not seriously injured',
    'Nobody has been bleeding',
  ])('none in an ordinary or merely urgent job: %s', (text) => {
    expect(safetyEmergencyIn(text)).toBeNull();
  });
});

describe('the fixed safety lines', () => {
  it.each(Object.entries(SAFETY_LINES))(
    'the %s line passes every send_message guard',
    async (_kind, line) => {
      const call = await send(line);
      expect(call.refused).toBeUndefined();
      expect(call.result).toEqual({ staged: 'reply', bubbles: 1, questions: 0 });
    },
  );

  it('gives the National Gas Emergency number for gas and carbon monoxide, and says act now', () => {
    for (const kind of ['gas', 'carbon_monoxide'] as const) {
      expect(SAFETY_LINES[kind]).toContain(NATIONAL_GAS_EMERGENCY_NUMBER);
      expect(SAFETY_LINES[kind]).toMatch(/\bnow\b/);
    }
  });

  it('allows the emergency number and "now" in a safety line only, never in the model’s own words', async () => {
    expect(isSafetyLine(`${SAFETY_LINES.gas}  `)).toBe(true);
    const own = [
      `Please leave the house and call the National Gas Emergency line on ${NATIONAL_GAS_EMERGENCY_NUMBER}. I've let Ben know.`,
      `${SAFETY_LINES.gas} Ring the handyman on 07700 900123.`,
      `${SAFETY_LINES.water} Is it still coming through?`,
    ];
    expect((await send(own[0]!)).refused).toMatch(/phone number or an email/);
    expect((await send(own[1]!)).refused).toMatch(/phone number or an email/);
    expect(isSafetyLine(own[2]!)).toBe(false);
    expect((await send('Please leave the house now and I will let Ben know.')).refused).toMatch(
      /"now" is a date or time the diary did not give/,
    );
  });

  it('is still refused where every reply is: a person holds the thread, or the window is shut', async () => {
    const tools = configFor('chat_scoping').tools;
    const held = toolContext(leadCase({ humanHoldsThread: true }));
    const shut = toolContext(leadCase({ window: { open: false } }));
    expect(
      (await runLeadTool('send_message', { text: SAFETY_LINES.gas, template: null }, tools, held)).refused,
    ).toMatch(/a person holds this thread/);
    expect(
      (await runLeadTool('send_message', { text: SAFETY_LINES.gas, template: null }, tools, shut)).refused,
    ).toMatch(/window is shut/);
  });
});
