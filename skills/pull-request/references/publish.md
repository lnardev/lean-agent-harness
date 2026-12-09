# Publish

Only after every precondition holds and `publish.possible` is true.

1. Write title and body to temporary files outside the repository, after reading `pullRequest.body` of the report, if any.
2. Failing tests and `pullRequest.isDraft` false: stop.
3. Run `push` exactly as the report prints it, so git config cannot change the destination branch, force it or add refs. Rejected or failed: report it and stop; no pull, rebase, merge or pull request change.
4. Create or update:
   * `pullRequest` set: re-read its body with `gh pr view <number> --repo <repo> --json body`, add to `<body-file>` what people added since the report, then `gh pr edit <number> --repo <repo> --body-file <body-file>`. Keep its title; add `--title "$(cat <title-file>)"` only if the user asks.
   * None: `gh pr create --repo <repo> --base <base> --head <branch> --title "$(cat <title-file>)" --body-file <body-file>`, plus `--draft` when the user asked for a draft.
5. Report the URL.
