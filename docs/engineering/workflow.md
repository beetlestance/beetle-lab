# Task execution

Use the [backlog](../plans/backlog.md) for open product work and [conventions](conventions.md)
for code rules. Architecture ownership lives in the [system overview](../system/overview.md).

Integrate through squash pull requests to `main`, the only long-lived branch. Each needs
`ci/checks` and `ci/container` ([checks](verification.md)). A version merged to `main`
is published by the [release workflow](release.md) after one approval in `beetle-release`.
Do not merge or approve a release without explicit user approval.

For each task: one observable outcome, one branch or worktree, the owned paths and the
checks you ran. Implement directly by default and delegate only when it is useful.

A handoff names the commit, what is done, what is open and the next action. Remove clean
task branches and worktrees after they are integrated.
