import type { LiveOffer } from './offer';

export type City = 'nottingham' | 'derby';

/** What the build writes into the page for its script; nothing here is typed into the code. */
export interface LandingConfig {
  city: City;
  cityName: string;
  brandName: string;
  phoneE164: string;
  /** `07700 900123`. */
  phoneDisplay: string;
  whatsappDigits: string;
  enquiryPath: string;
  showcasePath: string;
  /** The public read of the offer that is live, which the page asks when it opens. */
  offerPath: string;
  /** The offer live when the page was built, so the first paint and a page with no script show it. */
  liveOffer?: LiveOffer;
  /** A service links to its page under the city unless it names its own `href`, as the tree surgeon page does. */
  services: { slug: string; label: string; href?: string }[];
  /** Set on the price-first version of a city page: its opening leads with the fixed price. */
  version?: 'price-first';
  /** The year the page was built, so the page and its script write the same one. */
  year: number;
  /** Set on the landlord offer page only: its header links home to `/` and its visits are counted as its own. */
  offer?: Offer;
  /** Set on the tree surgeon landing page only: its form marks the enquiry as tree work and its visits are counted as its own. */
  tree?: TreeContent;
}

/** The tree surgeon landing page's words, written in `content/tree-work.ts`. */
export interface TreeContent {
  /** Starts the message of every enquiry the page sends. */
  enquiryPrefix: string;
  hero: {
    eyebrow: string;
    town: string;
    kind: string;
    services: string;
    lede: string;
    call: string;
    photo: string;
    trust: string[];
  };
  form: {
    badge: string;
    heading: string;
    lead: string;
    placeholder: string;
    label: string;
    postcode: string;
    phone: string;
    photo: string;
    missing: string;
    button: string;
    sent: string;
  };
  before: { heading: string; lead: string; items: { title: string; text: string }[] };
  steps: { heading: string; lead: string; steps: { title: string; text: string }[] };
  work: { heading: string; lead: string; items: { title: string; text: string }[] };
  areas: { heading: string; lead: string };
  faq: { heading: string };
  cta: { headline: string; sub: string; photo: string; call: string };
}

/** One message of the example repair on the landlord offer page. */
export interface ThreadMessage {
  from: 'tenant' | 'handy' | 'landlord';
  /** Who is writing to whom, above the message. */
  who: string;
  text: string;
  /** What the photo sent with the message shows. */
  photo?: string;
  /** The price a landlord is asked about: the repair, how it is priced and the two answers. */
  price?: { job: string; label: string; yes: string; no: string };
  /** What the message says is now kept. */
  kept?: string;
}

/** One message of the usual way: who sent it to whom, when, and what it said. */
export interface StoryMessage {
  from: 'tenant' | 'you' | 'trade';
  /** Who receives it; for a message from "you" it names the other party. */
  to: 'tenant' | 'you' | 'trade';
  /** `Mon`, then the 24-hour time. */
  day: string;
  time: string;
  text: string;
  /** What the photo sent with the message shows. */
  photo?: string;
  /** The line under the phone while this message lands. */
  caption?: string;
}

/**
 * The lock-screen story under the landlord page's hero: one invented repair, the usual way and then
 * with the plan. Every word the section shows is here, including the words the phone's script writes.
 */
export interface Story {
  eyebrow: string;
  heading: string;
  lead: string;
  /** The people in the usual way, as the phone names them. */
  people: Record<'tenant' | 'you' | 'trade', { name: string; toName: string }>;
  /** The date the lock screen shows in each phone style, keyed by the three-letter day a message carries. */
  days: Record<string, { ios: string; android: string }>;
  usual: { heading: string; messages: StoryMessage[]; over: string };
  handy: {
    heading: string;
    /** Shown when the usual way ends and Handy takes over. */
    turn: { caption: string; quiet: string };
    /** The badge on the phone: `before` then the bold `name`. */
    plan: { before: string; name: string };
    name: string;
    priceText: string;
    price: { job: string; label: string; yes: string; no: string };
    yesSaid: string;
    yesSaidLong: string;
    doneText: string;
    doneAlt: string;
    kept: string;
    /** One line under the phone for each step of the fix. */
    captions: string[];
    part: { heading: string; items: string[] };
  };
  tapPhoto: string;
  /** The running count's labels: messages while they pile up, then the taps from you. */
  count: { messages: string; tap: string; taps: string };
  tiles: { messages: { figure: string; label: string }; tap: { figure: string; label: string } };
  note: string;
  weekKey: string;
  phoneLabel: string;
  controls: { watch: string; replay: string; soundOn: string; soundOff: string };
}

/** The landlord offer page's words, written in `content/property-managers.ts`. */
export interface OfferContent {
  eyebrow: string;
  h1: string;
  lede: string;
  price: { figure: string; per: string; note: string };
  /** `line` stands until the count of founding homes left is read. */
  founding: { line: string; heading: string; paragraphs: string[] };
  trust: string[];
  story: Story;
  /** One example repair, from the tenant's message to the home's record, beside three plain steps. */
  demo: {
    heading: string;
    lead: string;
    steps: { title: string; text: string }[];
    thread: { label: string; note: string; messages: ThreadMessage[] };
  };
  gets: { heading: string; lead: string; items: { title: string; text: string }[] };
  facts: { heading: string; tiles: { figure: string; text: string }[]; news: string };
  steps: { heading: string; steps: { title: string; text: string }[] };
  who: { heading: string; lines: string[] };
  work: { heading: string; lead: string; items: { title: string; text?: string }[] };
  agents: { heading: string; text: string };
  before: { heading: string; items: { title: string; text?: string }[] };
  faq: { heading: string; items: { q: string; a: string }[] };
  cta: { headline: string; sub: string; join: string; signIn: string };
}

export interface Offer {
  content: OfferContent;
  /** The route that answers how many founding homes are left. */
  countPath: string;
  appOrigin: string;
}

export type OfferConfig = LandingConfig & { offer: Offer };
