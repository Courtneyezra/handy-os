/**
 * The one switch that decides whether the model layer's default route is the gateway.
 *
 * Answer 193: "this applies to all models on the project". The gateway (`models/gateway.ts`,
 * OpenRouter) is the default road for every role: the router, the lead agent and its specialists,
 * the composer, the quote agent, and photo and video description. A process reaches the providers
 * directly only when it opts out, explicitly, with `HANDY_MODELS_DIRECT=1`
 * (`@handy-os/contracts` `modelsDirect`), which is the one-flip rollback answer 199 asked for. Call
 * recordings and voice notes keep their Deepgram route whatever this says (answers 197, 206);
 * `docs/object-storage.md` owns stored-media routing and size limits.
 *
 * Deliberately pure: no key is read here and nothing is opened, so the switch can be asked from
 * anywhere.
 */
import { GATEWAY_KEY_ENV, MODELS_DIRECT_ENV, modelsDirect } from '@handy-os/contracts';

export { GATEWAY_KEY_ENV, MODELS_DIRECT_ENV };

type EnvLike = Record<string, string | undefined>;

/** True unless this process has been told, explicitly, to reach the providers directly. */
export function gatewayEnabled(env: EnvLike = process.env): boolean {
  return !modelsDirect(env);
}
