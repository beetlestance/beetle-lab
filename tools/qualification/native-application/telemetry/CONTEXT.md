# Telemetry wall/agent cost qualification
Root packet base d1406da3. Direct implementation, one heavy lane, trusted assembly
only; no installed telemetry-off option, public release or shipped gate change.
Reviewer approved production Supervisor/DockerBackend/Journal/Stager/installation
constructors plus real outputguard/watchdog/admission/observation owners.
Build a task-only agent overlay FROMverifiedb489 base; bundle a dedicated
container.ts importing actualidentitydrop then qualificationmain (basecontainer.js
inlines stockmain, so replacingmain.js alone doesnotrun thebenchmark). Keep PID 1 identity
bootstrap,1CPU/256 MiB/PID 64/read-only/security/mount recipe. Record overlaydigest
separately from immutable sourcebase. Never claimnormalstartup/offmodequalified.
On: actualresource sampler, livepublisher, agentdecode and3settled2sreaders.
Off: omitresource sampler andlive publication/consumption only. Same fullOffer
CPU/RAM/PID/output/staging,livevolume/tmpfs reservations, guards/control work.
Same env token entrypoint (image-pinnedPATH; absolute executable paths are
invalid in the manifest schema) in both trusted manifests/profiles; off unsetsimageflag,
onsets1. Pin exact changed descriptors. Verify actualPID1 environment, notConfig.Env
or dockerexecchild env. No arbitrary realcredentials/datasets/shell scripts.
One target 10 ms response,1request/4assertions,4VU×1000iterations/max 30 s, no sleep;
4000physical work/run,10runs (2warmups +4balancedoff/on pairs),target<=45000work.
Ten 8 MiB requests retain 80 MiB paidoutput under 128MiBpool; no purge/poolincrease.
Measure actualDockerStartedAt→FinishedAt; completeequivalentfinalcounts/artifacts,
all under conservative512KiBcommonartifactcap<ONhistoryquota orpairinvalid. ExternalagentCPU/RSS observeridenticalboth.
Report allpairs, walltarget<=5%miss analysedneverraised. No backendHTTPcostclaim.
Parentmarker 30 s/startupready 10 s; outer 480 s, boundedsourcebuild/logs/report/requests, exactownerdescriptorbeforeeffects.
Drain everyoriginal; normal+independentcleanup. Aftereachcase, recheckfullID/
installation/attempt/generation/image andstoppedstate, thenremoveexactcontainer
force=false andsameowned livevolume afterbindingverification; retainnativeoutput
files/receipts/allpaidholds. Thispreserves8containerinventory
and4livevolume boundswith10sequentialruns; notstorage-refund/productretention proof. ActualcomponentbenchmarkfirstARM,
then needednativeplatformscope. No heavy effect before concrete source review.
Remaining scope includes memoryanalysis, AMDlonglatencymiss,69IDaudit/newcandidate.
Decision 062: before every trial main.ts times calibration.ts in a worker (512 untimed, then 3×4096
chained SHA-256 rounds over a fixed 64 KiB block, known digest); records median segment, segments,
thread CPU and /proc/stat steal (last two report-only). verdict.ts: a trial >10% over the measured
median (warm-ups ignored) sets aside its pair; with one, >=3 clean pairs meeting 5% pass, else inconclusive.
attempts.ts (check command) runs run.ts into attempt-1/, and only after inconclusive runs cleanup.ts
then one fresh run.ts into attempt-2/ (own installation/pool/target: per-attempt budgets unchanged;
600 s each, plan 1500 s). Clean repeat decides; inconclusive twice fails; failures never repeat.
public.ts/projection.ts keep every attempt and recompute the decision (report v2). Tests: verdict,
calibration, compare (published walls), projection, snapshot.
