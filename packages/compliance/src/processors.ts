/**
 * THE PROCESSOR REGISTER, as data: every service outside the business that handles personal data for
 * it, what for, and on what terms. docs/compliance/processors.md is the readable register and
 * processors.test.ts holds the two to the same list.
 *
 * DRAFT. No agreement here is recorded as signed: `agreement` says what must be in place before the
 * live trial, and a person confirms each one (PRD section 11). Every processor that sees customer
 * content must be bound not to train on it.
 *
 * The customer privacy notice (`/privacy`, privacy-notice.ts) prints the `name`, `purpose`, `data` and
 * `location` of every processor `in_use`, as written here. Write those four as a customer can read
 * them: no repository path, and nothing still to be chosen or confirmed. That belongs in `agreement`,
 * which is not printed. privacy-notice.test.ts holds the printed words to this.
 */

export interface Processor {
  id: string;
  name: string;
  /** What the business uses it for. */
  purpose: string;
  /** What personal data reaches it. */
  data: string[];
  /** Where it processes, and the transfer mechanism outside the UK. */
  location: string;
  /** Whether its terms must forbid training on Handy data. True for every processor that sees content. */
  noTraining: boolean;
  /** `in_use`: the code calls it today. `planned`: named by the handover, not yet called. `off`: built, switched off. */
  status: 'in_use' | 'planned' | 'off';
  /** What must be confirmed before the live trial. */
  agreement: string;
}

export const PROCESSORS: readonly Processor[] = [
  {
    id: 'twilio',
    name: 'Twilio',
    purpose: 'WhatsApp, SMS and voice: messages in and out, the call bridge, call recordings',
    data: ['phone numbers', 'WhatsApp profile names', 'message text and media', 'call audio'],
    location: 'United States and global edge; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement:
      'Confirm the Twilio DPA for the account. Twilio keeps its own copy of each recording until it is deleted there: not yet automated after the copy, so set the account’s recording retention before the trial',
  },
  {
    id: 'deepgram',
    name: 'Deepgram',
    purpose: 'Speech to text for call recordings and voice notes',
    data: ['call audio', 'transcripts'],
    location: 'United States; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement: 'DPA with the model-improvement programme opted out (no training on Handy audio)',
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    purpose:
      'The Claude models behind the desk and quote agents, reached through OpenRouter; directly only as its standby or when the gateway is opted out',
    data: ['message text', 'case facts', 'photo descriptions'],
    location: 'United States; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement: 'Commercial terms: API inputs and outputs are not used for training',
  },
  {
    id: 'google',
    name: 'Google (Gemini API)',
    purpose:
      'The Gemini model that describes customer photos and videos, reached through OpenRouter; directly only when the gateway is opted out',
    data: ['customer photos and videos'],
    location: 'United States and EU; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement: 'Paid-tier Gemini API terms (no training on prompts or media); confirm before the trial',
  },
  {
    id: 'google_maps',
    name: 'Google Maps (Places API)',
    purpose:
      'Suggesting addresses while a customer searches for the job’s address on their quote page. Our server asks Google, so nothing of Google’s loads on the page; typing the address by hand sends Google nothing. Google’s privacy policy applies to what it receives: policies.google.com/privacy',
    data: [
      'what a customer types into the address search',
      'which suggested address they pick',
      'the approximate area of the job, so that nearby addresses come first',
    ],
    location: 'United States and global; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement:
      'Google Maps Platform terms (section 4.4) and its Controller-Controller Data Protection Terms: Google is a controller of what it receives, not our processor, may keep and use search terms to improve its services, and is not barred from training on them. The founder accepted these terms on 6 Dec 2026, and production has had GOOGLE_MAPS_API_KEY since then. The terms also say we give Google no UK end user’s personal data: whether a typed address with no name is personal data is still for an adviser to confirm',
  },
  {
    id: 'google_search_console',
    name: 'Google Search Console',
    purpose:
      'Reading how often the website’s pages show in Google searches and are clicked, and which of them Google has listed, once a week, to choose which pages to draft. Our server asks Google with a read-only key; nothing is sent to Google but the website’s address, the dates and, for the weekly indexing check, the addresses of the website’s own public pages (URL Inspection); what comes back about each is its index state and last crawl; the address Google chose is not kept',
    data: [
      'none: only aggregate counts by page and search query, and each public page’s index state, come back, and a query that reads as a phone number, email address or postcode is dropped before it is kept',
    ],
    location: 'United States and global; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'off',
    agreement:
      'Google API Services terms. The key is a Google service account with read-only access to the website’s Search Console property, held by the worker alone (SEARCH_CONSOLE_SERVICE_ACCOUNT), made once the founder has signed in to Google. Switched on by setting it on the production worker; staging never reads',
  },
  {
    id: 'treg',
    name: 'treg',
    purpose:
      'Reads Google for the growth skill through one pay-per-call service. Once a week our server sends search phrases and map points to treg, which passes them to DataForSEO’s Google Maps search and bills each search to our prepaid balance (not yet on the weekly read). Once a day it reads the reviews on the business’s own Google Business Profile through the Business Profile connection the founder made in treg, free on the business’s own account, and keeps what is needed to draft a reply for a person to approve; nothing is posted by this entry',
    data: [
      'Google reviews: the reviewer’s display name and words, and our reply to them, pass through treg and Google’s Business Profile',
      'The Maps rank check sends only search phrases and map points around the premises and takes back place ids and ranks, with no person named',
    ],
    location:
      'Superdesign Dev Pty Ltd (Australia) runs treg; it processes in the United States (Render in Oregon, AWS, Cloudflare). treg keeps a call log of our token, the tool, method, path, status and time for as long as our team exists. It is in early access, with no promise it is always up',
    noTraining: true,
    status: 'off',
    agreement:
      'A person confirms that treg’s terms of service cover Google reviews (the reviewer’s display name and words, and our reply) before the first live read of them, and DataForSEO’s terms behind treg before the first live Maps run; treg does not train on what passes through it. Early access: no uptime promise, so a call that treg answered with a failure, or that never reached it, is tried once more; a call that may have been billed but got no answer is counted at its most for the month, is not sent again, and stops that week’s reads. treg records every call it passes on, so the search phrases and map points sit in its logs. The key is a treg key, not a DataForSEO key, held by the worker alone (TREG_KEY), with the profile’s place id and the premises’ map point (MAPS_RANK_PLACE_ID, MAPS_RANK_CENTRE). Switched on by setting them on the production worker; staging never asks. The reviews are read only while the founder’s switch growth.review_replies is on. Each reviewer’s name and words, and our reply, are deleted 90 days after the reply posts or is declined (compliance.retention.google_review_days). The monthly spend cap on calls through the treg caller is the setting growth.treg_cap_usd ($5 by default): each call is held at its ceiling before it is sent, and a call that would pass the cap is not sent. The Maps rank check still calls treg on its own and keeps its own cap, the setting growth.maps_rank_cap_usd',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    purpose: 'Model gateway for every model call: the desk and quote agents, and photo and video description',
    data: ['message text', 'case facts', 'photo descriptions', 'customer photos and videos'],
    location: 'United States; routed to the chosen provider',
    noTraining: true,
    status: 'in_use',
    agreement: 'Requests sent with the no-storage, no-training provider policy',
  },
  {
    id: 'langfuse',
    name: 'Langfuse',
    purpose:
      'Records of how our assistant handled each conversation (which steps ran, how long they took and any errors), used to find and fix faults; later, checking the quality of its replies',
    data: [
      'invented fixtures and production fixtures that passed the pseudonymisation pipeline',
      'sampled live traces for online judging',
      'trace spans: business, event and case ids, models, token counts and latency; no message words or contact details',
    ],
    location: 'EU (Langfuse Cloud, cloud.langfuse.com)',
    noTraining: true,
    status: 'in_use',
    agreement:
      "Langfuse's data processing agreement, confirmed accepted by the founder on 16 Nov 2026 when production trace export was switched on; the nightly export (WP10) and online judging stay off until they are built",
  },
  {
    id: 'braintrust',
    name: 'Braintrust',
    purpose:
      'Publishing the results of scripted test conversations (the V1 eval scripts), retired once the Langfuse export is live',
    data: ['results of scripted journeys played as invented people; no live conversation'],
    location: 'United States; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement:
      'Confirm terms forbidding training until the scripts are retired; send no production-sourced fixture',
  },
  {
    id: 'stripe',
    name: 'Stripe',
    purpose: 'Card payments in: deposits, balances and refunds',
    data: ['name', 'email address', 'card details (held by Stripe, never by Handy)', 'amounts'],
    location: 'Ireland and United States; Stripe DPA with transfer terms',
    noTraining: false,
    status: 'in_use',
    agreement: 'Stripe Services Agreement and DPA',
  },
  {
    id: 'bank_provider',
    name: 'Payout bank provider (Revolut Business, Wise or Modulr)',
    purpose: 'Weekly handyman payouts (PRD section 11: provider not yet chosen)',
    data: ['handyman names', 'bank details', 'payout amounts'],
    location: 'UK or EU, depending on the provider chosen',
    noTraining: true,
    status: 'planned',
    agreement: 'Choose the provider; agreement forbidding training on Handy data before the first payout',
  },
  {
    id: 'neon',
    name: 'Neon',
    purpose: 'Postgres: the production database and the staging database',
    data: ['everything the database holds'],
    location:
      'The region each database project is created in; in the EEA that is a transfer outside the UK, under the UK adequacy regulations for the EEA',
    noTraining: true,
    status: 'in_use',
    agreement:
      'Neon DPA; choose an EU region for production, and confirm the region of the production project and the transfer terms before the trial',
  },
  {
    id: 'railway',
    name: 'Railway',
    purpose:
      'Hosting. Production: the API, the worker, the web service and the route planner, in a project of its own. Staging: the same services of the test-mode deployment, in a separate project. The database is not on it',
    data: [
      'production: everything the API and the worker handle in memory',
      'service logs: ids and error text',
      'staging: the phone numbers, email addresses and WhatsApp names of allowlisted consenting testers',
    ],
    location: 'EU (Amsterdam) — a transfer outside the UK, under the UK adequacy regulations for the EEA',
    noTraining: true,
    status: 'in_use',
    agreement: 'Railway DPA (Pro plan), before the first production deploy',
  },
  {
    id: 'object_storage',
    name: 'Object storage (Cloudflare R2 or a Railway bucket)',
    purpose: 'Photos, videos, call recordings, invoices',
    data: ['customer photos and videos', 'call audio', 'invoice PDFs'],
    location: 'EU bucket',
    noTraining: true,
    status: 'in_use',
    agreement:
      'Choose the provider of the production bucket; provider DPA; bucket private, no public reads; confirm the region the bucket is pinned to',
  },
  {
    id: 'resend',
    name: 'Resend',
    purpose: 'Email out (invoices, notices); inbound email and attachment import',
    data: ['email addresses', 'email text', 'invoice PDFs', 'customer photos and videos'],
    location: 'United States; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement: 'Resend DPA',
  },
  {
    id: 'pushover',
    name: 'Pushover',
    purpose:
      'Alerts to our office staff about a phone call: that someone is ringing, or rang while the line was busy or their handyman could not answer, and that a night make-safe visit nobody on call took is Ben’s to staff',
    data: ['customer names', 'job titles and areas', 'the text of the last message a customer sent'],
    location: 'United States; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement:
      'Confirm Pushover’s terms and a data processing agreement cover alerts carrying customer names and message text, with no other use of the content, before PUSHOVER_APP_TOKEN is set in production; until it is set nothing is sent',
  },
  {
    id: 'clerk',
    name: 'Clerk',
    purpose: 'Sign-in for staff and handymen',
    data: ['names', 'email addresses', 'phone numbers of people who sign in'],
    location: 'United States; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement: 'Clerk DPA',
  },
  {
    id: 'wistia',
    name: 'Wistia',
    purpose:
      'Hosting and playing the videos on the quote page. Until a customer taps play, only a still picture and any short preview load',
    data: [
      'the people who appear in the videos',
      'for a customer whose quote page shows a video, played or not: their IP address and browser details',
      'for a customer who plays one: how much they watched',
    ],
    location: 'United States; UK International Data Transfer Addendum',
    noTraining: true,
    status: 'in_use',
    agreement:
      'Wistia DPA and transfer terms; confirm the account does not set tracking cookies on the quote page or that the cookie notice covers them; hold the written consent of everyone shown in a video',
  },
  {
    id: 'posthog',
    name: 'PostHog',
    purpose:
      'Counting visits to the public website only, to see which pages are used and bring in work. No cookie is set for counting: a random number kept only while the tab is open tells one visit from another. The quote page, the customer pages and the app count nothing. No advertising. Only page views are sent: clicks, screen recordings and error reports are off, and no PostHog library is used: the website sends each page view itself. A visitor can switch counting off from any page of the website, and a browser sending Global Privacy Control or Do Not Track is never counted',
    data: [
      'for every website visitor: their IP address, browser details, a visit identifier kept only in the tab’s session storage (renewed after 30 idle minutes or a day) and the approximate location PostHog looks up from the connection',
      'on the website: the page’s own address (never the address typed, its query or fragment; an unknown page is counted under one fixed path) and the site the visitor came from, without its path; never a name, address or message a person typed',
    ],
    location: 'Germany (PostHog Cloud EU, Frankfurt)',
    noTraining: true,
    status: 'in_use',
    agreement:
      "PostHog's data processing agreement, accepted before the key is set; the project is on PostHog Cloud EU in Frankfurt, so there is no UK transfer addendum; only the website counts (WEBSITE_POSTHOG_KEY), sending page views only, with clicks, recordings, feature flags, remote configuration and surveys off; counting relies on the statistics exemption of the Data (Use and Access) Act 2025, which the founder's adviser confirms before the key is set; it stays off for a visitor who opts out or sends Global Privacy Control or Do Not Track; counting on the quote page, the customer pages or the app needs its own agreement and register change first",
  },
];
