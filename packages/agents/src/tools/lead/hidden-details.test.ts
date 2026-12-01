import { jobFieldKey } from '@handy-os/domain';
import { describe, expect, it } from 'vitest';
import { configFor, leadCase, thread } from './test-case';
import { hiddenDetailsOf, hiddenDetailsOpen } from './hidden-details';
import { renderCase } from '../../turn/prompt';

const tap = (lines: Parameters<typeof thread>, fields: Record<string, unknown> = {}) =>
  leadCase({
    thread: thread(...lines),
    brief: {
      category: 'tap_replacement',
      fields: {
        job_type: { value: 'replace kitchen tap', confidence: 0.95, evidence: 1 },
        tap_type: { value: 'mixer', confidence: 0.95, evidence: 1 },
        under_sink_access: { value: true, confidence: 0.95, evidence: 1 },
        ...fields,
      },
      questions: [],
    },
  });

// The captain, 30 Oct 2026 ("for 4 are these hard coded questions?"): the hidden detail is a named
// optional field, so code knows whether it was asked, said or recorded.
describe('the hidden price detail', () => {
  it('is open until it is asked, said or recorded', () => {
    const fresh = tap([['customer', 'I need a new kitchen mixer tap, plenty of room under the sink']]);
    expect(hiddenDetailsOpen(fresh).map((d) => d.field.key)).toEqual(['isolation_valve']);

    const asked = tap([
      ['customer', 'I need a new kitchen mixer tap, plenty of room under the sink'],
      ['agent', 'Is there a working isolation valve under the sink?'],
    ]);
    expect(hiddenDetailsOf(asked)[0]).toMatchObject({ askedIn: 2, said: false });
    expect(hiddenDetailsOpen(asked)).toEqual([]);

    const said = tap([
      ['agent', 'Does the stop tap under the sink work?'],
      ['customer', 'It works fine'],
    ]);
    said.settledQuestions = ['q1.1'];
    expect(hiddenDetailsOf(said)[0]?.said).toBe(true);
    expect(hiddenDetailsOpen(said)).toEqual([]);

    const recorded = tap([['customer', 'New mixer tap please']], {
      isolation_valve: { value: 'not known', confidence: 0.9, evidence: 1 },
    });
    expect(hiddenDetailsOpen(recorded)).toEqual([]);
  });

  it('is asked once per job on a list, and only for the jobs it applies to', () => {
    const jobs = 'fit doorbell; hang mirror; replace toilet seat';
    const c = leadCase({
      thread: thread(['customer', 'Can you fit a doorbell, hang a mirror and replace a toilet seat?']),
      brief: {
        category: 'odd_jobs',
        fields: { job_type: { value: jobs, confidence: 0.95, evidence: 1 } },
        questions: [],
      },
    });
    expect(hiddenDetailsOpen(c).map((d) => [d.position, d.field.key])).toEqual([
      [1, jobFieldKey('power_supply', 'fit doorbell')],
      [2, jobFieldKey('wall_type', 'hang mirror')],
    ]);
    c.thread.push({ n: 2, from: 'agent', text: 'Is the doorbell wired or battery?', at: null, media: [] });
    expect(hiddenDetailsOpen(c).map((d) => d.position)).toEqual([2]);
  });

  // The captain, 5 Nov 2026: a curtain pole goes up at a window, on an outside wall that is nearly
  // always solid, so the wall is assumed and not asked about (taxonomy version 8).
  it('leaves a curtain pole’s wall alone until the customer’s own words put it in doubt', () => {
    const poles = (...lines: Parameters<typeof thread>) =>
      leadCase({
        thread: thread(...lines),
        brief: {
          category: 'curtain_poles',
          fields: {
            job_type: { value: 'fit curtain poles', confidence: 0.95, evidence: 1 },
            pole_count: { value: 3, confidence: 0.95, evidence: 1 },
            customer_supplies_poles: { value: true, confidence: 0.95, evidence: 1 },
          },
          questions: [],
        },
      });
    const plain = poles([
      'customer',
      'I have 3 large windows I want curtain poles fitting on, I have the poles',
    ]);
    expect(hiddenDetailsOf(plain)).toEqual([]);
    expect(hiddenDetailsOpen(plain)).toEqual([]);
    const text = renderCase(plain, 'inbound', configFor('chat_scoping'));
    expect(text).toContain('No hidden detail is left to ask about.');
    expect(text).toContain(
      'wall_type: Plasterboard, brick or block above the window; evidence answer; assumed, never asked',
    );

    for (const words of [
      'One of the windows is on a stud wall I think',
      'The bedroom one is a partition wall',
      'Not sure if it is plasterboard above the window',
    ]) {
      const doubt = poles(
        ['customer', 'I have 3 curtain poles to put up'],
        ['agent', 'No worries.'],
        ['customer', words],
      );
      expect(
        hiddenDetailsOpen(doubt).map((d) => d.field.key),
        words,
      ).toEqual(['wall_type']);
    }
    // Our own words never put it in doubt.
    const ours = poles(['customer', 'I have 3 curtain poles to put up'], ['agent', 'Is it a stud wall?']);
    expect(hiddenDetailsOf(ours)).toEqual([]);
  });

  it('attributes wall doubts to the pole job on a list', () => {
    const c = leadCase({
      thread: thread(['customer', 'The wardrobe sits beside a stud partition.']),
      brief: {
        category: 'odd_jobs',
        fields: {
          job_type: { value: 'assemble wardrobe; fit curtain pole', confidence: 0.95, evidence: 1 },
        },
        questions: [],
      },
    });
    expect(hiddenDetailsOpen(c).some((d) => d.position === 2)).toBe(false);
    c.thread = thread(['customer', 'The curtain pole is on a stud partition.']);
    expect(hiddenDetailsOpen(c).some((d) => d.position === 2)).toBe(true);
    c.thread = thread(['customer', 'It is plasterboard.']);
    expect(hiddenDetailsOpen(c).some((d) => d.position === 2)).toBe(false);
  });

  it.each(['agent', 'customer', 'call', 'ben'] as const)(
    'keeps same-type jobs separate for %s evidence',
    (from) => {
      const c = leadCase({
        thread: thread([
          from,
          from === 'agent'
            ? 'Does the kitchen tap have an isolation valve?'
            : 'The kitchen tap has a working isolation valve.',
        ]),
        brief: {
          category: 'odd_jobs',
          fields: {
            job_type: { value: 'replace kitchen tap; replace bathroom tap', confidence: 0.95, evidence: 1 },
          },
          questions: [],
        },
      });
      if (from !== 'agent') {
        c.brief.fields[jobFieldKey('isolation_valve', 'replace kitchen tap')] = {
          value: true,
          confidence: 0.95,
          evidence: 1,
        };
      }
      expect(hiddenDetailsOpen(c).map((d) => d.position)).toEqual([2]);
      delete c.brief.fields[jobFieldKey('isolation_valve', 'replace kitchen tap')];
      c.thread = thread([from, 'Is there an isolation valve?']);
      expect(hiddenDetailsOpen(c).map((d) => d.position)).toEqual([1, 2]);
    },
  );

  it.each([
    'replace leaking radiator valve',
    'hang mirror on wall',
    'paint bedroom with new finish',
    'fit wired or battery doorbell',
    'repair fire door',
  ])('keeps a topic mention open: %s', (job) => {
    const c = leadCase({
      thread: thread(['customer', job]),
      brief: {
        category: 'odd_jobs',
        fields: {
          job_type: { value: job, confidence: 0.95, evidence: 1 },
        },
        questions: [],
      },
    });
    expect(hiddenDetailsOf(c).length).toBeGreaterThan(0);
    expect(hiddenDetailsOf(c).every((d) => !d.said)).toBe(true);
    expect(hiddenDetailsOpen(c).length).toBeGreaterThan(0);
  });

  it('is named to the lead once scoping needs nothing more, and dropped once asked', () => {
    const line = (c: ReturnType<typeof tap>) => renderCase(c, 'inbound', configFor('chat_scoping'));
    expect(line(tap([['customer', 'New mixer tap please']]))).toMatch(
      /ask once about the hidden detail the price turns on, unless their latest message already says it: isolation_valve/,
    );
    expect(
      line(
        tap([
          ['customer', 'New mixer tap please'],
          ['agent', 'Is there an isolation valve under the sink?'],
          ['customer', 'No idea'],
        ]),
      ),
    ).toMatch(/Scoping still needs: nothing the gate asks for\. No hidden detail is left to ask about\./);
  });
});

// The founder, 26 Nov 2026: a bath panel job (a frame and an MDF panel) was asked whether the bath's
// water supply had a working isolation valve. A category's questions are asked only of work in scope.
describe('a small job that is not work on the water', () => {
  const odd = (job: string) =>
    leadCase({
      thread: thread(['customer', job]),
      brief: {
        category: 'odd_jobs',
        fields: { job_type: { value: job, confidence: 0.95, evidence: 1 } },
        questions: [],
      },
    });

  const valve = (job: string) =>
    hiddenDetailsOpen(odd(job)).some((d) => d.field.key.startsWith('isolation_valve'));

  it.each(['fit a new bath panel', 'box in the bath side', 'replace the shower screen'])(
    'has no water valve to ask about: %s',
    (job) => {
      expect(valve(job)).toBe(false);
    },
  );

  it.each(['replace the bath taps', 'fix a leaking shower'])(
    'still asks it of work on the water: %s',
    (job) => {
      expect(valve(job)).toBe(true);
    },
  );
});
