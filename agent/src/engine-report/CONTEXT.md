# Engine callback (decision 074)

listener.ts is the plain node:http server on the targets network; only a token authorises. credentials.ts derives the
single-use launch value and the 60 s session tokens by HMAC from the agent credential and the runtime name, so
nothing is stored and a restarted agent accepts a valid one; renewal rotates the epoch and the previous one stays
valid 30 s. hub.ts holds one session per attached attempt (reportingGuard attaches it when the output guard
watches), the newest live frame and the ordered upload list. upload.ts writes `output/.part-N`, counts bytes against
the output budget as they arrive, verifies size and SHA-256 and renames into place; a stop is requested on a breach.
inventory.ts describes and opens staged inputs with strict custody checks. object-inputs.ts (with sigv4.ts) puts staged
inputs in the S3 artefact store at registration, when the installation reads inputs from the store, and the registration
answer carries a signed read URL; the objects go when the run completes. Secrets never leave the agent. A session ends on detach; no token
outlives its attempt.
