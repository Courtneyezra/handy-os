/**
 * Credential-bearing quote, invoice and page-preview URL segments, replaced with `:token` wherever a span
 * leaves the process. A preview's token opens the founder's draft and unsaved words, so it is a credential too.
 */
export function redactCredentialPath(value: string): string {
  return value.replace(
    /((?:\/public\/v1\/quotes|\/q)\/)[^/?#\s]+|((?:\/public\/v1\/invoices)\/)[^/?#\s]+?(?=\.pdf(?:[/?#\s]|$))|(\/internal\/v1\/website-pages\/[^/?#\s]+\/preview\/)[^/?#\s]+/g,
    (_match, quote: string | undefined, invoice: string | undefined, preview: string | undefined) =>
      `${quote ?? invoice ?? preview}:token`,
  );
}
