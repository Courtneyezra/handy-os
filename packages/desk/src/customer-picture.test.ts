import { describe, expect, it } from 'vitest';
import { PictureFact, PictureStatement, STANDARD_EXTRAS_ORDER } from '@handy-os/contracts';
import { amendTurn } from './case-file';
import { customerContextView, readCaseContext, recordSaidContext } from './customer-context';
import { customerSays, openConversation } from './testing';
import {
  customerPictureAccess,
  nextPictureQuestion,
  pictureChangeNeedsCard,
  pictureGaps,
  pictureOf,
  presentationOf,
  recordCustomerPicture,
  recordPresentation,
  setStaffPicture,
} from './customer-picture';
import { whosePlaceSaid } from './whose-place';

const deps = { now: () => new Date('2026-11-04T10:00:00Z') };
const statement = (
  turnId: string,
  dimension: PictureStatement['dimension'],
  value: string,
  quote: string,
) => ({
  turnId,
  dimension,
  value,
  quote,
  basis: 'said' as const,
  polarity: 'asserted' as const,
  speaker: 'customer' as const,
  message: 1,
});
const fact = (file: ReturnType<typeof openConversation>['file'], dimension: string) =>
  pictureOf(file).facts.find((f) => f.dimension === dimension)!;

describe('case-specific customer picture', () => {
  it('keeps every absent dimension unknown and uses standard presentation', () => {
    const { file } = openConversation({ text: 'How much to fix a shelf?' }, deps);
    const picture = pictureOf(file, deps);
    expect(picture.facts.every((f) => f.status === 'unknown' && f.value === null)).toBe(true);
    expect(presentationOf(file)).toMatchObject({ leadWith: 'standard', detail: 'standard', evidenceIds: [] });
    expect(pictureGaps(file).map((g) => g.dimension)).toContain('property');
    expect(fact(openConversation({ text: 'Another job' }, deps).file, 'property').value).toBeNull();
  });

  it('keeps independent dimensions, safe evidence and idempotent amendments', () => {
    const { file, turn } = openConversation(
      { text: 'My rental. Please keep it short. I need it soon. What is included?' },
      deps,
    );
    const input = [
      statement(turn.id, 'property', 'landlord', 'My rental'),
      statement(turn.id, 'detail', 'concise', 'keep it short'),
      statement(turn.id, 'urgency', 'urgent', 'I need it soon'),
      statement(turn.id, 'concerns', 'scope_certainty', 'What is included'),
    ];
    expect(recordCustomerPicture(file, input, deps)).toEqual([]);
    const version = pictureOf(file).version;
    expect(recordCustomerPicture(file, input, deps)).toEqual([]);
    expect(pictureOf(file).version).toBe(version);
    expect(presentationOf(file)).toMatchObject({
      leadWith: 'scope_certainty',
      detail: 'concise',
      concernAnswers: ['scope_certainty'],
    });
    expect(pictureGaps(file).map((g) => g.dimension)).not.toContain('detail');
    const corrected = customerSays(
      file,
      'Actually, this is my own home. I want a detailed breakdown.',
      {},
      deps,
    );
    recordCustomerPicture(
      file,
      [
        statement(corrected.id, 'property', 'own_home', 'my own home'),
        statement(corrected.id, 'detail', 'detailed', 'detailed breakdown'),
      ],
      deps,
    );
    expect(fact(file, 'property')).toMatchObject({
      value: 'own_home',
      supersedes: expect.any(String),
      status: 'confirmed',
    });
    recordCustomerPicture(file, input, deps);
    expect(fact(file, 'property').value).toBe('own_home');
    setStaffPicture(file, { dimension: 'property', value: 'business_premises', basis: 'staff_set' }, deps);
    recordCustomerPicture(file, [statement(corrected.id, 'property', 'own_home', 'my own home')], deps);
    expect(fact(file, 'property')).toMatchObject({
      value: 'business_premises',
      basis: 'staff_set',
      speaker: 'staff',
    });
    expect(customerPictureAccess(file)?.picture?.history.length).toBeGreaterThan(0);
  });

  it('excludes suggestions until customer agreement and rejects commercial claims from extraction', () => {
    const { file, turn } = openConversation({ text: 'I have an account. Please keep it short.' }, deps);
    setStaffPicture(file, { dimension: 'detail', value: 'concise', basis: 'staff_suggested' }, deps);
    expect(presentationOf(file).detail).toBe('standard');
    expect(pictureGaps(file).map((g) => g.dimension)).toContain('detail');
    recordCustomerPicture(file, [statement(turn.id, 'detail', 'concise', 'keep it short')], deps);
    expect(presentationOf(file).detail).toBe('concise');
    expect(
      recordCustomerPicture(
        file,
        [
          {
            ...statement(turn.id, 'detail', 'concise', 'I have an account'),
            dimension: 'commercialFacts',
          } as never,
        ],
        deps,
      ),
    ).toHaveLength(1);
    expect(fact(file, 'commercialFacts').status).toBe('unknown');
  });

  it('checks call speakers and invalidates a replaced or late transcript', () => {
    const { file, turn } = openConversation(
      {
        kind: 'call_transcript',
        channel: 'call',
        text: 'Ben: Please keep it short\nCustomer: My rental needs repairs.',
      },
      deps,
    );
    expect(
      recordCustomerPicture(file, [statement(turn.id, 'detail', 'concise', 'keep it short')], deps),
    ).toHaveLength(1);
    recordCustomerPicture(file, [statement(turn.id, 'property', 'landlord', 'My rental')], deps);
    expect(fact(file, 'property').status).toBe('confirmed');
    turn.body = 'Ben: My rental\nCustomer: A shelf needs repair.';
    recordCustomerPicture(file, [], deps);
    expect(fact(file, 'property').status).toBe('expired');
    expect(presentationOf(file).leadWith).toBe('standard');
    turn.body = 'My rental';
    expect(
      recordCustomerPicture(file, [statement(turn.id, 'property', 'landlord', 'My rental')], deps),
    ).toHaveLength(1);
  });

  it('leaves contradictory evidence disputed and keeps unsafe evidence out of presentation', () => {
    const { file, turn } = openConversation(
      {
        text: 'My rental and my own home.',
      },
      deps,
    );
    recordCustomerPicture(
      file,
      [
        statement(turn.id, 'property', 'landlord', 'My rental'),
        statement(turn.id, 'property', 'own_home', 'my own home'),
      ],
      deps,
    );
    expect(fact(file, 'property').status).toBe('disputed');
    expect(presentationOf(file).leadWith).toBe('standard');
    const unsafe = customerSays(
      file,
      'I am not urgent. My mum needs reassurance. Wealthy landlord. Do not classify me. This is not my own home, not a rental. My own home, not a rental, wealthy.',
      {},
      deps,
    );
    for (const input of [
      statement(unsafe.id, 'urgency', 'urgent', 'not urgent'),
      statement(unsafe.id, 'concerns', 'vetting', 'My mum needs reassurance'),
      statement(unsafe.id, 'property', 'landlord', 'Wealthy landlord'),
      statement(unsafe.id, 'property', 'own_home', 'This is not my own home, not a rental.'),
      statement(unsafe.id, 'property', 'own_home', 'My own home, not a rental, wealthy.'),
    ])
      expect(recordCustomerPicture(file, [input], deps)).toHaveLength(1);
    expect(
      PictureFact.safeParse({ ...fact(file, 'urgency'), value: 'urgent', status: 'unknown' }).success,
    ).toBe(false);
  });

  it('retains a presentation decision with exact picture version and evidence for subject access', () => {
    const { file, turn } = openConversation({ text: 'My rental' }, deps);
    recordCustomerPicture(file, [statement(turn.id, 'property', 'landlord', 'My rental')], deps);
    const directives = recordPresentation(
      file,
      { purpose: 'reply', sourceTurnId: turn.id, key: 'run-1' },
      deps,
    );
    expect(customerPictureAccess(file)?.presentations).toEqual([
      expect.objectContaining({ pictureVersion: pictureOf(file).version, directives }),
    ]);
    expect(directives.evidenceIds).toEqual(fact(file, 'property').evidenceIds);
    expect(directives).not.toHaveProperty('property');
  });
});

it('accepts a customer yes to one attributed Ben suggestion, never silence or an ambiguous choice', () => {
  const { file, turn } = openConversation(
    { kind: 'call_transcript', channel: 'call', text: 'Ben: Shall we keep it short?\nCustomer: Yes please.' },
    deps,
  );
  expect(recordCustomerPicture(file, [statement(turn.id, 'detail', 'concise', 'Yes please.')], deps)).toEqual(
    [],
  );
  expect(presentationOf(file).detail).toBe('concise');
  turn.body = 'Ben: Shall we keep it short or give more detail?\nCustomer: Yes please.';
  recordCustomerPicture(file, [], deps);
  // Attribution still holds, but an amended suggestion no longer proves a preference.
  expect(
    recordCustomerPicture(file, [statement(turn.id, 'detail', 'detailed', 'Yes please.')], deps),
  ).toHaveLength(1);
});

it('requires a service verification for commercial references and never changes presentation from them', async () => {
  const { recordVerifiedCommercialPicture } = await import('./customer-picture');
  const { file } = openConversation({ text: 'A repair please' }, deps);
  expect(
    await recordVerifiedCommercialPicture(
      file,
      { value: 'verified_account', recordId: 'account:invented', recordVersion: 2 },
      async () => false,
      deps,
    ),
  ).toBe(false);
  expect(fact(file, 'commercialFacts').value).toBeNull();
  expect(
    await recordVerifiedCommercialPicture(
      file,
      { value: 'verified_account', recordId: 'account:invented', recordVersion: 2 },
      async (input) => input.caseId === file.id,
      deps,
    ),
  ).toBe(true);
  expect(fact(file, 'commercialFacts')).toMatchObject({
    basis: 'verified_record',
    status: 'confirmed',
    sourceType: 'record',
    speaker: 'service',
  });
  expect(presentationOf(file).leadWith).toBe('standard');
});

it('records explicit withdrawal as unknown without treating an omitted preference as false', () => {
  const { file, turn } = openConversation({ text: 'I am comparing quotes' }, deps);
  recordCustomerPicture(
    file,
    [statement(turn.id, 'priceSensitivity', 'explicitly_comparing', 'comparing quotes')],
    deps,
  );
  recordCustomerPicture(file, [], deps);
  expect(fact(file, 'priceSensitivity').status).toBe('confirmed');
  const correction = customerSays(file, 'I am not comparing quotes now', {}, deps);
  recordCustomerPicture(
    file,
    [
      {
        ...statement(correction.id, 'priceSensitivity', 'explicitly_comparing', 'not comparing quotes'),
        operation: 'retract',
        polarity: 'negated',
      },
    ],
    deps,
  );
  expect(fact(file, 'priceSensitivity').status).toBe('confirmed');
  const withdrawn = customerSays(file, 'Withdraw my comparing quotes preference', {}, deps);
  expect(
    recordCustomerPicture(
      file,
      [
        {
          ...statement(
            withdrawn.id,
            'priceSensitivity',
            'explicitly_comparing',
            'Withdraw my comparing quotes preference',
          ),
          polarity: 'negated',
          operation: 'retract',
        },
      ],
      deps,
    ),
  ).toEqual([]);
  expect(fact(file, 'priceSensitivity')).toMatchObject({
    value: null,
    status: 'unknown',
    supersedes: expect.any(String),
  });
  expect(presentationOf(file).leadWith).toBe('standard');
});

it('validates late and replaced transcripts using their amended words', () => {
  const { file, turn } = openConversation(
    { kind: 'call_transcript', channel: 'call', text: 'Pending transcript' },
    deps,
  );
  amendTurn(
    file,
    {
      turnId: turn.id,
      kind: 'transcript',
      body: 'Ben: Shall we keep it short?\nCustomer: Yes please.',
      by: 'Ben',
    },
    deps,
  );
  expect(recordCustomerPicture(file, [statement(turn.id, 'detail', 'concise', 'Yes please.')], deps)).toEqual(
    [],
  );
  expect(presentationOf(file).detail).toBe('concise');
  amendTurn(
    file,
    { turnId: turn.id, kind: 'transcript', body: 'Customer: I want a detailed breakdown.', by: 'Ben' },
    deps,
  );
  recordCustomerPicture(file, [], deps);
  expect(fact(file, 'detail').status).toBe('expired');
  expect(
    recordCustomerPicture(file, [statement(turn.id, 'detail', 'detailed', 'detailed breakdown')], deps),
  ).toEqual([]);
  expect(presentationOf(file).detail).toBe('detailed');
});

it('accepts later explicit preferences and disputes later factual corrections to staff values', () => {
  const { file, turn } = openConversation({ text: 'My rental. Keep it short.' }, deps);
  setStaffPicture(file, { dimension: 'detail', value: 'concise', basis: 'staff_set' }, deps);
  setStaffPicture(file, { dimension: 'property', value: 'landlord', basis: 'staff_set' }, deps);
  recordCustomerPicture(file, [statement(turn.id, 'detail', 'concise', 'Keep it short')], deps);
  const correction = customerSays(
    file,
    'Actually this is my own home. Please give me a detailed breakdown.',
    {},
    deps,
  );
  const property = statement(correction.id, 'property', 'own_home', 'Actually this is my own home.');
  const detail = statement(correction.id, 'detail', 'detailed', 'detailed breakdown');
  recordCustomerPicture(file, [{ ...detail, basis: 'hedged' }], deps);
  expect(fact(file, 'detail').basis).toBe('staff_set');
  expect(recordCustomerPicture(file, [detail, property], deps)).toEqual(['picture dispute: property']);
  expect(fact(file, 'detail')).toMatchObject({ value: 'detailed', basis: 'said', status: 'confirmed' });
  expect(fact(file, 'property')).toMatchObject({ value: 'landlord', basis: 'staff_set', status: 'disputed' });
  expect(recordCustomerPicture(file, [property], deps)).toEqual([]);
});

it('keeps the original decision snapshot when a receipt key is reused', () => {
  const { file, turn } = openConversation({ text: 'Keep it short.' }, deps);
  recordCustomerPicture(file, [statement(turn.id, 'detail', 'concise', 'Keep it short')], deps);
  const input = { purpose: 'quote' as const, sourceTurnId: turn.id, key: 'same-attempt' };
  const original = recordPresentation(file, input, deps);
  setStaffPicture(file, { dimension: 'detail', value: 'detailed', basis: 'staff_set' }, deps);
  expect(recordPresentation(file, input, deps)).toEqual(original);
  expect(file.context?.presentations).toHaveLength(1);
  expect(presentationOf(file).detail).toBe('detailed');
});

it('upgrades legacy staff property with its original temporal boundary', () => {
  const { file, turn } = openConversation({ text: 'My own home' }, deps);
  file.context = {
    signals: [
      {
        id: 'legacy-property',
        kind: 'staff_set',
        value: 'landlord',
        quote: null,
        source: { kind: 'staff', markId: 'legacy-mark' },
        confidence: 1,
        by: 'party:ben',
        at: '2026-11-04T11:00:00.000Z',
      },
    ],
    reading: null,
    marks: [
      {
        id: 'legacy-mark',
        reading: 1,
        verdict: 'wrong',
        property: 'landlord',
        by: 'party:ben',
        at: '2026-11-04T11:00:00.000Z',
      },
    ],
  };
  const restored = JSON.parse(JSON.stringify(file));
  for (const legacy of [
    { ...file.context.signals[0], kind: 'says_lets_property', source: { kind: 'thread', turnId: turn.id } },
    { ...file.context.signals[0], value: 'hands_off' },
  ]) {
    const untrusted = JSON.parse(JSON.stringify(file));
    untrusted.context.signals = [legacy];
    expect(pictureOf(untrusted).facts.every((f) => f.value === null)).toBe(true);
  }
  const viewed = JSON.parse(JSON.stringify(file));
  expect(customerContextView(viewed).picture?.facts).toContainEqual(
    expect.objectContaining({ value: 'landlord', basis: 'staff_set' }),
  );
  const accessed = JSON.parse(JSON.stringify(file));
  expect(customerPictureAccess(accessed)?.picture?.facts).toContainEqual(
    expect.objectContaining({ value: 'landlord', evidenceIds: ['legacy-property'] }),
  );
  const presented = JSON.parse(JSON.stringify(file));
  expect(presentationOf(presented).leadWith).toBe('scope_certainty');
  expect(pictureGaps(restored).map((g) => g.dimension)).not.toContain('property');
  expect(fact(restored, 'property')).toMatchObject({
    value: 'landlord',
    basis: 'staff_set',
    observedAt: '2026-11-04T11:00:00.000Z',
  });
  expect(
    recordCustomerPicture(restored, [statement(turn.id, 'property', 'own_home', 'My own home')], deps),
  ).toEqual([]);
  expect(fact(restored, 'property').status).toBe('confirmed');
  const later = customerSays(
    restored,
    'My own home',
    {},
    {
      now: () => new Date('2026-11-04T12:00:00Z'),
    },
  );
  expect(
    recordCustomerPicture(restored, [statement(later.id, 'property', 'own_home', 'My own home')], deps),
  ).toEqual(['picture dispute: property']);
  expect(fact(restored, 'property')).toMatchObject({ value: 'landlord', status: 'disputed' });
  setStaffPicture(restored, { dimension: 'property', value: 'business_premises', basis: 'staff_set' }, deps);
  expect(fact(restored, 'property').value).toBe('business_premises');
});

describe('explicit picture polarity and bounded review', () => {
  const candidates = (file: ReturnType<typeof openConversation>['file']) => [
    ...pictureOf(file).facts,
    ...pictureOf(file).history,
  ];
  const ambiguous = [
    ['communication', 'call_requested', "Don't call me", 'call me', 'negated'],
    ['communication', 'text_only', "Don't just text", 'just text', 'negated'],
    ['communication', 'text_only', "Don't call me", "Don't call me", 'asserted'],
    ['property', 'own_home', 'This is not my own home', 'my own home', 'negated'],
    [
      'detail',
      'detailed',
      'I cannot send a video and would like a detailed breakdown',
      'detailed breakdown',
      'asserted',
    ],
    ['detail', 'detailed', 'A detailed breakdown is absolutely not needed', 'detailed breakdown', 'negated'],
    [
      'detail',
      'detailed',
      'Please give me a detailed breakdown, I cannot send a video',
      'detailed breakdown',
      'asserted',
    ],
    ['payer', 'same', "Don't assume I will pay", 'I will pay', 'negated'],
    ['payer', 'same', 'I will pay, please do not call', 'I will pay', 'asserted'],
    ['property', 'own_home', 'This is my own home and I cannot send a video', 'my own home', 'asserted'],
    [
      'communication',
      'call_requested',
      'Please call me; the door is not a fire door',
      'Please call me',
      'asserted',
    ],
    ['communication', 'text_only', 'Please text only, I cannot send a video', 'Please text only', 'asserted'],
    ['decisionMaker', 'same', 'It is not true that I approve', 'I approve', 'negated'],
    ['urgency', 'urgent', 'This is not urgent', 'urgent', 'negated'],
    ['urgency', 'none', 'No rush', 'No rush', 'asserted'],
    ['priceSensitivity', 'explicitly_comparing', 'I am not comparing quotes', 'comparing quotes', 'negated'],
    [
      'priceSensitivity',
      'explicitly_budget_limited',
      "I can't afford this",
      "I can't afford this",
      'asserted',
    ],
    ['concerns', 'proof_of_work', 'I do not need proof of work', 'proof of work', 'negated'],
    ['communication', 'no_preference', 'No preference', 'No preference', 'asserted'],
  ] as const;

  it.each(ambiguous)('keeps %s / %s supported and flagged', (dimension, value, text, quote, polarity) => {
    const { file, turn } = openConversation({ text }, deps);
    const input = { ...statement(turn.id, dimension, value, quote), polarity };
    expect(recordCustomerPicture(file, [input], deps)).toEqual([`picture review: ${dimension}`]);
    expect(candidates(file)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dimension,
          value,
          polarity,
          status: 'supported',
          sourceTurnId: turn.id,
          confidenceBand: 'low',
        }),
      ]),
    );
    expect(presentationOf(file)).toMatchObject({ detail: 'standard', channel: 'current', evidenceIds: [] });
    expect(pictureGaps(file).map((gap) => gap.dimension)).toContain(dimension);
    const version = pictureOf(file).version;
    expect(recordCustomerPicture(file, [input], deps)).toEqual([]);
    expect(pictureOf(file).version).toBe(version);
  });

  it.each(ambiguous)(
    'reviews the immediately agreed %s / %s suggestion',
    (dimension, value, suggestion, _quote, polarity) => {
      const { file, turn } = openConversation(
        { kind: 'call_transcript', channel: 'call', text: `Ben: ${suggestion}\nCustomer: Yes please.` },
        deps,
      );
      expect(
        recordCustomerPicture(
          file,
          [{ ...statement(turn.id, dimension, value, 'Yes please.'), polarity }],
          deps,
        ),
      ).toEqual([`picture review: ${dimension}`]);
      expect(candidates(file)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ dimension, value, polarity, status: 'supported', sourceTurnId: turn.id }),
        ]),
      );
      expect(presentationOf(file).evidenceIds).toEqual([]);
    },
  );

  it.each([
    ['communication', 'call_requested', 'Please call me', { channel: 'call_requested' }],
    ['communication', 'text_only', 'Please text only', { channel: 'text_only' }],
    ['communication', 'no_preference', 'Either is fine', { channel: 'current' }],
    ['property', 'own_home', 'This is my own home', { leadWith: 'standard' }],
    ['payer', 'same', 'I will pay', { payerNote: 'none' }],
    ['decisionMaker', 'same', 'I approve', { payerNote: 'none' }],
    ['urgency', 'urgent', 'I need this urgently', { leadWith: 'timing' }],
    ['detail', 'detailed', 'Please give me a detailed breakdown', { detail: 'detailed' }],
    ['concerns', 'proof_of_work', 'Please include proof of work', { showProof: ['proof_of_work'] }],
    ['priceSensitivity', 'explicitly_comparing', 'I am comparing quotes', { leadWith: 'inclusions' }],
  ] as const)('confirms an asserted %s fact without nearby cues', (dimension, value, quote, directives) => {
    const { file, turn } = openConversation({ text: quote }, deps);
    expect(recordCustomerPicture(file, [statement(turn.id, dimension, value, quote)], deps)).toEqual([]);
    expect(fact(file, dimension)).toMatchObject({ value, polarity: 'asserted', status: 'confirmed' });
    expect(presentationOf(file)).toMatchObject(directives);
  });

  it('bounds the cue check rather than classifying sentences or conjunctions', () => {
    const text = `I cannot send a video. ${'The repair description is already recorded. '.repeat(4)}Please give me a detailed breakdown.`;
    const { file, turn } = openConversation({ text }, deps);
    expect(
      recordCustomerPicture(file, [statement(turn.id, 'detail', 'detailed', 'detailed breakdown')], deps),
    ).toEqual([]);
    expect(fact(file, 'detail').status).toBe('confirmed');
  });

  it('requires explicit extraction polarity and exact attributed source evidence', () => {
    const { file, turn } = openConversation({ text: 'Please give me a detailed breakdown' }, deps);
    const missing = { ...statement(turn.id, 'detail', 'detailed', 'detailed breakdown') };
    Reflect.deleteProperty(missing, 'polarity');
    expect(recordCustomerPicture(file, [missing as never], deps)).toEqual(['picture: invalid statement']);
    expect(
      recordCustomerPicture(file, [statement(turn.id, 'detail', 'detailed', 'invented breakdown')], deps),
    ).toHaveLength(1);
    expect(fact(file, 'detail').status).toBe('unknown');
    expect(PictureStatement.safeParse({ ...missing, polarity: 'inferred' }).success).toBe(false);
  });

  it.each(['direct', 'agreed'] as const)(
    'preserves authority and limits %s retractions to negated confirmed evidence',
    (mode) => {
      const { file } = openConversation({ text: 'Please quote my repair' }, deps);
      setStaffPicture(file, { dimension: 'detail', value: 'concise', basis: 'staff_set' }, deps);
      const add = (text: string) =>
        customerSays(
          file,
          mode === 'direct' ? text : `Ben: ${text}\nCustomer: Yes please.`,
          mode === 'direct' ? {} : { kind: 'call_transcript', channel: 'call' },
          deps,
        );
      const quote = (text: string) => (mode === 'direct' ? text : 'Yes please.');
      const text = 'I cannot send a video and would like a detailed breakdown';
      const ambiguousTurn = add(text);
      expect(
        recordCustomerPicture(
          file,
          [{ ...statement(ambiguousTurn.id, 'detail', 'detailed', quote(text)), polarity: 'asserted' }],
          deps,
        ),
      ).toEqual(['picture review: detail']);
      expect(fact(file, 'detail')).toMatchObject({
        value: 'concise',
        basis: 'staff_set',
        status: 'confirmed',
      });
      const affirmed = add('Please give me a detailed breakdown');
      expect(
        recordCustomerPicture(
          file,
          [statement(affirmed.id, 'detail', 'detailed', quote('Please give me a detailed breakdown'))],
          deps,
        ),
      ).toEqual([]);
      expect(fact(file, 'detail')).toMatchObject({ value: 'detailed', status: 'confirmed' });
      for (const [text, polarity, basis] of [
        ['Please give me a detailed breakdown, I cannot send a video', 'asserted', 'said'],
        ["Don't give me a detailed breakdown", 'negated', 'said'],
        ['Withdraw my detailed breakdown preference', 'negated', 'hedged'],
        ['Withdraw my detailed breakdown preference', 'asserted', 'said'],
      ] as const) {
        const turn = add(text);
        expect(
          recordCustomerPicture(
            file,
            [
              {
                ...statement(turn.id, 'detail', 'detailed', quote(text)),
                polarity,
                basis,
                operation: 'retract',
              },
            ],
            deps,
          ),
        ).toEqual(['picture review: detail']);
        expect(fact(file, 'detail')).toMatchObject({ value: 'detailed', status: 'confirmed' });
      }
      const withdrawn = add('Withdraw my detailed breakdown preference');
      expect(
        recordCustomerPicture(
          file,
          [
            {
              ...statement(
                withdrawn.id,
                'detail',
                'detailed',
                quote('Withdraw my detailed breakdown preference'),
              ),
              polarity: 'negated',
              operation: 'retract',
            },
          ],
          deps,
        ),
      ).toEqual([]);
      expect(fact(file, 'detail')).toMatchObject({ value: null, status: 'unknown', polarity: 'negated' });
      expect(presentationOf(file).detail).toBe('standard');
    },
  );

  it('keeps staff facts while the exact live correction awaits confirmation', () => {
    const { file } = openConversation({ text: 'Please quote the door repair' }, deps);
    setStaffPicture(file, { dimension: 'property', value: 'landlord', basis: 'staff_set' }, deps);
    setStaffPicture(file, { dimension: 'detail', value: 'concise', basis: 'staff_set' }, deps);
    const text =
      'Actually this is my own home, not a rental. Please give me a detailed breakdown instead of keeping it short. The postcode is NG1 1AA. There is just one internal wooden door catching at the top; hinges are sound and it has been sticking for months. I cannot send a photo or video. Please price it from my description.';
    const turn = customerSays(file, text, {}, deps);
    expect(
      recordCustomerPicture(
        file,
        [
          statement(turn.id, 'property', 'own_home', 'my own home'),
          statement(turn.id, 'detail', 'detailed', 'detailed breakdown'),
        ],
        deps,
      ),
    ).toEqual(['picture review: property', 'picture review: detail']);
    expect(fact(file, 'property')).toMatchObject({
      value: 'landlord',
      basis: 'staff_set',
      status: 'confirmed',
    });
    expect(fact(file, 'detail')).toMatchObject({ value: 'concise', basis: 'staff_set', status: 'confirmed' });
    expect(customerPictureAccess(file)?.picture?.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ dimension: 'property', value: 'own_home', status: 'supported' }),
        expect.objectContaining({ dimension: 'detail', value: 'detailed', status: 'supported' }),
      ]),
    );
    const clean = customerSays(file, 'This is my own home. Please give me a detailed breakdown.', {}, deps);
    expect(
      recordCustomerPicture(
        file,
        [
          statement(clean.id, 'property', 'own_home', 'my own home'),
          statement(clean.id, 'detail', 'detailed', 'detailed breakdown'),
        ],
        deps,
      ),
    ).toEqual(['picture dispute: property']);
    expect(fact(file, 'property')).toMatchObject({ value: 'landlord', status: 'disputed' });
    expect(presentationOf(file).detail).toBe('detailed');
  });
});

it.each([
  ['property', 'landlord', 'own_home', 'This is my own home', 'my own home'],
  ['payer', 'same', 'distinct', 'The company will pay', 'The company will pay'],
  ['decisionMaker', 'same', 'distinct', 'The company will approve', 'The company will approve'],
] as const)(
  'retains disputed %s staff authority through suggestions and customer assertions',
  (dimension, original, corrected, text, quote) => {
    const { file } = openConversation({ text: 'Please quote my repair.' }, deps);
    setStaffPicture(file, { dimension, value: original, basis: 'staff_set' }, deps);
    const confirmed = structuredClone(fact(file, dimension));
    const beforeSuggestion = structuredClone(pictureOf(file));
    for (const value of [corrected, 'unknown', original]) {
      expect(() => setStaffPicture(file, { dimension, value, basis: 'staff_suggested' }, deps)).toThrow(
        TypeError,
      );
      expect(pictureOf(file)).toEqual(beforeSuggestion);
    }
    const correction = customerSays(file, text, {}, deps);
    expect(
      recordCustomerPicture(file, [statement(correction.id, dimension, corrected, quote)], deps),
    ).toEqual([`picture dispute: ${dimension}`]);
    const disputed = structuredClone(fact(file, dimension));
    expect(disputed).toMatchObject({
      value: original,
      basis: 'staff_set',
      speaker: 'staff',
      sourceType: 'staff',
      status: 'disputed',
      supersedes: confirmed.id,
    });
    expect(disputed.evidenceIds).toEqual(expect.arrayContaining(confirmed.evidenceIds));
    expect(pictureGaps(file).map((gap) => gap.dimension)).toContain(dimension);
    const beforeDisputedSuggestion = structuredClone(pictureOf(file));
    for (const value of [corrected, 'unknown', original]) {
      expect(() => setStaffPicture(file, { dimension, value, basis: 'staff_suggested' }, deps)).toThrow(
        TypeError,
      );
      expect(pictureOf(file)).toEqual(beforeDisputedSuggestion);
    }
    const repeated = customerSays(file, text, {}, deps);
    expect(recordCustomerPicture(file, [statement(repeated.id, dimension, corrected, quote)], deps)).toEqual([
      `picture dispute: ${dimension}`,
    ]);
    const retained = structuredClone(fact(file, dimension));
    expect(retained).toMatchObject({ value: original, basis: 'staff_set', status: 'disputed' });
    expect(retained.evidenceIds).toEqual(expect.arrayContaining(disputed.evidenceIds));
    setStaffPicture(file, { dimension, value: corrected, basis: 'staff_set' }, deps);
    expect(fact(file, dimension)).toMatchObject({
      value: corrected,
      basis: 'staff_set',
      status: 'confirmed',
      supersedes: retained.id,
    });
    expect(pictureOf(file).history).toEqual(expect.arrayContaining([retained]));
  },
);

it.each([
  ['property', 'landlord', 'own_home', 'My rental', 'my own home', 'My rental and my own home'],
  [
    'detail',
    'concise',
    'detailed',
    'Keep it short',
    'detailed breakdown',
    'Keep it short with a detailed breakdown',
  ],
  [
    'urgency',
    'preferred_by',
    'urgent',
    'Ideally before Friday',
    'urgent',
    'Ideally before Friday, this is urgent',
  ],
  [
    'communication',
    'text_only',
    'call_requested',
    'Please text only',
    'please call me',
    'Please text only and please call me',
  ],
  ['payer', 'same', 'distinct', 'I will pay', 'the company will pay', 'I will pay and the company will pay'],
  [
    'decisionMaker',
    'same',
    'distinct',
    'I approve',
    'the company will approve',
    'I approve and the company will approve',
  ],
  [
    'priceSensitivity',
    'explicitly_comparing',
    'best_price_requested',
    'comparing quotes',
    'best price',
    'I am comparing quotes and want your best price',
  ],
  [
    'concerns',
    'proof_of_work',
    'invoice_records',
    'proof of work',
    'invoice',
    'Please include proof of work and an invoice',
  ],
] as const)(
  'recovers amended customer %s evidence and replays restored fingerprints',
  (dimension, first, second, firstQuote, secondQuote, original) => {
    const { file, turn } = openConversation(
      { kind: 'call_transcript', channel: 'call', text: `Customer: ${original}` },
      deps,
    );
    const input = [
      statement(turn.id, dimension, first, firstQuote),
      statement(turn.id, dimension, second, secondQuote),
    ] as const;
    expect(recordCustomerPicture(file, input, deps)).toEqual([]);
    const current = (value: string) =>
      pictureOf(file).facts.find((f) => f.dimension === dimension && f.value === value);
    const expected = dimension === 'concerns' ? 'confirmed' : 'disputed';
    expect(current(second)).toMatchObject({ status: expected, basis: 'said', sourceTurnId: turn.id });
    const initial = structuredClone(pictureOf(file));
    expect(recordCustomerPicture(file, input, deps)).toEqual([]);
    expect(pictureOf(file)).toEqual(initial);
    amendTurn(
      file,
      { turnId: turn.id, kind: 'transcript', body: `Customer: ${firstQuote}`, by: 'Ben' },
      deps,
    );
    expect(recordCustomerPicture(file, [], deps)).toEqual([]);
    expect(current(second)?.status).toBe('expired');
    expect(recordCustomerPicture(file, [input[0]], deps)).toEqual([]);
    expect(current(first)).toMatchObject({ status: 'confirmed', sourceTurnId: turn.id });
    expect(pictureOf(file).facts.some((f) => f.dimension === dimension && f.status === 'disputed')).toBe(
      false,
    );
    const corrected = structuredClone(pictureOf(file));
    expect(recordCustomerPicture(file, [input[0]], deps)).toEqual([]);
    expect(pictureOf(file)).toEqual(corrected);
    amendTurn(file, { turnId: turn.id, kind: 'transcript', body: `Customer: ${original}`, by: 'Ben' }, deps);
    expect(recordCustomerPicture(file, input, deps)).toEqual([]);
    expect(current(second)?.status).toBe(expected);
    const restored = structuredClone(pictureOf(file));
    expect(recordCustomerPicture(file, input, deps)).toEqual([]);
    expect(pictureOf(file)).toEqual(restored);
    amendTurn(
      file,
      { turnId: turn.id, kind: 'transcript', body: `Customer: ${firstQuote}`, by: 'Ben' },
      deps,
    );
    expect(recordCustomerPicture(file, [input[0]], deps)).toEqual([]);
    expect(current(first)?.status).toBe('confirmed');
    expect(customerPictureAccess(file)?.picture?.history).toEqual(
      expect.arrayContaining(initial.facts.filter((f) => f.dimension === dimension)),
    );
    expect(pictureOf(file).evidence).toEqual(expect.arrayContaining(initial.evidence));
  },
);

it.each([false, true])('preserves staff authority under transcript amendment with disputed=%s', (dispute) => {
  const { file } = openConversation({ text: 'Please quote my repair' }, deps);
  setStaffPicture(file, { dimension: 'property', value: 'landlord', basis: 'staff_set' }, deps);
  const turn = customerSays(
    file,
    'Customer: My own home',
    { kind: 'call_transcript', channel: 'call' },
    deps,
  );
  const input = statement(turn.id, 'property', 'own_home', 'My own home');
  if (dispute) expect(recordCustomerPicture(file, [input], deps)).toEqual(['picture dispute: property']);
  const authority = structuredClone(fact(file, 'property'));
  amendTurn(file, { turnId: turn.id, kind: 'transcript', body: 'Customer: My rental', by: 'Ben' }, deps);
  expect(
    recordCustomerPicture(file, [statement(turn.id, 'property', 'landlord', 'My rental')], deps),
  ).toEqual([]);
  expect(fact(file, 'property')).toEqual(authority);
  amendTurn(file, { turnId: turn.id, kind: 'transcript', body: 'Customer: My own home', by: 'Ben' }, deps);
  expect(recordCustomerPicture(file, [], deps)).toEqual([]);
  expect(fact(file, 'property')).toEqual(authority);
  if (dispute) {
    expect(recordCustomerPicture(file, [input], deps)).toEqual([]);
    expect(fact(file, 'property')).toEqual(authority);
  }
});

it.each([
  ['property', 'landlord', 'My rental'],
  ['detail', 'detailed', 'Please give me a detailed breakdown'],
  ['communication', 'call_requested', 'Please call me'],
  ['urgency', 'urgent', 'I need it soon'],
  ['priceSensitivity', 'explicitly_comparing', 'I am comparing quotes'],
  ['payer', 'same', 'I will pay'],
  ['decisionMaker', 'same', 'I decide'],
] as const)(
  'preserves an unknown staff %s correction against replay and suggestions',
  (dimension, value, text) => {
    const { file, turn } = openConversation({ text }, deps);
    const proposal = statement(turn.id, dimension, value, text);
    recordCustomerPicture(file, [proposal], deps);
    expect(fact(file, dimension)).toMatchObject({ value, status: 'confirmed' });
    setStaffPicture(file, { dimension, value: 'unknown', basis: 'staff_set' }, deps);
    const unknown = structuredClone(fact(file, dimension));
    expect(unknown).toMatchObject({ value: null, basis: 'staff_set', status: 'unknown' });
    expect(pictureGaps(file).map((gap) => gap.dimension)).toContain(dimension);
    for (const suggestion of [value, 'unknown']) {
      expect(() =>
        setStaffPicture(file, { dimension, value: suggestion, basis: 'staff_suggested' }, deps),
      ).toThrow();
      expect(fact(file, dimension)).toEqual(unknown);
    }
    customerSays(file, 'Thanks for checking', {}, deps);
    const before = structuredClone(pictureOf(file));
    recordCustomerPicture(file, [proposal], deps);
    recordCustomerPicture(file, [proposal], deps);
    expect(pictureOf(file)).toEqual(before);
    const later = customerSays(file, text, {}, deps);
    recordCustomerPicture(file, [{ ...statement(later.id, dimension, value, text), basis: 'hedged' }], deps);
    expect(fact(file, dimension)).toEqual(unknown);
    recordCustomerPicture(file, [statement(later.id, dimension, value, text)], deps);
    expect(fact(file, dimension)).toMatchObject({
      value,
      basis: 'said',
      status: 'confirmed',
      sourceTurnId: later.id,
    });
  },
);

it('keeps an unknown staff concern slot authoritative against unconfirmed input', () => {
  const { file, turn } = openConversation({ text: 'Please include proof of work' }, deps);
  setStaffPicture(file, { dimension: 'concerns', value: 'unknown', basis: 'staff_set' }, deps);
  const unknown = structuredClone(fact(file, 'concerns'));
  recordCustomerPicture(file, [statement(turn.id, 'concerns', 'proof_of_work', 'proof of work')], deps);
  expect(fact(file, 'concerns')).toEqual(unknown);
  const later = customerSays(file, 'Please include proof of work', {}, deps);
  recordCustomerPicture(
    file,
    [{ ...statement(later.id, 'concerns', 'proof_of_work', 'proof of work'), basis: 'hedged' }],
    deps,
  );
  expect(fact(file, 'concerns')).toEqual(unknown);
  expect(() =>
    setStaffPicture(file, { dimension: 'concerns', value: 'proof_of_work', basis: 'staff_suggested' }, deps),
  ).toThrow();
  recordCustomerPicture(file, [statement(later.id, 'concerns', 'proof_of_work', 'proof of work')], deps);
  expect(fact(file, 'concerns')).toMatchObject({ value: 'proof_of_work', status: 'confirmed' });
});

// The one functional chat question says why it is asked, so its answer can carry the rest in one go
// (who pays, who approves, where the paperwork goes) without a second question.
it('asks one approval or payer question, with its reason, only where the other is known to be someone else', () => {
  const { file, turn } = openConversation({ text: 'The landlord needs to approve this repair.' }, deps);
  expect(nextPictureQuestion(file)).toBeNull();
  recordCustomerPicture(
    file,
    [statement(turn.id, 'decisionMaker', 'distinct', 'The landlord needs to approve')],
    deps,
  );
  // Never while the job is still being scoped: it is asked once it can change the next action.
  expect(nextPictureQuestion(file)).toBeNull();
  file.stage = 'ready';
  const payer = nextPictureQuestion(file)!;
  expect(payer).toBe('Who will be paying for the work, so the quote and invoice go to the right place?');
  expect(payer.match(/\?/g)).toHaveLength(1);
  const answer = customerSays(file, 'The landlord will pay, and please send the invoice to him.', {}, deps);
  recordCustomerPicture(
    file,
    [
      statement(answer.id, 'payer', 'distinct', 'The landlord will pay'),
      statement(answer.id, 'concerns', 'invoice_records', 'send the invoice to him'),
    ],
    deps,
  );
  expect(fact(file, 'payer')).toMatchObject({ value: 'distinct', status: 'confirmed' });
  expect(fact(file, 'concerns')).toMatchObject({ value: 'invoice_records', status: 'confirmed' });
  expect(nextPictureQuestion(file)).toBeNull();

  const other = openConversation({ text: 'The company will pay for this.' }, deps);
  recordCustomerPicture(
    other.file,
    [statement(other.turn.id, 'payer', 'distinct', 'The company will pay')],
    deps,
  );
  other.file.stage = 'quoted';
  expect(nextPictureQuestion(other.file)).toBe(
    'Who needs to approve the quote, so we send it to the right person?',
  );
});

// Firstmate, 5 Nov 2026: an ambiguous statement is a notice in the context view, never a queue card
// or a hand-off, kept once per statement; a factual conflict with what staff set is still Ben's.
describe('picture notices', () => {
  it('keeps one notice per ambiguous statement, however often and in whatever span it is read again', () => {
    const { file, turn } = openConversation({ text: "NG7 2AB. It's my own house, not a rental." }, deps);
    const whole = statement(turn.id, 'property', 'own_home', "It's my own house, not a rental.");
    const span = statement(turn.id, 'property', 'own_home', 'my own house');
    expect(recordCustomerPicture(file, [whole], deps)).toEqual(['picture review: property']);
    expect(fact(file, 'property')).toMatchObject({ value: 'own_home', status: 'supported' });
    expect(pictureOf(file).notices).toMatchObject([
      {
        dimension: 'property',
        value: 'own_home',
        polarity: 'asserted',
        quote: "It's my own house, not a rental.",
        sourceTurnId: turn.id,
      },
    ]);
    // Later turns read the whole thread again: the same words, the same span or a shorter one.
    expect(recordCustomerPicture(file, [whole], deps)).toEqual([]);
    expect(recordCustomerPicture(file, [span], deps)).toEqual([]);
    expect(pictureOf(file).notices).toHaveLength(1);
    // Never confirmed, so presentation and money see nothing of it.
    expect(fact(file, 'property').status).not.toBe('confirmed');
    expect(presentationOf(file).evidenceIds).toEqual([]);
    // The notice is part of the picture Ben's context view and a subject-access copy carry.
    expect(customerContextView(file).picture?.notices).toHaveLength(1);
    expect(customerPictureAccess(file)?.picture?.notices).toHaveLength(1);
  });

  it('notes a second statement of its own, and drops a notice once its words are gone', () => {
    const { file, turn } = openConversation({ text: "It's my own house, not a rental." }, deps);
    recordCustomerPicture(
      file,
      [statement(turn.id, 'property', 'own_home', "It's my own house, not a rental.")],
      deps,
    );
    const call = customerSays(
      file,
      'Customer: No rush at all, not urgent.',
      { kind: 'call_transcript', channel: 'call' },
      deps,
    );
    expect(recordCustomerPicture(file, [statement(call.id, 'urgency', 'none', 'not urgent')], deps)).toEqual([
      'picture review: urgency',
    ]);
    expect(pictureOf(file).notices?.map((n) => n.dimension)).toEqual(['property', 'urgency']);
    amendTurn(
      file,
      { turnId: call.id, kind: 'transcript', body: 'Customer: Sometime next month is fine.', by: 'Ben' },
      deps,
    );
    recordCustomerPicture(file, [], deps);
    expect(pictureOf(file).notices?.map((n) => n.dimension)).toEqual(['property']);
  });

  it('puts only a dispute with what staff set on the queue', () => {
    expect(pictureChangeNeedsCard('picture dispute: property')).toBe(true);
    expect(pictureChangeNeedsCard('picture review: property')).toBe(false);
    expect(pictureChangeNeedsCard('property: unsupported customer evidence')).toBe(false);
  });
});

// The local messaging bench, 5 Nov 2026: the customer said "I've moved into a new house", the
// extraction pass read it as their own home, and the postcode ask still asked whose place it was.
it('knows whose place the job is at from a said signal, the context reading or a property fact', () => {
  const said = openConversation(
    { text: "I've moved into a new house and I've got 3 large windows I want poles fitting on" },
    deps,
  );
  expect(whosePlaceSaid(said.file)).toBe(false);
  expect(
    recordSaidContext(
      said.file,
      [
        {
          kind: 'says_own_home',
          quote: "I've moved into a new house",
          confidence: 0.95,
          turnId: said.turn.id,
        },
      ],
      deps,
    ),
  ).toEqual([]);
  expect(whosePlaceSaid(said.file)).toBe(true);
  expect(readCaseContext(said.file, deps)!.property.value).toBe('own_home');
  // The reading alone says it, with the signal gone.
  said.file.context!.signals = [];
  expect(whosePlaceSaid(said.file)).toBe(true);

  const pictured = openConversation({ text: 'It is a flat I rent out' }, deps);
  recordCustomerPicture(
    pictured.file,
    [statement(pictured.turn.id, 'property', 'landlord', 'a flat I rent out')],
    deps,
  );
  expect(whosePlaceSaid(pictured.file)).toBe(true);

  // Something else about their situation says nothing of whose place it is.
  const other = openConversation({ text: 'I am not there at the minute, can I get a quote?' }, deps);
  expect(
    recordSaidContext(
      other.file,
      [
        {
          kind: 'says_wont_be_there',
          quote: 'I am not there at the minute',
          confidence: 0.95,
          turnId: other.turn.id,
        },
      ],
      deps,
    ),
  ).toEqual([]);
  readCaseContext(other.file, deps);
  expect(whosePlaceSaid(other.file)).toBe(false);
});

// Intent (HAO-391, the captain: "build this around the segments pain points"): the Handy Guarantee's
// order and fears follow whose property it is, and only a business premises is offered evenings or
// weekends.
describe('the Handy Guarantee set out by whose property it is', () => {
  const standard = [
    'put_right',
    'fixed_price',
    'pay_after',
    'vetted',
    'invoice_record',
    'tidy_up',
    'refund_if_we_cancel',
  ];
  it.each([
    ['own_home', 'home', standard],
    [
      'landlord',
      'letting',
      ['put_right', 'pay_after', 'invoice_record', 'fixed_price', 'vetted', 'tidy_up', 'refund_if_we_cancel'],
    ],
    [
      'managing_agent',
      'agent',
      ['vetted', 'fixed_price', 'invoice_record', 'put_right', 'pay_after', 'tidy_up', 'refund_if_we_cancel'],
    ],
    [
      'business_premises',
      'business',
      [
        'vetted',
        'invoice_record',
        'fixed_price',
        'put_right',
        'pay_after',
        'tidy_up',
        'refund_if_we_cancel',
        'out_of_hours_business',
      ],
    ],
  ])('sets out %s', (value, fears, guaranteeOrder) => {
    const { file } = openConversation({ text: 'A shelf needs fixing.' }, deps);
    setStaffPicture(file, { dimension: 'property', value, basis: 'staff_set' }, deps);
    expect(presentationOf(file)).toMatchObject({ fears, guaranteeOrder });
  });

  it.each([
    ['own_home', ['arrival_window', 'photo_report', 'key_collection', 'tenant_liaison']],
    ['landlord', ['tenant_liaison', 'alarm_check', 'photo_report', 'key_collection', 'arrival_window']],
    ['managing_agent', ['photo_report', 'key_collection', 'tenant_liaison', 'alarm_check', 'arrival_window']],
    ['business_premises', ['arrival_window', 'photo_report', 'key_collection', 'tenant_liaison']],
  ])(
    'sets out the extras for %s best suited first, and for nobody known in the standard order',
    (value, extrasOrder) => {
      const { file } = openConversation({ text: 'A shelf needs fixing.' }, deps);
      expect(presentationOf(file).extrasOrder).toEqual(STANDARD_EXTRAS_ORDER);
      setStaffPicture(file, { dimension: 'property', value, basis: 'staff_set' }, deps);
      expect(presentationOf(file).extrasOrder).toEqual(extrasOrder);
    },
  );

  it.each([
    ['own_home', ['arrival_window', 'photo_report']],
    ['landlord', ['tenant_liaison', 'alarm_check', 'photo_report', 'key_collection']],
    ['managing_agent', ['photo_report', 'key_collection', 'tenant_liaison', 'alarm_check']],
    ['business_premises', ['arrival_window', 'photo_report', 'key_collection']],
  ])('lists the extras after paying for %s, and the standard four for nobody known', (value, listed) => {
    const { file } = openConversation({ text: 'A shelf needs fixing.' }, deps);
    expect(presentationOf(file).extrasAfterPayment).toEqual(STANDARD_EXTRAS_ORDER);
    setStaffPicture(file, { dimension: 'property', value, basis: 'staff_set' }, deps);
    expect(presentationOf(file).extrasAfterPayment).toEqual(listed);
  });

  it('stays standard with neutral words until the property is known well enough', () => {
    const { file } = openConversation({ text: 'A shelf needs fixing.' }, deps);
    const neutral = { fears: 'neutral', guaranteeOrder: standard };
    expect(presentationOf(file)).toMatchObject(neutral);
    // Low confidence: Ben's suggestion nobody has agreed to.
    setStaffPicture(
      file,
      { dimension: 'property', value: 'business_premises', basis: 'staff_suggested' },
      deps,
    );
    expect(presentationOf(file)).toMatchObject(neutral);
    const disputed = openConversation({ text: 'My rental and my own home.' }, deps);
    recordCustomerPicture(
      disputed.file,
      [
        statement(disputed.turn.id, 'property', 'landlord', 'My rental'),
        statement(disputed.turn.id, 'property', 'own_home', 'my own home'),
      ],
      deps,
    );
    expect(fact(disputed.file, 'property').status).toBe('disputed');
    expect(presentationOf(disputed.file)).toMatchObject(neutral);
  });
});
