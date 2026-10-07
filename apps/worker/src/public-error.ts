/** An error safe to print: a database URL's user and password are not part of the message. */
export function publicMessage(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://redacted');
}
