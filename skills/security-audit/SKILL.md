---
name: security-audit
description: Static and architectural security review for injection, auth bypass, trust boundaries and leaked secrets. Use when code handles input, auth or secrets.
---

# Security Audit

Inspect code for concrete security defects where an untrusted principal crosses a real trust boundary or abuses application logic.

## Scope & Discovery (Token Budget)
- **Target:** given path; else the files in `git status --short -uall` (staged, unstaged and untracked); clean tree, the whole workspace.
- **Skip:** `.git`, `node_modules`, `.env*`, lockfiles, vendored code, binaries.
- **Search-First:** use `rg`/`grep` to locate entrypoints and dangerous sinks before reading files; read only relevant line ranges (±20 lines).

## Audit Vectors
1. **Auth & Authz:** Missing route/handler guards, IDOR, privilege escalation, unsafe token/session handling.
2. **Input & Injection:** Raw SQL/NoSQL, unsanitized command execution (`os/exec`, `eval`), unescaped templates (XSS), path traversal (`../`).
3. **Secrets & Config:** Hardcoded keys, exposed `.env`, secrets in logs/traces, weak CORS, insecure crypto defaults.
4. **Data Boundaries:** Insecure deserialization, mass assignment, missing SSRF guards on external fetches.
5. **Supply Chain:** Known CVEs from the project's auditor, deprecated packages, unsafe imports.
6. **Data Exposure:** PII/secrets in logs, over-exposed API fields, debug info in production.

## Verification
Verify pass: trace each candidate from untrusted source to sensitive sink (re-read cited lines only). Score confidence 1–10; drop anything < 8. Apply `references/exclusions.md` before reporting. Verify in parallel with subagents if available; else sequentially and state it. No concrete exploit path = no finding.

## Output Format
Compact Markdown matrix, followed only by Exploit Scenario + surgical fix per row (zero filler):

| # | Severity | Category | File:Line | Blast Radius |
| :--- | :--- | :--- | :--- | :--- |
| 1 | High | Injection | `server/db.go:45` | Full DB read via unsanitized input |

**1. Exploit Scenario:** `<untrusted input → sink → impact>`
**Fix:** `<minimal diff or exact remediation>`
