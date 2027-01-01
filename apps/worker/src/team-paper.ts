/**
 * THE TEAM SKILL READING A PAPER SENT BACK (`team.paper_returned`, HAO-1113 piece 6). The skill asked a
 * handyman for his insurance certificate or Gas Safe card and he wrote back with photos. Each photo is
 * read once by the photo model, which only reads (`team_paper`), and code judges what it is worth
 * (`judgeReturnedPaper`), under the tool `take_returned_paper`, which starts at approve: it acts, and
 * Ben reviews afterwards on the decision record; at never nothing is read.
 *
 *   insurance   a certificate in his name ending later than the day on file becomes his insured-until
 *               day (`takeRenewedInsurance`), and his paperwork status is kept again at once (rule V5).
 *   gas_safe    only Ben's check of the register makes a card count, so once both sides are in, the
 *               photos go to that check as the Me tab sends them (`sendGasCardFromPhotos`, rule V6).
 *
 * He gets one fixed line for the message, inside his open WhatsApp window: the day now on his file,
 * that Ben will check his card, a request for the other side, or for a clear photo of the whole paper.
 * The model is called outside every transaction, and a reading is recorded with what code made of it in
 * the transaction that acts on it, so a retry reads only what was never recorded.
 */
import type { DescribeCall, DescribeResult } from '@handy-os/agents';
import {
  customerInputSequence,
  customerWhatsappWindowOpen,
  storeCustomerTurnMedia,
  type CustomerMediaDeps,
  type GateDeps,
} from '@handy-os/comms';
import {
  judgeReturnedPaper,
  RETURNED_PAPER_LIMITS,
  returnedPaperWords,
  type PaperJudgement,
  type PaperReading,
  type ReturnedPaperOutcome,
} from '@handy-os/contracts';
import { withBusiness, type BusinessContext, type Database } from '@handy-os/db';
import {
  GasCardError,
  keptGasSides,
  recordPaperRead,
  returnedPaperOf,
  returnedPhotoKeys,
  sendGasCardFromPhotos,
  takeRenewedInsurance,
  teamFirstName,
  type ReturnedPaper,
} from '@handy-os/orchestration';
import { ukDay } from '@handy-os/scheduling';
import { keepPaperwork, send, standing } from './team';

export interface ReturnedPaperDeps {
  gate: GateDeps;
  /** Where his photos are copied from the provider into the store, as the desk copies a customer's. */
  media: CustomerMediaDeps;
  describe: (call: DescribeCall) => Promise<DescribeResult>;
}

/**
 * The reading failed because of the photo itself, not a passing fault: it is read as unreadable and he is
 * asked for a clear one. Any other failure is thrown, and the queue tries the message again.
 */
const PHOTO_FAULTS: ReadonlySet<string> = new Set([
  'media_type_mismatch',
  'invalid_description',
  'media_exceeds_inline_limit',
  'media_exceeds_gateway_limit',
]);

interface Read {
  documentId: string;
  reading: PaperReading | null;
  judged: PaperJudgement;
}

async function readPhoto(
  deps: ReturnedPaperDeps,
  paper: ReturnedPaper,
  documentId: string,
  storageKey: string | undefined,
  today: string,
): Promise<Read> {
  // The desk copies only a customer's photos; a photo still at the provider was not copied here either.
  if (!storageKey || storageKey.startsWith('provider/'))
    throw new Error('a photo he sent back is not in the store yet');
  const read = await deps.describe({
    path: storageKey,
    kind: 'image',
    mimeType: '',
    mediaId: documentId,
    customerContext: paper.body || null,
    purpose: 'team_paper',
  });
  if (!read.ok && !PHOTO_FAULTS.has(read.reason))
    throw new Error(`a photo he sent back could not be read: ${read.reason}`);
  const reading = read.ok ? (read.paper ?? null) : null;
  const judged = judgeReturnedPaper(reading, read.ok ? read.confidence : null, paper, today);
  return { documentId, reading, judged };
}

export type ReturnedPaperResult = 'skipped' | ReturnedPaperOutcome;

export async function readReturnedPaper(
  db: Database,
  context: BusinessContext,
  input: { turnId: string },
  now: Date,
  deps: ReturnedPaperDeps,
): Promise<ReturnedPaperResult> {
  const today = ukDay(now);
  const paper = await withBusiness(db, context, async (scope) => {
    const found = await returnedPaperOf(scope, input.turnId, RETURNED_PAPER_LIMITS, now);
    return found && (await standing(scope, 'take_returned_paper')) ? found : null;
  });
  if (!paper) return 'skipped';
  await storeCustomerTurnMedia(db, context, input.turnId, deps.media);
  const keys = await withBusiness(db, context, (scope) => returnedPhotoKeys(scope, paper.unread));
  const reads: Read[] = [];
  for (const documentId of paper.unread)
    reads.push(await readPhoto(deps, paper, documentId, keys.get(documentId), today));

  // A card needs both sides: this message's, or a side he sent earlier that waits for this one.
  const gasSide = (side: 'front' | 'back') =>
    reads.findLast(
      (one) => 'take' in one.judged && one.judged.take === 'gas_safe' && one.judged.side === side,
    );
  const sent = { front: gasSide('front'), back: gasSide('back') };
  let card: { front: string; back: string; licence: string } | null = null;
  if (sent.front || sent.back) {
    const earlier = await withBusiness(db, context, (scope) =>
      keptGasSides(scope, paper.partyId, paper.askedAt),
    );
    const earlierFront = earlier.find((one) => one.side === 'front');
    const earlierBack = earlier.find((one) => one.side === 'back');
    // The licence number was never kept, so a front sent earlier is read again for it.
    const front = sent.front
      ? sent.front
      : earlierFront && sent.back
        ? await withBusiness(db, context, (scope) =>
            returnedPhotoKeys(scope, [earlierFront.documentId]),
          ).then((key) =>
            readPhoto(deps, paper, earlierFront.documentId, key.get(earlierFront.documentId), today),
          )
        : undefined;
    const back = sent.back?.documentId ?? (sent.front ? earlierBack?.documentId : undefined);
    const licence =
      front && 'take' in front.judged && 'licence' in front.judged ? front.judged.licence : null;
    if (front && back && licence) card = { front: front.documentId, back, licence };
  }

  const outcomes = await withBusiness(db, context, async (scope) => {
    let cardSent = false;
    if (card)
      try {
        await sendGasCardFromPhotos(
          scope,
          {
            partyId: paper.partyId,
            licenceNumber: card.licence,
            frontDocumentId: card.front,
            backDocumentId: card.back,
          },
          deps.media.store,
          now,
        );
        cardSent = true;
      } catch (error) {
        // A photo the card path cannot take (too large, or a kind of image it refuses) asks for a clear one.
        if (!(error instanceof GasCardError)) throw error;
      }
    const outcomes: { read: Read; outcome: ReturnedPaperOutcome }[] = [];
    for (const read of reads) {
      let outcome: ReturnedPaperOutcome;
      if ('refuse' in read.judged) outcome = read.judged.refuse;
      else if (read.judged.take === 'gas_safe')
        outcome = cardSent ? 'gas_sent_for_check' : card ? 'unreadable' : 'gas_side_kept';
      else
        outcome = (await takeRenewedInsurance(
          scope,
          { partyId: paper.partyId, insuredUntil: read.judged.endsOn, documentId: read.documentId },
          now,
        ))
          ? 'insurance_taken'
          : 'not_later';
      await recordPaperRead(
        scope,
        { documentId: read.documentId, partyId: paper.partyId, reading: read.reading, outcome },
        now,
      );
      outcomes.push({ read, outcome });
    }
    return outcomes;
  });

  const taken = outcomes.find((one) => one.outcome === 'insurance_taken');
  // His status is kept now, not at the next hour, so Oversee and the brief show the new paper at once.
  if (taken) await keepPaperwork(db, context, deps, paper.partyId, now);
  const said = ((): Parameters<typeof returnedPaperWords>[1] => {
    if (taken && 'take' in taken.read.judged && taken.read.judged.take === 'insurance')
      return { said: 'insurance_taken', endsOn: taken.read.judged.endsOn };
    if (outcomes.some((one) => one.outcome === 'gas_sent_for_check')) return { said: 'gas_sent_for_check' };
    if (outcomes.some((one) => one.outcome === 'gas_side_kept')) return { said: 'gas_other_side' };
    const named = outcomes.find(
      (one) => one.read.reading && paper.askedFor.some((item) => item === one.read.reading!.paper),
    )?.read.reading?.paper;
    return { said: 'refused', paper: named === 'gas_safe' || named === 'insurance' ? named : asked(paper) };
  })();
  const ready = await withBusiness(db, context, async (scope) =>
    (await customerWhatsappWindowOpen(scope, paper.partyId, now))
      ? {
          firstName: await teamFirstName(scope, paper.partyId),
          preparedThrough: await customerInputSequence(scope, paper.partyId),
        }
      : null,
  );
  if (ready)
    await send(
      db,
      context,
      deps,
      paper.partyId,
      { body: returnedPaperWords(ready.firstName, said) },
      `team:paper_reply:${input.turnId}`,
      ready.preparedThrough,
      now,
    );
  return taken?.outcome ?? outcomes[0]?.outcome ?? 'skipped';
}

/** The paper a refusal names when the photo read as neither: the first the ask still wants. */
function asked(paper: ReturnedPaper): 'insurance' | 'gas_safe' {
  return paper.askedFor.includes('insurance') ? 'insurance' : 'gas_safe';
}
