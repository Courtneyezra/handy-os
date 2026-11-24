import { describe, expect, it } from 'vitest';
import {
  customerSuppliedIn,
  feedCaption,
  feedPartText,
  feedSafe,
  feedSafeList,
  feedSummary,
  feedSupply,
  identifying,
  jobFieldKey,
  ownersByWords,
  questionOwners,
  stillToConfirm,
} from './index';

// An invented job of three parts, as one seen in production was shaped.
const LINES = [
  { title: 'Lay decking tiles on the patio', detail: '330 x 242 cm, about 99 tiles', category: 'flooring' },
  { title: 'Hang an internal door', detail: 'One door, 762 mm wide', category: 'door_fitting' },
  { title: 'Sand the hallway floor', detail: 'Pine boards, about 6 m2', category: 'flooring' },
];

describe('which part a sentence is about', () => {
  it('gives a question to the line whose words it shares, and only that line', () => {
    expect(questionOwners({ question: 'Are the hallway boards solid?', field: 'floor_type' }, LINES)).toEqual(
      [2],
    );
    expect(questionOwners({ question: 'Is the door a fire door?', field: null }, LINES)).toEqual([1]);
    expect(questionOwners({ question: 'Is the base under the tiles level?' }, LINES)).toEqual([0]);
  });

  it('calls a question about no line a question of the whole job', () => {
    expect(questionOwners({ question: 'Is there parking outside?', field: null }, LINES)).toEqual([]);
    expect(questionOwners({ question: 'Is it?', field: null }, LINES)).toEqual([]);
  });

  it('shares a question between lines it fits equally', () => {
    const doors = [{ title: 'Plane the bottom of one door' }, { title: 'Plane the bottom of one door' }];
    expect(questionOwners({ question: 'Is it a fire door?' }, doors)).toEqual([0, 1]);
  });

  it('follows a field keyed to one job of a list before any word', () => {
    const field = jobFieldKey('wall_type', 'Hang an internal door');
    expect(questionOwners({ question: 'What is the hallway wall made of?', field }, LINES)).toEqual([1]);
  });

  it('weighs a word of the title over a word of the detail', () => {
    expect(ownersByWords('new pine door', LINES)).toEqual([1]);
    expect(ownersByWords('', LINES)).toEqual([]);
  });

  it('reads the question back out of an assumption written for it', () => {
    expect(
      stillToConfirm('Still to confirm: Are the hallway boards solid? The handyman checks this on arrival.'),
    ).toBe('Are the hallway boards solid?');
    expect(stillToConfirm('One door only')).toBeNull();
  });
});

describe('what the Feed may show', () => {
  it('never shows a price, a length of time or anything that identifies a person', () => {
    expect(feedSafe('  Sand back to   bare wood ')).toBe('Sand back to bare wood');
    expect(feedSafe('Labour at £45 per hour')).toBeNull();
    expect(feedSafe('Takes about 2 hours')).toBeNull();
    expect(feedSafe('Allow half a day')).toBeNull();
    expect(feedSafe('Call 07700 900123 on arrival')).toBeNull();
    expect(feedSafe('Send to someone@example.invalid')).toBeNull();
    expect(feedSafe('Key is at 14 Example Road')).toBeNull();
    expect(feedSafe('Flat is in NG7 2AB')).toBeNull();
    expect(feedSafe('Priya will let you in', ['Priya Example'])).toBeNull();
    expect(identifying('Mrs Example has the key')).toBe(true);
    expect(identifying('Two coats of varnish')).toBe(false);
    expect(feedSafeList(['Two coats', 'two coats', 'Costs £20', 7, 'Edges by hand'])).toEqual([
      'Two coats',
      'Edges by hand',
    ]);
  });
});

describe("a part's detail and description", () => {
  it('keeps a short clause of sizes whole as the detail', () => {
    expect(feedPartText('330 x 242 cm, about 99 tiles')).toEqual({
      detail: '330 x 242 cm, about 99 tiles',
      description: null,
      fromSteps: false,
    });
  });

  it('splits sizes from what the part involves', () => {
    expect(
      feedPartText(
        '330 x 242 cm, about 99 tiles. Clip-together tiles laid over the existing slabs; cut around the drain.',
      ),
    ).toEqual({
      detail: '330 x 242 cm, about 99 tiles',
      description: 'Clip-together tiles laid over the existing slabs. Cut around the drain.',
      fromSteps: false,
    });
  });

  it('lifts the sizes out of a longer sentence, and keeps the sentence', () => {
    const text = feedPartText(
      'Lay interlocking tiles across the whole patio, which is 330 x 242 cm and takes about 99 tiles in all.',
    );
    expect(text.detail).toBe('330 x 242 cm, about 99 tiles');
    expect(text.description).toMatch(/^Lay interlocking tiles/);
  });

  it("uses the quote's steps when the scope says only sizes, and drops a time or a price", () => {
    expect(
      feedPartText('One door, 762 mm wide. About 2 hours.', [
        'Hang the door on three hinges',
        'Fit the latch',
      ]),
    ).toEqual({
      detail: 'One door, 762 mm wide',
      description: 'Hang the door on three hinges. Fit the latch.',
      fromSteps: true,
    });
    expect(feedPartText(null)).toEqual({ detail: null, description: null, fromSteps: false });
  });
});

describe('who brings the materials', () => {
  it('says the customer supplies what the quote marks as theirs', () => {
    expect(
      feedSupply({ materials: [{ name: 'Decking tiles', customerSupplies: true }], assumptions: [] }),
    ).toEqual({ by: 'customer', note: 'Customer supplies decking tiles', customerItems: ['decking tiles'] });
  });

  it('says what he brings, and what the customer supplies beside it', () => {
    expect(
      feedSupply({
        materials: [
          { name: 'Door hinges 75mm' },
          { name: 'Internal door', customerSupplies: true },
          { name: 'Latch' },
        ],
        assumptions: [],
      }),
    ).toEqual({
      by: 'handyman',
      note: 'You bring door hinges 75mm and latch; customer supplies internal door',
      customerItems: ['internal door'],
    });
  });

  it("falls back to the scope's assumptions and what the customer said", () => {
    expect(customerSuppliedIn('Customer supplies the tiles.')).toBe('tiles');
    expect(customerSuppliedIn('Door supplied by the customer')).toBe('door');
    expect(customerSuppliedIn('Customer to provide all paint')).toBe('paint');
    expect(customerSuppliedIn('One door only')).toBeNull();
    expect(feedSupply({ materials: [], assumptions: ['Door supplied by the customer'] })).toEqual({
      by: 'customer',
      note: 'Customer supplies door',
      customerItems: ['door'],
    });
    // Said by the customer, stated by the scope and listed on the quote: named once, in the fewest words.
    expect(
      feedSupply({
        materials: [{ name: 'Decking tiles 30cm', customerSupplies: true }],
        assumptions: ['Customer supplies the tiles'],
        said: ['tiles'],
      }).note,
    ).toBe('Customer supplies tiles');
  });

  it('says so plainly when the quote carries no materials for the part', () => {
    expect(feedSupply({ materials: [], assumptions: ['Assumes the boards are sound'] })).toEqual({
      by: 'none',
      note: 'No materials on the quote for this part',
      customerItems: [],
    });
  });

  it('sums the job up in one line from its parts', () => {
    expect(
      feedSummary([
        { by: 'customer', customerItems: ['tiles'] },
        { by: 'customer', customerItems: ['door'] },
        { by: 'none', customerItems: [] },
      ]),
    ).toBe('3 parts, customer supplies tiles and door');
    expect(feedSummary([{ by: 'handyman', customerItems: [] }])).toBe('1 part, materials to bring');
    expect(
      feedSummary([
        { by: 'none', customerItems: [] },
        { by: 'none', customerItems: [] },
      ]),
    ).toBe('2 parts');
  });
});

describe("a picture's caption", () => {
  it('is the first few words of the description', () => {
    expect(feedCaption('the old brass handles on a pine door')).toBe('Old brass handles on a pine door');
    expect(
      feedCaption(
        'A photo of a bare concrete patio with a drain in one corner and a fence behind. Defects: cracked slab. Text seen: none. (confidence high)',
      ),
    ).toBe('Bare concrete patio with a drain');
  });

  it('is not shown when it could name a person, a place or anything that identifies', () => {
    expect(feedCaption("Priya's hallway with pine boards")).toBeNull();
    expect(feedCaption('a hallway where Priya stands by the door')).toBeNull();
    expect(feedCaption('a parcel addressed to 14 Example Road on the mat')).toBeNull();
    expect(feedCaption('a note with 07700 900123 written on it')).toBeNull();
    expect(feedCaption('the hallway of the example family home', ['Nadia Example'])).toBeNull();
    expect(feedCaption('a letter for mrs Example on the floor')).toBeNull();
    expect(feedCaption('')).toBeNull();
  });

  it('keeps what the model read off a label out of it, and lets an acronym through', () => {
    expect(feedCaption('a tin of paint on a shelf. Text seen: Dulux Trade, for J. Example')).toBe(
      'Tin of paint on a shelf',
    );
    expect(feedCaption('a UPVC door with a cracked panel')).toBe('UPVC door with a cracked panel');
  });
});
