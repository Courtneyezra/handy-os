/**
 * The reviewed knowledge base as a lane reads it (./knowledge.ts): the lookup that picks the
 * candidate rows for a question, the body verbatim, and nothing where no row is reviewed.
 *
 * Lifted from handyservices-app `server/comms-v2/service/service-tools.test.ts`, its `kb_lookup`
 * block. The rest of that file tests the Service lane's own tools, which are not built here.
 */
import { describe, expect, it } from 'vitest';
import { emptyKb, kbLookup, stemsOf, type KbReader } from './knowledge';

const reader: KbReader = {
  async list() {
    return [
      {
        id: 'kb-insured',
        topic: 'Are you insured? Public liability insurance?',
        approvedWords: "Yes, we're fully insured, with public liability cover in place for every job.",
      },
      {
        id: 'kb-areas',
        topic: 'Which areas do you cover?',
        approvedWords: 'We cover Nottingham and the surrounding areas.',
      },
      {
        id: 'kb-receipt',
        topic: 'Can I get a receipt or an invoice?',
        approvedWords: 'Every job comes with an itemised invoice by email, which doubles as your receipt.',
      },
    ];
  },
};

describe('kb_lookup', () => {
  it("with no reader handed in there are no rows, so nothing is ever answered from the model's own knowledge", async () => {
    expect(await kbLookup('are you insured?')).toEqual([]);
    expect(await emptyKb.list()).toEqual([]);
  });
  it('selects reviewed rows by question, best first, with the body verbatim, and may return nothing', async () => {
    expect(await kbLookup('are you insured?', emptyKb)).toEqual([]);
    expect(await kbLookup('ok', reader)).toEqual([]);
    const rows = await kbLookup('Are you insured for this kind of thing?', reader);
    expect(rows[0]).toEqual({
      id: 'kb-insured',
      topic: 'Are you insured? Public liability insurance?',
      body: "Yes, we're fully insured, with public liability cover in place for every job.",
    });
    expect((await kbLookup('could I have a receipt for the last job', reader)).map((r) => r.id)).toEqual([
      'kb-receipt',
    ]);
    expect((await kbLookup('do you cover Beeston', reader)).map((r) => r.id)[0]).toBe('kb-areas');
  });
  it('stems words over three letters and drops stop words, so "insured" finds "insurance"', () => {
    expect(stemsOf('Are you insured?')).toEqual(['insur']);
    expect(stemsOf("What's your receipts policy")).toEqual(['recei', 'polic']);
  });
  // The golden journey, 30 Sep 2026: "how do I pay the balance?" shared no word over three letters
  // with the payment row, so the row was never a candidate and the question was held as no source.
  const shelf: KbReader = {
    async list() {
      return [
        ...(await reader.list()),
        {
          id: 'kb-payment',
          topic: 'How do I pay? Do you take card payments?',
          approvedWords:
            'You can pay by card or bank transfer once the job is done, and the invoice has the details on it.',
        },
        {
          id: 'kb-access',
          topic: 'Does somebody have to be home?',
          approvedWords: 'Somebody needs to let us in at the start, and after that you are free to head out.',
        },
        { id: 'kb-blank', topic: 'Do I need to be in?', approvedWords: '  ' },
      ];
    },
  };
  it('a three-letter content word counts in a row\'s topic, so "how do I pay the balance?" finds the payment row', async () => {
    for (const asked of [
      "How do I pay the balance after you've finished the work?",
      'how do i pay the rest after youve finished?',
      'how do I pay you afterwards',
    ]) {
      expect(
        (await kbLookup(asked, shelf)).map((r) => r.id),
        asked,
      ).toContain('kb-payment');
    }
    expect(
      (
        await kbLookup(
          "Hi Ben, just a couple of quick questions. Do I need to be in when you come round on the tenth? And how do I pay the balance after you've finished the work?",
          shelf,
        )
      )[0]!.id,
    ).toBe('kb-payment');
    // At the start of a word only, and only in the topic: "pay" is not in "repay", and "job" in a body is no match.
    expect(
      await kbLookup('pay', {
        async list() {
          return [
            {
              id: 'kb-loan',
              topic: 'Can I repay over time?',
              approvedWords: 'We take payment once the job is done.',
            },
          ];
        },
      }),
    ).toEqual([]);
    expect((await kbLookup('could I have a receipt for the last job', shelf)).map((r) => r.id)).toEqual([
      'kb-receipt',
    ]);
  });
  it('a question sharing no word with any row still finds nothing on a plain lookup', async () => {
    expect(await kbLookup('do i need to be in when youre here?', shelf)).toEqual([]);
  });
  it('asked for the shelf, the rows that share no word follow the ones that do, so the reading lane can still pick the row that answers', async () => {
    const rows = await kbLookup(
      'do i need to be in when youre here? and how do i pay the rest after youve finished?',
      shelf,
      20,
      { shelf: true },
    );
    expect(rows[0]!.id).toBe('kb-payment');
    expect(rows.map((r) => r.id).sort()).toEqual([
      'kb-access',
      'kb-areas',
      'kb-insured',
      'kb-payment',
      'kb-receipt',
    ]);
    // A question in none of a row's words is still put beside it: whether the row answers is the lane's reading, by id.
    expect(
      (await kbLookup('do i need to be in when youre here?', shelf, 20, { shelf: true })).map((r) => r.id),
    ).toContain('kb-access');
    // The limit still bounds it, best match first; a blank row and a blank question are never candidates.
    expect((await kbLookup('how do I pay?', shelf, 2, { shelf: true })).map((r) => r.id)).toEqual([
      'kb-payment',
      'kb-access',
    ]);
    expect(await kbLookup('   ', shelf, 20, { shelf: true })).toEqual([]);
    expect(await kbLookup('how do I pay?', emptyKb, 20, { shelf: true })).toEqual([]);
  });
  it('is read-only: the reader is the only source and its list is what comes back', async () => {
    let reads = 0;
    const counting: KbReader = {
      async list() {
        reads++;
        return reader.list();
      },
    };
    await kbLookup('insured', counting);
    expect(reads).toBe(1);
  });
});
