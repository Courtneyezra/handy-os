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
 * The database's own error under an error, the first on its cause chain with a SQLSTATE code, such
 * as 40P01 for a deadlock: the query layer wraps what the database refused. A code alone names no
 * person; the error's message can quote a value, so a caller prints it only where that is safe.
 */
export function databaseError(error: unknown): (Error & { code: string }) | undefined {
  for (let at = error; at instanceof Error; at = at.cause) {
    const { code } = at as Error & { code?: unknown };
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return at as Error & { code: string };
  }
  return undefined;
}

/**
 * Log a failure behind a route or a job: the ids and names in `about`, and the error as
 * `publicMessage` makes it safe. Never a body or a person's words. The error is also the line's
 * `message`: the host's log view shows a structured line by that field, and blank without it.
 */
export function reportFailure(about: Record<string, string | number | boolean>, error: unknown): void {
  const message = publicMessage(error);
  const code = databaseError(error)?.code;
  console.error(JSON.stringify({ ...about, message, error: message, ...(code ? { code } : {}) }));
}
