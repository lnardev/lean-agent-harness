---
name: commit
description: Verifies quality gates and creates an atomic Conventional Commit. Invoke explicitly.
argument-hint: "[hint]"
disable-model-invocation: true
---

# commit

1. **Gates:** run the typecheck/lint/test scripts declared in the active manifest (`package.json`, `go.mod`, `Makefile`, ...). Run them trimmed (`AGENTS.md` § Evidence). Require 0 errors and 0 new warnings; quote the summary line.
2. **Guard:** no secrets (`.env*`, `*.pem`, `*.key`) staged; no debug residue in the diff.
3. **Budget:** check `git diff --cached --stat`. Above 400 changed lines, split the unit or report the overage (rule: `orchestrate` § Change budget).
4. **Stage** only this task's files with `git add <files>`; never `git add .`. Then run `git diff --cached --check` and stop on conflict markers or whitespace errors.
5. **Message:** Conventional Commits (`feat|fix|refactor|test|docs|chore(scope): summary`), folding in the user's hint. No AI attribution lines.
6. `git commit -m "<message>"`. After the last commit of the plan, delete `.tasks/current.md` and offer `pull-request` (if installed) in one sentence; never open one unasked. After any other commit, offer nothing.
