/**
 * An error safe to print or to store on a queue row. A database URL's user and password are not part
 * of it, nor are the values a failed query carried: the query layer appends them after `params:`,
 * they can be a person's words, and neither a log nor the queue is reached by erasure or retention.
 */
export function publicMessage(error: unknown): string {
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return message.replace(/\nparams: [\s\S]*/, '').replace(/postgres(?:ql)?:\/\/\S+/gi, 'postgres://redacted');
}

/** Print the error as `publicMessage` makes it safe, and end the process. */
export function reportAndExit(error: unknown): never {
  console.error(publicMessage(error));
  process.exit(1);
}

/**
 * Log a failure behind a route or a job: the ids and names in `about`, and the error as
 * `publicMessage` makes it safe. Never a body or a person's words.
 */
export function reportFailure(about: Record<string, string | number | boolean>, error: unknown): void {
  console.error(JSON.stringify({ ...about, error: publicMessage(error) }));
}
