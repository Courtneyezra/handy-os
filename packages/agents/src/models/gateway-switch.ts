/**
 * The one switch that decides whether the model layer's default route is the gateway.
 *
 * Answer 199, 23 Sep 2026: "the re-point lands before the rest of the rebuild behind an
 * off-by-default switch, so it rolls back in one flip". That flip is this file. With
 * `COMMS_MODEL_GATEWAY` anything but exactly `1`, every model call takes the route it took before
 * M1b and records the model ids it recorded before M1b; with it `1`, the layer's default route is
 * the gateway (`models/gateway.ts`) and the two named exceptions still take their own lines
 * (a call recording on Deepgram, answer 197; a video the gateway cannot carry on Gemini,
 * answer 195).
 *
 * Read exactly the way `COMMS_WORKER` and `COMMS_V2_INTAKE` are read, so there is one habit for
 * every switch in this tree: the string `1`, nothing else, and off by default.
 *
 * Turning it on in production is not this item's to do. It is a step of the cutover and the
 * captain's word alone (`docs/comms-v2/cutover.md`).
 *
 * Deliberately pure: no key is read here and nothing is imported, so the switch can be asked from
 * anywhere, including `server/agent-runner/runner.ts`, which serves agents outside this tree.
 */
export const GATEWAY_ENV = 'COMMS_MODEL_GATEWAY';

type EnvLike = Record<string, string | undefined>;

/** True only when this process has been told, explicitly, to reach models through the gateway. */
export function gatewayEnabled(env: EnvLike = process.env): boolean {
  return env[GATEWAY_ENV] === '1';
}

/** The key the gateway is reached with. Never read at import time, and never logged. */
export const GATEWAY_KEY_ENV = 'OPENROUTER_API_KEY';
