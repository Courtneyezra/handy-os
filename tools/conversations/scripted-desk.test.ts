import { expect, it } from 'vitest';
import { jobsIn, readCase } from './scripted-desk';

it.each(['customer', 'customer (voice note, transcribed)'])(
  'reads %s messages as customer evidence',
  (speaker) => {
    const words = "My bathroom sink drains slowly. Postcode's NG7 3EF.";
    const view = readCase(`1. ${speaker}: ${JSON.stringify(words)}\n2. customer: "Just the sink"`, '');
    expect(view.thread).toEqual([
      { n: 1, from: 'customer', text: words, media: '' },
      { n: 2, from: 'customer', text: 'Just the sink', media: '' },
    ]);
  },
);

it.each(["My bathroom sink's draining really slowly", 'Please unblock the basin'])(
  'recognizes sink drainage work: %s',
  (words) => {
    expect(jobsIn(words)).toEqual(['unblock sink']);
  },
);
