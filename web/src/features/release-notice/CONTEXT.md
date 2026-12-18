# Release notices

The shell (`app/shell/AppShell.tsx`) renders `ReleaseNotice` below the other banners on every
page with the bundle's own version (`bundledVersion`: `import.meta.env.BEETLE_VERSION`, stamped by
`web/vite.config.ts` from `web/package.json`; the release commit bumps every package together).
No valid version (tests, unstamped builds) means no card and no request.
The backend and agent have no internet route, so the browser asks GitHub
(`/repos/beetlestance/beetle-lab/releases/latest`; drafts and prereleases are already excluded)
at most once per 24 h, with only `Accept`, no credentials or referrer, 10 s and 512 KiB bounds.
Each finished attempt, failure included, is cached in `localStorage` (`beetle.updates.latest`:
`checkedAt`, `version` kept from the last success, `failed`, `succeededAt`) and announced with the
`beetle:release-checked` window event; an attempt the page abandoned is not recorded.
`checkNow` (`check.ts`, `useReleaseCheck`) is the explicit Check for upgrade on the Upgrade
screen: the same single request, now, whatever the daily limit or the setting says. Without writable storage there is no request.
Plain `fetch`, never the query cache, so a failure cannot raise the Connection lost banner.
Failures are silent. A `vX.Y.Z` tag newer by semver shows "Update available" with the GitHub
release notes link; dismissal is per version (`beetle.updates.dismissed`).
"What's new in X" (`pendingWhatsNew`): the first visit records the version silently
(`beetle.release.seen`); a later visit on a newer release X keeps the card (`beetle.release.whatsNew`)
until dismissed, linking `/docs/reference/release-notes/`. Prerelease installs get no What's new.
`UpdateCheckSetting` (shown in Settings › Installation › Upgrade) stores `beetle.updates.check=off`;
off means no daily request; only a click on Check for upgrade asks then. The app CSP allows `https://api.github.com` for this check only.
`floor.ts`/`floor-check.ts` (decision 071): as Prepare upgrade opens with a newer release known, one
bounded request for its `package.json` (`contents/package.json?ref=vX.Y.Z`, raw, same privacy) yields
`beetle.upgradesFrom`; successes are cached per version (`beetle.updates.floor`), failures are not.
Check: vitest run web/src/features/release-notice web/src/features/upgrade/pre-checks.test.tsx.
