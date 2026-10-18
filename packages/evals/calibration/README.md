# Judge calibration sets

Before an LLM judge grades anything (EVALS.md section 7): a calibration set of 120 labelled examples
per failure mode, 30 pass and 30 fail in each of dev and test, one principal labeller (Ben for
scoping tone, the founder for quote explanations), true-positive and true-negative rates reported
separately, and agreement with the labeller above 85%. A judge prompt change re-runs calibration.

Nothing is here yet. No judge grades anything in this repository: the `tone_judge` rubric on an
adversarial fixture is kept on the row and scored by nothing, and the PR gate runs no judge at all
(EVALS.md section 6).

When a set is added it is `<failure-mode>/<dev|test>.json`, each example invented or pseudonymised
through the compliance pipeline with its `source` recorded, never a real customer's words; the same
data rules as `fixtures/` apply.
