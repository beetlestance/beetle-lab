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
  the digest exactly. The IDs searched are those the selector's generation pins now, then
  those the receipt pinned at setup: at most two per role, at most eight references per role.
  With none, the run refuses with `recovery_required` as before.
- An upgrade fence that inspects other references writes `imageNames` (version 1 and the
  recorded references by role) into the selector. Activation, capacity and origin changes
  keep it; rollback restores the selector without it. Unchanged references omit it.
- Moved image IDs still mean `upgrade_required`, then the offline upgrade.

## Amendment, 12 December 2026: search the images pinned now

The lookup first searched only the receipt's pins, the images the installation was set up
with. An upgrade that keeps the references (a source install rebuilt under the same tags)
re-pins without writing `imageNames`, and Docker later prunes the set-up images. A real
installation set up from `:rewrite` tags, upgraded twice and moving to the version-tagged
2.1.0 images then found no tags at all, and `setup upgrade` and its `status` refused with
`recovery_required` at the Compose gate. The set-up references were still the tags of the
images pinned now. Only the reference names matter, so the lookup searches those images
too; the exact-digest rule and the bounds are unchanged, and the upgrade that moves to
other references records `imageNames`, after which no run depends on Docker tags.

A separate error code for this case was rejected: the run cannot tell unknown references
from other drift (such as a changed engine template), so a precise name could mislead.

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
tags the image pinned now or at setup with its recorded reference; the next upgrade
records it.

## Review triggers

Revisit if images are pulled by digest reference, or if a registry rather than the local
daemon becomes the source of image identity.
