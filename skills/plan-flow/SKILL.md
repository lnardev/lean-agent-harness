---
name: plan-flow
description: Read-only analysis that produces an ODD slice plan in .tasks/current.md. Invoke explicitly before non-trivial implementation.
argument-hint: "[task]"
disable-model-invocation: true
---

# plan-flow — Planner role

Task: the arguments. With none, the pending tasks of `plan.md` (project root); if it has none, ask what to plan.
Read-only: never modify source, install packages or mutate git. Write only `.tasks/current.md`.

## Steps
1. **Active plan gate:** if `.tasks/current.md` still has a `- [ ]` item, STOP and ask exactly ONE question: replace or continue it? Default: continue (tell the user to run `orchestrate`). Replace only on an explicit answer.
2. **Size gate:** clear task sized `[S]` (`AGENTS.md` § 2) → one-step guideline; skip slicing.
3. **Scope loop (broad or ambiguous tasks only):** take facts from the repo, not the user. Ask ONE question per turn on the most blocking decision, with a one-word default. Stop when none remain. Unconfirmed ones go in `Assumptions`.
4. **Ground truth:** grep `GLOSSARY.md` (if present) for the terms involved and read the active manifest (`package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml`, `Makefile`) for real test/lint commands. Verify paths and signatures. Run the verify command once on the clean tree; record its summary line as the **Baseline** (running tests never edits).
5. **Design:** deep modules, minimal interfaces, no pass-through layers.
6. **Slice:** feature-complete units (migration + model + service + tests). Each defines its RED first and names its skills (`testing`, `security-audit`, `diagnosing-bugs`; `db-migration`, `impeccable` if installed). List at most five edge cases the requirement implies that no RED covers (inputs, states, environments); each gets its own test in RED.
7. **Persist** the plan in `.tasks/current.md`, in the user's language (same headings), then tell the user to start a fresh session (e.g. `/clear`) and run `orchestrate`.

## Output format
```markdown
### Architecture & Context
* **Affected:** files, modules
* **Verify with:** manifest commands
* **Baseline:** summary line of the test run on the clean tree
* **Assumptions:** unconfirmed defaults (omit if none)
* **Branch:** `feature/<task-slug>` (create before orchestrating; never `main`/`master`)
* **Skills:** per slice

### Slice N: name
* **Scope:** files
* **Risk:** low|high (high = a high-risk item from `AGENTS.md` § 2)
* **Acceptance:** required results, each with the test or command that shows it
* **Compatibility (high risk):** data, config and callers that must keep working; each has a test passing before and after
* **Release rollback (high risk):** steps that undo the change, or why none can
* **Edge cases (≤ 5):** inputs or states no RED covers, with the expected result; each has a test in RED
* **RED:** test file + expected failure
* **GREEN:** logic, types, integration
* **DoD:** exact terminal command

### Checklist
- [ ] Slice 1: summary + test criteria
```
