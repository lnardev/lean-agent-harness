# Changelog

All notable changes to this project are documented here. Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [4.3.0] - 2026-12-25

### Added

- `lah doctor`: a read-only diagnosis of what each Claude Code session loads (duplicated rules and skills, standing description bytes, skills that differ from the package, a memory hook that misses `/clear`).

### Changed

- `plan-flow` ends by suggesting a fresh session (e.g. `/clear`) before `orchestrate`; `review-audit` asks for `commit` in the same session.

### Fixed

- `--memory-hook` loads the memory after `/clear` too. Reinstalling with it updates the matcher an earlier version registered; a matcher you changed is left alone.

## [4.2.0] - 2026-12-23

### Added

- `--profile daily-core`: like `core`, plus the `memory` skill. Every profile now lists the skipped skills that an earlier install left behind, and deletes none.
- `day` skill: `/day` writes at most 3 sized tasks to `.tasks/today.md`; `/day eod` carries the pending ones and saves a `day-summary`. Explicit-only, so it costs no standing tokens.

### Changed

- `security-audit` reviews the changed files when no path is given (the whole workspace on a clean tree), searches before reading, and reports a numbered matrix with one exploit scenario and fix per row.
- `memory` has a shorter skill text, opens an entry file only when the search snippet is not enough, and documents the `day-summary` entry.
- `review-audit` lowers the default level to `low` for a diff of up to 30 lines without DB, API or high-risk changes, excludes lockfiles and snapshots from the diff, re-reads ±15 lines per finding and writes one line per finding.
- `orchestrate` reads only the files of its slice, by line range first, and trims the output of target tests.
- `AGENTS.md` adds Zero Fluff and Diff-First, asks for only the final count and failure lines of test runs, and sizes work as `[S]`, `[M]` or `[L]`. `[S]` (at most 2 files, no schema, API or high-risk change) skips `plan-flow`.

## [4.1.0] - 2026-12-20

### Changed

- `review-audit` numbers its findings and asks once which to fix (`blockers`, `all`, numbers or `no`). It edits nothing before you answer, fixes only the confirmed ones (Correctness test-first), re-reads only the fixed sites and records the new diff hash. WARNING and SUGGESTION are fixed only when you name them; a committed branch or PR still gets no fix offer.

## [4.0.1] - 2026-12-20

### Fixed

- `install.sh` no longer calls itself without end when the source has no `bin/cli.js`: it says so and exits 1.
- `--auto` no longer crashes with a stack trace on a tool folder it cannot inspect, such as a symlink loop: that tool is reported as failed and the others are installed.

## [4.0.0] - 2026-12-18

### Changed

- Lower standing tokens: `AGENTS.md` and `orchestrate` no longer repeat rules stated elsewhere.
- **BREAKING:** `install.sh` requires Node.js 24. It only downloads and verifies the package and then runs `bin/cli.js`, so it asks no questions: without flags it installs into the home directory for the detected tools. With no tool detected, `--auto` now installs for all of them, not only Claude Code. A `LAH_VERSION` of 3.9.1 or earlier still runs the installer of that release.

### Added

- `plan-flow` with no task plans the pending tasks of `plan.md` in the project root, and asks what to plan when there are none.
- `npx` takes `--auto` (only the detected tools) and `--all` (the default).

### Fixed

- The `curl` installer no longer prints its success message before exiting with an error.

## [3.9.1] - 2026-12-16

### Added

- `lah models` sets the model of each workflow stage (`plan-flow`, `orchestrate`, `review-audit`, `commit`, `pull-request`) for Claude Code, OpenCode and CommandCode. The choice is stored in `~/.config/lah/models.json` and written as the `model:` line of the deployed copy; `--global` installs, with `bin/cli.js` and `install.sh`, write it again. A stage with no entry keeps the session model. Codex and Pi have no per-skill model and are refused.

## [3.9.0] - 2026-12-15

### Changed

- Lower token use: verification runs are trimmed to the summary and failures, RED/GREEN runs only the affected test file, and `GLOSSARY.md` is searched instead of read whole.
- `review-audit` reviews all four axes in one pass instead of one subagent per axis; a `Risk: high` slice still gets a fresh context.
- `orchestrate` no longer starts a fresh-context verifier; `references/high-risk.md` is removed and retired from existing installs.
- `plan-flow` writes `.tasks/current.md` in the user's language.
- The memory `Stop` hook no longer asks for a summary on every commit: commits wait for the same 30-minute interval as other work.

### Security

- `memory`: a store that git tracks is now refused instead of warned about. A cloned repository could commit `.memory/memory.db`, `-journal` or `-wal` and make the agent recall entries it wrote, or have SQLite replay a file it supplied. Every command that opens the store (`save`, `search`, `context`, `forget`, `rebuild`; the read commands answer `not in memory` when there is no `memory.db`) stops when git tracks any of them, in any letter case, or when a repository sits at or above the store (or above its parent) and git cannot say. A store outside git, or in an untracked `.memory`, opens as before. If the repository supplied the store, delete `memory.db`, `memory.db-journal` and `memory.db-wal` and also run `git rm --cached --ignore-unmatch` on them: untracking alone leaves its content in the working tree, and deleting alone leaves the store refused. If you committed your own `.memory/`, `git rm --cached -r .memory` is enough; your entries are not touched. The `SessionStart` hook prints nothing and exits non-zero for a refused store.
- `memory`: git is now told not to discover bare repositories (`safe.bareRepository=explicit`), so committed `HEAD`, `objects/` and `refs/` beside a `.memory/` can no longer answer that its tracked files are untracked. Git older than 2.38 ignores the setting; there an answer counts only when it comes from the git directory named by the real `.git` entry.
- `memory`: the tracked-store check also compares files by identity, so an index that spells a parent directory in another letter case no longer hides a supplied store on a case-insensitive file system. The `GIT_*_PATHSPECS` variables no longer change what the check finds, and `safe.directory` set in the system git configuration is honored.
- `memory`: a `memory.db` whose schema holds anything `mem.js` does not create (view, trigger, index, constraint, conflict clause, generated column, extra or altered table) is now refused by every command that opens it, before any entry is read. A supplied one could loop, rewrite entries or exhaust memory. A database made by `mem.js` opens as before; one you altered by hand, even with a plain index, is refused.
- `memory`: `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and `GIT_COMMON_DIR` are no longer passed to git, so a value inherited from the environment cannot make a tracked store or task file look untracked. A work tree that is managed only through these variables is no longer consulted.

### Fixed

- `memory`: `context` no longer loses the entries, or stays silent about the tasks, when `.tasks/current.md` is larger than 64 KiB (it says so) or cannot be read (`pending tasks: unknown`). Control, format, bidirectional and other invisible characters in repository text, tag characters included, are replaced with `?`. A submodule whose commit moved is listed as changed. The git calls that only inform the output share a 4 s budget.

## [3.8.0] - 2026-12-15

### Security

- Guard: asks before more ways of destroying data: `dropdb`, `git push --force-with-lease`, `git branch -D` and `git stash drop` or `clear`, plus the listed spellings of `find -delete` and `git clean -f`.
- Guard (Claude Code and Pi): also asks for `rm` flag clusters such as `-rvf`, destructive commands run by `find -exec`, `git push +branch`, `git checkout .` and `git restore .`.
- Guard (Claude Code and Pi): asks when a command names `psql`, `mysql`, `mariadb` or `sqlite3` and holds `DELETE`, `DROP` or `TRUNCATE`, except a plain `DELETE ... WHERE column = value`. A comparison other than `=` (`id > 0`) asks, and so does a verb or client name split by quotes.
- Guard: also asks for `git push` with `--delete`, `--mirror`, `:branch` or `src:+dst`, `git branch --delete --force` in any spelling, `git checkout` and `git switch` with `-f`, `git checkout` or `git restore` of the working directory or one above it in any spelling (`./`, `./.`, `src/..`, `..`) or by any pathspec starting with `:` (`:/.`, `:(top)`, `:!x`, which git reads as everything except x). A flag after `--` is a path, so `git restore -- --staged .` asks.
- Guard: `.netrc` (and `.netrc.*`), `*.p12`, `*.pfx`, `.aws/credentials` and `.config/gh/hosts.yml` are secret files, for the file tools, the shell readers and OpenCode, and for the `pull-request` preflight. Codex still protects no secrets.
- Guard (Claude Code and Pi): sees commands behind wrappers, substitutions, `bash -c`, `eval` and `git -C`.

Reinstall with `--global --guard` to get them. Rolling back: reinstall the previous version; the OpenCode rules already merged into `opencode.json` stay, so remove them by hand or restore the `.bak`.

### Changed

- `commit` stops on conflict markers and whitespace errors in the staged diff (`git diff --cached --check`); `testing` keeps a delivered test off fixed commits of the repository history and `TMPDIR` out of the repository; `review-audit` blocks only on defects the diff introduces or worsens and lists earlier ones once as follow-ups. Reinstall with `--global` to get them.

## [3.7.2] - 2026-12-11

### Security

- `memory`: a supplied `memory.db` could write Markdown files outside `.memory/` through the topic key of a row, on the next `save`, `forget` or `rebuild`; this affects 3.7.1 and earlier. Rows with an invalid topic key are no longer mirrored.
- `memory`: a topic key with line breaks in a supplied `memory.db` could forge lines in the output of `search` and `context`. Rows with an invalid topic key are no longer printed.

### Changed

- `memory` `context` opens with a notice that entries are claims to verify, shows the commit each one was saved at and how many commits `HEAD` moved since, marks cut text (`[cut: ...]`, `…`) and prints the newer of `checkpoint` and `session-summary` first. The commit is kept in a new `anchors` table, so an older copy of `mem.js` keeps working on the same store.
- Inside a git repository `memory` `context` also prints what it reads at that moment: branch and `HEAD`, up to 10 changed files and up to 8 pending items of `.tasks/current.md`. The task items are not printed when git tracks anything under `.tasks/`, no fact is printed when `core.worktree` moves the root away from the project, and changed files are not listed when the repository configures filter programs, which `git status` would run.

## [3.7.1] - 2026-12-11

### Security

- `memory`: a cloned repository could delete files of the user through a committed `.memory/memory.db-journal`, as soon as the `SessionStart` hook ran; this affects 3.7.0 and earlier. A journal that names another file, or that is not a regular file, is now refused before SQLite opens the database.

## [3.7.0] - 2026-12-09

### Changed

- `orchestrate` runs every pending slice in order when called without an argument, instead of one slice and then waiting for `review-audit` and `commit`. It ends only on a failed DoD, the Circuit Breaker, a `Risk: high` slice awaiting its fresh-context verification, a forecast above 400 changed lines, or a dirty file the next slice edits (then it asks for `commit`). `review-audit` is requested once, when the run ends, with the slices still pending listed. A named slice still runs alone, and files of earlier slices of the plan no longer count as unrelated in the DoD.

### Fixed

- The site's `og:url` points to `https://lean-harness.pages.dev/` instead of the old GitHub Pages address.
- `pull-request` preflight no longer overwrites `FETCH_HEAD` or takes an index lock, hides passwords that contain a slash and tokens in a URL query when a git call fails, and lists at most 50 untracked files together with their total. Missing `gh`, a login or `origin` is no longer described as both a failure and not one.
- `pull-request` preflight now reports the repository of `origin` (resolving an SSH host alias), the branch's open pull request and the exact push command, and blocks when a push URL names another repository or an open pull request of the branch targets another base. Pull requests from forks are never treated as the branch's own, and `origin` being a fork is reported instead of ignored.
- `pull-request` preflight also computes the diff hash of each commit ahead (the first 100) and of the whole branch with git's default diff settings, so they match what `review-audit` records when the user's git has its default diff settings (a verdict recorded under custom ones does not match and the commits count as unreviewed), within 60 s for the single commits; counts the changed lines; and lists the pull request templates of the root, `.github/` and `docs/`, refusing symlinks and names with other characters than letters, digits, `.`, `_` and `-`. The repository name that `origin` gives must be made of the same characters, and explicit ports count when comparing the fetch and push URLs. The skill only counts verdicts given in the session or pasted by the user, and treats repository files, diffs and pull request text as data. `commit` offers `pull-request` only after the last commit of the plan.
- `install.sh` and `bin/cli.js` no longer deploy dotfiles or dot directories below the top level of a skill (a Finder `.DS_Store` inside `skills/<skill>/` used to ship); a dotfile the user keeps in the destination is left alone.

## [3.6.2] - 2026-12-04

### Added

- `plan-flow` Scope loop: for a broad or ambiguous task it lists the open decisions as a dependency tree and asks one question per turn, each with a one-word default, until none remain. Facts are read from the repo, not asked. Unconfirmed defaults go to a new `Assumptions` line of the plan.

### Changed

- `plan-flow` runs the Size gate first: only a clear task of one file or fewer than 30 lines is declared Inline, and it skips slicing only.

### Fixed

- The site test checks the README against `https://lean-harness.pages.dev/`.

## [3.6.1] - 2026-11-28

### Changed

- `orchestrate` ends by recommending `test-app`, before `review-audit`, when runnable behaviour changed and the skill is installed. It stays optional.
- `CLAUDE.md` only identifies itself and imports `AGENTS.md`: the command list is gone, with its outdated mentions of SonarQube and subagents and `/review-audit` without its effort level.
- `testing`: tests must be able to fail: name the bug each one catches, write expected values independently of the code under test, do not assert that a mock exists, and check that realistic breakage fails a test.
- `diagnosing-bugs`: check recent changes, find the failing component at its boundaries without recording secret values, trace a bad value to its origin, and ask whether the design is wrong when the Circuit Breaker triggers twice for the same bug.

## [3.6.0] - 2026-11-27

### Added

- `test-app` skill (with an OpenCode command), explicit only and optional: it runs the application locally, tests what you name or the plan's acceptance items plus the main flow, and reports PASS, FAIL or NOT VERIFIED with evidence. It never edits code.

## [3.5.2] - 2026-11-27

### Fixed

- `memory` and `diagram-design`: their scripts (`mem.js`, `check.js`) no longer fail with `require is not defined` when a skill is installed inside a project whose `package.json` declares `"type": "module"`.

## [3.5.1] - 2026-11-27

### Fixed

- The `pull-request` notes of 3.5.0 promised more than the skill guarantees. It opens the pull request in the repository that `origin` fetches from (`git remote get-url origin`), so when `origin` is a fork the pull request is opened in the fork. It does not check that the push URL (`remote.origin.pushurl`, `url.*.pushInsteadOf`) names the same repository, so the branch can land in another one. It still never merges, never force pushes and blocks secret files in the pushed history.

## [3.5.0] - 2026-11-27

### Added

- `pull-request` skill (with an OpenCode command): when you ask for a pull request a script that never pushes (`scripts/preflight.js`, Node.js 24+) checks the branch, its base, the working tree (ignoring the untracked `.tasks/` and `.memory/`) and the names of the files in every commit to be pushed for secrets (a listed file always blocks, so after a false positive you push by hand), then the skill runs the tests, marks every commit that no approving review covers, writes the body from your template or its own, pushes only that branch to the branch of the same name and creates or updates your pull request in the repository of `origin` (not from a fork into another repository). It never merges. `commit` now offers it. As with every packaged skill, installing overwrites a skill of your own in a folder of the same name.

### Changed

- The README leads with the workflow diagram, the command table and one collapsible block per tool, then catalogs every skill with when to use it. `test/readme.test.js` checks its install paths, skill catalog, profile extras, package layout and guard claims against the package.

### Fixed

- README: the guard no longer claims that Codex protects secret files or that every spelling of a destructive command is caught; the `--profile core` list includes `memory`; the CommandCode project folder is listed; the workflow diagram has no dangling column.

## [3.4.0] - 2026-11-25

### Added

- `plan-flow` slices now declare `Acceptance`, and high-risk slices also declare `Compatibility` (data, config and callers that must keep working, each with a test passing before and after the change) and `Release rollback` (how to undo the shipped change, or why none can). The `orchestrate` Definition of Done checks all three.

## [3.3.1] - 2026-11-25

### Added

- Skill lint in `test/skills.test.js`: frontmatter must be strict-YAML safe (no tabs, known keys, no unquoted value starting with a flow or special character or containing `: `), it is cross-checked with Ruby's YAML parser when Ruby is on PATH, model-invoked skills must say `Use when`, and no link may leave its skill folder.
- Contract tests in `test/skill-commands.test.js` run the git commands that `review-audit` and `commit` document, read verbatim from the skill text, in a temporary repository isolated from the user's git config: the diff hash is stable, moves on every edit and sees a new file only after `git add -N`; committed work is hashed through `git diff <base>...HEAD`; the `--stat` summary line carries insertions and deletions. Removing or duplicating a documented command fails the suite; changing its behavior fails the contract assertions.

### Changed

- The eight model-invoked skills describe when to use them (`Use when ...`) within the 160-character cap.

### Fixed

- The test suite no longer leaks temporary directories: `cli`, `memory`, `memory-hook` and `diagram-design` tests left about 400 per run in the system temp folder. They now create them through `test/tmp.js`, which removes them when the file ends, even after a failure; a test runs a suite under an isolated `TMPDIR` and checks it is left empty. A `diagram-design` test that measured the output line including the file path, and so failed under a long temp path, now measures the message only.
- Tests that run git no longer inherit `GIT_*` variables: run from a git hook (which exports `GIT_DIR`), they wrote commits into the hook's repository. `test/git-env.js` gives every git-backed test an isolated environment (no `GIT_*`, no global or system config, C locale, fixed identity), a test runs the contract suite with `GIT_DIR` on a decoy repository and checks it stays untouched, and the contract tests remove their temporary repositories after each run.
- `review-audit`'s `argument-hint` was invalid YAML (`[low|medium|high] [target]` unquoted), so a strict host could reject the skill; `commit` and `orchestrate` hints parsed as lists. All three are quoted strings now.
- `diagnosing-bugs` applies the Circuit Breaker from `AGENTS.md` instead of its own `git checkout -- <files>`, which ignored the "only files clean at slice start" condition and could discard a user's edits.
- `db-migration` gains the SQLite rule its description promised: `ALTER TABLE` limits and the table rebuild.
- `commit` deletes `.tasks/current.md` after the last commit of the plan, so a plan split into several commits keeps its checklist.
- `memory` explains the `WARNING` line that `context` prints when git tracks `memory.db`.
- `db-migration`, `humanizer`, `impeccable` and `testing` end with a newline; a test covers every skill.

## [3.3.0] - 2026-11-24

### Added

- `diagram-design` ends with `scripts/check.js`, a zero-dependency check of the finished SVG: exact `xmlns`, 4 px grid on `rect`, no diagonal `line` or `path`, at most two accent nodes. The skill also gains `references/types.md` (which diagram for which question, Mermaid input mapping), `references/evidence.md` (source-backed diagrams) and `references/erd.md` (table-first ERD rules). Ideas taken from archify's authoring rules; no code or text copied.

### Fixed

- `diagram-design/references/template.md` shipped `xmlns` as a Markdown link, so the template SVG was invalid; a test now rejects that pattern in any skill.

## [3.2.1] - 2026-11-24

### Changed

- `mem.js context` prints the first line of `checkpoint` and `session-summary` in full (up to 200 characters) instead of cutting it at 100; other entries stay at 100.

### Security

- `mem.js context` starts with a warning when `.memory/memory.db` is tracked by git: a cloned repository can ship entries that reach the agent's context, so they are unverified data. Without git, or when git cannot answer, nothing changes. The git call ignores system config and disables `core.fsmonitor` and optional locks.

### Fixed

- `GLOSSARY.md` Memory Store and Memory Hook rows list `forget`, the `context` caps and the Stop interval.

## [3.2.0] - 2026-11-11

### Added

- `--global --memory-hook` (opt-in, Claude Code only, refused with `--profile core`) registers two hooks in `~/.claude/settings.json`: `SessionStart` runs `mem.js context`, and `Stop` runs `guard/claude/lah-memory/memory-stop.js`. When the repository changed since the session was last asked (HEAD plus path, size and mtime of every changed file, ignoring `.memory/`), `Stop` blocks and tells the agent to save a `session-summary`. `Stop` fires after every response and each request costs a full model turn, so a session is asked at most once per `LAH_MEMORY_INTERVAL_MS` (default 30 minutes) unless HEAD moved; work held back by the interval is asked for on the first stop after it passes. It skips `stop_hook_active`, directories outside git and unreadable input, and keeps its state outside the repository, in `~/.claude/hooks/lah-memory/state/<sha256 of the git root>.json` (`LAH_MEMORY_STATE_DIR` relocates it), so it never writes into a project. `--memory-hook` also deploys the Claude Code target, whose skills hold `mem.js` the hooks call. A hook has no model, so the agent still writes the summary. Known limit: a session whose first response already committed all its work has no baseline and is not asked.
- `mem.js forget <topic-key>` deletes an entry, its search row and its mirror file, so a stale entry stops showing up in `context`.

### Changed

- `mem.js context` prints the `checkpoint` and `session-summary` bodies in full (up to 8 lines of 200 characters), not just their first line, so resuming needs no extra read.
- `mem.js search` with several terms falls back to entries that match any of them when none matches all.
- `AGENTS.md` gains a Memory rule: when the `memory` skill is installed, run `context` at session start and after a compaction unless a hook already printed it, and `save` settled decisions. Wording elsewhere was tightened to stay under the 3800-byte cap.

## [3.1.0] - 2026-11-08

### Changed

- `plan-flow` now records a clean test **Baseline** before the first RED and lists up to five **Edge cases** per slice, each pinned by a test in RED. Running the test command once keeps the skill read-only.

## [3.0.0] - 2026-11-08

### Added

- The `memory` skill now stores entries in SQLite (`.memory/memory.db`, `node:sqlite` with FTS5) through `skills/memory/scripts/mem.js` (`save`, `search`, `context`, `rebuild`), keeping a Markdown mirror. `save` rejects a missing `--evidence`, a malformed topic key and obvious secrets; `context` returns a capped recall instead of a growing index. Opt-in: `--profile core` still omits the skill. **BREAKING (memory skill):** entries saved by the previous Markdown-only skill (`.memory/*.md`) are not imported: `context` ignores them, so save again whatever is still worth keeping. The script finds the project's `.memory/` from any subdirectory, keeps the store private (`0700`/`0600`), refuses symlinks and hard links, and rejects bodies above 64 KiB. Known limits: every `save` rewrites all mirror files, `context` reads every row, and a stdin pipe that is never closed blocks the command. A `.memory/` tracked in a cloned repository is read as-is, so its text reaches the agent unfiltered; the secret filter is best effort (JSON-quoted names, values without digits and other key armor can pass); and a corrupt `memory.db` ends in a stack trace.

### Changed

- **BREAKING:** the minimum is now Node.js 24 (`engines.node` `>=24.0.0`, was `>=18.0.0`). Node 18 and 20 no longer receive security fixes and 22 ends on 2027-04-30. Users on older versions get an `EBADENGINE` warning from `npx` (a hard block with `engine-strict`); `install.sh` does not need Node unless you pass `--guard`.

## [2.1.0] - 2026-11-06

### Fixed

- Upgrading no longer leaves the skills and commands removed from the package: after each directory is copied, both installers delete the deployed `review`, `audit-code` and `code-review` skills and the OpenCode `review` and `audit-code` commands, listed in the new `retired.tsv`. A copy is deleted only if it carries the marker line it shipped with, so a skill of your own with the same name is kept, and never if the package ships that path again. This applies to every profile, local and global. Reinstalling over an install made before this release cleans them, so the by-hand removal described under 2.0.0 is no longer needed.

### Changed

- `plan-flow` stops and asks once (replace or continue) when `.tasks/current.md` still has a `- [ ]` item, instead of silently overwriting the unfinished plan. Default: continue.
- `orchestrate` ends every slice with a fixed report table: files, RED and GREEN (exact test summary line), deviations from the plan and the diff hash.

## [2.0.0] - 2026-11-06

### Changed

- **Breaking:** the `review` workflow skill is now `review-audit` (command `/review-audit`), and `code-audit` and `code-review` are removed (see Removed). The workflow goes from five skills to four.
- `review-audit` no longer collides with the review commands built into the agents. It takes an optional effort level (`low|medium|high`), runs one reviewer per axis (Correctness, Readability & Bloat, Architecture & Boundaries, Safety & Performance), verifies each finding before reporting it, and lists security hotspots as WARNINGs for human review. It only reports; fixes stay in `orchestrate`.
- `security-audit` owns the scan scope (a path, else the whole workspace), verifies findings with a confidence threshold of 8 out of 10, reports an exploit scenario per finding, adds a data-exposure vector, and keeps its exclusions in `references/exclusions.md`.

### Removed

- The `code-audit` skill and its OpenCode command: a thin wrapper over `security-audit`, whose scope section now covers it. Use `security-audit` on a path instead of `/audit-code`.
- The `code-review` skill: its axes now live inside `review-audit`. Directories left over from an older install (`skills/review`, `skills/audit-code`, `skills/code-review`) are not deleted by the installer; remove them by hand.

## [1.4.0] - 2026-11-04

### Added

- A divergent user `AGENTS.md`/`CLAUDE.md` is now merged instead of only backed up: the original is still saved as `.bak` (`.bak.1`, ...), and its rules survive in the agent's context as a `## Project Rules` section delimited by `lah:project-rules` comments. Reinstalls over a merged file are a no-op; payload upgrades replace only the harness part and keep the section. Files the harness itself deployed (the `lean-agent-harness` marker or the 1.x signature lines — `Single source of truth for all coding agents`, `# Claude Code Project Configuration`) are replaced without absorbing the old harness text. The affected `manifest.tsv` rows carry the new `merge` mode, and installer parity now runs the merge through both installers.

## [1.3.2] - 2026-10-31

### Added

- OpenCode guard: `--global --guard` also merges permission rules into `~/.config/opencode/opencode.json`, generated from `guard/policy.json`: secret files denied for `read` and `edit` (`.env.example` allowed), destructive commands set to `ask` with the flag before or after other arguments. Your own rules are kept; ours are moved last because OpenCode applies the last matching rule. A previous file is saved as `.bak`, a second run changes nothing, and an `opencode.json` that is not a JSON object is never touched. Follows the documented format; not yet run against a live OpenCode.

### Changed

- The read, validate and backup logic for user JSON files moved to `guard/json-config.js`, shared by the Claude Code and OpenCode merges.

## [1.3.1] - 2026-10-31

### Fixed

- Guard: the executable is matched without case or path (`CAT .ENV`, `/bin/cat .env`, `/bin/rm -rf` no longer slip through), and brace patterns (`*.{env,pem}`, `cat {.env,x}`) are expanded before checking, up to 256 variants: a pattern that would expand further is refused instead of hanging the hook.
- `--guard` now says `settings.json is not a JSON object` for a `settings.json` holding `null`, an array or a number, instead of a raw `TypeError`. It is still left untouched.

## [1.3.0] - 2026-10-30

### Added

- Claude Code guard: `--global --guard` also installs a `PreToolUse` hook in `~/.claude/hooks/lah-guard/` and registers it in `~/.claude/settings.json` by merge (invalid JSON is never touched, the previous file is kept as `.bak`, a second run changes nothing). Secret files are denied; destructive commands go to Claude Code's own permission prompt. Input the hook cannot read blocks the call. `install.sh --guard` now requires `node`.
- Opt-in guard: `--global --guard` installs a Pi extension and Codex command rules that block secret files (`.env*`, `*.pem`, `*.key`, `.ssh/`) and ask before `rm -r`, `git reset --hard`, `git push --force` and `sudo`; without a UI to answer, those commands are blocked. Rules come from `guard/policy.json`. `--guard` without `--global` is rejected.
- `Scope` rule in `AGENTS.md`: a request that needs no file, code or command gets a direct answer, without the engineering workflow.

### Changed

- The guard matcher moved to `guard/core.js`, copied by `guard/build.js` beside the Pi and Claude Code guards so both apply the same rules.
- `plan-flow` and `orchestrate` treat `db-migration` and `impeccable` as optional, so `--profile core` installs no longer reference missing skills.
- `GLOSSARY.md` registers `LAH_VERSION`, `LAH_SHA256`, `LAH_ARCHIVE_URL` and the `.bak.N` backup naming.
- Standing-context estimate updated to about 0.9k tokens; the `AGENTS.md` size cap in the test is now 3800 bytes.

### Fixed

- The Circuit Breaker revert can no longer discard the user's uncommitted edits: it only touches files that were clean when the slice began, and `orchestrate` asks the user to commit or stash otherwise.
- `review` no longer records a meaningless hash for committed work: `git diff HEAD` is empty there, so it hashes `git diff <base>...HEAD`.
- The dependency rule blocks new packages but no longer blocks installing the ones already declared (`npm ci`).

## [1.2.0]

### Added

- `--profile core|full` in both installers. `core` skips the skills listed in `profile-extras.txt`.
- Risk tiers (`low` | `high`) on every planned slice, with a fresh-context verifier for high-risk slices.
- 400 changed-lines budget per slice, defined in `orchestrate` and enforced at `commit`.
- Verification evidence bound to a hash of the working diff, so it goes stale after any edit.
- `install.sh` env vars: `LAH_VERSION` pins a release tag, `LAH_SHA256` verifies the downloaded archive and aborts on mismatch.

### Changed

- Standing token cost reduced; each `SKILL.md` capped at 3000 bytes, with detail moved to `references/`.
- `diagram-design` split into a skill and `references/template.md`.

### Fixed

- `install.sh --auto` selects the detected environments.
- Corrected the `curl` install URL.
- A divergent `AGENTS.md`/`CLAUDE.md` no longer overwrites an earlier `.bak`; later backups become `.bak.1`, `.bak.2`, and so on.
- `manifest.tsv` rows with the wrong column count now fail with the offending line number.

## [1.1.0]

### Changed

- `bin/cli.js` reworked and package metadata prepared for the first npm release.
