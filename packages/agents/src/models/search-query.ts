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
   arden beacon`.split(/\s+/),
);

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
    tokens.every((token) => PRODUCT_WORDS.has(token) || /^\d{1,3}(?:cm|mm)?$/.test(token))
  );
}
