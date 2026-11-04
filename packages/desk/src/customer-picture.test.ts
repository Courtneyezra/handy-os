import { describe, expect, it } from 'vitest';
import { PictureFact, type PictureStatement } from '@handy-os/contracts';
import { amendTurn } from './case-file';
import { customerContextView } from './customer-context';
import { customerSays, openConversation } from './testing';
import {
  customerPictureAccess,
  pictureGaps,
  pictureOf,
  presentationOf,
  recordCustomerPicture,
  recordPresentation,
  setStaffPicture,
} from './customer-picture';

const deps = { now: () => new Date('2026-11-04T10:00:00Z') };
const statement = (
  turnId: string,
  dimension: PictureStatement['dimension'],
  value: string,
  quote: string,
) => ({ turnId, dimension, value, quote, basis: 'said' as const, speaker: 'customer' as const, message: 1 });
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

  it('leaves contradictory evidence disputed and refuses negation, proxies and protected details', () => {
    const { file, turn } = openConversation(
      {
        text: 'My rental and my own home. I am not urgent. My mum needs reassurance. Wealthy landlord. Do not classify me. This is not my own home, not a rental. My own home, not a rental, wealthy.',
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
    for (const input of [
      statement(turn.id, 'urgency', 'urgent', 'not urgent'),
      statement(turn.id, 'concerns', 'vetting', 'My mum needs reassurance'),
      statement(turn.id, 'property', 'landlord', 'Wealthy landlord'),
      statement(turn.id, 'property', 'own_home', 'This is not my own home, not a rental.'),
      statement(turn.id, 'property', 'own_home', 'My own home, not a rental, wealthy.'),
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
      },
    ],
    deps,
  );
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
    'Actually this is my own home, not a rental. Please give me a detailed breakdown instead of keeping it short.',
    {},
    deps,
  );
  const property = statement(
    correction.id,
    'property',
    'own_home',
    'Actually this is my own home, not a rental.',
  );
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

describe('communication evidence polarity', () => {
  it.each([
    ['Please call me', 'call_requested', 'call_requested'],
    ['Please text me', 'text_only', 'text_only'],
    ["Don't call me", 'text_only', 'text_only'],
    ['Do not call me', 'text_only', 'text_only'],
    ["Don't just text; please call me", 'call_requested', 'call_requested'],
    ['No preference', 'no_preference', 'current'],
  ])('accepts %s as %s', (text, value, channel) => {
    const { file, turn } = openConversation({ text }, deps);
    expect(recordCustomerPicture(file, [statement(turn.id, 'communication', value, text)], deps)).toEqual([]);
    expect(fact(file, 'communication')).toMatchObject({ value, status: 'confirmed', sourceTurnId: turn.id });
    expect(presentationOf(file).channel).toBe(channel);
  });

  it.each([
    ["Don't call me", 'call_requested', "Don't call me"],
    ['Do not call me', 'call_requested', 'call me'],
    ["Don't just text", 'text_only', "Don't just text"],
    ["Don't just text", 'text_only', 'just text'],
    ['Do not text me', 'text_only', 'Do not text me'],
    ['Not text only', 'text_only', 'text only'],
    ['Not no preference', 'no_preference', 'no preference'],
  ])('rejects %s as %s even with a shortened quote', (text, value, quote) => {
    const { file, turn } = openConversation({ text }, deps);
    expect(
      recordCustomerPicture(file, [statement(turn.id, 'communication', value, quote)], deps),
    ).toHaveLength(1);
    expect(fact(file, 'communication').status).toBe('unknown');
    expect(presentationOf(file).channel).toBe('current');
  });

  it.each([
    ["Don't call me", 'call_requested', false],
    ["Don't just text", 'text_only', false],
    ["Don't call me", 'text_only', true],
    ['Please call me', 'call_requested', true],
  ])('checks the polarity of the agreed call suggestion %s', (suggestion, value, accepted) => {
    const { file, turn } = openConversation(
      { kind: 'call_transcript', channel: 'call', text: `Ben: ${suggestion}\nCustomer: Yes please.` },
      deps,
    );
    expect(
      recordCustomerPicture(file, [statement(turn.id, 'communication', value, 'Yes please.')], deps),
    ).toHaveLength(accepted ? 0 : 1);
    expect(presentationOf(file).channel).toBe(accepted ? value : 'current');
  });

  it('applies opposite requests and explicit withdrawals without reversing them', () => {
    const { file, turn } = openConversation({ text: 'Please call me' }, deps);
    recordCustomerPicture(
      file,
      [statement(turn.id, 'communication', 'call_requested', 'Please call me')],
      deps,
    );
    setStaffPicture(file, { dimension: 'communication', value: 'call_requested', basis: 'staff_set' }, deps);
    const correction = customerSays(file, "Don't call me", {}, deps);
    expect(
      recordCustomerPicture(
        file,
        [statement(correction.id, 'communication', 'text_only', "Don't call me")],
        deps,
      ),
    ).toEqual([]);
    expect(presentationOf(file).channel).toBe('text_only');
    const withdrawn = customerSays(file, "Don't just text", {}, deps);
    expect(
      recordCustomerPicture(
        file,
        [
          {
            ...statement(withdrawn.id, 'communication', 'text_only', "Don't just text"),
            operation: 'retract',
          },
        ],
        deps,
      ),
    ).toEqual([]);
    expect(presentationOf(file).channel).toBe('current');
    const call = customerSays(file, 'Please call me', {}, deps);
    expect(
      recordCustomerPicture(
        file,
        [statement(call.id, 'communication', 'call_requested', 'Please call me')],
        deps,
      ),
    ).toEqual([]);
    expect(presentationOf(file).channel).toBe('call_requested');
  });
});

describe('assertion-scoped evidence validation', () => {
  const negatives = [
    ['property', 'own_home', 'This is not my own home', 'my own home'],
    ['property', 'landlord', 'This is not my rental', 'my rental'],
    ['urgency', 'urgent', 'This is not urgent', 'urgent'],
    ['urgency', 'none', 'I am not flexible', 'flexible'],
    ['priceSensitivity', 'explicitly_comparing', 'I am not comparing quotes', 'comparing quotes'],
    ['priceSensitivity', 'explicitly_budget_limited', 'I am not working to a £20.00 budget', 'budget'],
    ['detail', 'detailed', "Don't give me a detailed breakdown", 'detailed breakdown'],
    ['payer', 'same', "Don't assume I will pay", 'I will pay'],
    ['decisionMaker', 'same', 'It is not true that I approve', 'I approve'],
    ['concerns', 'proof_of_work', 'I do not need proof of work', 'proof of work'],
    ['communication', 'call_requested', "Don't call me", 'call me'],
    ['communication', 'text_only', "Don't just text", 'just text'],
  ] as const;

  it.each(negatives)('rejects shortened negative %s evidence: %s', (dimension, value, text, quote) => {
    const { file, turn } = openConversation({ text }, deps);
    expect(recordCustomerPicture(file, [statement(turn.id, dimension, value, quote)], deps)).toHaveLength(1);
    expect(fact(file, dimension).status).toBe('unknown');
    expect(presentationOf(file)).toMatchObject({ channel: 'current', detail: 'standard', evidenceIds: [] });
  });

  it.each(negatives)('rejects agreement to a negative %s assertion: %s', (dimension, value, suggestion) => {
    const { file, turn } = openConversation(
      { kind: 'call_transcript', channel: 'call', text: `Ben: ${suggestion}\nCustomer: Yes please.` },
      deps,
    );
    expect(
      recordCustomerPicture(file, [statement(turn.id, dimension, value, 'Yes please.')], deps),
    ).toHaveLength(1);
    expect(fact(file, dimension).status).toBe('unknown');
  });

  it.each([
    [
      'communication',
      'call_requested',
      'Please call me; the door is not a fire door',
      'Please call me',
      { channel: 'call_requested' },
    ],
    [
      'communication',
      'text_only',
      'Please text only; I cannot send a video',
      'Please text only',
      { channel: 'text_only' },
    ],
    ['payer', 'same', 'I will pay; please do not call', 'I will pay', { payerNote: 'none' }],
    [
      'detail',
      'detailed',
      'Please give me a detailed breakdown. I cannot send a video.',
      'detailed breakdown',
      { detail: 'detailed' },
    ],
    ['urgency', 'none', 'No rush; I cannot send a video', 'No rush', { leadWith: 'standard' }],
    [
      'priceSensitivity',
      'explicitly_budget_limited',
      "I can't afford this; please do not call",
      "I can't afford this",
      { leadWith: 'inclusions' },
    ],
  ] as const)(
    'keeps a positive %s assertion despite unrelated negation',
    (dimension, value, text, quote, directives) => {
      const { file, turn } = openConversation({ text }, deps);
      expect(recordCustomerPicture(file, [statement(turn.id, dimension, value, quote)], deps)).toEqual([]);
      expect(fact(file, dimension)).toMatchObject({ value, status: 'confirmed' });
      expect(presentationOf(file)).toMatchObject(directives);
    },
  );

  it('validates a broad quote and an agreed suggestion clause by clause', () => {
    const text = 'Please call me; the door is not a fire door';
    const { file, turn } = openConversation({ text }, deps);
    expect(
      recordCustomerPicture(file, [statement(turn.id, 'communication', 'call_requested', text)], deps),
    ).toEqual([]);
    const call = openConversation(
      {
        kind: 'call_transcript',
        channel: 'call',
        text: 'Ben: Please give me a detailed breakdown; I cannot send a video.\nCustomer: Yes please.',
      },
      deps,
    );
    expect(
      recordCustomerPicture(call.file, [statement(call.turn.id, 'detail', 'detailed', 'Yes please.')], deps),
    ).toEqual([]);
    expect(presentationOf(call.file).detail).toBe('detailed');
  });

  it('keeps the exact live correction usable while unrelated work and media assertions remain separate', () => {
    const { file } = openConversation({ text: 'Please quote the door repair.' }, deps);
    setStaffPicture(file, { dimension: 'property', value: 'landlord', basis: 'staff_set' }, deps);
    setStaffPicture(file, { dimension: 'detail', value: 'concise', basis: 'staff_set' }, deps);
    const text =
      'Actually this is my own home, not a rental. Please give me a detailed breakdown instead of keeping it short. The postcode is NG1 1AA. There is just one internal wooden door catching at the top; hinges are sound and it has been sticking for months. I cannot send a photo or video. Please price it from my description.';
    const turn = customerSays(file, text, {}, deps);
    expect(
      recordCustomerPicture(
        file,
        [
          statement(turn.id, 'property', 'own_home', 'Actually this is my own home, not a rental.'),
          statement(
            turn.id,
            'detail',
            'detailed',
            'Please give me a detailed breakdown instead of keeping it short.',
          ),
        ],
        deps,
      ),
    ).toEqual(['picture dispute: property']);
    expect(fact(file, 'property')).toMatchObject({
      value: 'landlord',
      basis: 'staff_set',
      status: 'disputed',
    });
    expect(fact(file, 'detail')).toMatchObject({ value: 'detailed', basis: 'said', status: 'confirmed' });
    expect(presentationOf(file).detail).toBe('detailed');
    expect(customerPictureAccess(file)?.picture?.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ turnId: turn.id, quote: 'Actually this is my own home, not a rental.' }),
      ]),
    );
  });
});

describe('independent assertions and withdrawals', () => {
  const independent = [
    [
      'detail',
      'detailed',
      'Please give me a detailed breakdown, I cannot send a video',
      'detailed breakdown',
    ],
    [
      'detail',
      'detailed',
      'Please give me a detailed breakdown and I cannot send a video',
      'detailed breakdown',
    ],
    [
      'detail',
      'detailed',
      'Please give me a detailed breakdown and cannot send a video',
      'detailed breakdown',
    ],
    ['communication', 'call_requested', 'Please call me, the door is not a fire door', 'Please call me'],
    ['communication', 'call_requested', 'Please call me and the door is not a fire door', 'Please call me'],
    ['communication', 'text_only', 'Please text only, I cannot send a video', 'Please text only'],
    ['communication', 'text_only', 'Please text only and I cannot send a video', 'Please text only'],
    ['payer', 'same', 'I will pay, please do not call', 'I will pay'],
    ['payer', 'same', 'I will pay and please do not call', 'I will pay'],
    ['property', 'own_home', 'This is my own home, I cannot send a video', 'my own home'],
    ['property', 'own_home', 'This is my own home and I cannot send a video', 'my own home'],
    [
      'detail',
      'detailed',
      'I cannot send a video, please give me a detailed breakdown',
      'detailed breakdown',
    ],
    [
      'detail',
      'detailed',
      'I cannot send a video but please give me a detailed breakdown',
      'detailed breakdown',
    ],
  ] as const;

  it.each(independent)('keeps independent affirmative %s evidence in %s', (dimension, value, text, quote) => {
    const { file, turn } = openConversation({ text }, deps);
    expect(recordCustomerPicture(file, [statement(turn.id, dimension, value, quote)], deps)).toEqual([]);
    expect(fact(file, dimension)).toMatchObject({ value, status: 'confirmed' });
    const later = customerSays(file, text, {}, deps);
    const version = pictureOf(file).version;
    expect(
      recordCustomerPicture(
        file,
        [{ ...statement(later.id, dimension, value, text), operation: 'retract' }],
        deps,
      ),
    ).toHaveLength(1);
    expect(pictureOf(file).version).toBe(version);
    expect(fact(file, dimension)).toMatchObject({ value, status: 'confirmed' });
  });

  it.each(independent)('keeps independent agreed %s evidence in %s', (dimension, value, suggestion) => {
    const { file, turn } = openConversation(
      { kind: 'call_transcript', channel: 'call', text: `Ben: ${suggestion}\nCustomer: Yes please.` },
      deps,
    );
    expect(recordCustomerPicture(file, [statement(turn.id, dimension, value, 'Yes please.')], deps)).toEqual(
      [],
    );
    expect(fact(file, dimension)).toMatchObject({ value, status: 'confirmed' });
    const later = customerSays(
      file,
      `Ben: ${suggestion}\nCustomer: Yes please.`,
      { kind: 'call_transcript', channel: 'call' },
      deps,
    );
    expect(
      recordCustomerPicture(
        file,
        [{ ...statement(later.id, dimension, value, 'Yes please.'), operation: 'retract' }],
        deps,
      ),
    ).toHaveLength(1);
    expect(fact(file, dimension)).toMatchObject({ value, status: 'confirmed' });
  });

  it.each(['direct', 'agreed'] as const)(
    'supersedes staff concise through %s evidence without a false withdrawal',
    (mode) => {
      const { file } = openConversation({ text: 'Please quote the repair.' }, deps);
      setStaffPicture(file, { dimension: 'detail', value: 'concise', basis: 'staff_set' }, deps);
      const assertion = 'Please give me a detailed breakdown, I cannot send a video';
      const turn = customerSays(
        file,
        mode === 'direct' ? assertion : `Ben: ${assertion}\nCustomer: Yes please.`,
        mode === 'direct' ? {} : { kind: 'call_transcript', channel: 'call' },
        deps,
      );
      const quote = mode === 'direct' ? 'detailed breakdown' : 'Yes please.';
      expect(recordCustomerPicture(file, [statement(turn.id, 'detail', 'detailed', quote)], deps)).toEqual(
        [],
      );
      expect(presentationOf(file).detail).toBe('detailed');
      const withdrawal = customerSays(
        file,
        mode === 'direct'
          ? "Don't give me a detailed breakdown, I can send a video"
          : "Ben: Don't give me a detailed breakdown, I can send a video\nCustomer: Yes please.",
        mode === 'direct' ? {} : { kind: 'call_transcript', channel: 'call' },
        deps,
      );
      const withdrawalQuote = mode === 'direct' ? "Don't give me a detailed breakdown" : 'Yes please.';
      expect(
        recordCustomerPicture(
          file,
          [{ ...statement(withdrawal.id, 'detail', 'detailed', withdrawalQuote), operation: 'retract' }],
          deps,
        ),
      ).toEqual([]);
      expect(fact(file, 'detail')).toMatchObject({ value: null, status: 'unknown' });
      expect(presentationOf(file).detail).toBe('standard');
    },
  );
});

it('recognizes a denial attached after the supported assertion', () => {
  const { file, turn } = openConversation(
    { text: 'A detailed breakdown is not needed, I can send a video' },
    deps,
  );
  expect(
    recordCustomerPicture(file, [statement(turn.id, 'detail', 'detailed', 'detailed breakdown')], deps),
  ).toHaveLength(1);
  setStaffPicture(file, { dimension: 'detail', value: 'detailed', basis: 'staff_set' }, deps);
  const later = customerSays(file, 'A detailed breakdown is not needed, I can send a video', {}, deps);
  expect(
    recordCustomerPicture(
      file,
      [
        {
          ...statement(later.id, 'detail', 'detailed', 'A detailed breakdown is not needed'),
          operation: 'retract',
        },
      ],
      deps,
    ),
  ).toEqual([]);
  expect(fact(file, 'detail').status).toBe('unknown');
});
