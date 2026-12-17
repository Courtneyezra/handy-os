/**
 * The cue lines: the fixed words that say, once in chat and once on the loading screen, a thing a
 * customer told us and the quote page answers (the captain's plan of 14 Dec 2026, part 3). A line
 * goes only where the quote page shows the same fact (`CueFacts`), so no place promises what the page
 * does not hold. Each is fixed wording that names no figure, guarantee or anything free, and a customer
 * in the standard version has none, because the directives it is read from carry no cue.
 */

export const CUE_KEYS = [
  'scope',
  'lower_price',
  'who_comes',
  'invoice',
  'proof',
  'disruption',
  'materials',
  'put_right',
  'refund',
] as const;
export type CueKey = (typeof CUE_KEYS)[number];

/** The words of one cue in each place that says it. */
export const CUE_LINES: Record<CueKey, { recap: string; message: string }> = {
  scope: {
    recap: 'Listed exactly the work your price covers',
    message: 'Your quote lists exactly the work it covers.',
  },
  lower_price: {
    recap: 'Found a lower price if you let us pick the day',
    message: "If you're happy for us to choose the day, Let us pick on your quote costs less.",
  },
  who_comes: {
    recap: 'Matched checked handymen to your job',
    message: 'Your quote shows how we check who comes.',
  },
  invoice: {
    recap: 'Set up an invoice for your records',
    message: 'Your quote shows the invoice you get for your records.',
  },
  proof: {
    recap: 'Added a photo report of the finished work',
    message: 'Your quote shows the photo report you get after the job.',
  },
  disruption: {
    recap: 'Fitted all your jobs into one visit',
    message: 'All your jobs are done in one visit.',
  },
  materials: {
    recap: 'Listed the materials we supply',
    message: 'Your quote lists the materials we supply.',
  },
  put_right: {
    recap: 'Added our put-it-right promise',
    message: 'Your quote shows what happens if something isn’t right.',
  },
  refund: {
    recap: 'Added your refund if we ever cancel',
    message: 'Your quote shows what happens if we ever have to cancel.',
  },
};

/** The directives of a quote that carry a cue: the same fields the quote page follows. */
export interface CueDirectives {
  leadWith: string;
  concernAnswers: readonly string[];
  showProof: readonly string[];
}

/** What the quote page shows, so a line is said only where its fact is on the page. */
export interface CueFacts {
  /** The business has set words for this kind of proof. */
  vetting: boolean;
  invoiceRecords: boolean;
  proofOfWork: boolean;
  /** Two or more jobs that the page's days fit into one visit. */
  oneVisit: boolean;
  /** The page lists materials under a job. */
  materialsListed: boolean;
  /** Let us pick is offered on the page at a lower price. */
  lowerPrice: boolean;
}

const CUE_OF_CONCERN: Record<string, CueKey> = {
  scope_certainty: 'scope',
  disruption: 'disruption',
  invoice_records: 'invoice',
  proof_of_work: 'proof',
  vetting: 'who_comes',
  materials: 'materials',
  workmanship: 'put_right',
  reliability: 'refund',
};

/**
 * The cues the page answers, the one it leads with first, each only where `facts` show it. The
 * page's own order: what it leads with, the first two worries answered, then proof asked for.
 * Timing has no line: its earliest start already comes first.
 */
export function cuesOf(directives: CueDirectives, facts: CueFacts): CueKey[] {
  const wanted: (CueKey | undefined)[] = [
    directives.leadWith === 'scope_certainty'
      ? 'scope'
      : directives.leadWith === 'inclusions'
        ? 'lower_price'
        : undefined,
    ...directives.concernAnswers.slice(0, 2).map((concern) => CUE_OF_CONCERN[concern]),
    ...directives.showProof.map((concern) => CUE_OF_CONCERN[concern]),
  ];
  const shown: Record<CueKey, boolean> = {
    scope: true,
    lower_price: facts.lowerPrice,
    who_comes: facts.vetting,
    invoice: facts.invoiceRecords,
    proof: facts.proofOfWork,
    disruption: facts.oneVisit,
    materials: facts.materialsListed,
    put_right: true,
    refund: true,
  };
  return [...new Set(wanted)].filter((key): key is CueKey => key !== undefined && shown[key]);
}
