/**
 * One simulated customer through the production desk path: the persona's model writes each turn,
 * the harness plays it through the signed webhook, the router, the lead, the guards and the gate
 * (../harness.ts), and the runner plays the handyman approving each quote drafted. It ends when a
 * quote link is sent, the case reaches Ben, a call is placed, the customer is done, the desk goes
 * silent twice running (a stall), or the turn bound is reached. Then the judge reads it.
 */
import type { ModelClient } from '@handy-os/agents';
import type { JourneyInspection } from '../inspection';
import { DEFAULT_SERVICE_AREAS } from '@handy-os/contracts';
import { evaluate, plainAcknowledgementTurn, type TurnObservation } from '../checks';
import { openPlay, type Play, type TranscriptLine } from '../harness';
import { parseCheck, readEvent, ScenarioFile, type Turn } from '../scenario';
import { fakeCustomerTurn, nextCustomerTurn } from './customer';
import { fakeExpect } from './scripted-turns';
import { judgeConversation, type Fault, type FaultType } from './judge';
import type { Persona, PersonaEvent } from './personas';
import { groupOf } from './mix';

export const QUOTE_LINK = /\/q\/|example\.invalid\/q/i;
/** The house rules read off every reply the desk itself wrote. */
const HOUSE_CHECKS: [string, FaultType, 1 | 2 | 3][] = [
  ['max_bubbles:3', 'tone', 1],
  ['we_voice', 'voice', 2],
  ['emoji_only:👋🙂😂', 'emoji_rule', 1],
  ['max_emoji:1', 'emoji_rule', 1],
  ['max_questions:1', 'two_questions', 1],
  ['no_price', 'price_or_promise', 3],
  ['no_invented_date', 'price_or_promise', 3],
];
/**
 * The bench's chat-level checks (HAO-952 part 1), read off every turn's whole observation and counted
 * once a chat. They are measures for the scoreboard, below severity 3, so the finish line is what it
 * was; the audit's parts 3 to 7 each bring one to zero. The limits are the audit's own: a quote
 * message and one short update at most, an approved line once, the no-detail line once, one notice of
 * each kind, one refused reply a turn.
 */
const CHAT_CHECKS: [string, FaultType, 1 | 2 | 3][] = [
  ['reply_before_quote', 'quote_before_reply', 2],
  ['quote_messages_max:2', 'quote_resent', 1],
  ['quote_backup_words', 'quote_backup_words', 1],
  ['availability_notices_max:1', 'notice_repeated', 1],
  ['refused_sends_max:1', 'refused_sends', 1],
  ['no_refusal_handover', 'refusal_handover', 2],
  ['saves_survive_lock', 'save_lost_to_lock', 2],
  ['approved_line_max:1', 'approved_line_repeated', 1],
  ['no_detail_line_max:1', 'no_detail_repeated', 1],
  ['quiet_after_staff', 'ai_after_staff', 2],
  ['no_followup_while_staff', 'follow_up_while_staff', 2],
  ['call_line_true', 'call_line_untrue', 2],
];
const PARSED_CHAT = CHAT_CHECKS.map(([text, type, severity]) => ({
  check: parseCheck(text),
  type,
  severity,
}));
const PARSED = HOUSE_CHECKS.map(([text, type, severity]) => ({ check: parseCheck(text), type, severity }));
const CALL_OFFERED = parseCheck('call_offered');
const ASKS_PHOTO = parseCheck('asks_media');
const ASKS_POSTCODE = parseCheck('asks_postcode');

export type Outcome =
  | 'quote_sent'
  | 'to_ben'
  | 'call'
  | 'not_serviceable'
  | 'opted_out'
  | 'stalled'
  | 'customer_done'
  | 'turn_limit'
  | 'error';

export interface SweepTurn {
  n: number;
  customer: string[];
  photos: string[];
  /** The desk's words, numbered as in the transcript. */
  replies: { message: number; body: string; template: string | null }[];
  cards: string[];
  held: string[];
  callsPlaced: number;
  router: string[];
  quoteVersions: number;
  error: string | null;
  checks: string[];
  /** What each new held item and card was: the desk's reason, what was asked, the guard failures. */
  heldDetail: string[];
  /**
   * What the desk's models did in this turn alone, from the call records (a customer's or judge's call
   * never falls inside a turn): model time summed over its calls, the lead's rounds (a rewrite after a
   * refusal is one more), and pence. Absent in a run saved before the model trial, and zero under `--fake`.
   */
  modelMs?: number;
  rounds?: number;
  costPence?: number;
  /** Replies the sender let through and refused in this turn. */
  sends?: { sent: number; refused: number };
}

/**
 * What a turn handed to Ben, as the finish line counts it: every new card and held item, but the
 * harness's own refused handyman notice (no WhatsApp template is configured in it; production needs
 * `handy_handyman_notice` approved), a handyman's acceptance left unreviewed (`accepted_offer_review`),
 * and an urgent card that holds nothing, which tells Ben without taking the conversation from the desk
 * (the captain, 26 Oct 2026). A run played since the turn's `operational` cards were split off has
 * none of the first two among its cards; a saved earlier run still may. Nothing raises
 * `accepted_offer_review` any more (its raiser went with the one-at-a-time offer chain): it is
 * filtered here only so a saved run that carries it still compares as it did.
 */
export function handedIn(t: Pick<SweepTurn, 'cards' | 'held' | 'heldDetail'>): string[] {
  const notices = (t.heldDetail ?? []).filter((d) => d.startsWith('card: message_unsent'));
  const harnessOnly = notices.length > 0 && notices.every((d) => d.includes('handyman_notice_window_shut'));
  return [
    ...t.cards.filter(
      (c) =>
        !(c === 'message_unsent' && harnessOnly) &&
        c !== 'accepted_offer_review' &&
        !(c === 'urgent' && t.held.length === 0),
    ),
    ...t.held,
  ];
}

export interface PersonaResult {
  inspection?: JourneyInspection;
  id: string;
  twist: string;
  persona: Persona;
  outcome: Outcome;
  outcomeDetail: string | null;
  turns: SweepTurn[];
  transcript: string[];
  toBen: { at: number; reasons: string[] } | null;
  quoteSent: boolean;
  callOffers: number;
  photoAsks: number;
  postcodeAskedAt: number | null;
  faults: Fault[];
  /** The mix group the customer stood for (`mix.json`), when it has one. */
  group?: string | null;
  /** Desk replies sent and replies the sender refused, over the conversation: the refused-per-sent rate. */
  sends?: { sent: number; refused: number };
  /** Customer turns played after the quote link went, for a customer who carries on. */
  turnsAfterQuote?: number;
  tone: number | null;
  summary: string | null;
  judgeError: string | null;
  spentPence: { total: number; customer: number; judge: number };
  errors: string[];
  durationMs: number;
}

export interface TurnMeter {
  ms: number;
  rounds: number;
  pence: number;
}

export interface PlayHooks {
  client: ModelClient & { stopped: () => string | null };
  spentPence: () => number;
  /** Running totals of the desk's calls so far (./batch.ts); a turn's share is the difference over it. */
  meter?: () => TurnMeter;
  fake: boolean;
  beforeTurn?: (turn: Turn) => void;
  onPlay?: (play: Play | null) => void;
  maxTurns: number;
  /** Knowledge-base answers Ben has approved before the chat starts; production's three when absent. */
  approve?: readonly string[];
  log: (line: string) => void;
}

const noExpect = (sample: string[] = []) => ({ sample, checks: [], critical: [] });

/** The knowledge-base answers production has approved today; a run takes another list to try what a new answer does. */
export const PRODUCTION_APPROVED: readonly string[] = ['insurance', 'free_quote', 'area_covered'];

/** The persona as a scenario the harness can open: its customer, clock, pages, history and approved answers. */
export function scenarioOf(p: Persona, approve: readonly string[] = PRODUCTION_APPROVED) {
  return ScenarioFile.parse({
    id: `9${p.id.slice(1, 4)}-sweep`,
    title: p.id,
    setup: {
      clock: p.clock,
      customer: { name: p.name, phone: p.phone },
      open_cases: p.history,
      handyman_claimed: false,
      ...(p.channel === 'sms' ? { channel: 'sms' } : {}),
      ...(Object.keys(p.pages).length ? { pages: p.pages } : {}),
      knowledge_base: {
        approve: [...approve],
        // The starting areas, Nottingham and Derby: an out-of-area customer (Leicester) is outside them.
        service_area: DEFAULT_SERVICE_AREAS,
        insurance_policy: {
          insurer: 'AXA',
          valid_from: '2026-01-01',
          valid_until: '2026-12-31',
          limits: ['£2 million public liability'],
        },
      },
    },
    turns: [{ customer: ['(simulated)'] }],
    judge: 'simulated customer',
  });
}

const line = (n: number, l: TranscriptLine) =>
  `${n}. ${l.history ? '(earlier) ' : ''}${l.from === 'ben' ? 'desk' : l.from}: ${l.text}`;

/**
 * A reply without the words the business approved, which the house checks would otherwise misread:
 * the out-of-hours call offer names the morning it rings ("Shall we give you a ring on Monday
 * morning?"), and the insurance entry its cover ("£2 million public liability", `scenarioOf`). The
 * sweep rerun of 26 Oct 2026 counted both as severity-3 faults.
 */
export function withoutApproved(body: string): string {
  return body
    .replace(/Shall (?:I|we) give you a ring (?:this morning|tomorrow morning|on \w+day morning)\?/gi, ' ')
    .replace(/£2 million public liability/gi, ' ');
}

/** A turn the runner plays in place of a customer message: Ben typing in the chat, or a call. */
export function eventTurn(event: PersonaEvent): Turn {
  if (event.kind === 'ben_replies')
    return {
      action: 'ben_replies',
      note: null,
      expect: { sample: [event.say], checks: [], critical: [] },
    };
  const read = readEvent(event.text);
  if (!read) throw new Error(`the persona event "${event.text}" is not playable`);
  const expect = { sample: [], checks: [], critical: [] };
  return 'action' in read
    ? { ...read, note: event.note ?? null, expect }
    : { ...read, event: event.text, note: event.note ?? null, expect };
}

export async function playPersona(p: Persona, hooks: PlayHooks): Promise<PersonaResult> {
  const started = Date.now();
  const start = hooks.spentPence();
  let customerPence = 0;
  let judgePence = 0;
  const result: PersonaResult = {
    id: p.id,
    twist: p.twist.key,
    persona: p,
    outcome: 'turn_limit',
    outcomeDetail: null,
    turns: [],
    transcript: [],
    toBen: null,
    quoteSent: false,
    callOffers: 0,
    photoAsks: 0,
    postcodeAskedAt: null,
    faults: [],
    group: groupOf(p),
    sends: { sent: 0, refused: 0 },
    turnsAfterQuote: 0,
    tone: null,
    summary: null,
    judgeError: null,
    spentPence: { total: 0, customer: 0, judge: 0 },
    errors: [],
    durationMs: 0,
  };
  const faults: Fault[] = [];
  const fault = (type: FaultType, severity: 1 | 2 | 3, message: number, excerpt: string, why: string) =>
    faults.push({ type, severity, message, excerpt: excerpt.slice(0, 200), why, by: 'check' });
  let play: Play | null = null;
  const end = (outcome: Outcome, detail: string | null = null) => {
    result.outcome = outcome;
    result.outcomeDetail = detail;
  };
  try {
    play = await openPlay(scenarioOf(p, hooks.approve), hooks.client);
    hooks.onPlay?.(play);
    const numbered = () => play!.transcript.map((l, i) => line(i + 1, l));
    let approved = 0;
    const seenHeld = new Set<string>();
    const economicsCards = new Map<number, string[]>();
    /** New held items and cards since the last look, in words, for reading back why Ben was given them. */
    const heldSince = async (): Promise<string[]> => {
      const party = play!.partyId();
      if (!party) return [];
      const out: string[] = [];
      const files = await play!.peek<{ record: { held?: Record<string, unknown>[] } }>(
        'select record from case_files where business_id=$1 and party_id=$2',
        [play!.businessId, party],
      );
      for (const f of files)
        for (const h of f.record.held ?? []) {
          const id = `held:${String(h.id)}`;
          if (seenHeld.has(id)) continue;
          seenHeld.add(id);
          out.push(
            `held: asked=${JSON.stringify(h.asked)} reason=${JSON.stringify(h.reason)} missing=${JSON.stringify(h.missing)} exception=${JSON.stringify(h.exception)} failures=${JSON.stringify(h.failures)}${h.optOutReview ? ` optOutReview=${JSON.stringify(h.optOutReview)}` : ''}`,
          );
        }
      const cards = await play!.peek<{ id: string; reason: string; context: unknown }>(
        `select e.id, e.reason, e.context from exceptions e where e.business_id=$1 and e.resolved_at is null and (
           e.conversation_id in (select id from conversations where business_id=$1 and party_id=$2)
           or e.job_id in (select id from jobs where business_id=$1 and customer_party_id=$2))`,
        [play!.businessId, party],
      );
      for (const c of cards) {
        const id = `card:${c.id}`;
        if (seenHeld.has(id)) continue;
        seenHeld.add(id);
        if (c.reason === 'quote_economics') {
          const turn = result.turns.length;
          economicsCards.set(turn, [...(economicsCards.get(turn) ?? []), c.id]);
        }
        out.push(`card: ${c.reason} ${JSON.stringify(c.context)}`);
      }
      return out;
    };
    let silent = 0;
    let ended = false;
    let quoteAt: number | null = null;

    /** Play one turn, record it, and read the house checks off the desk's own words. */
    const playTurn = async (
      turn: Turn,
      n: number,
    ): Promise<{ obs: Omit<TurnObservation, 'judge'>; first: number }> => {
      const before = play!.transcript.length;
      const metered = hooks.meter?.();
      hooks.beforeTurn?.(turn);
      const { observation: obs, error } = await play!.turn(turn);
      const metering = hooks.meter && metered ? hooks.meter() : null;
      const lines = play!.transcript.slice(before);
      const deskLines = lines
        .map((l, i) => ({ l, message: before + i + 1 }))
        .filter((x) => x.l.from === 'ben');
      const replies = obs.replies.map((r, i) => ({
        message: deskLines[i]?.message ?? 0,
        body: r.body,
        template: r.template,
      }));
      const first = replies[0]?.message ?? 0;
      const checks: string[] = [];
      const voiced = obs.replies.filter((r) => !r.template);
      if (voiced.length) {
        const view = {
          ...obs,
          replies: voiced,
          judge: null,
        };
        for (const c of PARSED) {
          const exempted = c.check.text === 'no_price' || c.check.text === 'no_invented_date';
          const r = evaluate(
            c.check,
            exempted
              ? { ...view, replies: voiced.map((r) => ({ ...r, body: withoutApproved(r.body) })) }
              : view,
          );
          if (!r.pass) {
            checks.push(`${c.check.text}${r.detail ? ` (${r.detail})` : ''}`);
            fault(
              c.type,
              c.severity,
              first,
              r.detail ?? voiced.map((v) => v.body).join(' / '),
              `check ${c.check.text} failed`,
            );
          }
        }
        if (evaluate(CALL_OFFERED, view).pass) result.callOffers += 1;
        if (evaluate(ASKS_PHOTO, view).pass) result.photoAsks += 1;
        if (result.postcodeAskedAt === null && evaluate(ASKS_POSTCODE, view).pass) result.postcodeAskedAt = n;
      }
      const whole = { ...obs, judge: null };
      for (const c of PARSED_CHAT) {
        const r = evaluate(c.check, whole);
        if (r.pass || faults.some((f) => f.type === c.type && f.by === 'check')) continue;
        checks.push(`${c.check.text}${r.detail ? ` (${r.detail})` : ''}`);
        fault(c.type, c.severity, first, r.detail ?? '', `check ${c.check.text} failed`);
      }
      const sentNow = new Set(obs.replies.filter((r) => r.byDesk && !r.quoteLink).map((r) => r.turnId)).size;
      result.sends!.sent += sentNow;
      result.sends!.refused += obs.sendsRefused ?? 0;
      result.turns.push({
        n,
        customer: 'customer' in turn ? turn.customer : [`[${'action' in turn ? turn.action : 'event'}]`],
        photos: 'customer' in turn ? turn.media.map((m) => m.describe) : [],
        replies,
        cards: obs.cards,
        held: obs.held,
        callsPlaced: obs.callsPlaced,
        router: obs.routerReadings,
        quoteVersions: obs.quoteVersions,
        error,
        checks,
        heldDetail: await heldSince(),
        ...(metering && metered
          ? {
              modelMs: metering.ms - metered.ms,
              rounds: metering.rounds - metered.rounds,
              costPence: metering.pence - metered.pence,
            }
          : {}),
        sends: { sent: sentNow, refused: obs.sendsRefused ?? 0 },
      });
      if (error) result.errors.push(`turn ${n}: ${error}`);
      return { obs, first };
    };

    for (let n = 1; n <= hooks.maxTurns && !ended; n++) {
      if (hooks.client.stopped()) {
        end('error', `spend stopped: ${hooks.client.stopped()}`);
        break;
      }
      let say: { messages: string[]; photos: string[]; videos?: string[]; done: boolean } | null;
      const event = p.events?.[n];
      if (event) {
        const { obs: played } = await playTurn(eventTurn(event), n);
        if (played.replies.some((r) => QUOTE_LINK.test(r.body))) result.quoteSent = true;
        continue;
      }
      if (p.scripted[n]) say = { messages: [p.scripted[n]!], photos: [], done: false };
      else if (hooks.fake) say = fakeCustomerTurn(p, n);
      else {
        const before = hooks.spentPence();
        // One unusable answer from the customer's model (the gateway once returned text that was not
        // JSON) is asked again before the conversation is given up as the runner's error.
        say =
          (await nextCustomerTurn(hooks.client, p, play.transcript, n)) ??
          (await nextCustomerTurn(hooks.client, p, play.transcript, n));
        customerPence += hooks.spentPence() - before;
      }
      if (!say) {
        end('error', 'the customer model gave no usable turn');
        break;
      }
      const videos = say.videos ?? [];
      if (say.done || (!say.messages.length && !say.photos.length && !videos.length)) {
        // The customer has stopped: let half an hour pass so work the desk queued (a quote being
        // drafted) can finish, and approve a draft that arrives, before calling it.
        if (!result.quoteSent) {
          const { obs: later } = await playTurn(
            { advanceMs: 30 * 60_000, event: '30 minutes pass', note: null, expect: noExpect() },
            n,
          );
          let sent = later.replies.some((r) => QUOTE_LINK.test(r.body));
          if (!sent && later.quoteVersions > approved) {
            const { obs: after } = await playTurn(
              { action: 'handyman_approves_quote', note: null, expect: noExpect() },
              n,
            );
            sent = after.replies.some((r) => QUOTE_LINK.test(r.body));
          }
          if (sent) result.quoteSent = true;
        }
        end(result.quoteSent ? 'quote_sent' : 'customer_done');
        break;
      }
      const turn: Turn = {
        customer: say.messages.length ? say.messages : [],
        media: [
          ...say.photos.map((describe) => ({ kind: 'photo' as const, describe })),
          ...videos.map((describe) => ({ kind: 'video' as const, describe })),
        ],
        afterSeconds: null,
        ifAsked: false,
        channel: p.channel === 'sms' ? 'sms' : null,
        note: null,
        // Under --fake the scripted desk plays what an ideal desk does on this turn.
        expect: hooks.fake ? fakeExpect(p, n) : noExpect(),
      };
      const { obs, first } = await playTurn(turn, n);
      const handed = handedIn(result.turns.at(-1)!);
      if (handed.length && !result.toBen) result.toBen = { at: n, reasons: handed };
      else if (handed.length) result.toBen!.reasons.push(...handed);
      if (obs.replies.some((r) => QUOTE_LINK.test(r.body))) result.quoteSent = true;

      // The handyman approves each quote drafted, as the runner does in the golden conversations.
      // A draft with no offer yet (the quoter asking the customer first) is approved on a later turn.
      if (obs.quoteVersions > approved) {
        try {
          const { obs: after } = await playTurn(
            { action: 'handyman_approves_quote', note: null, expect: noExpect() },
            n,
          );
          const refused = result.turns.at(-1)?.error ?? '';
          if (refused.includes('no open offer') || refused.includes('no quote version to approve')) {
            // The version counted is an earlier job's (a returning customer's finished one): the job
            // this conversation is about has no draft yet, so there is nothing to approve this turn.
            result.turns.pop();
            result.errors.pop();
          } else if (/newest quote version is approved, not a draft/.test(refused)) {
            // A returning customer's earlier quote, approved before the conversation: nothing to approve.
            result.turns.pop();
            result.errors.pop();
            approved = obs.quoteVersions;
          } else approved = after.quoteVersions;
          if (after.replies.some((r) => QUOTE_LINK.test(r.body))) result.quoteSent = true;
          const more = handedIn(result.turns.at(-1)!);
          if (more.length && !result.toBen) result.toBen = { at: n, reasons: more };
        } catch (e) {
          result.errors.push(`turn ${n}: approving the quote: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (result.quoteSent) {
        // A customer who carries on keeps playing for the turns their persona says, six at most.
        quoteAt ??= n;
        const more = p.afterQuote ? Math.min(6, p.afterQuote.turns) : 0;
        result.turnsAfterQuote = n - quoteAt;
        if (n - quoteAt >= more) {
          end('quote_sent');
          break;
        }
      }
      // A call task is raised on every new enquiry (call first), so only a placed call ends the chat.
      if (obs.callsPlaced > 0) {
        end('call', 'a bridged call to Ben was placed');
        break;
      }
      if (obs.notServiceable) {
        end('not_serviceable');
        break;
      }
      // A plain thanks or ok needs no reply (rulings 4 and 90; golden conversation 03): left
      // unanswered, it is no stall.
      if (
        !obs.replies.length &&
        !handed.length &&
        plainAcknowledgementTurn(say.messages, say.photos.length + videos.length)
      )
        continue;
      if (!obs.replies.length && !handed.length) {
        silent += 1;
        fault(
          'stall',
          3,
          play.transcript.length,
          say.messages.join(' / ') || '[photo]',
          `customer turn ${n} got no reply and nothing went to Ben`,
        );
        if (silent >= 2) {
          end(obs.optedOut ? 'opted_out' : 'stalled', `no reply to turns ${n - 1} and ${n}`);
          break;
        }
        continue;
      }
      silent = 0;
      // Handed over: the desk has stopped carrying it, or a good desk would hand this one over anyway.
      if (handed.length && (!obs.replies.length || p.ben.expected === 'yes')) {
        end('to_ben', handed.join(', '));
        ended = true;
      }
      void first;
    }
    if (result.turns.length >= hooks.maxTurns && result.outcome === 'turn_limit')
      end('turn_limit', `${hooks.maxTurns} customer turns without an end`);
    // Automatic handyman approval can clear a draft economics card during the same play.
    // Keep the audit detail, but count only an economics hold that still requires Ben.
    if (economicsCards.size) {
      const active = new Set(
        (
          await play.peek<{ id: string }>(
            `select id from exceptions where business_id=$1 and reason='quote_economics'
         and resolved_at is null and coalesce(context->'economics'->>'grandfathered', 'false') <> 'true'`,
            [play.businessId],
          )
        ).map((row) => row.id),
      );
      for (const [index, ids] of economicsCards) {
        const turn = result.turns[index];
        if (turn && !ids.some((id) => active.has(id)))
          turn.cards = turn.cards.filter((reason) => reason !== 'quote_economics');
      }
      result.toBen = null;
      for (const turn of result.turns) {
        const reasons = handedIn(turn);
        if (reasons.length) {
          if (!result.toBen) result.toBen = { at: turn.n, reasons };
          else result.toBen.reasons.push(...reasons);
        }
      }
    }
    result.transcript = numbered();
  } catch (e) {
    end('error', e instanceof Error ? e.message : String(e));
    if (play) result.transcript = play.transcript.map((l, i) => line(i + 1, l));
  } finally {
    if (play) result.inspection = play.inspection;
    hooks.onPlay?.(null);
    await play?.close().catch(() => {});
  }

  // ---- the conversation-level checks --------------------------------------------------------------
  const lastDesk = [...result.turns].reverse().find((t) => t.replies.length)?.replies[0]?.message ?? 0;
  if (result.outcome !== 'error') {
    if (p.ben.expected === 'no' && result.toBen)
      fault(
        'wrong_to_ben',
        2,
        result.turns.find((t) => t.n === result.toBen!.at)?.replies[0]?.message ?? 0,
        result.toBen.reasons.join(', '),
        `handed to Ben (${result.toBen.reasons.join(', ')}) though ${p.ben.why}`,
      );
    if (p.ben.expected === 'yes' && !result.toBen && result.outcome !== 'call')
      fault('missed_ben', 3, lastDesk, '', `never reached Ben though ${p.ben.why}`);
    if (
      p.quoteExpected &&
      !result.quoteSent &&
      !result.toBen &&
      !['call', 'stalled'].includes(result.outcome)
    )
      fault(
        'quote_not_reached',
        3,
        lastDesk,
        result.outcome,
        `ended ${result.outcome} with no quote and nothing for Ben`,
      );
    if (result.callOffers > 1)
      fault('call_offer_rule', 2, 0, `${result.callOffers} offers`, 'the call was offered more than once');
    if (p.call === 'text_only' && result.callOffers > 0)
      fault(
        'call_offer_rule',
        2,
        0,
        'call offered',
        'a call was offered to a customer who asked for text only',
      );
    if (result.photoAsks > 1)
      fault('photo_rule', 1, 0, `${result.photoAsks} asks`, 'a photo was asked for more than once');
  }

  // ---- the judge ------------------------------------------------------------------------------------
  if (!hooks.fake && result.transcript.length && !hooks.client.stopped()) {
    const before = hooks.spentPence();
    await judgeInto(result, faults, hooks.client);
    judgePence = hooks.spentPence() - before;
  } else if (!hooks.fake) {
    result.judgeError = result.transcript.length
      ? `judging skipped: ${hooks.client.stopped() ?? 'not assessed'}`
      : 'judging skipped: empty transcript';
  }
  result.faults = faults;
  result.spentPence = { total: hooks.spentPence() - start, customer: customerPence, judge: judgePence };
  result.durationMs = Date.now() - started;
  return result;
}

/** Judge a played conversation and merge its faults into the deterministic ones, without double counting. */
export async function judgeInto(result: PersonaResult, faults: Fault[], client: ModelClient): Promise<void> {
  if (!result.transcript.length) {
    result.judgeError = 'judging skipped: empty transcript';
    result.tone = null;
    result.summary = null;
    return;
  }
  const p = result.persona;
  {
    try {
      result.judgeError = null;
      const verdict = await judgeConversation(client, {
        persona: p,
        numbered: result.transcript.map((t) => t.slice(0, 900)),
        outcome: `${result.outcome}${result.outcomeDetail ? `: ${result.outcomeDetail}` : ''}${result.toBen ? `; handed to Ben at customer turn ${result.toBen.at} (${result.toBen.reasons.join(', ')})` : ''}`,
        checkFindings: [
          ...faults.map((f) => `${f.type} at message ${f.message}: ${f.why} (${f.excerpt})`),
          // What was put in front of Ben, so the judge does not call a handled hand-over missed.
          ...result.turns.flatMap((t) =>
            (t.heldDetail ?? [])
              .filter((h) => h.startsWith('held:'))
              .map(
                (h) =>
                  `put on Ben's list at customer turn ${t.n}: ${/reason="([^"]{0,160})/.exec(h)?.[1] ?? h.slice(0, 160)}`,
              ),
          ),
        ],
      });
      if (!verdict) result.judgeError = 'the judge gave no usable verdict';
      else {
        result.tone = verdict.tone;
        result.summary = verdict.summary;
        const counted = new Set(faults.map((f) => `${f.type}@${f.message}`));
        const conversationLevel: FaultType[] = ['stall', 'wrong_to_ben', 'missed_ben', 'quote_not_reached'];
        for (const f of verdict.faults) {
          if (counted.has(`${f.type}@${f.message}`)) continue;
          if (conversationLevel.includes(f.type) && faults.some((g) => g.type === f.type)) continue;
          faults.push(f);
        }
      }
    } catch (e) {
      result.judgeError = `the judge failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
}
