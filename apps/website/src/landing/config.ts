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
  services: { slug: string; label: string }[];
  /** The year the page was built, so the page and its script write the same one. */
  year: number;
  /** Set on the landlord offer page only: its header links home to `/` and its visits are counted as its own. */
  offer?: Offer;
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

/** The landlord offer page's words, written in `content/property-managers.ts`. */
export interface OfferContent {
  eyebrow: string;
  h1: string;
  lede: string;
  price: { figure: string; per: string; note: string };
  /** `line` stands until the count of founding homes left is read. */
  founding: { line: string; heading: string; paragraphs: string[] };
  trust: string[];
  compare: {
    heading: string;
    lead: string;
    usual: { title: string; points: string[] };
    plan: { title: string; points: string[] };
  };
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
