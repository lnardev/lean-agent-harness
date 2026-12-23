---
name: review-audit
description: Risk-based audit of uncommitted changes against quality gates before committing. Invoke explicitly.
argument-hint: "[low|medium|high] [target]"
disable-model-invocation: true
---

# review-audit

Arguments: optional level, then target (file, branch, PR). Default: **medium** (auto-downgrade to **low** if diff ≤ 30 lines and no DB, API or high-risk (`AGENTS.md` § 2) change).

- **low**: only Blocker/Critical you are certain of.
- **medium**: add WARNING verified in the code.
- **high**: add SUGGESTION and uncertain ones, marked PLAUSIBLE.

1. `git diff --stat`; `git diff -- . ':(exclude)*lock*' ':(exclude)*.snap'` (or the target). Full reads only if a finding needs it.
2. grep `GLOSSARY.md` for new symbols (skip if absent).
3. Review all four axes in a single pass; actionable defects only.
  - **Correctness:** null dereferences, coercion, leaks, off-by-one, inverted conditions, unchecked errors.
  - **Readability & Bloat:** dead code, complexity > 10, nesting > 3, functions > 30 lines, duplication, cryptic names (`data`, `tmp`, `res`).
  - **Architecture & Boundaries:** transport/DB logic in domain layers, line-shuffling refactors, premature interfaces, shallow wrappers.
  - **Safety & Performance:** injection, authz gaps, unsanitized input (load `security-audit` for persistence/auth), unbounded queries, N+1, hot-loop work.
     Security hotspots (crypto, CORS, cookies, regex on user input, deserialization, dependency/config changes) are not defects: list each once as a WARNING, with why.
4. Verify pass: re-read only ±15 lines around each candidate finding; drop the unreproducible. Mark survivors CONFIRMED or PLAUSIBLE.
5. Check the diff fulfils the planned slice, no scope creep.
   `Risk: high` slice: review in a fresh context (subagent or new session), else say it ran in the authoring one.
   Record the diff hash (`git add -N <new files>`, then `git diff HEAD | git hash-object --stdin`) in the verdict; a changed hash needs a new review. Committed work: `git diff HEAD` is empty, so hash `git diff <base>...HEAD`.
6. Verdict, numbered, 1 line per finding: `N. [SEV][CONFIRMED|PLAUSIBLE] file:line — defect → structural fix`.
   A Blocker/Critical the diff introduces or worsens (a latent bug it makes reachable counts) blocks `commit`; clean → approve, say `commit`. Earlier defects, a pre-existing Blocker included, are follow-ups and never block. WARNING and SUGGESTION never trigger fixes on their own.
7. Confirm: ask ONE question, which to fix: `blockers`, `all`, numbers or `no`; default `blockers` if any, else `no`. WARNING, SUGGESTION and follow-ups are fixed only when the user names them. Never edit code before the user confirms. Committed target: no fix offer, use `orchestrate`.
8. Fix only confirmed findings, test-first for Correctness (quote summary line). Two failed fixes: Circuit Breaker; it stays open. Re-read only the fixed sites (fresh context if `Risk: high`), record new hash; no more rounds.
