# Checks

The project has no test suites. A change is ready when it builds, typechecks and lints.

| Check                     | Command                                                               |
| ------------------------- | --------------------------------------------------------------------- |
| Generated code is current | `npm run check:contracts`, `npm run check:api`, `npm run check:k6`    |
| Typecheck                 | `npm run typecheck`                                                   |
| Format and lint           | `npm run format:check`, `npm run lint`                                |
| Module boundaries         | `npm run check:architecture`                                          |
| Release files             | `npm run check:release`                                               |
| Build                     | `npm run build:web`, `npm run build:api`, `npm run build:agent`       |
| Images                    | `docker build` of each Dockerfile target (CI builds all six on amd64) |

`npm run check` runs typecheck, format, lint and architecture together. CI
(`.github/workflows/ci.yml`) runs the same set on every pull request: `ci/checks` and
`ci/container` are the required checks on `main`.

Persisted state still needs care by hand: a metadata or journal migration takes the next
free number, never edits a released step, and has a matching PostgreSQL step in
`app/src/adapters/outbound/postgres/migrations.ts`.
