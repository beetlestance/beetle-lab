# Installed engine configuration contracts

Public entrypoint index.ts creates branded ConfigSchema from <=16 trusted schemas
and <=256 KiB bundle, with synchronous <=1 MiB config validation and content identity.
No remote schema loads, custom callbacks or admitted semantic compilation.
k6.ts uses shipped language-neutral sources, without engine implementation imports.
Its prepareK6SecretReferences translates <=64 declared aliases through the runner
secretReference schema, preserving optional versions and rejecting portable name
collisions, provider/path incompatibility and unknown fields. Bound 128 KiB before
traversal accommodates maximum escaped versions. Snapshot/freeze prevents mutation;
no secret lookup, resolved value, digest of secret content or filesystem/network I/O.
k6-inputs.ts counts the input bytes one run loads; the store and the suite editor share its limit.
The editor's part validators (k6-draft) are compiled ahead for the browser, whose CSP forbids compiling.
Application Offer construction and the staged engine wrapper share this translator.
Checks: contracts/src/engine-config and engines/k6/test/secret-bindings.test.ts.

`ConfigSchema.issues(value)` names up to eight fields of an invalid configuration as public JSON pointers and closed
categories, preferring the deepest failures of the shape the value names; values are never echoed. The API returns them
for a refused suite revision.

