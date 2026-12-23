# Inputs sent by the backend

Remote agents only (decision 078). Owns the agent's input root: per-run pins in `.runs/`, files not complete yet in `.parts/`, and files in the published layout `<organisation>/<workspace>/<input>/<sha256>` that `providers/` reads. One piece at a time, 512 KiB at most; a full disk is `space` wherever it shows. The bundled agent's input root is the backend's own published folder, mounted read-only: this module must never be opened on it. Contract: docs/system/contracts/remote-agents.md.
