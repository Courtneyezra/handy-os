/**
 * The lead agent's turn: the loop, its prompt, the brief's extraction pass, and the state config it runs under.
 */
export * from './config';
export * from './extract';
export * from './loop';
export * from './prompt';
export * from './product-pages';
export { quotedSplitApplies, type LeadReplay } from './quoted-split';
export * from './putting-off';
export { lengthOf, namesReading, replyStyleLine } from './reply-style';
export { STYLE_CASES, type StyleCase } from './reply-style-cases';
