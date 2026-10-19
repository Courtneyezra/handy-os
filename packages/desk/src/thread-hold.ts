/**
 * Ben's one-tap takeover of a thread, and its release (PRD.md requirement 11, non-negotiable 7;
 * WORK-PACKAGES.md WP9). While a person holds the thread the agent is muted: the desk composes
 * nothing for the customer and the one gate refuses every automated send, and a person's own reply
 * still goes. Released, the thread goes back to whoever held it before: the assigned handyman when
 * the customer has a live job with a lead, otherwise the desk.
 *
 * This is a seam. The interface is here, where the desk's console reads it; the implementation in
 * use today is `conversationThreadHolds` in @handy-os/comms, over the conversation's existing
 * control (`human`), because the desk does not import the channel layer. WP3 (the lead agent) owns
 * the `human_holds_thread` flag and the `human.took_thread` / `human.released_thread` events; once it
 * lands, an implementation over those replaces the default one behind this same interface, and the
 * console and the journey that prove it do not change.
 *
 * Proved by the journey `ben-takes-thread-agent-muted-releases` (packages/evals/v1) and
 * apps/api/src/ops/threads.test.ts.
 */
import type { Actor, ConversationControl } from '@handy-os/contracts';
import type { BusinessScope } from '@handy-os/db';

/** Who holds one customer's thread, and since when a person took it. */
export interface ThreadHoldState {
  conversationId: string;
  /** The job the conversation is on, when it is on one. */
  jobId: string | null;
  /** The customer whose thread it is. */
  partyId: string;
  /** The desk (the agent), the assigned handyman, or a person who took it over. */
  control: ConversationControl;
  /** A person holds the thread: the agent is muted until it is released. */
  held: boolean;
  /** Who made the last change of control; null for a thread nobody has ever taken over. */
  by: Actor | null;
  since: Date | null;
}

export interface ThreadHoldChange {
  conversationId: string;
  /** The person taking or releasing it: `party:<uuid>`. */
  by: Actor;
  at: Date;
}

export interface ThreadHoldResult {
  /** False when it was already so: a second take, or a release of a thread nobody holds. */
  changed: boolean;
  state: ThreadHoldState;
}

export interface ThreadHolds {
  /** Null when the business has no such conversation. */
  state(scope: BusinessScope, conversationId: string): Promise<ThreadHoldState | null>;
  /** A person takes the thread. Taking one already held changes nothing. */
  take(scope: BusinessScope, change: ThreadHoldChange): Promise<ThreadHoldResult | null>;
  /** Hand the thread back. Releasing one nobody holds changes nothing. */
  release(scope: BusinessScope, change: ThreadHoldChange): Promise<ThreadHoldResult | null>;
}
