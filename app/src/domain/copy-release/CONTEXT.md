# Copy release identity

copyReleaseId(attemptId, digest) is the release UUID: SHA-256 of COPY_RELEASE_PREFIX plus the
attempt ID, version 4, variant 8-b. Pure; the caller injects the digest.
Contract: docs/system/contracts/copy-release.md.
