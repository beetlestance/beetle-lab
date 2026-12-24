# Execution request values

Public entry index.ts: budget fields, settings defaults, captured immutable
revision/resource/policy request, and `namedLimits`, which sends only changed limits
so Beetle sizes the rest (decision 036). Shared by performance runs and standalone export
forms; no execution effects, network IO or purpose-specific result mapping.

Checks: features/runs/lifetime.test.tsx and features/exports tests.
