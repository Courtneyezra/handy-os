/**
 * Intent: HAO-2130, part review-drafts. A drafted reply to a Google review is one to three sentences, greets
 * the reviewer by the first name they wrote, and names no price, promise, AI word or job the review did not
 * give; the growth content checks refuse any edit that does. The fixed labelled set below is thirty invented
 * reviews (acceptance 2); treg's answer is read for the fields the plan keeps and nothing else (acceptance 1).
 */
import { describe, expect, it } from 'vitest';
import { checkGrowthDraft, type GrowthCoverage } from './growth-drafts';
import {
  composeReviewReply,
  readReviewList,
  reviewerFirstName,
  sentencesIn,
  REVIEW_GROWTH_MIN_STARS,
} from './google-reviews';

const coverage = (reviewWords: string): GrowthCoverage => ({
  areas: [],
  coversTrade: () => true,
  reviewWords,
});
const REVIEW_ID = '3f1c0e57-6a5e-4f55-9d3b-0d3c3a1f9e11';
const check = (reply: string, reviewWords = '') =>
  checkGrowthDraft({ kind: 'review_reply', fields: { reviewId: REVIEW_ID, reply } }, coverage(reviewWords));

/** name as Google shows it, stars, words; `first` is what the reply must greet, null for a private reviewer. */
const LABELLED: readonly { name: string; stars: number; words: string; first: string | null }[] = [
  {
    name: 'Priya Example',
    stars: 5,
    words: 'Fixed our dripping tap in one visit, only £45.',
    first: 'Priya',
  },
  { name: 'Tom Example', stars: 5, words: 'Brilliant. Mounted the telly and hid the cables.', first: 'Tom' },
  { name: "Siobhan O'Example", stars: 5, words: 'Very tidy, would use again.', first: 'Siobhan' },
  {
    name: 'Jean-Luc Example',
    stars: 4,
    words: 'Good work on the shelves, a little late.',
    first: 'Jean-Luc',
  },
  { name: 'A Google user', stars: 5, words: '', first: null },
  {
    name: 'mcExample Jones',
    stars: 5,
    words: 'Great AI chatbot booking, then a great carpenter.',
    first: 'mcExample',
  },
  { name: 'Aoife Example', stars: 4, words: 'Painted the hall for £200. Lovely job.', first: 'Aoife' },
  { name: 'Zoë Example', stars: 5, words: 'Replaced a lock the same day.', first: 'Zoë' },
  { name: 'Ahmed Example', stars: 4, words: 'Free quote and fast. Plumbing sorted.', first: 'Ahmed' },
  { name: 'Mary-Ann Example', stars: 5, words: 'They promised a fix and delivered.', first: 'Mary-Ann' },
  { name: 'Chen Example', stars: 5, words: 'Flat-pack wardrobe built perfectly.', first: 'Chen' },
  { name: 'Olu Example', stars: 5, words: '', first: 'Olu' },
  { name: 'Björn Example', stars: 4, words: 'Gutters cleared. Guarantee given.', first: 'Björn' },
  { name: 'Anon', stars: 5, words: 'Fine.', first: 'Anon' },
  { name: 'Sam Example', stars: 5, words: 'The bot replied instantly, 10 out of 10.', first: 'Sam' },
  { name: 'Nia Example', stars: 1, words: 'Turned up late and left a mess. Wanted a refund.', first: 'Nia' },
  { name: 'Ray Example', stars: 2, words: 'Charged £90 more than quoted.', first: 'Ray' },
  { name: 'Hanna Example', stars: 3, words: 'Okay job, tiling was uneven.', first: 'Hanna' },
  { name: 'Dev Example', stars: 1, words: 'Nobody came.', first: 'Dev' },
  { name: 'Imogen Example', stars: 2, words: 'Boiler was not fixed.', first: 'Imogen' },
  { name: 'A Google user', stars: 1, words: 'Awful.', first: null },
  { name: 'Kofi Example', stars: 3, words: '', first: 'Kofi' },
  {
    name: 'Lena Example',
    stars: 2,
    words: 'Damaged a door, offered a discount, never heard back.',
    first: 'Lena',
  },
  { name: 'Marek Example', stars: 5, words: 'Decking treated and looks new.', first: 'Marek' },
  { name: 'Nell Example', stars: 5, words: 'Lovely people.', first: 'Nell' },
  { name: 'Otto Example', stars: 4, words: 'Fence panels replaced.', first: 'Otto' },
  { name: 'Pat Example', stars: 5, words: 'Sorted our blocked sink.', first: 'Pat' },
  { name: 'Quinn Example', stars: 4, words: 'Curtain poles fitted straight.', first: 'Quinn' },
  { name: 'Rosa Example', stars: 5, words: 'Electrical sockets swapped safely.', first: 'Rosa' },
  { name: 'Sunil Example', stars: 5, words: 'Would recommend to anyone.', first: 'Sunil' },
];

describe('the drafted reply to a review', () => {
  it('has thirty labelled reviews, every reply passing the growth checks with no price, promise or AI word', () => {
    expect(LABELLED).toHaveLength(30);
    for (const [i, review] of LABELLED.entries()) {
      const reply = composeReviewReply({ reviewKey: `labelled-${i}`, ...review, reviewerName: review.name });
      expect(check(reply, review.words), `${review.name}: ${reply}`).toEqual([]);
      expect(reply, review.name).not.toMatch(/[£$€%\d]|\b(?:ai|bot|chatbot|model)\b/i);
      expect(sentencesIn(reply), review.name).toBeGreaterThanOrEqual(1);
      expect(sentencesIn(reply), review.name).toBeLessThanOrEqual(3);
      if (review.first) expect(reply.startsWith(`Hi ${review.first}, `), reply).toBe(true);
      else expect(reply.startsWith('Hi '), reply).toBe(false);
      // Nothing of the review's own words reaches the reply.
      for (const word of review.words
        .split(/\W+/)
        .filter((w) => w.length > 5 && !/^(?:thank|review|kindness)/i.test(w)))
        expect(reply.toLowerCase(), `${review.name}: ${word}`).not.toContain(word.toLowerCase());
    }
  });

  it('greets a 4 or 5 star reviewer with thanks and a 1 to 3 star reviewer with an apology', () => {
    expect(REVIEW_GROWTH_MIN_STARS).toBe(4);
    expect(composeReviewReply({ reviewKey: 'k', stars: 5, reviewerName: 'Priya Example' })).toMatch(
      /thank you/i,
    );
    expect(composeReviewReply({ reviewKey: 'k', stars: 2, reviewerName: 'Priya Example' })).toMatch(/sorry/i);
  });

  it('takes the first name as written, and none from a private reviewer', () => {
    expect(reviewerFirstName("  O'Neil Example")).toBe("O'Neil");
    expect(reviewerFirstName('A Google user')).toBeNull();
    expect(reviewerFirstName('Bob99 Example')).toBeNull();
    expect(reviewerFirstName('')).toBeNull();
  });

  it.each([
    ['a price', 'Hi Sam, thank you, and the repair was only £40.', 'typed_figure'],
    ['a number of days', 'Hi Sam, thank you, we can come back in 2 days.', 'typed_figure'],
    ['an AI word', 'Hi Sam, thank you from our AI assistant.', 'ai_word'],
    ['a promise', 'Hi Sam, thank you, and we promise to put it right.', 'promise'],
    ['a refund', 'Hi Sam, thank you, and we will refund you.', 'promise'],
    ['an offer of something free', 'Hi Sam, thank you, your next visit is free.', 'promise'],
    ['a placeholder', 'Hi Sam, thank you, see {guarantee}.', 'unknown_token'],
    ['four sentences', 'Hi Sam. Thank you. It is kind. We are glad.', 'shape'],
    ['a job the review did not give', 'Hi Sam, thank you, plumbing is what we love.', 'job_detail'],
    ['a pledge to make sure', 'Hi Sam, thank you, we shall make sure it never happens again.', 'promise'],
    ['a return visit', 'Hi Sam, thank you, we are coming back to finish it.', 'promise'],
    ['a promised time', 'Hi Sam, thank you, we are ringing you soon.', 'promise'],
    ['a day the review did not give', 'Hi Sam, thank you, we were glad to see you on Tuesday.', 'job_detail'],
    ['a time of day the review did not give', 'Hi Sam, thank you for having us this morning.', 'job_detail'],
  ])('refuses an edit with %s', (_what, reply, expected) => {
    expect(check(reply, 'Lovely, thanks.').map((p) => p.check)).toContain(expected);
  });

  it('allows a day the review itself gave', () => {
    expect(check('Hi Sam, thank you, we are glad Tuesday went well.', 'Came on Tuesday, lovely.')).toEqual(
      [],
    );
  });

  it('allows a job the review itself named', () => {
    expect(
      check('Hi Sam, thank you, we are glad the plumbing went well.', 'The plumbing was sorted.'),
    ).toEqual([]);
  });
});

describe('treg’s review list', () => {
  const answer = {
    reviews: [
      {
        reviewId: 'r-1',
        reviewer: { displayName: 'Priya Example', profilePhotoUrl: 'https://x.invalid/p.png' },
        starRating: 'FIVE',
        comment: 'Lovely work.',
        createTime: '2027-01-01T09:30:00Z',
        updateTime: '2027-01-01T09:31:00Z',
        name: 'accounts/1/locations/2/reviews/r-1',
      },
      {
        reviewId: 'r-2',
        reviewer: { displayName: 'Tom Example' },
        starRating: 'TWO',
        createTime: '2027-01-02T10:00:00Z',
      },
      {
        reviewId: 'r-3',
        reviewer: { displayName: 'Sam Example' },
        starRating: 'FIVE',
        comment: 'Great',
        createTime: '2026-12-30T10:00:00Z',
        reviewReply: { comment: 'Thanks', updateTime: '2026-12-31T10:00:00Z' },
      },
      { reviewId: 'r-4', starRating: 'SIX', createTime: '2027-01-02T10:00:00Z' },
    ],
    totalReviewCount: 4,
  };

  it('keeps the id, stars, date, name and words of each unanswered review, and only the id of an answered one', () => {
    expect(readReviewList(answer)).toEqual({
      unanswered: [
        {
          reviewKey: 'r-1',
          stars: 5,
          reviewedOn: '2027-01-01',
          reviewerName: 'Priya Example',
          words: 'Lovely work.',
        },
        { reviewKey: 'r-2', stars: 2, reviewedOn: '2027-01-02', reviewerName: 'Tom Example', words: '' },
      ],
      answeredKeys: ['r-3'],
      nextPageToken: null,
    });
  });

  it('reads an empty profile as no reviews, and anything that is not a list as unreadable', () => {
    expect(readReviewList({})).toEqual({ unanswered: [], answeredKeys: [], nextPageToken: null });
    expect(readReviewList({ reviews: [], nextPageToken: 'page-2' })?.nextPageToken).toBe('page-2');
    expect(readReviewList({ reviews: 'none' })).toBeNull();
    expect(readReviewList('<html>')).toBeNull();
    expect(readReviewList(null)).toBeNull();
  });
});
