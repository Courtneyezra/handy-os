/**
 * @handy-os/agents
 *
 * Everything that calls a model, and the turn loop that puts it to work: the model layer (one call
 * shape, one provider layer), the router, the Scoping and Quoting specialists and their tool servers, the composer
 * and the desk. It imports the other packages' services, never their tables: the conversation is
 * handed in through the desk package's store, and a message leaves only through the outbound gate
 * (./gate.ts).
 *
 * Scripted model clients and the stub door the tests drive the desk through are under
 * `@handy-os/agents/testing`.
 */
export * from './call-reply';
export * from './channel-lines';
export * from './composer';
export * from './composer-lines';
export * from './desk';
export * from './emergency';
export * from './gate';
export * from './models/balance';
export * from './models/clients';
export * from './models/cost';
export * from './models/gateway';
export * from './models/gateway-switch';
export { GatewayFirstClient, keepingRawText, type ModelLayerRoutes } from './models/layer';
export * from './models/voice-notes';
export * from './models/prewarm';
export * from './models/provider-tools';
export * from './models/spend-meter';
export * from './models/traced';
export * from './product-links';
export * from './router';
export * from './estimator-runner';
export * from './job-coverage';
export * from './quoting-specialist';
export * from './quoting/filing';
export * from './quoting/filing-cases';
export * from './quoting/quote-agent';
export * from './quote-message';
export * from './quote-follow-up-writer';
export * from './growth-drafter';
export * from './requote';
export * from './scoping-specialist';
export * from './scoping-tools';
export * from './tools/connection';
export * from './tools/knowledge';
export * from './tools/quoting-server';
export * from './tools/scoping-server';
export {
  CONNECTORS,
  SERVER_NAMES,
  WRITE_REFUSAL,
  buildServer,
  deepFreeze,
  frozenCopy,
  isConnector,
  isServerName,
  isWriteName,
  refusalFor,
  serversFor,
  type Connector,
  type ServerName,
  type ToolInputSchema,
  type ToolSpec,
} from './tools/servers';
export * from './tools/shared-reads';
export * from './tools/shared-server';
export * from './trace-views';
export * from './turn-watch';
export * from './turn';
export * from './turn/desk-case';
export * from './turn/desk-turn';
export * from './tools/lead';
export * from './call-reading';
export * from './post-call-followup';
export * from './call-summary';

export { createMediaDescriber } from './models/media-description';
