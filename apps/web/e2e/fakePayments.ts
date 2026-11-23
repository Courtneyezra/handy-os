/**
 * The fake payment provider's script, for the e2e host only (never in the production build): what
 * Stripe's Express Checkout Element, Payment Element and 3-D Secure challenge are to the real page,
 * played against the fixture API's fake provider (`tools/e2e/server.ts`, `/__e2e/pay/confirm`).
 *
 * The card fields take Stripe's published test cards only (`FAKE_TEST_CARDS` in @handy-os/money):
 * 4242 4242 4242 4242 pays, 4000 0000 0000 0002 is declined, 4000 0027 6000 3184 asks for the bank's
 * check first. The wallet button stands in for Apple Pay and Google Pay, and pays with the first.
 * It is labelled as a test stand-in, so no screenshot passes it off as the real thing.
 */
import type { CardOutcome, WalletApproval, WalletLoader } from '../src/quote/express/wallet';

type Confirmed =
  { status: 'succeeded' } | { status: 'requires_action' } | { status: 'declined'; message: string };

const confirm = async (clientSecret: string, card: string, authenticated = false): Promise<Confirmed> => {
  const response = await fetch('/__e2e/pay/confirm', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ clientSecret, card, authenticated }),
  });
  if (!response.ok) throw new Error(`the fake provider answered ${response.status}`);
  return (await response.json()) as Confirmed;
};

/** The bank's check, over the page as Stripe shows it: completed or failed by the tester. */
function challenge(): Promise<boolean> {
  return new Promise((resolve) => {
    const veil = document.createElement('div');
    veil.setAttribute('role', 'dialog');
    veil.setAttribute('aria-modal', 'true');
    veil.setAttribute('aria-label', 'Confirm it’s you (test 3-D Secure)');
    veil.style.cssText =
      'position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgba(15,23,42,.6);font:16px system-ui,sans-serif';
    const box = document.createElement('div');
    box.style.cssText =
      'width:min(320px,88vw);background:#fff;color:#0f172a;border-radius:16px;padding:20px;display:flex;flex-direction:column;gap:12px';
    const words = document.createElement('p');
    words.style.margin = '0';
    words.textContent = 'Your bank wants to check it’s you. (Test 3-D Secure: nothing real is asked.)';
    box.append(words);
    for (const [label, ok] of [
      ['Complete authentication', true],
      ['Fail authentication', false],
    ] as const) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.style.cssText = `min-height:44px;border-radius:12px;border:0;font-weight:700;${ok ? 'background:#0f172a;color:#fff' : 'background:#e2e8f0;color:#0f172a'}`;
      button.addEventListener('click', () => {
        veil.remove();
        resolve(ok);
      });
      box.append(button);
    }
    veil.append(box);
    document.body.append(veil);
  });
}

async function confirmWithCheck(clientSecret: string, card: string): Promise<CardOutcome> {
  let confirmed = await confirm(clientSecret, card);
  if (confirmed.status === 'requires_action') {
    if (!(await challenge()))
      return {
        kind: 'declined',
        message:
          'We are unable to authenticate your payment method. Please choose a different payment method and try again.',
      };
    confirmed = await confirm(clientSecret, card, true);
  }
  if (confirmed.status === 'succeeded') return { kind: 'paid' };
  if (confirmed.status === 'declined') return { kind: 'declined', message: confirmed.message };
  return { kind: 'unhandled' };
}

const field = (label: string, placeholder: string, mode: 'numeric' | 'text' = 'numeric') => {
  const wrap = document.createElement('label');
  wrap.style.cssText =
    'display:flex;flex-direction:column;gap:4px;min-width:0;font:600 13px system-ui,sans-serif;color:#cbd5e1';
  wrap.textContent = label;
  const input = document.createElement('input');
  input.inputMode = mode;
  input.autocomplete = 'off';
  input.placeholder = placeholder;
  input.style.cssText =
    'box-sizing:border-box;width:100%;min-width:0;min-height:44px;border-radius:12px;border:1px solid #475569;background:#1e293b;color:#fff;padding:0 12px;font:16px system-ui,sans-serif';
  wrap.append(input);
  return { wrap, input };
};

export const loadFakePayments: WalletLoader = async () => {
  let cardInput: HTMLInputElement | null = null;
  const parts: HTMLElement[] = [];
  return {
    mount(node, handlers) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Book with test wallet';
      button.setAttribute('aria-label', 'Book with test wallet (stands in for Apple Pay and Google Pay)');
      button.style.cssText =
        'width:100%;min-height:52px;border-radius:12px;border:0;background:#000;color:#fff;font:700 17px system-ui,sans-serif';
      const pay = async () => {
        const sheet = handlers.onClick('apple');
        if (!sheet) return;
        let approval: WalletApproval;
        try {
          approval = await handlers.onApprove(undefined);
        } catch {
          return handlers.onFailed(null);
        }
        if (approval.kind !== 'started')
          return approval.kind === 'unhandled' ? handlers.onFailed(null) : undefined;
        const outcome = await confirmWithCheck(approval.clientSecret, '4242424242424242').catch(
          (): CardOutcome => ({ kind: 'unhandled' }),
        );
        if (outcome.kind === 'paid') handlers.onPaid();
        else
          handlers.onFailed(
            outcome.kind === 'declined' ? outcome.message : null,
            outcome.kind === 'declined',
          );
      };
      button.addEventListener('click', () => void pay());
      node.replaceChildren(button);
      parts.push(button);
      handlers.onReady('apple');
    },
    mountCard(node, handlers) {
      const box = document.createElement('div');
      box.style.cssText = 'display:flex;flex-direction:column;gap:10px';
      const number = field('Card number', '1234 1234 1234 1234');
      const expiry = field('Expiry', 'MM / YY');
      const cvc = field('Security code', 'CVC');
      const row = document.createElement('div');
      row.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:10px';
      row.append(expiry.wrap, cvc.wrap);
      const note = document.createElement('small');
      note.style.cssText = 'color:#94a3b8;font:12px system-ui,sans-serif';
      note.textContent = 'Test card fields: Stripe’s published test cards only.';
      box.append(number.wrap, row, note);
      number.input.addEventListener('input', () =>
        handlers.onChange(number.input.value.replace(/\s+/g, '').length >= 12),
      );
      cardInput = number.input;
      node.replaceChildren(box);
      parts.push(box);
      handlers.onReady();
    },
    async payByCard(start) {
      const card = cardInput?.value.replace(/\s+/g, '') ?? '';
      if (card.length < 12) return { kind: 'incomplete', message: 'Your card number is incomplete.' };
      let approval: WalletApproval;
      try {
        approval = await start();
      } catch {
        return { kind: 'unhandled' };
      }
      if (approval.kind !== 'started') return approval;
      return confirmWithCheck(approval.clientSecret, card).catch((): CardOutcome => ({ kind: 'unhandled' }));
    },
    setAmount() {},
    destroy() {
      for (const part of parts) part.remove();
      cardInput = null;
    },
  };
};
