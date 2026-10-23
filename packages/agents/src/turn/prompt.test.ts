/**
 * What the lead agent is told about its voice (captain's bench, 22 Oct 2026: "Tone feels off and not
 * like a local nottingham handyman ... Messaging speaks from nor ben or the handyman allocated ...
 * no images or videos have been asked for"). The words themselves are judged on the bench; these
 * prove the rules are in the prompt.
 */
import { describe, expect, it } from 'vitest';
import { LEAD_SYSTEM } from './prompt';

describe('the lead agent’s system prompt', () => {
  it('writes as Ben in his first person, never about Ben or as a faceless business (ruling 89)', () => {
    expect(LEAD_SYSTEM).toMatch(/you write as Ben, who runs it, in his own first person/);
    expect(LEAD_SYSTEM).toMatch(/I'll give you a ring/);
    expect(LEAD_SYSTEM).toMatch(/Never talk about Ben in the third person \("Ben will call"/);
    expect(LEAD_SYSTEM).toMatch(/never sound like a faceless business/);
    // No instruction left telling it to speak of Ben, or of the handyman pricing, in the third person.
    expect(LEAD_SYSTEM).not.toMatch(/say Ben will|tell the customer Ben will/);
    expect(LEAD_SYSTEM).not.toMatch(/say the handyman prices it/);
  });

  it('sets the tone of a local Nottingham handyman texting, with no example exchanges (ruling 161)', () => {
    expect(LEAD_SYSTEM).toMatch(/a friendly local Nottingham handyman, not a company/);
    expect(LEAD_SYSTEM).toMatch(/"No worries", "Lovely" or "Cheers"/);
    expect(LEAD_SYSTEM).toMatch(/no forced slang or dialect, no office or process language/);
    expect(LEAD_SYSTEM).not.toMatch(/Customer:|Ben:/);
  });

  it('writes up to three short bubbles, the call offer one of its own (ruling 2)', () => {
    expect(LEAD_SYSTEM).toMatch(/one to three bubbles with a blank line between them/);
    expect(LEAD_SYSTEM).toMatch(/one idea in one or two short sentences/);
    expect(LEAD_SYSTEM).toMatch(/The call offer is a bubble of its own, last/);
  });

  it('asks once for a photo or a short video, and never insists (rulings 3, 19)', () => {
    expect(LEAD_SYSTEM).toMatch(/ask once for a photo or a short video of the spot/);
    expect(LEAD_SYSTEM).toMatch(/hesitate or say no, never ask again or insist/);
    expect(LEAD_SYSTEM).toMatch(/acknowledge it once and then wait for them/);
  });
});
