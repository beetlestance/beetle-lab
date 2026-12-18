# beetle-lab implementation rules

Read docs/README.md first. Architecture lives in docs/system/ (overview and contracts);
open work lives in docs/plans/backlog.md; decisions are summarised in docs/decisions.md.

- Ship features. There are no test suites; do not add them. Checks are build,
  typecheck and lint (`npm run check`, plus `npm run build:web`).
- Decide anything within existing decisions yourself. Ask only for a change to what
  an accepted decision promises, or for anything security-related.
- One task, one worktree/branch. Workers do not push, merge, rebase, reset, deploy,
  change rulesets or use real credentials. The coordinator owns integration.
- Migration numbers have one owner at a time; take the next free number at build time.
- Keep modules <=400 lines and functions <=80 lines/complexity 10 (lint enforces it).
- Use strict types and validate boundaries. Never hide errors or fake success.
- Tool denial is a blocker for that action, not an invitation to bypass it.
- Use synthetic data and task-owned temp directories, ports and containers. No global
  installs, daemon prune, shared database reset or private source in public docs.
- Report exact commits, changed paths, the checks you ran and their exits, and limits.

Parent policy still applies: no push without explicit authorization; preserve user
data and Git metadata; bounded task-owned caches; no global dependencies.
