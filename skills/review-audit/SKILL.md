---
name: review-audit
description: Risk-based audit of uncommitted changes against quality gates before committing. Invoke explicitly.
argument-hint: "[low|medium|high] [target]"
disable-model-invocation: true
---

# review-audit

Arguments: optional level, then optional target (file, branch or PR). Default: **medium**.

* **low**: only Blocker/Critical you are certain of.
* **medium**: add WARNING verified in the code.
* **high**: add SUGGESTION and uncertain ones, marked PLAUSIBLE.

1. Run `git diff` (or inspect the target).
2. grep `GLOSSARY.md` for new symbols (skip if absent).
3. Review all four axes in a single pass, here. Report only actionable defects.
   * **Correctness:** null dereferences, type coercion, leaks, off-by-one, inverted conditions, unchecked errors.
   * **Readability & Bloat:** dead or commented-out code, complexity > 10, nesting > 3, functions > 30 lines, duplicated blocks, cryptic names (`data`, `temp`, `res`).
   * **Architecture & Boundaries:** transport or DB logic leaking into domain layers, line-shuffling refactors, premature interfaces, shallow wrappers.
   * **Safety & Performance:** injection, authorization gaps, unsanitized input at borders (load `security-audit` for persistence/auth), unbounded queries, N+1, heavy work in hot loops.
     Security hotspots (crypto, CORS, cookies, regex on user input, deserialization, dependency/config changes) are not defects: list each once as a WARNING for human review, with the reason.
4. Verify pass: re-read the cited code for every candidate finding and drop any you cannot reproduce. Mark survivors CONFIRMED, or PLAUSIBLE if uncertain.
5. Check the diff fulfils the planned slice, no scope creep.
   If a slice is `Risk: high`, review in a fresh context (subagent or new session); with neither, say it ran in the authoring context.
   Record the hash of the diff you judged (`git add -N <new files>`, then `git diff HEAD | git hash-object --stdin`) in the verdict; a changed hash needs a new review. Committed work: `git diff HEAD` is empty, so hash `git diff <base>...HEAD`.
6. Verdict: list findings numbered, with severity and structural remedy. A Blocker/Critical the diff introduces or worsens (a latent bug it makes reachable counts) blocks `commit`; clean → approve, say `commit`. Earlier defects, a pre-existing Blocker included, are follow-ups and never block. WARNING and SUGGESTION never trigger fixes on their own.
7. Confirm: ask ONE question, which to fix: `blockers`, `all`, numbers or `no`; default `blockers` if any, else `no`. WARNING, SUGGESTION and follow-ups are fixed only when the user names them. Never edit code before the user confirms. Already committed target: no fix offer, use `orchestrate`.
8. Fix: only the confirmed findings, test-first for Correctness (quote the summary line). Two failed fixes: Circuit Breaker; the finding stays open. Re-read only the fixed sites (fresh context if `Risk: high`), record the new hash; no further round.
