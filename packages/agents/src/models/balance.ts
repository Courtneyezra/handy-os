/**
 * What a model call says about a provider account's credit, and who is told.
 *
 * In handyservices-app this was `models/balance-alarm.ts`, which also kept the state in a table and
 * paged. That half stayed behind: this package reaches no table, so the layer only reports, and
 * whoever builds the layer hands it somewhere to report to.
 */

/**
 * What a call says about a provider account's credit (ruling 198: an account with no credit is the
 * standby gone too, so somebody is told). The layer reports; whoever is handed the signal keeps the
 * state and does the paging, because that needs a store and this package holds none.
 */
export interface BalanceSignal {
  source: 'anthropic' | 'gateway';
  /** True when the provider's own failure says the account is dry; false when a call was paid for. */
  dry: boolean;
  detail: string;
}
export type BalanceSink = (signal: BalanceSignal) => void | Promise<void>;

/**
 * Does a provider's own failure say the account is dry? The one place a provider's words are read,
 * and only this question is asked of them: the gateway answers 402, and Anthropic answers with a
 * credit-balance message its SDK carries verbatim.
 */
export function readsAsDryAccount(message: string): boolean {
  return /credit balance is too low|insufficient[_ ]?(quota|credit|funds)|payment required|402/i.test(
    message || '',
  );
}

/** Hand a signal to the sink, never waiting on it and never letting it fail the call that found it. */
export function tell(sink: BalanceSink | undefined, signal: BalanceSignal): void {
  if (!sink) return;
  void Promise.resolve()
    .then(() => sink(signal))
    .catch((err: unknown) =>
      console.error('[models] the balance sink could not be told:', err instanceof Error ? err.message : err),
    );
}
