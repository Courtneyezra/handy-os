-- Guards for the tables of 0009. Written by hand.

-- The new domain tables (contractor profiles, the standing week, typed days, blocked dates): business
-- separation and "no state change without an event", as for every table in `public`.
SELECT handy_apply_guards();
--> statement-breakpoint

-- The job queue is plumbing, not state: it sits in its own schema, out of reach of
-- handy_apply_guards(), and no event is recorded for a queue row. What it does carry:
--
--   The application role may add work and read it, for its own business only: a command queues a job
--   inside the withBusiness() transaction that causes it, and row-level security refuses a job for
--   any business but the one that transaction is acting for. It cannot change or remove a job.
--
--   The worker claims and finishes jobs as the role that owns the table (the one the migrations run
--   as), which row-level security does not bind unless forced, and it is not forced here: reading
--   every business's due work is the worker's purpose. Each job it claims is then run inside
--   withBusiness() for the business on the row.
GRANT USAGE ON SCHEMA queue TO handy_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON queue.jobs TO handy_app;
--> statement-breakpoint
ALTER TABLE queue.jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY business_isolation ON queue.jobs FOR ALL TO handy_app
  USING (business_id = handy_current_business())
  WITH CHECK (business_id = handy_current_business());
