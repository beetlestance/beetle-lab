# Decision 040: Image references locate images; image IDs identify them

Status: accepted. Recorded on 10 December 2026. Amends [decision 031](031-installed-defaults.md).

## Decision

An existing Compose installation may run with image references (`BEETLE_AGENT_IMAGE`,
`BEETLE_ENGINE_IMAGE`, `BEETLE_EXPORT_IMAGE`) other than the ones it was set up with. The
recorded image IDs stay the only identity of the images; the references only find them.

- The receipt's request digest is unchanged. Each run rebuilds the request with the
  references the digest was recorded with and inspects the references it was given
  (`ProvisionContext.images`, outside the digest).
- The recorded references are, in order: the selector's `imageNames` field; the current
  references when they reproduce the digest; otherwise the local tags and digest references
  (`RepoDigests`, which is all an image pulled by digest from a release Compose file has)
  Docker still holds for the pinned image IDs, used only when one combination reproduces
  the digest exactly.
  With none, the run refuses with `recovery_required` as before.
- An upgrade fence that inspects other references writes `imageNames` (version 1 and the
  recorded references by role) into the selector. Activation, capacity and origin changes
  keep it; rollback restores the selector without it. Unchanged references omit it.
- Moved image IDs still mean `upgrade_required`, then the offline upgrade.

## Why

Version-tagged release images (`…/beetle-lab-agent:1.1.0`) change the reference on every
release. The digest pinned the reference text, so every installation refused ordinary
setup and `setup upgrade` with `recovery_required`, a code that reads as damaged files and
had no path forward. The reference added no protection: the inspected image ID is compared
with the pinned ID either way, and two references to one image ID run the same image.

## Alternatives

- Rewrite `requestDigest` without the references: rejected for the reasons in
  [decision 033](033-origin-change-selector.md): the digest is checked by receipt capture,
  the Compose gate and every generation.
- Re-tag release images to fixed local names: rejected. It keeps a constraint that protects
  nothing and makes every release install depend on an extra tagging step.
- Refuse with a named `binding_changed`: superseded. Naming the change is still a refusal.

## Consequences

Releases that predate the field refuse a selector carrying `imageNames`, as they refuse
`origin`. A change of references with unchanged image IDs is served as long as Docker still
tags a pinned image with its recorded reference; the next upgrade records it.

## Review triggers

Revisit if images are pulled by digest reference, or if a registry rather than the local
daemon becomes the source of image identity.
