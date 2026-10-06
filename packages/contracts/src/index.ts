/**
 * @handy-os/contracts
 *
 * The schemas and closed vocabularies every package shares: who can act (actors), what they may do
 * (roles and capabilities), what can happen (the event vocabulary), what can be queued (the queue
 * vocabulary), the enumerations of the core model, the money vocabulary, and what the API answers (the
 * routes and their shapes). Imports no workspace package.
 */
export * from './actors';
export * from './api';
export * from './events';
export * from './ids';
export * from './money';
export * from './queue';
export * from './roles';
export * from './vocabulary';
