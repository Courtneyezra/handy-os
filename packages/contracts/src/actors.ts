import { z } from 'zod';

/**
 * Who did something. Every event names its actor, so "who changed this and when" is always
 * answerable. Three shapes and no others:
 *
 *   party:<uuid>    a person or organisation on record (staff, a handyman, a customer)
 *   agent:<name>    an AI agent, by its registered name
 *   system:<name>   the software itself: a clock, a migration, a seed
 */
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const NAME = '[a-z][a-z0-9_.-]{0,62}';

/** The same rule as the database's CHECK on `events.actor`; packages/db builds its constraint from this. */
export const ACTOR_PATTERN = `^(party:${UUID}|agent:${NAME}|system:${NAME})$`;

export const Actor = z
  .string()
  .regex(new RegExp(ACTOR_PATTERN), 'an actor is party:<uuid>, agent:<name> or system:<name>');
export type Actor = `party:${string}` | `agent:${string}` | `system:${string}`;

export const partyActor = (partyId: string): Actor => `party:${partyId}`;
export const agentActor = (name: string): Actor => `agent:${name}`;
export const systemActor = (name: string): Actor => `system:${name}`;
