/**
 * The process preload: `node --import dist/telemetry.js dist/worker.js`. It registers the ESM
 * instrumentation hook, so modules the process loads next can be patched, and starts the SDK for the
 * service the environment names. With no OTLP endpoint and no Langfuse keys set, it does nothing.
 * With some Langfuse variables set but not a working set, it says so in one error line.
 */
import { register } from 'node:module';
import { langfuseConfig, reportLangfuseConfigProblem, startTelemetry, telemetryEndpoints } from './node';

const env = process.env;
reportLangfuseConfigProblem(env);
const endpoints = telemetryEndpoints(env);
if (endpoints.traces || endpoints.logs || endpoints.metrics || langfuseConfig(env)) {
  register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);
  startTelemetry({
    serviceName: env.OTEL_SERVICE_NAME?.trim() || env.RAILWAY_SERVICE_NAME?.trim() || 'handy-os',
    serviceVersion: env.HANDY_APPLICATION_VERSION?.trim() || env.RAILWAY_GIT_COMMIT_SHA?.trim() || undefined,
    environment: env.HANDY_HOST?.trim() || undefined,
    env,
  });
}
