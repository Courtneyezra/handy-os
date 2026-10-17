/**
 * @handy-os/desk
 *
 * The conversation record and everything that keeps a reply safe without calling a model: the case
 * file (one per job, with every party on it), the stores it lives behind (in memory, and the durable
 * one over the database), the lexicon, the eleven
 * guards, the internal-strings census, the fixed lines, the bubble renderer and the call offer.
 * The model layer, the router, the specialists and the turn loop that use them are @handy-os/agents.
 */
export * from './call-offer';
export * from './case-file';
export * from './dashes';
export * from './database-store';
export * from './desk-types';
export * from './exceptions';
export * from './communication-recovery';
export * from './fixed-lines';
export * from './guards';
export * from './hold-reasons';
export * from './identity';
export * from './internal-strings';
export * from './lane-matchers';
export * from './lane-registry';
export * from './lexicon';
export * from './person-context';
export * from './person-reply';
export * from './planned-send';
export * from './record-types';
export * from './render';
export { isWrapUp, repeatedSentences, saidSinceLastQuestion, withoutSentences } from './repeat';
export * from './route-types';
export * from './sign-off';
export * from './sms';
export * from './store';
export * from './trace';
export * from './trace-notes';
export * from './turn-window';
export * from './uk-clock';

export * from './enquiry-projection';
export * from './scoping';
