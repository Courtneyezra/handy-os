/** Curated synthetic journeys through the production messaging harness; never invokes a provider. */
import { scriptedClient } from '../conversations/fake';
import { runScenario, type RunHooks } from '../conversations/run';
import { loadScenarios } from '../conversations/scenario';

export const JOURNEY_IDS = [
  '01-two-jobs-has-parts',
  '125-electrical-danger',
  '134-stop-and-unsubscribe',
  '216-call-now-ben-leg',
] as const;
export const journeyScenarios = () => loadScenarios().filter((s) => JOURNEY_IDS.some((id) => id === s.id));
export async function playScriptedJourney(id: string, openDatabase?: RunHooks['openDatabase']) {
  const scenario = journeyScenarios().find((s) => s.id === id);
  if (!scenario || 'invalid' in scenario) throw new TypeError('unknown scripted journey');
  const scripted = scriptedClient(scenario);
  return runScenario(scenario, {
    client: Object.assign(scripted.client, { stopped: () => null }),
    spentPence: () => 0,
    beforeTurn: scripted.beforeTurn,
    openDatabase,
  });
}
