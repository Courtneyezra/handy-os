/** A required next action cannot disappear behind a nonempty empathy bubble. */
import { describe, expect, it } from 'vitest';
import { recordedScope } from '@handy-os/desk';
import { DRAMA_PHONE } from '@handy-os/desk/testing';
import { boundedScope, StubDoor, composerWrites, routerReading, scopingReading } from './testing';

const sympathy = 'Sorry to hear about the dip, that sounds annoying!';
const question = "Sorry to hear about the dip. What's the full postcode for the job?";

function door(replies: string[]) {
  return new StubDoor({
    models: {
      router: () => routerReading(),
      specialist: () =>
        scopingReading({
          facts: [
            { key: 'job_type', value: 'bed frame repair and dripping tap' },
            { key: 'job_detail', value: 'Metal support bar partially snapped, causing a dip; tap dripping' },
          ],
          assessment: {
            ...boundedScope,
            decision: 'ask_one_question',
            unknowns: [{ key: 'postcode', detail: 'full postcode', affects: ['price'] }],
          },
          answeredSubjects: ['job'],
        }),
      composer: ({ n }) => composerWrites(replies[n - 1] ?? replies.at(-1)!),
    },
  });
}

describe('required scoping question completeness', () => {
  it('retries sympathy-only once and sends the required postcode ask', async () => {
    const d = door([sympathy, question]);
    const out = await d.message({
      from: DRAMA_PHONE,
      text: 'The bed support bar is partially snapped and the tap drips. Can you assess and fix them?',
    });
    expect(recordedScope(out.file)?.assessment.decision).toBe('ask_one_question');
    expect(out.file.job.location).toBeNull();
    expect(out.result.composerCalls).toBe(2);
    expect(out.result.delivered).toBe(true);
    expect(out.received.join(' ')).toContain('full postcode');
    expect(d.gate.sent).toHaveLength(1);
    expect(d.models.calls.filter((call) => call.role === 'composer')[1]!.user).toMatch(/required.*postcode/i);
  });

  it.each([
    'Could you send your full postcode rather than just the outward code?',
    'Instead of just the outward code, could you send your full postcode?',
  ])('sends the full-postcode clarification intact: %s', async (reply) => {
    const d = door([reply]);
    const out = await d.message({
      from: DRAMA_PHONE,
      text: 'The bed support bar is partially snapped and the tap drips. Can you assess and fix them?',
    });
    expect(out.result.composerCalls).toBe(1);
    expect(out.result.delivered).toBe(true);
    expect(out.received.join(' ')).toContain(reply);
    expect(d.gate.sent).toHaveLength(1);
  });

  it('does not trim away a required ask at the end of a reply refused for length', async () => {
    const long = `${'Thanks for describing the bed and the tap. '.repeat(12)}What's the full postcode for the job?`;
    const d = door([long]);
    const out = await d.message({
      from: DRAMA_PHONE,
      text: 'The bed support bar is partially snapped and the tap drips. Can you assess and fix them?',
    });
    expect(out.result.decision).toBe('hold');
    expect(d.gate.asked).toEqual([]);
  });

  it.each([
    sympathy,
    'Could you send a photo?',
    'Is it a mixer tap?',
    'Which area are you in?',
    'Could you send your outward postcode?',
  ])('holds for Ben without sending an incomplete reply after two attempts: %s', async (reply) => {
    const d = door([reply]);
    const out = await d.message({
      from: DRAMA_PHONE,
      text: 'The bed support bar is partially snapped and the tap drips. Can you assess and fix them?',
    });
    expect(out.result.composerCalls).toBe(2);
    expect(out.result.decision).toBe('hold');
    expect(out.received).toEqual([]);
    expect(d.gate.asked).toEqual([]);
    expect(
      out.file.held.some((item) => item.failures?.some((failure) => /required.*postcode/i.test(failure))),
    ).toBe(true);
  });
});
