import { fileURLToPath } from 'node:url';

/** The migrations next to this package. A bundle sets `HANDY_MIGRATIONS_DIR` because its own URL is the bundle. */
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../migrations', import.meta.url));

export function migrationsFolder(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.HANDY_MIGRATIONS_DIR?.trim();
  return configured || MIGRATIONS_FOLDER;
}
