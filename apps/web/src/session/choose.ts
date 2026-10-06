/**
 * Which session adapter a build runs on.
 *
 *   clerk  a Clerk publishable key is configured
 *   none   none is: nobody can sign in, and nothing falls back to a default user
 */
export type SessionChoice = 'clerk' | 'none';

export function chooseSession(env: { clerkPublishableKey?: string | undefined }): SessionChoice {
  return env.clerkPublishableKey?.trim() ? 'clerk' : 'none';
}
