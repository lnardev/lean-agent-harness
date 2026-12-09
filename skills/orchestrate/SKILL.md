---
name: orchestrate
description: Executes the .tasks/current.md checklist slice by slice with RED-GREEN-REFACTOR and the DoD gate. Invoke explicitly after a plan exists.
argument-hint: "[task or slice]"
disable-model-invocation: true
---

# orchestrate — Orchestrator role

Task: the arguments (default: every pending slice, in order). A named slice runs alone; one already marked `- [x]` is reported, not rerun.

## Preconditions
1. `.tasks/current.md` has a `- [ ]` item. If not, halt and ask the user to run `plan-flow` first.
2. `git branch --show-current` is not `main`/`master`. If it is, run `git switch -c feature/<task-slug>` before touching any file.
3. Every file the slice will edit is clean in `git status --short`. If not, ask the user to commit or stash it first: the Circuit Breaker revert would discard their edits.

## Change budget
Before editing, forecast the slice's added + deleted lines. Above 400 changed lines, split the slice into smaller work units, or report the overage with its reason. Never shrink the diff by deleting tests, docs or comments, or by compressing code.

## Per slice (strictly sequential, only the slice's files)
1. Load the skills the slice names; skip any that are not installed.
2. **Feature:** RED (write/run the test, log the failure) → GREEN (minimal implementation) → REFACTOR (strict typing, no dead code, names match `GLOSSARY.md`).
3. **Defect:** follow the `diagnosing-bugs` skill: reproduce (RED) → minimize → hypothesize in writing → instrument → fix → verify and remove instrumentation.
4. No package installs unless the plan lists them.

## Definition of Done (all required before `- [x]`)
* Compiler/linters: 0 errors, 0 new warnings.
* Target tests pass; **quote the exact terminal summary line**.
* No debug residue (`console.log`, `print`, `debugger`).
* `git status` shows no unrelated files (earlier slices of this plan are related).
* Every **Acceptance** item holds; high risk: **Compatibility** tests pass, **Release rollback** still fits the diff.

## High-risk slices (`Risk: high`)
After the DoD, verify in a fresh context as in `references/high-risk.md`.

## Stops
After each `- [x]` continue. The run ends, saying why, at: a failed DoD (Circuit Breaker from `AGENTS.md`, reverting only this slice's files), a `Risk: high` slice awaiting its fresh-context verification, a forecast above 400 changed lines, or precondition 3 (ask for `commit`).

## Slice report
After each `- [x]`, print one row per slice as in `references/slice-report.md`.

Mark `- [x]` and advance. When the run ends, save the session summary with the `memory` skill (if installed), list the slices that remain `- [ ]`, then ask the user to run `review-audit` and, if runnable behaviour changed, recommend `test-app` (optional, if installed) before it.
