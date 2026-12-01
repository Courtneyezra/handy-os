/**
 * The questions the agent asked that wait on the customer (`questions.ts`): what was asked, what a
 * reply answers, what a reminder is, and the guards that read them in `send_message`, `transition`
 * and `update_brief`.
 */
import { APPROVED_TEMPLATES, GATE_TAXONOMY } from '@handy-os/contracts';
import { gate, jobFieldKey } from '@handy-os/domain';
import { describe, expect, it } from 'vitest';
import {
  letGoQuestions,
  questionAfterPostcode,
  runLeadTool,
  scopingStillNeeded,
  unansweredQuestions,
} from '.';
import { askParts, sameAsk } from './questions';
import { configFor, leadCase, thread, toolContext } from './test-case';
import type { LeadBrief, LeadCase } from './types';

const ALL = configFor('chat_scoping').tools;
const odd = (jobs: string): LeadBrief => ({
  category: 'odd_jobs',
  fields: { job_type: { value: jobs, confidence: 0.95, evidence: 3 } },
  questions: [],
});
const open = (c: Partial<LeadCase>) => unansweredQuestions(leadCase(c)).map((q) => q.text);

/** The captain's bench, 22 Oct 2026, up to the message the agent answered with "the quote will follow". */
const bench = thread(
  ['customer', 'hi'],
  ['customer', 'is it posible to get a quote for some jobs I have?'],
  ['customer', 'Ive got a toilet seat that needs change and a picture I want putting on the wall'],
  ['agent', 'Happy to do both on one visit. Is that everything? Will you be supplying the new toilet seat?'],
  ['customer', 'I want them doing together please'],
);

describe('the questions still open', () => {
  // The captain, 23 Oct 2026, superseding answer 187: "(b) Never ask it". One asked on an older
  // thread waits on nothing, so it is never reminded and never holds the case out of ready.
  it('keeps the bench supply question open when the reply answers it not, and never "is that everything?"', () => {
    expect(open({ thread: bench, brief: odd('replace toilet seat; hang picture') })).toEqual([
      'Will you be supplying the new toilet seat?',
    ]);
  });

  it.each([
    'Is there anything else on the list besides the doors?',
    'Just checking, is there anything else on the list besides the doors?',
    'Have you got anything else on the list?',
    'Are there any other jobs?',
    'Have you got any more bits?',
    'Just checking again, is there anything else on the list?',
  ])('never keeps the legacy list-completion question open: %s', (question) => {
    expect(
      open({
        thread: thread(['customer', 'Fit doors'], ['agent', question], ['customer', 'no thats all for now']),
      }),
    ).toEqual([]);
  });

  it('retains ambiguous questions after partial answers, counterquestions and overlapping facts', () => {
    for (const reply of ["Yes, that's everything", 'Can you supply it?']) {
      expect(
        open({
          thread: [...bench.slice(0, 4), { n: 5, from: 'customer', text: reply, at: null, media: [] }],
          brief: {
            ...odd('replace toilet seat; hang picture'),
            notes: {
              room: { value: 'kitchen', confidence: 0.9, evidence: 5 },
            },
          },
        }),
      ).toContain('Will you be supplying the new toilet seat?');
    }
  });

  it('keeps unrelated declarations and partial compound answers open', () => {
    for (const question of [
      'Will you be supplying the toilet seat?',
      'Have you got the new seat, and is that everything?',
      'Internal or external doors, and is that everything?',
      'Door type: internal or external, is there anything else on the list?',
      'Internal doors, is that everything?',
      'Have you got the new seat, and is there anything else on the list besides the doors?',
      'Is there anything else on the list besides the doors, and have you got the new seat?',
      'Have you got anything else on the list, and will you supply the toilet seat?',
      'Is that everything, and will you be supplying the new toilet seat?',
      'Is that everything; will you be supplying the new toilet seat?',
      'Will you supply the toilet seat and what is the postcode?',
    ]) {
      const replies = question.startsWith('Will you be')
        ? ['I have a picture to hang as well', 'I will supply the shelves', 'I do need shelves']
        : ["That's everything", 'Yes', 'I will supply the new toilet seat', 'NG9 2AB'];
      for (const reply of replies) {
        // Each part of a two-part question is its own; a part that only asks whether that is
        // everything is never open (the captain, 23 Oct 2026), and the other part stays open.
        expect(
          open({ thread: thread(['customer', 'Some jobs'], ['agent', question], ['customer', reply]) }),
        ).toEqual(
          askParts(question).filter(
            (part) =>
              !/^(?:Is that everything|Is there anything else on the list besides the doors|Have you got anything else on the list)\?$/.test(
                part,
              ),
          ),
        );
      }
    }
  });

  it('keeps the bench supply question open after a bare yes or a job-list answer', () => {
    for (const reply of ['Yes', "That's everything"]) {
      expect(
        open({
          thread: [...bench.slice(0, 4), { n: 5, from: 'customer', text: reply, at: null, media: [] }],
        }),
      ).toEqual(['Will you be supplying the new toilet seat?']);
    }
  });

  it('keeps yes/no and uncertainty replies open without a recorded fact', () => {
    for (const reply of ['Yes that is all', 'No, nothing else', 'Not sure to be honest'])
      expect(
        open({
          thread: thread(['customer', 'Tap drips'], ['agent', 'Is it a mixer tap?'], ['customer', reply]),
        }),
      ).toEqual(['Is it a mixer tap?']);
  });

  it('keeps free-text answers open until explicitly settled', () => {
    const shelves: LeadBrief = {
      category: 'shelving',
      fields: { job_type: { value: 'fit shelves', confidence: 0.95, evidence: 1 } },
      questions: [],
    };
    const asked = (reply: string) =>
      open({
        thread: thread(
          ['customer', 'Can you put up some shelves for me?'],
          ['agent', 'Will you be supplying the shelves?'],
          ['customer', reply],
        ),
        brief: shelves,
      });
    // "shelves" is the job's word: talking about the shelves does not answer who supplies them.
    expect(asked('They are going in the alcove, three shelves')).toEqual([
      'Will you be supplying the shelves?',
    ]);
    expect(asked('I have bought them already')).toEqual(['Will you be supplying the shelves?']);
    expect(asked('I will supply the shelves')).toEqual(['Will you be supplying the shelves?']);
    expect(asked('I will supply a toilet seat')).toEqual(['Will you be supplying the shelves?']);
  });

  it('keeps a question open after recording an answering brief fact', () => {
    const c = leadCase({
      thread: thread(['customer', 'Tap drips'], ['agent', 'What is the postcode?'], ['customer', 'NG9 2AB']),
      brief: {
        category: 'tap_replacement',
        fields: {
          job_type: { value: 'replace tap', confidence: 0.9, evidence: 1 },
          postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 3 },
        },
        questions: [],
      },
    });
    expect(unansweredQuestions(c)).toHaveLength(1);
  });

  it('settles "is that everything?" when the customer plainly says that is all', () => {
    for (const reply of ["that's everything thanks", 'nothing else', 'That is all.'])
      expect(
        open({
          thread: thread(
            ['customer', 'Hang a picture'],
            ['agent', 'Is that everything?'],
            ['customer', reply],
          ),
          brief: odd('hang picture'),
        }),
      ).not.toContain('Is that everything?');
  });

  it.each(['Is that everything?', 'Anything else?', 'Any more jobs?'])(
    'holds nothing open on a job-list question, and never asks or reminds it: %s',
    async (question) => {
      const brief = odd('fit shelves; replace toilet seat');
      brief.fields.postcode = { value: 'NG9 2AB', evidence: 1, confidence: 0.95 };
      const c = leadCase({
        brief,
        thread: thread(
          ['customer', 'Fit shelves and replace a toilet seat at NG9 2AB'],
          ['agent', question],
          ['customer', 'I would like one visit'],
        ),
      });
      expect(unansweredQuestions(c)).toEqual([]);
      const reminder = `Just checking, ${question.charAt(0).toLowerCase()}${question.slice(1)}`;
      for (const text of [question, reminder])
        expect(
          (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(c))).refused,
        ).toMatch(/never ask whether that is everything/);
      const ctx = toolContext(c, {
        ports: { knowledge: () => [], gate: () => ({ pass: true, missing: [] }) },
      });
      expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
      expect(ctx.effects).toContainEqual(expect.objectContaining({ kind: 'transition', to: 'ready' }));
    },
  );

  it.each(['Anything else?', 'Any more jobs?'])(
    'holds nothing open after a job-list question asked as %s',
    (question) => {
      expect(
        open({
          brief: odd('fit shelves; replace toilet seat'),
          thread: thread(
            ['customer', 'Fit shelves and replace a toilet seat'],
            ['agent', question],
            ['customer', 'Nothing else'],
          ),
        }),
      ).toEqual([]);
    },
  );

  it('keeps questions open after unrelated calls, and settles ones the agent marked', () => {
    expect(
      open({ thread: [...bench, { n: 6, from: 'call', text: 'We discussed parking', at: null, media: [] }] }),
    ).toEqual(['Will you be supplying the new toilet seat?']);
    expect(
      open({ thread: bench, brief: odd('replace toilet seat; hang picture'), settledQuestions: ['q4.2'] }),
    ).toEqual([]);
  });

  it('reads a question asked again in new words as a reminder of the first, never as a question of its own', () => {
    const questions = unansweredQuestions(
      leadCase({
        thread: thread(
          ['customer', 'Can you put up some shelves for me?'],
          ['agent', 'Will you be supplying the shelves?'],
          ['customer', 'They are going in the alcove'],
          ['agent', 'Just checking, have you already bought the shelves?'],
        ),
        brief: {
          category: 'shelving',
          fields: { job_type: { value: 'fit shelves', confidence: 0.95, evidence: 1 } },
          questions: [],
        },
      }),
    );
    expect(questions).toEqual([
      { id: 'q2.1', message: 2, text: 'Will you be supplying the shelves?', asked: 2, lastAsked: 4 },
    ]);
  });

  // Golden conversation 166's first live run (26 Oct 2026): the reminder of a question that names
  // nothing of the job was read as a new question, so it was never let go.
  it('reads "Just checking, ..." as a reminder when the question names nothing of the job', () => {
    const posts = 'Are the posts either side of the gap still solid, or are any loose or rotten?';
    const c = leadCase({
      thread: thread(
        ['customer', 'One of my fence panels blew down'],
        ['agent', posts],
        ['customer', 'its just a standard install'],
        ['agent', `Just checking, ${posts.charAt(0).toLowerCase()}${posts.slice(1)}`],
        ['customer', 'NG5 1AB'],
      ),
      brief: {
        category: 'fence_repair',
        fields: { job_type: { value: 'replace fence panel', confidence: 0.95, evidence: 1 } },
        questions: [],
      },
    });
    expect(unansweredQuestions(c)).toEqual([]);
    expect(letGoQuestions(c)).toEqual([{ id: 'q2.1', message: 2, text: posts, asked: 2, lastAsked: 4 }]);
  });

  it('requires the asked property in both matching and settlement', async () => {
    const c = leadCase({
      thread: thread(['customer', 'Fit shelves'], ['agent', 'How many shelves?']),
      brief: {
        category: 'shelving',
        fields: { job_type: { value: 'fit shelves', evidence: 1, confidence: 0.9 } },
        questions: [],
      },
    });
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: 'Will you be supplying the shelves?', template: null },
          ALL,
          toolContext(c),
        )
      ).refused,
    ).toBeUndefined();
    c.thread.push(
      { n: 3, from: 'agent', text: 'Will you be supplying the shelves?', at: null, media: [] },
      { n: 4, from: 'customer', text: 'Yes', at: null, media: [] },
    );
    expect(unansweredQuestions(c).map((q) => q.text)).toEqual([
      'How many shelves?',
      'Will you be supplying the shelves?',
    ]);
    c.brief.fields.customer_supplies_materials = { value: true, evidence: 4, confidence: 0.9 };
    expect(unansweredQuestions(c)).toHaveLength(2);
    c.settledQuestions = ['q3.1'];
    expect(unansweredQuestions(c).map((q) => q.text)).toEqual(['How many shelves?']);
  });

  it('keeps supply questions bound to their respective jobs in both send guards and history', async () => {
    const jobs = 'fit shelves; replace toilet seat';
    const shelves = 'Will you supply the shelves?';
    const seat = 'Will you supply the toilet seat?';
    const c = leadCase({ brief: odd(jobs), thread: thread(['customer', jobs], ['agent', shelves]) });
    for (const reverse of [false, true]) {
      const first = reverse ? seat : shelves;
      const second = reverse ? shelves : seat;
      c.thread = thread(['customer', jobs], ['agent', first]);
      expect(
        (await runLeadTool('send_message', { text: second, template: null }, ALL, toolContext(c))).refused,
      ).toBeUndefined();
      c.thread.push({ n: 3, from: 'agent', text: second, at: null, media: [] });
      expect(unansweredQuestions(c).map((q) => q.text)).toEqual([first, second]);
    }
    expect(sameAsk(shelves, 'Would you like us to provide the shelves, or have you bought them?', jobs)).toBe(
      true,
    );
    expect(sameAsk(shelves, 'Will you supply them?', jobs)).toBe(false);
    expect(sameAsk(shelves, 'Will you supply them?', 'fit shelves')).toBe(false);
    expect(sameAsk('How many shelves have you got?', shelves, 'fit shelves')).toBe(false);
    expect(sameAsk('Have you got the shelves?', shelves, 'fit shelves')).toBe(false);
    expect(sameAsk('How many shelves will you supply?', shelves, 'fit shelves')).toBe(false);
    expect(sameAsk(shelves, 'Will you supply brackets?', 'fit shelves')).toBe(false);
    c.settledQuestions = ['q2.1'];
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: shelves, template: null },
          ALL,
          toolContext({ ...c, thread: thread(['customer', jobs], ['agent', seat]) }),
        )
      ).refused,
    ).toBeUndefined();
  });

  it.each(['fields', 'notes'] as const)('never settles questions from sourced %s facts', (store) => {
    for (const key of [
      'customer_supplies_shelves',
      'customer_supplies_brackets',
      'customer_supplies_materials',
      'shelf_count',
    ]) {
      const c = leadCase({
        brief: odd('fit shelves'),
        thread: thread(
          ['customer', 'fit shelves'],
          ['agent', 'Will you supply the shelves? How many shelves have you got?'],
          ['customer', 'Three shelves supplied by me'],
        ),
      });
      c.brief[store] = { ...c.brief[store], [key]: { value: true, evidence: 3, confidence: 0.9 } };
      expect(unansweredQuestions(c)).toHaveLength(2);
      c.settledQuestions = ['q2.1'];
      expect(unansweredQuestions(c).map((q) => q.text)).toEqual(['How many shelves have you got?']);
    }
  });

  it('retains compound questions when a recorded fact answers only one clause', () => {
    const question = 'What is the postcode, and will you supply the shelves?';
    expect(
      open({
        thread: thread(['customer', 'Fit shelves'], ['agent', question], ['customer', 'NG9 2AB']),
        brief: {
          category: 'shelving',
          fields: { postcode: { value: 'NG9 2AB', confidence: 0.9, evidence: 3 } },
          questions: [],
        },
      }),
    ).toEqual(['What is the postcode?', 'Will you supply the shelves?']);
  });

  it('retains acknowledgements, unrelated additions and item-only facts', () => {
    for (const [question, reply] of [
      ['Will you be supplying the shelves?', 'No rush, whenever suits'],
      ['What is the postcode?', "Okay, I'll check"],
      ['How can we help?', 'Hi'],
    ])
      expect(
        open({
          thread: thread(['customer', 'Fit shelves'], ['agent', question!], ['customer', reply!]),
          brief: {
            category: 'shelving',
            fields: { job_type: { value: 'fit shelves', evidence: 3, confidence: 0.9 } },
            questions: [],
          },
        }),
      ).toEqual([question]);
  });

  it.each(['customer', 'call', 'ben'] as const)(
    'keeps questions open after a later sourced %s fact',
    (from) => {
      const c = leadCase({
        thread: [
          ...thread(['customer', 'Fit shelves'], ['agent', 'Will you be supplying the shelves?']),
          { n: 3, from, text: 'I supply the shelves', at: null, media: [] },
        ],
        brief: {
          category: 'shelving',
          fields: { job_type: { value: 'fit shelves', confidence: 0.9, evidence: 1 } },
          notes: { customer_supplies_materials: { value: true, confidence: 0.9, evidence: 3 } },
          questions: [],
        },
      });
      expect(unansweredQuestions(c)).toHaveLength(1);
      c.brief.notes!.customer_supplies_materials!.evidence = 1;
      expect(unansweredQuestions(c)).toHaveLength(1);
    },
  );

  it('never counts a call invitation as a question', () => {
    expect(
      open({
        thread: thread(
          ['customer', 'Tap drips'],
          ['agent', 'Thanks. Fancy a quick call?'],
          ['customer', 'ok'],
        ),
      }),
    ).toEqual([]);
  });
});

describe('the guards over open questions', () => {
  const benchCase = () =>
    leadCase({ thread: bench, brief: odd('replace toilet seat; hang picture'), questionsAsked: 2 });
  const send = async (text: string, c = benchCase(), trigger?: 'scoped', readied = false) => {
    const ctx = toolContext(c, trigger ? { trigger } : {});
    if (readied) ctx.effects.push({ kind: 'transition', to: 'ready', autonomy: 'auto' });
    return (await runLeadTool('send_message', { text, template: null }, ALL, ctx)).refused;
  };

  it('refuses to say the quote will follow while a question is open', async () => {
    expect(
      await send('Lovely, we will do them together on one visit. Your quote will follow shortly.'),
    ).toMatch(/the quote cannot follow yet.*q4\.2 "Will you be supplying the new toilet seat\?"/);
    expect(await send('Great, both on one visit. We will send you the quote soon.')).toMatch(
      /the quote cannot follow yet/,
    );
    expect(
      await send('The quote will follow. Just checking, will you be supplying the new toilet seat?'),
    ).toMatch(/the quote cannot follow yet/);
    // Asking the open question, as a reminder, is what it should do instead.
    expect(
      await send(
        'Yes, both together on one visit. Just checking, will you be supplying the new toilet seat?',
      ),
    ).toBeUndefined();
    // Once nothing is open and the case has moved to ready on this turn, or Ben marked it scoped,
    // the quote may follow.
    expect(
      await send(
        'Lovely, the quote will follow.',
        { ...benchCase(), settledQuestions: ['q4.1', 'q4.2'] },
        undefined,
        true,
      ),
    ).toBeUndefined();
    expect(await send('Lovely, the quote will follow.', benchCase(), 'scoped')).toBeUndefined();
  });

  it('refuses an open question asked again as if new, and lets labelled reminders through', async () => {
    expect(await send('Do you have the new toilet seat already, or should we supply one?')).toMatch(
      /was asked already in message 4 .* never ask it again as if it were new/,
    );
    expect(
      await send('Just checking, do you have the new toilet seat already, or should we supply one?'),
    ).toBeUndefined();
    const reminded = leadCase({
      ...benchCase(),
      thread: [
        ...bench,
        {
          n: 6,
          from: 'agent',
          text: 'Just checking, will you be supplying the toilet seat?',
          at: null,
          media: [],
        },
        { n: 7, from: 'customer', text: 'when can you come', at: null, media: [] },
      ],
    });
    // Asked and reminded, then answered past: it is let go, never asked a third time (ruling 3).
    expect(await send('Just checking again, are you supplying the new toilet seat?', reminded)).toMatch(
      /was asked already/,
    );
  });

  it('records and settles an answer supplied after the reminder', async () => {
    const ctx = toolContext(
      leadCase({
        thread: thread(
          ['customer', 'Can you put up some shelves for me?'],
          ['agent', 'Will you be supplying the shelves?'],
          ['customer', 'They are going in the alcove'],
          ['agent', 'Just checking, have you already bought the shelves?'],
          ['customer', "Yes, I've bought them"],
        ),
        brief: {
          category: 'shelving',
          fields: { job_type: { value: 'fit shelves', confidence: 0.95, evidence: 1 } },
          questions: [],
        },
      }),
    );
    const result = await runLeadTool(
      'update_brief',
      {
        category: null,
        fields: [{ key: 'customer_supplies_shelves', value: true, confidence: 0.95, evidence_message: 5 }],
        settled_questions: ['q2.1'],
      },
      ALL,
      ctx,
    );
    expect(result.refused).toBeUndefined();
    expect(ctx.leadCase.brief.fields.customer_supplies_shelves?.value).toBe(true);
    expect(ctx.leadCase.settledQuestions).toContain('q2.1');
    expect(letGoQuestions(ctx.leadCase)).toEqual([]);
    expect(unansweredQuestions(ctx.leadCase)).toEqual([]);
  });

  it('accepts the lead’s not-known reading after a question and lets an answered-past reminder go', async () => {
    const c = leadCase({
      thread: thread(
        ['customer', 'Can you put up some shelves for me?'],
        ['agent', 'Will you be supplying the shelves?'],
        ['customer', 'I do not know yet. They are going in the alcove'],
        ['agent', 'Just checking, have you already bought the shelves?'],
      ),
      brief: {
        category: 'shelving',
        fields: { job_type: { value: 'fit shelves', confidence: 0.95, evidence: 1 } },
        questions: [],
      },
    });
    const notKnown = {
      key: 'customer_supplies_shelves',
      value: 'not known',
      confidence: 0.9,
      evidence_message: 3,
    };
    // Still open, but the lead may record its reading of an inability to answer after a question.
    expect(unansweredQuestions(c)).toHaveLength(1);
    expect(
      (await runLeadTool('update_brief', { category: null, fields: [notKnown] }, ALL, toolContext(c)))
        .refused,
    ).toBeUndefined();
    c.thread.push({ n: 5, from: 'customer', text: 'Not sure yet, sorry', at: null, media: [] });
    expect(unansweredQuestions(c)).toEqual([]);
    expect(letGoQuestions(c).map((q) => q.id)).toEqual(['q2.1']);
    const ctx = toolContext(c);
    const recorded = await runLeadTool(
      'update_brief',
      { category: null, fields: [{ ...notKnown, evidence_message: 5 }] },
      ALL,
      ctx,
    );
    expect(recorded.refused).toBeUndefined();
    expect(ctx.leadCase.brief.fields.customer_supplies_shelves?.value).toBe('not known');
    expect(scopingStillNeeded(ctx.leadCase).map((f) => f.key)).not.toContain('customer_supplies_shelves');
  });

  it('allows a fully scoped case to become ready after the bench reply-5 question', async () => {
    const c = leadCase({
      thread: thread(
        ['customer', 'Replace the tap'],
        ['agent', 'Is there anything else on the list besides the doors?'],
        ['customer', 'no thats all for now'],
      ),
      brief: {
        category: 'tap_replacement',
        fields: {
          job_type: { value: 'replace tap', confidence: 1, evidence: 1 },
          tap_type: { value: 'mixer', confidence: 1, evidence: 1 },
          under_sink_access: { value: true, confidence: 1, evidence: 1 },
          postcode: { value: 'NG9 2AB', confidence: 1, evidence: 1 },
        },
        questions: [],
      },
    });
    const ctx = toolContext(c, {
      ports: {
        knowledge: () => [],
        gate: (brief, lc) => {
          const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: lc.questionsAsked });
          return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
        },
      },
    });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
  });

  it('keeps the case out of ready while a question is open, until it is marked settled', async () => {
    // The postcode comes after the question, so it is not the one question after the postcode (ruling 268).
    const c = leadCase({
      thread: thread(
        ['customer', 'hi'],
        ['customer', 'is it posible to get a quote for some jobs I have?'],
        ['customer', 'Ive got a toilet seat that needs change and a picture I want putting on the wall'],
        [
          'agent',
          'Happy to do both on one visit. Is that everything? Will you be supplying the new toilet seat?',
        ],
        ['customer', 'I want them doing together please'],
        ['customer', 'NG9 2AB'],
      ),
      brief: {
        category: 'odd_jobs',
        fields: {
          job_type: { value: 'replace toilet seat; hang picture', confidence: 0.95, evidence: 3 },
          postcode: { value: 'NG9 2AB', confidence: 0.95, evidence: 6 },
          customer_supplies_materials: { value: true, confidence: 0.95, evidence: 3 },
          [jobFieldKey('job_details', 'replace toilet seat')]: {
            value: 'a standard seat',
            confidence: 0.9,
            evidence: 3,
          },
          [jobFieldKey('job_details', 'hang picture')]: {
            value: 'a small framed picture',
            confidence: 0.9,
            evidence: 3,
          },
        },
        questions: [],
      },
    });
    const ctx = toolContext(c, {
      ports: {
        knowledge: () => [],
        gate: (brief, lc) => {
          const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: lc.questionsAsked });
          return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
        },
      },
    });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toMatch(
      /has not answered q4\.2 .* the case is not ready while a question is open/,
    );
    const stale = await runLeadTool(
      'update_brief',
      { category: null, fields: [], settled_questions: ['q9.1'] },
      ALL,
      ctx,
    );
    expect(stale.result).toMatchObject({
      not_open: expect.stringMatching(/^q9\.1: not open; the open ones are q4\.2/),
    });
    expect(ctx.effects.at(-1)).not.toHaveProperty('settledQuestions');
    const settled = await runLeadTool(
      'update_brief',
      { category: null, fields: [], settled_questions: ['q4.2'] },
      ALL,
      ctx,
    );
    expect(settled.refused).toBeUndefined();
    expect(ctx.effects.at(-1)).toMatchObject({ kind: 'brief', settledQuestions: ['q4.2'] });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
  });
});

// The web form's acknowledgement quotes the customer's message back to them, with the postcode line
// the form adds. A question in that message was read as one we asked and they had not answered, so
// the lead's move to ready was refused and no quote followed.
describe("a question in the customer's words the web form's acknowledgement quotes", () => {
  const acknowledgement = (enquiry: string) =>
    APPROVED_TEMPLATES.web_enquiry_ack_context!.body.replace('{{1}}', 'Alex').replace('{{2}}', enquiry);

  it.each([
    'My kitchen mixer tap drips and needs replacing, can somebody help with a job?\n\nPostcode: NG9 2AB',
    'Can somebody help with a job? My kitchen mixer tap drips and needs replacing.\n\nPostcode: NG9 2AB',
  ])('is not ours, so it never holds the case out of ready: %j', async (enquiry) => {
    const c = leadCase({
      channel: 'form',
      thread: thread(
        ['customer', enquiry],
        ['agent', acknowledgement(enquiry)],
        ['customer', 'It is a mixer tap and the cupboard under the sink is clear'],
      ),
      brief: {
        category: 'tap_replacement',
        fields: {
          job_type: { value: 'replace tap', confidence: 1, evidence: 1 },
          tap_type: { value: 'mixer', confidence: 1, evidence: 3 },
          under_sink_access: { value: true, confidence: 1, evidence: 3 },
          postcode: { value: 'NG9 2AB', confidence: 1, evidence: 1 },
        },
        questions: [],
      },
    });
    const ctx = toolContext(c, {
      ports: {
        knowledge: () => [],
        gate: (brief, lc) => {
          const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: lc.questionsAsked });
          return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
        },
      },
    });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
  });
});

// The local messaging bench (23 Oct 2026, +447700900702): on "How much?" the agent marked the
// two-part question settled when only "one door" was answered, so the guard let "I'll ... send the
// quote over" through while whether the door was internal was still open.
describe('a price asked while scoping is open', () => {
  const door = thread(
    ['customer', 'hi'],
    ['customer', 'I need a door planing after new carpets.\n\nI live in carlton'],
    [
      'agent',
      'Hi, no problem, I can sort planing a door after new carpets.\n\nIs it just the one door, and is it an internal door?',
    ],
    ['customer', 'yes just one door please. How much?'],
  );
  const brief: LeadBrief = {
    category: 'door_repair',
    fields: {
      job_type: { value: 'ease door', confidence: 0.95, evidence: 2 },
      fault: { value: 'sticking', confidence: 0.95, evidence: 2 },
    },
    questions: [],
  };
  const PROMISE =
    "Lovely, just the one door then. We'll get it priced up from what you've told us and send the quote over.\n\nIf you can send a photo of the door, that'd help us price it.";
  const gatePort = {
    knowledge: () => [],
    gate: (b: LeadBrief, lc: LeadCase) => {
      const result = gate(GATE_TAXONOMY, { ...b, questionsAsked: lc.questionsAsked });
      return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
    },
  };

  it('reads each part of a two-part question as a question of its own', () => {
    expect(unansweredQuestions(leadCase({ thread: door, brief }))).toEqual([
      { id: 'q3.1', message: 3, text: 'Is it just the one door?', asked: 1, lastAsked: 3 },
      { id: 'q3.1b', message: 3, text: 'Is it an internal door?', asked: 1, lastAsked: 3 },
    ]);
    expect(askParts('Is it oak, and is it painted?')).toEqual(['Is it oak?', 'Is it painted?']);
    for (const one of [
      'Is it painted or varnished?',
      'Is the door internal, or is it external?',
      'Is it a solid timber door, or hollow-core or fire-rated?',
      'Is it the front and back door?',
      'Is that everything; will you be supplying the new toilet seat?',
    ])
      expect(askParts(one), one).toEqual([one]);
  });

  it('preserves persisted sentence identities after splitting a compound question', async () => {
    const c = leadCase({
      thread: thread(
        ['customer', 'Plane a door'],
        ['agent', "Is it one door, and is it internal? What's the postcode?"],
      ),
      brief: {
        ...brief,
        fields: { ...brief.fields, postcode: { value: 'NG7 3EF', confidence: 0.95, evidence: 1 } },
      },
      settledQuestions: ['q2.2', 'q2.1'],
    });
    expect(unansweredQuestions(c)).toEqual([
      { id: 'q2.1b', message: 2, text: 'Is it internal?', asked: 1, lastAsked: 2 },
    ]);
    const ctx = toolContext(c);
    const marked = await runLeadTool(
      'update_brief',
      { category: null, fields: [], settled_questions: ['q2.1b'] },
      ALL,
      ctx,
    );
    expect(marked.refused).toBeUndefined();
    expect(unansweredQuestions(ctx.leadCase)).toEqual([]);
  });

  it('settling the part answered leaves the other open, so the quote is not promised', async () => {
    const ctx = toolContext(leadCase({ thread: door, brief, questionsAsked: 1 }), { ports: gatePort });
    const marked = await runLeadTool(
      'update_brief',
      { category: 'door_repair', fields: [], settled_questions: ['q3.1'] },
      ALL,
      ctx,
    );
    expect(marked.refused).toBeUndefined();
    expect(unansweredQuestions(ctx.leadCase).map((q) => q.id)).toEqual(['q3.1b']);
    expect((await runLeadTool('send_message', { text: PROMISE, template: null }, ALL, ctx)).refused).toMatch(
      /the quote cannot follow yet: the customer has not answered q3\.1b "Is it an internal door\?"/,
    );
    // Saying it will be priced once the detail is in, and asking for it, is what it should do.
    expect(
      (
        await runLeadTool(
          'send_message',
          {
            text: "Lovely, just the one door. We'll price it up once we know a bit more.\n\nJust checking, is it an internal door?",
            template: null,
          },
          ALL,
          ctx,
        )
      ).refused,
    ).toBeUndefined();
  });

  it('with every question settled, the quote is still not promised while the gate needs a detail', async () => {
    const ctx = toolContext(
      leadCase({ thread: door, brief, questionsAsked: 1, settledQuestions: ['q3.1', 'q3.1b'] }),
      { ports: gatePort },
    );
    expect((await runLeadTool('send_message', { text: PROMISE, template: null }, ALL, ctx)).refused).toMatch(
      /the quote cannot follow yet: the brief still needs door_type/,
    );
    const done = toolContext(
      leadCase({
        thread: door,
        brief: {
          ...brief,
          fields: { ...brief.fields, door_type: { value: 'internal', confidence: 0.95, evidence: 4 } },
        },
        questionsAsked: 1,
        settledQuestions: ['q3.1', 'q3.1b'],
      }),
      { ports: gatePort },
    );
    // The gate passes, but the quote is promised only once the case has moved to ready (the sweep's s013).
    expect((await runLeadTool('send_message', { text: PROMISE, template: null }, ALL, done)).refused).toMatch(
      /the quote is promised only once the case has moved to ready on this turn/,
    );
    done.effects.push({ kind: 'transition', to: 'ready', autonomy: 'auto' });
    expect(
      (await runLeadTool('send_message', { text: PROMISE, template: null }, ALL, done)).refused,
    ).toBeUndefined();
  });
});

// Ruling 268 (the captain, 25 Oct 2026): "One extra question after the postcode is fine". The one
// question asked once the postcode and every detail the gate needs are in, then nothing more.
describe('the one question after the postcode', () => {
  const door = (...more: Array<['customer' | 'agent', string]>) =>
    leadCase({
      thread: thread(
        ['customer', 'Hi how much to hang a door? One internal door in the old frame, I have it already'],
        ['agent', "No worries. What's your postcode?"],
        ['customer', 'NG11 8DR'],
        ...more,
      ),
      brief: {
        category: 'door_fitting',
        fields: {
          job_type: { value: 'hang door', confidence: 0.95, evidence: 1 },
          door_count: { value: 1, confidence: 0.95, evidence: 1 },
          door_type: { value: 'internal', confidence: 0.95, evidence: 1 },
          existing_frames: { value: true, confidence: 0.95, evidence: 1 },
          customer_supplies_doors: { value: true, confidence: 0.95, evidence: 1 },
          postcode: { value: 'NG11 8DR', confidence: 0.95, evidence: 3 },
        },
        questions: [],
      },
      questionsAsked: 1,
      settledQuestions: ['q2.1'],
    });
  const ports = {
    knowledge: () => [],
    gate: (brief: LeadBrief, lc: LeadCase) => {
      const result = gate(GATE_TAXONOMY, { ...brief, questionsAsked: lc.questionsAsked });
      return { pass: result.verdict === 'pass', missing: result.missing.map((f) => f.key) };
    },
  };
  const send = async (c: LeadCase, text: string) =>
    (await runLeadTool('send_message', { text, template: null }, ALL, toolContext(c, { ports }))).refused;

  it('allows one question once the postcode is in, never two', async () => {
    const c = door();
    if (scopingStillNeeded(c).length) throw new Error('the fixture should need nothing more');
    expect(questionAfterPostcode(c)).toBeNull();
    expect(await send(c, 'Lovely. Is it a fire door?')).toBeUndefined();
    expect(await send(c, 'Lovely. Is it a fire door? Is it a standard size?')).toMatch(
      /"Is it a standard size\?" is a second question: one question a reply/,
    );
    expect(await send(c, 'Lovely. Is it a fire door, and is it a standard size?')).toMatch(
      /one more question at most before the quote \(ruling 268\)/,
    );
  });

  it('keeps the first completion boundary when an answer also corrects a required field', async () => {
    const c = door();
    c.thread = thread(
      ['customer', 'Hang one internal door in the existing frame, supplied by me. NG11 8DR'],
      ['agent', 'Is it a fire door?'],
      ['customer', 'No. Actually two doors, not one.'],
    );
    for (const field of Object.values(c.brief.fields)) field.evidence = 1;
    c.settledQuestions = [];
    const ctx = toolContext(c, { ports });
    const updated = await runLeadTool(
      'update_brief',
      {
        category: null,
        fields: [{ key: 'door_count', value: 2, confidence: 0.95, evidence_message: 3 }],
        settled_questions: ['q2.1'],
      },
      ALL,
      ctx,
    );
    expect(updated.refused).toBeUndefined();
    expect(c.brief.fields.door_count?.evidence).toBe(3);
    expect(questionAfterPostcode(c)).toEqual({ message: 2, answered: true });
    expect(await send(c, 'Is the frame sound?')).toMatch(/you asked your one question/);
  });

  it('asks nothing more once it has a reply, lets what is open go, and moves to ready', async () => {
    const c = door(['agent', 'Lovely. Is it a fire door?'], ['customer', 'Not sure to be honest']);
    expect(questionAfterPostcode(c)).toEqual({ message: 4, answered: true });
    expect(unansweredQuestions(c)).toEqual([]);
    expect(letGoQuestions(c).map((q) => q.text)).toEqual(['Is it a fire door?']);
    expect(await send(c, 'No worries. Is the door a standard size?')).toMatch(
      /you asked your one question after the postcode in message 4 and they have replied/,
    );
    const ctx = toolContext(c, { ports });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
    expect(
      (
        await runLeadTool(
          'send_message',
          { text: "No worries, we'll get your price over shortly.", template: null },
          ALL,
          ctx,
        )
      ).refused,
    ).toBeUndefined();
  });

  // Golden conversation 01 (25 Oct 2026): the postcode came to our ask for it, the wall was asked
  // after it, then another question; the gate's own field is let go as not known instead.
  it('counts from the postcode given to our ask, even with a gate field still open', async () => {
    const c = leadCase({
      thread: thread(
        ['customer', 'Can you hang a door? One internal door in the old frame, I have it already'],
        ['agent', "Lovely. What's the postcode for the job?"],
        ['customer', 'NG11 8DR'],
        ['agent', 'Is it a fire door?'],
        ['customer', 'No'],
      ),
      brief: {
        category: 'door_fitting',
        fields: {
          job_type: { value: 'hang door', confidence: 0.95, evidence: 1 },
          door_count: { value: 1, confidence: 0.95, evidence: 1 },
          existing_frames: { value: true, confidence: 0.95, evidence: 1 },
          customer_supplies_doors: { value: true, confidence: 0.95, evidence: 1 },
          postcode: { value: 'NG11 8DR', confidence: 0.95, evidence: 3 },
        },
        questions: [],
      },
      questionsAsked: 1,
      settledQuestions: ['q2.1'],
    });
    expect(scopingStillNeeded(c).map((f) => f.key)).toEqual(['door_type']);
    expect(questionAfterPostcode(c)).toEqual({ message: 4, answered: true });
    expect(await send(c, 'Is it internal or external?')).toMatch(/one question after the postcode/);
    const ctx = toolContext(c, { ports });
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toMatch(
      /record each of those the thread does not give as "not known"/,
    );
    expect(
      (
        await runLeadTool(
          'update_brief',
          {
            category: null,
            fields: [{ key: 'door_type', value: 'not known', confidence: 0.9, evidence_message: 5 }],
            settled_questions: ['q4.1'],
          },
          ALL,
          ctx,
        )
      ).refused,
    ).toBeUndefined();
    expect((await runLeadTool('transition', { to_stage: 'ready' }, ALL, ctx)).refused).toBeUndefined();
  });

  it('does not count a reply that only asks what we meant as the answer, but does count a question back', () => {
    const c = door(['agent', 'Lovely. Is it a fire door?'], ['customer', 'What do you mean?']);
    expect(questionAfterPostcode(c)).toEqual({ message: 4, answered: false });
    // Golden conversation 136 (25 Oct 2026): "Can you supply the boarding?" answers a supply question.
    const back = door(['agent', 'Lovely. Is it a fire door?'], ['customer', 'Can you check when you come?']);
    expect(questionAfterPostcode(back)).toEqual({ message: 4, answered: true });
  });

  it('waits for the reply before letting the question go', () => {
    const c = door(['agent', 'Lovely. Is it a fire door?']);
    expect(questionAfterPostcode(c)).toEqual({ message: 4, answered: false });
    expect(unansweredQuestions(c).map((q) => q.text)).toEqual(['Is it a fire door?']);
  });
});
