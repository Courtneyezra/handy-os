/**
 * What one customer turn says about the desk's models, and the client every call on the turn goes
 * through.
 *
 * The verdict is structural, never a reading of the error text: a turn is FAILED when a model call
 * on it could not reach an answer from the provider (the client threw: an HTTP error of any status,
 * a revoked key, a spend cap, an outage, a timeout), or when the router or the composer, without
 * which the desk cannot write a reply, came back with nothing for a reason other than the model
 * declining. A turn is OK when its model calls answered. A turn that made no model call proves
 * nothing. A deliberate silence is not a failure: a composer that answered with an empty reply
 * answered.
 *
 * A SPECIALIST's unusable answer is not a failed turn: the desk answers the rest of the turn, and
 * where the reply is still right its hold is correctly dropped with no card (ruling 215, "No card -
 * the page is enough"). The watch still keeps EVERY failed call for the run record on the
 * conversation (`failures()`, `RunRecord.failures`), so that part of the turn going unanswered
 * leaves a trace a person can see.
 *
 * The same watch stamps every model call on the turn with its conversation, turn and run
 * (`CallContext`, ./models/shape.ts), which is how every model call carries its conversation id
 * (ruling 30).
 *
 * Lifted from handyservices-app `server/comms-v2/desk/model-health.ts`: the watch and its verdict.
 * The row that verdict was kept in and the page it sent stayed behind; the desk hands each turn's
 * outcome to whoever it is given (`DeskDeps.modelHealth`).
 */
import type { ModelCallRecord, RunFailure } from '@handy-os/desk';
import { cannotRunToolLoop, cannotSearch } from './models/layer';
import type {
  AgentStepCall,
  AgentStepResult,
  CallContext,
  ModelClient,
  SearchCall,
  SearchResult,
  StructuredCall,
  StructuredResult,
} from './models/shape';

/**
 * One model call that did not come back with an answer the desk could use, exactly as the run record
 * on the conversation keeps it (case-file.ts `RunFailure`): the same shape in both places, so the
 * trace on the turn and the number in the health read describe the same thing.
 */
export type ModelFailure = RunFailure;

/**
 * Whether one failed call makes the whole turn a FAILED turn - the verdict that sets the row to
 * `failing`, pages Ben and turns `GET /api/health/comms-worker` to `cannot_answer`.
 *
 * A call that never reached the provider (`provider`) always does, whatever its role: that is a desk
 * that cannot answer. Otherwise only the router and the composer do, because a reply cannot be
 * written without them. A SPECIALIST's or the VISION model's unusable answer does not: the desk
 * still answers the rest of the turn and the reply is right, so paging for it would wake somebody
 * for a desk that is working (answer 215, "No card - the page is enough"). It is counted instead,
 * in `unusableTurns`, and recorded on the run (`RunRecord.failures`).
 */
export function failsTheTurn(role: ModelCallRecord['role'], kind: 'provider' | 'output'): boolean {
  return kind === 'provider' || role === 'router' || role === 'composer' || role === 'lead';
}

/** A failed call as the run record keeps it, with the HTTP status a provider failure came back with. */
function failureOf(
  call: { role: ModelCallRecord['role']; model: string },
  error: string,
  res: { failure?: 'provider' | 'output'; status?: number | null },
): ModelFailure {
  return {
    role: call.role,
    model: call.model,
    error,
    kind: res.failure ?? 'output',
    ...(res.failure === 'provider' && typeof res.status === 'number' ? { status: res.status } : {}),
  };
}

/** One failed call on a turn: the failure as recorded, and the record the call itself returned. */
export interface FailedCall {
  failure: ModelFailure;
  record: ModelCallRecord;
}

/** What one customer turn says about the desk's models. */
export interface TurnModelOutcome {
  verdict: 'ok' | 'failed' | 'no_model_call';
  /** The failure that decided a failed turn, the first one on the turn. */
  failure: ModelFailure | null;
  /**
   * The failures on the turn that do NOT make it a failed turn (`failsTheTurn`): a specialist's or
   * the vision model's unusable answer. The turn was answered, so the verdict stands; these are
   * counted in the row and recorded on the run rather than dropped. Empty on almost every turn.
   */
  unusable: ModelFailure[];
}

/**
 * A client for one turn: every call goes to `inner` stamped with the turn's conversation, turn and
 * run (`context`), and the watcher remembers what came back. One per turn, since the desk serves
 * concurrent turns from one client. A record that comes back without the context (a scripted
 * client) is stamped here, so no call on the turn leaves without its conversation id.
 */
export class TurnModelWatch implements ModelClient {
  private answered = 0;
  /** Every failed call on the turn in order, whether or not it fails the turn (`failsTheTurn`). */
  private failed: FailedCall[] = [];
  constructor(
    private readonly inner: ModelClient,
    private readonly context?: CallContext,
  ) {}

  async structured<T>(call: StructuredCall<T>): Promise<StructuredResult<T>> {
    const context = call.context ?? this.context;
    const res = await this.inner.structured(context ? { ...call, context } : call);
    if (context && res.record && res.record.caseId == null)
      Object.assign(res.record, { caseId: context.caseId, turnId: context.turnId, runId: context.runId });
    if (res.output != null) this.answered++;
    else if (!res.refused && res.error) {
      // Every failure is kept here, the ones that fail the turn and the ones that do not: a
      // specialist's unusable answer is otherwise remembered by nothing, and the run record on
      // the conversation takes this list (`RunRecord.failures`). What it does to the verdict,
      // and so to the page, is `failsTheTurn`'s alone and is unchanged.
      this.failed.push({
        failure: failureOf(call, res.error, res),
        record: res.record,
      });
    } else this.answered++;
    return res;
  }

  /** One round of the lead agent's tool loop, stamped and watched as every other call on the turn. */
  async step<T>(call: AgentStepCall<T>): Promise<AgentStepResult<T>> {
    const context = call.context ?? this.context;
    const stamped = context ? { ...call, context } : call;
    const res = this.inner.step ? await this.inner.step(stamped) : cannotRunToolLoop(stamped);
    if (context && res.record && res.record.caseId == null)
      Object.assign(res.record, { caseId: context.caseId, turnId: context.turnId, runId: context.runId });
    if (!res.refused && res.error)
      this.failed.push({
        failure: failureOf(call, res.error, res),
        record: res.record,
      });
    else this.answered++;
    return res;
  }

  /**
   * A linked product's web search (`turn/product-pages.ts`), stamped like every other call on the
   * turn. A search that fails does not fail the turn: the agent scopes from the page without it.
   */
  async search(call: SearchCall): Promise<SearchResult> {
    const context = call.context ?? this.context;
    const stamped = context ? { ...call, context } : call;
    const res = this.inner.search ? await this.inner.search(stamped) : cannotSearch(stamped);
    if (context && res.record && res.record.caseId == null)
      Object.assign(res.record, { caseId: context.caseId, turnId: context.turnId, runId: context.runId });
    return res;
  }

  /** Every failed call on the turn, for the run record. A refusal is not one: the model declining is not a failure. */
  failures(): ModelFailure[] {
    return this.failed.map((f) => f.failure);
  }

  /** Every failed call on the turn beside the very record the call returned, so its owner can be found by identity. */
  failedCalls(): FailedCall[] {
    return [...this.failed];
  }

  outcome(): TurnModelOutcome {
    const all = this.failures();
    const failing = all.filter((f) => failsTheTurn(f.role, f.kind));
    const unusable = all.filter((f) => !failsTheTurn(f.role, f.kind));
    if (failing.length)
      return {
        verdict: 'failed',
        failure: failing.find((f) => f.kind === 'provider') ?? failing[0] ?? null,
        unusable,
      };
    // The verdict is exactly what it was: a call that came back unusable did NOT answer, so it
    // may not make a turn 'ok'. Were it allowed to, a turn whose only call failed would end a
    // failing episode and send the "back" page on the strength of a call that never answered -
    // a threshold moved by accident. `unusable` rides alongside and is counted, never weighed.
    return { verdict: this.answered ? 'ok' : 'no_model_call', failure: null, unusable };
  }
}
