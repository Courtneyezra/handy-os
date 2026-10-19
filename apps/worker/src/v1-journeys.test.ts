/**
 * The phase 1 journeys on the stub door. Scripted beats, fakes only: no live provider and no
 * model call. A journey marked pending is reported and not played. Removing that mark from a
 * beat this door cannot play makes the beat throw.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  seedTestBusinesses,
  type SeededBusiness,
  type TestDatabase,
} from '@handy-os/db/testing';
import { loadV1Journeys, playJourney } from '@handy-os/evals';
import { createV1Door } from './v1-door';

const PLAYED = [
  'scoping-clear-photo',
  'scoping-one-useful-question',
  'scoping-bed-and-tap-next-question',
  'scoping-stalled-to-ben',
  'ben-call-facts-to-scoping',
  'ben-call-missing-transcript',
  'call-first-lead-reaches-chat-scoping',
  'fresh-enquiry-job-pack',
  'fresh-enquiry-attaches-and-opens-a-case',
  'urgent-enquiry-to-ben-first',
  'fresh-enquiry-unplaced-location',
  'cold-window-handyman-notice',
  'cold-window-handyman-notice-held-for-ben',
  'accepted-offer-contact-and-review',
  'customer-photo-video-readable',
  'web-form-lead',
  'lead-to-handyman-approved-quote',
  'date-change',
  'handyman-calls-through-bridge',
  'inbound-call-routed-to-assignee-then-missed-call-text',
  'complaint',
  'handyman-declines-next-then-ben',
  'handyman-edits-outside-guardrails-ben-exception',
  'handyman-messages-through-business-number',
  'price-haggle',
  'scoping-to-gate-pass',
  'ben-takes-thread-agent-muted',
