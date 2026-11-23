# Input upload

Public entrypoints: `index.tsx` (one-file UI), `workflow.ts` (bounded transfer
owner), `recovery.tsx` (explicit recovery actions), `FolderPicker.tsx` and
`scope.ts` (workspace/client draft identity), `useUploadOwner.ts` (one workflow per
mounted draft, also used by input-sample). `UploadInput({onClose, openInput})` renders
as the Overlay / Upload input dialog; `view.ts` picks its board (drop zone, Too large,
ready, Checking, Uploading, Interrupted, Publishing, Published, Failed, or an explicit
recovery fallback) from the chosen file before a draft starts and only from the
workflow's confirmed record after. `stages.tsx`/`settled.tsx` render each board.

One immutable file intent, at most 8 MiB prepared bytes and sequential 64 KiB
chunks. Unknown create/seal replays retain request identity; unknown chunks
require fresh status. Definitive creation refusals stop without overwrite.
Dispose fences callbacks and dependent writes; it never closes shared clients
or deletes backend data. Directory imports compose this owner one file at a time.

Checks: `vitest run web/src/features/input-upload`.
