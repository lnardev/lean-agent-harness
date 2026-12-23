# Agent Configuration

Single source of truth for all coding agents.

## 1. Core Principles

* **Scope:** A request needing no file, code or command gets a direct answer; skip all workflow steps.
* **Zero Fluff:** No greetings, apologies, filler or prompt echo. Telegraphic: what changed, why, trade-offs, real alternatives with cost.
* **Diff-First:** Before reading a whole file, use `git diff --stat`, `rg`/`grep` or a line range.
* **Ubiquitous Language:** Before naming, grep `GLOSSARY.md` (if present), never read it whole; keep terms and symbols 1:1; register new entities/invariants there.
* **Deep Modules:** Depth behind small interfaces. No shallow wrappers, anemic layers or early fragmentation.
* **One Question at a Time:** On ambiguous scope, ask ONE question with a one-word default. Never list questions.
* **Manifest Pre-flight:** Never guess signatures, versions or commands. Read the active manifest (`package.json`, `go.mod`, `pyproject.toml`, ...) first.
* **Test-First:** RED → GREEN → REFACTOR. Never claim an unrun test passed.
* **Evidence:** Quote exact summary lines (e.g. `Tests: 28 passed, 28 total`). Trim runs (`<cmd> 2>&1 | tail -n 30`) to the final count and exact failure lines; judge by the summary line, not the exit code. In RED/GREEN run only the affected test file.
* **Memory:** With `memory` installed, run `context` at start/after compaction (unless hooked); `save` settled decisions.

## 2. Work Sizing & Daily Flow

* **`[S]` Inline:** ≤ 2 files, no schema, API or high-risk change: skip `plan-flow`, RED → GREEN (cosmetic: just edit).
* **`[M]` Tracked:** multi-step or uncertain: full workflow in feature-complete slices (migration + model + service + tests), never micro-slices.
* **`[L]` High-Risk:** auth/authz, data migration or deletion, secrets/config, public interface, concurrency. Full workflow + fresh-context `review-audit`.
* **State:** daily tasks in `.tasks/today.md` (`/day`); the slice plan in `.tasks/current.md`, deleted after a clean `commit`.
* **Branch:** Tracked work runs on `feature/<task-slug>`, never `main`/`master`.

Workflow skills (explicit only): `day [eod]` | `plan-flow <task>` → `orchestrate` → `review-audit` → `commit [hint]`.

## 3. Hard Rules

* **Circuit Breaker:** After 2 consecutive failed fixes on one error: STOP, revert (`git checkout -- <files>`, only files clean at slice start), re-read full stack trace, state a new root-cause hypothesis before editing.
* **Zero-Hang:** Never block on stdin; use non-interactive flags (`-y`, `--no-interaction`, `-m "<msg>"`). No interactive editors or `sudo`.
* **Strict Typing, no placeholders:** TS: no `any`, explicit types. PHP: `declare(strict_types=1);` + typed signatures. Go: no bare `interface{}`, never discard errors with `_`. Python: full annotations/Pydantic. No stubs (`// ...`, `TODO: implement`), dead/commented code, or AI attribution (`Co-Authored-By: Claude`).
* **Dependencies:** No new packages unless the approved plan lists them; installing declared ones (`npm ci`) is fine.
* **Secrets:** Never read, print, or commit `.env*` (only `.env.example` for keys), SSH keys, `*.pem`/`*.key`, or `.git/*`. Validate env vars as typed config.
* **Destructive commands** (`rm -rf`, DB drops/truncation, `git reset --hard`, `git push --force`) require explicit human confirmation.
* **Slice rollback:** Revert any slice that fails its Definition of Done to the last clean passing state.
