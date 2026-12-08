const PRODUCT_WORDS = new Set(
  `assembly or fitting instructions time people and fixings needed brimley door wardrobe
   ikea pax billy kallax malm hemnes besta bookcase shelf shelving shelves cupboard cabinet
   table desk chair bed frame drawer drawers chest oak effect wood wooden metal floating
   ring nest hive video doorbell camera thermostat wireless wired tap mixer pillar monobloc
   bristan grohe mira triton shower basin sink toilet curtain blind rail pole bracket mount
   tv television wall ceiling light lamp led lock euro cylinder handle hinges latch
   velux ggl ck02 fakro window skylight bosch hotpoint indesit beko samsung lg sony panasonic philips
   dyson karcher dewalt makita ryobi washing machine dishwasher oven cooker fridge freezer
   installation install manual dimensions size weight hours minutes cm mm m inch inches
   build assemble mounting fix replacement replace repair how to for with without of the
   arden beacon
   shed sheds storage store garden outdoor patio backyard summerhouse greenhouse playhouse gazebo pergola
   arbour bench trampoline swing slide climbing log bike box unit units apex pent roof floor base kit
   steel plastic resin galvanised galvanized lockable double single doors drawer sofa bunk cot dresser
   sideboard shoe rack mirror radiator extractor fan
   govee permanent lights strip string price uk in stock lowest`.split(/\s+/),
);

/** A postcode, an email, a phone number or a street address anywhere in the text: never searched. */
function looksPersonal(text: string): boolean {
  if (/[@+\\/]|\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b/i.test(text)) return true;
  return /\b\d+[a-z]?[\s-]+(?:[a-z]+[\s-]+){0,4}(?:road|street|lane|avenue|drive|close|way|court|place)\b/i.test(
    text,
  );
}

/**
 * The words of a product's name that may go to a web search, as written and in their order: the
 * product vocabulary and small numbers. A brand or a word the list does not know is left out, so a
 * link's "Patiowell Outdoor Storage Lockable Backyard" searches as "Outdoor Storage Lockable Backyard".
 * The whole name is checked for personal data first: "12 Oak Lane House Sign" is an address, and
 * dropping the words that say so must never make it searchable. Empty when nothing may be searched.
 */
export function productQueryWords(name: string): string {
  if (looksPersonal(name)) return '';
  return name
    .split(/[\s,:.()-]+/)
    .filter((token) => PRODUCT_WORDS.has(token.toLowerCase()) || /^\d{1,3}(?:cm|mm|m)?$/i.test(token))
    .join(' ');
}

export function cleanProductQuery(query: string): boolean {
  if (query.length > 200 || /[@+\\/]|\b[a-z]{1,2}\d[a-z\d]?\s*\d[a-z]{2}\b/i.test(query)) return false;
  if (
    /\b\d+[a-z]?\s+(?:[a-z]+\s+){0,4}(?:road|street|lane|avenue|drive|close|way|court|place)\b/i.test(query)
  )
    return false;
  const tokens = query
    .toLowerCase()
    .split(/[\s,:.()-]+/)
    .filter(Boolean);
  return (
    tokens.length >= 2 &&
    tokens.every((token) => PRODUCT_WORDS.has(token) || /^\d{1,3}(?:cm|mm|m)?$/.test(token))
  );
}
