# Environments domain

Pure rules for a workspace's environments (plan `docs/plans/active/environments.md`).

- `resolve.ts` applies one environment to a saved revision and returns the configuration an agent runs, its input
  manifest and every problem. Run creation, preview and export call it; nothing else resolves. It never falls back
  to another environment's or the shared value for something missing.
- `substitute.ts` fills `{{env.name}}`; `files.ts` chooses files; `limits.ts` bounds peak request rate and duration.
- `part.ts` checks and prunes a revision's environment part; `settings.ts` checks an environment's settings.
- `address.ts` repeats the engine's target and path rules so mistakes are named early. The engine still enforces them.
