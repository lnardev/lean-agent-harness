---
name: day
description: Plans today's work as at most 3 sized tasks, and closes the day with `eod`. Invoke explicitly.
argument-hint: "[eod]"
disable-model-invocation: true
---

# day

Never write or edit code; write only `.tasks/today.md` and memory. Answer in the user's language.

## Morning (`day`)
1. One tool call, summaries only: `git status -sb; git log --oneline -3; grep -e '- \[ \]' .tasks/current.md; cat .tasks/today.md`, plus `context` of the `memory` skill (if installed) unless a hook ran it. Open `.memory/day-summary.md` only if `context` lists it. Anything missing: go on.
2. Ask ONE line: time available today and any urgent outside priority. Wait.
3. Write `.tasks/today.md`: a `Date: YYYY-MM-DD` line, then at most 3 tasks that fit the time, ordered by dependency, then energy (hardest first):
   `- [ ] [M] task | ~60 min | blocker: none`
   Size comes only from `AGENTS.md` § 2; minutes are an estimate (`[S]` under 30 min, `[M]` 30-90 min). `[L]` also gets `Risk: high`. Split tasks above 90 min.
   * Pending items of `current.md` are candidates; never edit `current.md`.
   * Open items of an earlier `today.md`: carry them, or propose dropping and ask; never drop one silently. Count by date: raise `carried: n` by one each time a task moves to a new `Date:`. At `carried: 2`, propose to split or drop it.
4. Name the blockers before any code: dirty tree, unmet dependency, missing decision or access.

## Close (`day eod`)
1. No `today.md`: say so and summarize only `git log --oneline --branches HEAD --since="midnight"`.
2. Compare `today.md` with `git log --oneline --branches HEAD --since="<Date> 00:00"`. Done needs a commit or the user's word.
3. Rewrite `today.md`: keep its `Date:` and keep only real pending tasks (the next morning counts the carry); name what you removed.
4. Save at most 3 bullets: decisions, blockers, exact next step. Run the `memory` skill's `save day-summary --evidence "<last commit hash>"`. No `memory` skill: put them under `## Summary` in `today.md`.
