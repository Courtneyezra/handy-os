/**
 * Submit utility templates to Meta through Twilio's Content API: the landlord notices and the post-call ask, from the copy
 * in `LANDLORD_NOTICE_COPY`, or any other proposed template by its name (`early_start_door_v1`),
 * from `PROPOSED_TEMPLATES`, a quick-reply button included. It prints each request and sends nothing unless `--send` is given;
 * `--send` needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and APP_ORIGIN (the public site, no path), and
 * prints each template's id and status, which `comms.approved_templates` takes once Meta approves it.
 *
 *   pnpm exec tsx tools/submit-landlord-templates.ts [--send] [template name...]
 */
import { LANDLORD_NOTICE_COPY, POST_CALL_BENS_ASK_TEMPLATE, PROPOSED_TEMPLATES } from '@handy-os/contracts';

const SAMPLES: Record<string, string> = {
  name: 'Robin',
  job: 'your leaking kitchen tap',
  amount: '£25.00',
  link: 'abc123token',
  address: '14 Test Road, Beeston',
  day: 'Tuesday 8 December',
  arrival: '9am to 11am',
  handyman: 'Joel',
};

const args = process.argv.slice(2);
const send = args.includes('--send');
const only = args.filter((arg) => !arg.startsWith('--'));
const origin = (process.env.APP_ORIGIN ?? 'https://app.example.invalid').replace(/\/+$/, '');

function content(name: string) {
  const copy = PROPOSED_TEMPLATES[name]!;
// With no name given, the landlord notices and the post-call ask only: any other proposed template is submitted when named.
const names = only.length ? only : [...Object.keys(LANDLORD_NOTICE_COPY), POST_CALL_BENS_ASK_TEMPLATE];
for (const name of names) {
  if (!PROPOSED_TEMPLATES[name]) throw new Error(`${name} is not a proposed template`);
  const variables = Object.fromEntries(
    Object.entries(copy.variables).map(([slot, kind]) => [slot, SAMPLES[kind]!]),
  );
  const buttons = (copy.buttons ?? []).flatMap((button) =>
    'url' in button ? [{ type: 'URL', title: button.text, url: button.url.replace('{origin}', origin) }] : [],
  );
  const replies = (copy.buttons ?? []).flatMap((button) =>
    button.type === 'quick_reply' ? [{ title: button.text, id: button.id }] : [],
  );
  return {
    friendly_name: name,
    language: 'en',
    variables,
    types: replies.length
      ? { 'twilio/quick-reply': { body: copy.body, actions: replies } }
      : buttons.length
        ? { 'twilio/call-to-action': { body: copy.body, actions: buttons } }
        : { 'twilio/text': { body: copy.body } },
  };
}

const auth = () =>
  `Basic ${Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')}`;

async function post(url: string, body: unknown) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${url}: ${response.status} ${await response.text()}`);
  return (await response.json()) as { sid: string; status?: string };
}

// With no name given, the landlord notices and the post-call ask only: any other proposed template is submitted when named.
const names = only.length ? only : [...Object.keys(LANDLORD_NOTICE_COPY), POST_CALL_BENS_ASK_TEMPLATE];
for (const name of names) {
  if (!PROPOSED_TEMPLATES[name]) throw new Error(`${name} is not a proposed template`);
  const request = content(name);
  if (!send) {
    console.log(JSON.stringify(request));
    continue;
  }
  const created = await post('https://content.twilio.com/v1/Content', request);
  const approval = await post(
    `https://content.twilio.com/v1/Content/${created.sid}/ApprovalRequests/whatsapp`,
    {
      name,
      category: 'UTILITY',
    },
  );
  console.log(`${name} ${created.sid} ${approval.status ?? 'submitted'}`);
}
