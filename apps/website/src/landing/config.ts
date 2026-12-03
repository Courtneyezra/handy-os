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
}
