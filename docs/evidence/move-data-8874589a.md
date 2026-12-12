# Data move on a test installation at 8874589a

On 10 December 2026 a pre-volume Compose installation was moved into its data
volume with `setup move-data` and upgraded to `8874589a`, following
[Move data into the Docker volume](../../site/src/content/docs/guides/move-data-to-volume.md)
step by step. It covers [decision 037](../decisions/037-installation-data-volume.md)
and [decision 038](../decisions/038-moved-output-removal.md) on one machine; it is
not hosted evidence and not a release.

## Setup

- Host: macOS, Docker Desktop, arm64. Instance `mvtest`, port 4791, home in a
  scratch folder. The user's own installation was not selected or touched.
- Old build: `be37ed74`, the parent of the volume change `1221e3d7`, built
  locally. New build: the `8874589a` arm64 images staged from run 48291382699.
- Both builds used the same image references (`mvtest-*:current`), retagged
  between the steps, as `docker compose build` does for a real checkout.
- The old build ran one k6 test to completion (finished, passed, 8 artifacts)
  against a synthetic target on the installation's target network.

## Results

| Step                                   | Result                                                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `up` on the new build before the move  | setup refused `move_required` with the guide's hint                                                                   |
| `setup move-data --operation-id <id>`  | `"status":"moved"`, 59 entries, 1,792,556 bytes                                                                       |
| Same command, same ID                  | `moved` again, nothing changed                                                                                        |
| Same command, another ID               | `conflict`                                                                                                            |
| `setup upgrade`                        | `awaiting_activation`; agent and both engine digests moved; steps configuration, journal, metadata                    |
| `up`, then read the old run            | same installation ID; run finished and passed; all 8 artifact kinds `ready`                                           |
| `setup upgrade activate`, `up`         | `activated`; old run still readable                                                                                   |
| New run on the moved installation      | finished, passed                                                                                                      |
| `data/backend/move.json`               | written by setup with the move's operation ID and settlement time                                                     |
| Delete the workspace holding both runs | accepted; all 16 output files (8 copied by the move, 8 written after it) removed within 45 s; no `deletion_set_aside` |
| Host folder                            | all 35 files byte-identical before and after                                                                          |
| Service logs                           | no error-level events                                                                                                 |

## Observation

A first attempt used different image references for the old and new builds
(`mvtest-old-*:be37ed74`, then the staged tags). `move-data` copied and verified
the files, then refused `recovery_required`, leaving `move/record.json` in state
`copying`. The cause is the receipt check in `readInstalled`: the request digest
recorded by the old build covers the image references, and the new request did
not match. Ordinary `setup` behaves the same way: on the moved installation,
renaming only `BEETLE_AGENT_IMAGE` (same image, new tag) refused
`recovery_required`, and the unchanged values reported `unchanged`. Only the
recorded bindings in `installed-request.ts` are named as `binding_changed`. Following the guide (same checkout, same variables) does not
reach this. [Decision 040](../decisions/040-image-references-outside-identity.md) later
removed the cause: a changed reference to a pinned image is served, and an upgrade records it.

## Not covered

amd64, a Linux host, a large installation, an interrupted copy resumed with the
same ID, and a move refused for unfinished work (`move_blocked`) were not run here;
the last two are covered by `tools/install/test/move-data.test.ts`.
