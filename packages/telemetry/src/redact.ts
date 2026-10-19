/** Credential-bearing quote and invoice URL segments, replaced with `:token` wherever a span leaves the process. */
export function redactCredentialPath(value: string): string {
  return value.replace(
    /((?:\/public\/v1\/quotes|\/q)\/)[^/?#\s]+|((?:\/public\/v1\/invoices)\/)[^/?#\s]+?(?=\.pdf(?:[/?#\s]|$))/g,
    (_match, quote: string | undefined, invoice: string | undefined) => `${quote ?? invoice}:token`,
  );
}
