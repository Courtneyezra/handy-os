/**
 * The two signature schemes, held to the providers' own published examples, and failing closed.
 */
import { describe, expect, it } from 'vitest';
import { signSvix, signTwilio, verifySvixSignature, verifyTwilioSignature } from './webhook-signatures';

describe('Twilio signatures', () => {
  // The example in Twilio's "Validating signatures from Twilio" and twilio-node's own test suite.
  const authToken = '12345';
  const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
  const rawBody =
    'CallSid=CA1234567890ABCDE&Caller=%2B14158675309&Digits=1234&From=%2B14158675309&To=%2B18005551212';
  const signature = 'RSOYDt4T1cUTdK1PDd93/VVr8B8=';

  it("reproduces Twilio's published example", () => {
    expect(signTwilio(authToken, url, rawBody)).toBe(signature);
    expect(verifyTwilioSignature({ authToken, url, rawBody, signature })).toBe(true);
  });

  it('does not depend on the order the fields arrived in', () => {
    const shuffled =
      'To=%2B18005551212&Digits=1234&From=%2B14158675309&CallSid=CA1234567890ABCDE&Caller=%2B14158675309';
    expect(verifyTwilioSignature({ authToken, url, rawBody: shuffled, signature })).toBe(true);
  });

  it('refuses a changed body, a changed URL, another token and a missing signature', () => {
    expect(
      verifyTwilioSignature({ authToken, url, rawBody: rawBody.replace('1234', '9999'), signature }),
    ).toBe(false);
    expect(verifyTwilioSignature({ authToken, url: `${url}&x=1`, rawBody, signature })).toBe(false);
    expect(verifyTwilioSignature({ authToken: '54321', url, rawBody, signature })).toBe(false);
    expect(verifyTwilioSignature({ authToken, url, rawBody, signature: null })).toBe(false);
    expect(verifyTwilioSignature({ authToken, url, rawBody, signature: '' })).toBe(false);
  });

  it('never fails open: with no auth token nothing verifies, even a signature made with an empty one', () => {
    for (const missing of [undefined, null, '']) {
      expect(verifyTwilioSignature({ authToken: missing, url, rawBody, signature })).toBe(false);
      expect(
        verifyTwilioSignature({ authToken: missing, url, rawBody, signature: signTwilio('', url, rawBody) }),
      ).toBe(false);
    }
  });
});

describe('Svix signatures', () => {
  // The example in Svix's "Verifying webhooks manually".
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const id = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
  const timestamp = '1614265330';
  const rawBody = '{"test": 2432232314}';
  const signature = 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=';
  const now = new Date(1614265330 * 1000 + 60_000);

  it("reproduces Svix's published example", () => {
    expect(signSvix(secret, id, Number(timestamp), rawBody)).toBe(signature);
    expect(verifySvixSignature({ secret, id, timestamp, signature, rawBody, now })).toBe(true);
  });

  it('accepts any one of several signatures, as during a secret rotation', () => {
    const several = `v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= ${signature}`;
    expect(verifySvixSignature({ secret, id, timestamp, signature: several, rawBody, now })).toBe(true);
  });

  it('refuses a changed body, another id, another secret and a missing header', () => {
    const ok = { secret, id, timestamp, signature, rawBody, now };
    expect(verifySvixSignature({ ...ok, rawBody: '{"test": 1}' })).toBe(false);
    expect(verifySvixSignature({ ...ok, id: 'msg_other' })).toBe(false);
    expect(verifySvixSignature({ ...ok, secret: 'whsec_b3RoZXItc2VjcmV0LW90aGVyLXNlY3JldA==' })).toBe(false);
    for (const header of ['id', 'timestamp', 'signature'] as const)
      expect(verifySvixSignature({ ...ok, [header]: null }), header).toBe(false);
  });

  it('refuses a request stamped more than five minutes from now, either way: an old one replayed', () => {
    const ok = { secret, id, timestamp, signature, rawBody };
    const at = 1614265330 * 1000;
    expect(verifySvixSignature({ ...ok, now: new Date(at + 5 * 60_000) })).toBe(true);
    expect(verifySvixSignature({ ...ok, now: new Date(at + 5 * 60_000 + 1000) })).toBe(false);
    expect(verifySvixSignature({ ...ok, now: new Date(at - 5 * 60_000 - 1000) })).toBe(false);
    expect(verifySvixSignature({ ...ok, timestamp: 'yesterday', now })).toBe(false);
  });

  it('never fails open: with no secret nothing verifies, even a signature made with an empty one', () => {
    for (const missing of [undefined, null, '', 'whsec_']) {
      expect(verifySvixSignature({ secret: missing, id, timestamp, signature, rawBody, now })).toBe(false);
      const forged = signSvix('', id, Number(timestamp), rawBody);
      expect(verifySvixSignature({ secret: missing, id, timestamp, signature: forged, rawBody, now })).toBe(
        false,
      );
    }
  });
});
