/**
 * Which session adapter a build runs on.
 *
 *   clerk  a Clerk publishable key is configured
 *   dev    none is, and this is the development server: the stand-in over the development API
 *   none   none is, and this is a built app: nobody can sign in, and nothing falls back to a
 *          default user or to the development stand-in
 */
export type SessionChoice = 'clerk' | 'dev' | 'none';

export function chooseSession(env: {
  clerkPublishableKey?: string | undefined;
  dev: boolean;
}): SessionChoice {
  if (env.clerkPublishableKey?.trim()) return 'clerk';
  return env.dev ? 'dev' : 'none';
}
