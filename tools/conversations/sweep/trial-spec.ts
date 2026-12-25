/**
 * What a model trial is: one model setting and the model to put in it, checked before anything is
 * played. The setting is any name in `MODEL_SETTINGS`, read from there when the trial starts, so a
 * setting added later (a model per skill, extraction) needs no change to the bench.
 */
import { modelServes } from '@handy-os/agents';
import { MODEL_SETTINGS, type ModelSettingRole } from '@handy-os/contracts';
import { BENCH_PIN_SETTINGS, benchPin } from './pins';

export interface ModelTrial {
  /** The environment variable, for example `HANDY_MODEL_LEAD`. */
  setting: string;
  value: string;
  /** Whether the setting changes the model that writes customer replies, which makes one run no evidence. */
  changesReplyModel: boolean;
}

/** The role-keyed settings that choose the writer of customer replies, and the prefix of a per-skill one. */
const REPLY_WRITERS: readonly string[] = [
  MODEL_SETTINGS.lead,
  MODEL_SETTINGS.composer,
  MODEL_SETTINGS.specialist,
];
const SKILL_SETTING_PREFIX = 'HANDY_MODEL_SKILL_';

/** The runs the changed side of a reply-model trial plays: one run decides nothing for a reply model. */
export const REPLY_MODEL_RUNS = 3;

type EnvLike = Record<string, string | undefined>;

/**
 * `NAME=model` as a trial, or the reason it is refused: the setting is not one of `MODEL_SETTINGS`,
 * the product cannot reach or price the model, or the model is the one the judge or the simulated
 * customer runs on. `env` is read for those two pins, so the refusal names the setting that moves one.
 */
export function parseTrial(arg: string, env: EnvLike = process.env): ModelTrial {
  const at = arg.indexOf('=');
  const setting = (at < 0 ? arg : arg.slice(0, at)).trim();
  const value = (at < 0 ? '' : arg.slice(at + 1)).trim();
  if (!setting || !value)
    throw new Error('a trial is NAME=model, for example HANDY_MODEL_LEAD=claude-opus-5-5');
  const entry = Object.entries(MODEL_SETTINGS).find(([, name]) => name === setting);
  if (!entry)
    throw new Error(
      `${setting} is not a model setting; the settings are ${Object.values(MODEL_SETTINGS).join(', ')}`,
    );
  if (!modelServes(entry[0] as ModelSettingRole, value))
    throw new Error(`${value} is not a model this product can reach and price for ${setting}`);
  for (const pin of ['judge', 'customer'] as const) {
    if (benchPin(pin, env) === value)
      throw new Error(
        `${value} is the ${pin} model, so it would mark its own work; pin another with ${BENCH_PIN_SETTINGS[pin]} for the run`,
      );
  }
  return {
    setting,
    value,
    changesReplyModel: REPLY_WRITERS.includes(setting) || setting.startsWith(SKILL_SETTING_PREFIX),
  };
}
