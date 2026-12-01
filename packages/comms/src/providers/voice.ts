/**
 * Placing a call, behind one adapter. The bridge asks this and nothing of Twilio. The tests use
 * the in-memory fake (`@handy-os/comms/testing`); `createTwilioVoiceProvider` is the live one and
 * is never constructed without a config a host hands in. No credential is read from the environment.
 */
import type { TwilioConfig } from './twilio';

/** What the bridge asks the provider when it rings the assignee. */
export interface VoiceCallRequest {
  /** Who is rung: E.164, or the office's SIP address (`sip:<user>@<domain>.sip.twilio.com`). */
  to: string;
  /** The business number, E.164. What their phone shows. */
  from: string;
  /** Where the provider fetches the instructions once they answer. */
  answerUrl: string;
  /** Where the provider reports the leg's progress. */
  statusCallbackUrl: string;
  timeoutSeconds: number;
  /** A machine answering is not an answer. The provider says which it was. */
  machineDetection: boolean;
}

export interface VoiceProvider {
  placeCall(request: VoiceCallRequest): Promise<{ sid: string }>;
  /** Hangs up one leg of a call in progress. */
  endCall(sid: string): Promise<void>;
}

type Reply = { sid?: unknown; message?: unknown } | null;

/**
 * Twilio's REST call. `fetch` is handed in by tests; the host's global fetch is the default.
 * Machine detection is enabled, so the answer callback can refuse a voicemail. `To` is passed as
 * given: Twilio's Calls API takes a SIP address there as it takes a number, and detects on both.
 */
export function createTwilioVoiceProvider(config: TwilioConfig): VoiceProvider {
  if (!config.accountSid || !config.authToken)
    throw new Error('the Twilio voice provider needs an account sid and an auth token');
  const doFetch = config.fetch ?? globalThis.fetch;
  const account = `${(config.apiUrl ?? 'https://api.twilio.com').replace(/\/$/, '')}/2010-04-01/Accounts/${encodeURIComponent(config.accountSid)}`;
  const authorization = `Basic ${Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64')}`;

  async function post(url: string, body: URLSearchParams): Promise<{ response: Response; payload: Reply }> {
    let response: Response;
    try {
      response = await doFetch(url, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
        signal: AbortSignal.timeout(config.timeoutMs ?? 15_000),
      });
    } catch (error) {
      throw new Error(
        `Twilio could not be reached: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    return { response, payload: (await response.json().catch(() => null)) as Reply };
  }

  const refusal = (response: Response, payload: Reply, missing: string) =>
    `(${response.status}): ${typeof payload?.message === 'string' ? payload.message : missing}`;

  return {
    async placeCall(request) {
      const body = new URLSearchParams({
        To: request.to,
        From: request.from,
        Url: request.answerUrl,
        Method: 'POST',
        StatusCallback: request.statusCallbackUrl,
        StatusCallbackMethod: 'POST',
        Timeout: String(request.timeoutSeconds),
      });
      for (const event of ['initiated', 'ringing', 'answered', 'completed'])
        body.append('StatusCallbackEvent', event);
      if (request.machineDetection) body.set('MachineDetection', 'Enable');
      const { response, payload } = await post(`${account}/Calls.json`, body);
      if (!response.ok || typeof payload?.sid !== 'string' || !payload.sid)
        throw new Error(`Twilio refused the call ${refusal(response, payload, 'no call sid')}`);
      return { sid: payload.sid };
    },
    async endCall(sid) {
      const { response, payload } = await post(
        `${account}/Calls/${encodeURIComponent(sid)}.json`,
        new URLSearchParams({ Status: 'completed' }),
      );
      if (!response.ok)
        throw new Error(`Twilio did not end the call ${refusal(response, payload, 'no reason')}`);
    },
  };
}
