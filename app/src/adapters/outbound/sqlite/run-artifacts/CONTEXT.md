# Artifact publication reads

Public entrypoint: RunArtifacts and wire capture functions in index.ts.
Input: scoped Run key and exact requested owned attempt, plus bounded page or artifact ID.
Output: immutable publication page <=73728 bytes or closed {record:OutputFileRecord,kind} reply <=4096.
One transaction resolves the Run, requested attempt, shared verified source and <=128 slots.
Kind is read from its corresponding validated manifest descriptor, never a slot
filename. Native OutputFileRecord stays unchanged and has no presentation field.
Only matched finalization with every slot published or damaged grants ready; matched absence grants absent.
A damaged slot is never an item and `getRunArtifact` answers `not_found`; the page names it under `damaged`.
No writer, ACK, accounting, publication, cleanup or native file effect occurs here.
Invalid requests fail invalid_input; foreign ownership fails not_found; contradictory evidence fails closed.
The stopped-history read verifies the final absence receipt and observation digest
within the same transaction, including on a restored store.
The worker retains original ownership through reply validation and bounded serialization.
Focused checks: app/test/run-artifacts/metadata.test.ts, absence.test.ts and native.test.ts.
