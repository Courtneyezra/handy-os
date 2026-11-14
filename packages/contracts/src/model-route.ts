/**
 * Which road every model call takes, and the one key that road needs.
 *
 * Answer 193: every model the product calls reaches it through OpenRouter, so the gateway is the
 * default and `OPENROUTER_API_KEY` is the one model key. A process goes straight to the providers
 * (Anthropic's key for text, Google's for photos and videos) only when it says so explicitly with
 * `HANDY_MODELS_DIRECT=1`: the string `1`, nothing else, read the way every switch in this tree is.
 * That is the one-flip rollback answer 199 asked for, now pointing the other way.
 *
 * Pure, and here rather than in `@handy-os/agents`, so the boot check, the eval runners and the
 * model layer all read the same switch. No key is read: only whether one is present.
 */
export const MODELS_DIRECT_ENV = 'HANDY_MODELS_DIRECT';
export const GATEWAY_KEY_ENV = 'OPENROUTER_API_KEY';
export const DIRECT_TEXT_KEY_ENV = 'ANTHROPIC_API_KEY';
export const DIRECT_MEDIA_KEY_ENV = 'GEMINI_API_KEY';
/**
 * The deploy's word that customer photos and videos may go straight to Google. A gateway call says
 * on every request that the media is not to be collected or retained; Google's own API has no such
 * field, so what happens to a photo there is the terms of the account `GEMINI_API_KEY` belongs to.
 * Set to `1` only once that account is on the paid tier (prompts and media are not used to train)
 * and its retention is accepted by the business. Unset, the direct media road sends nothing.
 */
export const DIRECT_MEDIA_CONFIRMED_ENV = 'HANDY_MEDIA_DIRECT_CONFIRMED';

type EnvLike = Record<string, string | undefined>;

/** True only when this process has been told, explicitly, to skip the gateway. */
export function modelsDirect(env: EnvLike): boolean {
  return env[MODELS_DIRECT_ENV]?.trim() === '1';
}

/** True only when the deploy has confirmed, explicitly, the terms the direct media road runs under. */
export function directMediaConfirmed(env: EnvLike): boolean {
  return env[DIRECT_MEDIA_CONFIRMED_ENV]?.trim() === '1';
}

/** The key the text models are reached with on this process's road. */
export function modelKeyEnv(env: EnvLike): typeof GATEWAY_KEY_ENV | typeof DIRECT_TEXT_KEY_ENV {
  return modelsDirect(env) ? DIRECT_TEXT_KEY_ENV : GATEWAY_KEY_ENV;
}

/** Whether the road this process takes has its key, so a runner can say so before it calls anything. */
export function hasModelKey(env: EnvLike): boolean {
  return !!env[modelKeyEnv(env)]?.trim();
}

/** The roles a deploy may set a model for, each with its variable. */
export const MODEL_SETTINGS = {
  router: 'HANDY_MODEL_ROUTER',
  specialist: 'HANDY_MODEL_SPECIALIST',
  composer: 'HANDY_MODEL_COMPOSER',
  lead: 'HANDY_MODEL_LEAD',
  quote: 'HANDY_MODEL_QUOTE',
  media: 'HANDY_MODEL_MEDIA',
} as const;
export type ModelSettingRole = keyof typeof MODEL_SETTINGS;
