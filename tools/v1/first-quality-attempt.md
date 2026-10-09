# First V1 quality attempt — 9 October 2026

Command: `pnpm evals:quality --limit 25`. Source/model fixture contract: [README.md](README.md).
Run: `v1-quality-2026-10-09T21-16-23.824Z-26e05e7c`, started at 21:16:23 UTC.

Outcome: **incomplete, 0/25 completed; no quality pass**. Exit 1. The existing guard took the
machine-wide lock with a £3.75 projection under the £5/run and £20/day caps, then released it after
the missing-credential preflight failed. Actual spend was 0p. No provider or model was called.
The report was retained under ignored `eval-results/<run>/report.json`.

The worker environment had neither `ANTHROPIC_API_KEY` nor a configured production gateway key.
No secret files or another worker's environment were inspected. An actual guarded model run is
still required once the intended model credential/route is provided by Firstmate.

Reviewed outliers: none exist yet because no scenario ran. Task/category/time accuracy, scoping
question count, Ben handover and price/pay differences are **not measured**. No missing metric is
reported as zero error or success. The 25-scenario source itself has only two numerical time
references and no numerical customer-price or handyman-pay references; founder/Ben comparison
figures, or an explicit decision on their exclusion, remain needed for numerical accuracy claims.
Scripted and PostgreSQL checks prove service paths and contention, not model judgement or bank delivery.
