# Runner gateway

Public entrypoint: `createRunnerGateway(loaded): RunnerOutputGateway`.
It captures private origin/token/installation and copies immutable attempt scope
including expected journalAuthority. Exactly one private authority header is sent;
that transport value never enters original Offer/config or logical reply matching.
Generated runner methods, shared bounded encoding, and shipped validators own DTOs.
Two Offer and eight ordinary original calls share credits across every facade.
The output facade uses a maximum-two source subset of those same eight ordinary
credits, acquired before request capture and retained through original native close.
No queue, redirect, address fallback, proxy or transport encoding.
`kept.ts`, remote agents only (decision 103, `createRemoteGateway`): capability and attempt-snapshot reads share one
keep-alive connection, one at a time; busy means an ordinary own connection. `native.ts` gives it to a bodyless GET
only, retries such a read once when a reused connection failed with nothing received, and drops the connection after
any other failure. Everything else is one connection per request, never retried.
`source-bundle.ts` is the one reply that is not JSON: a bounded gzip body (<=4259840 bytes),
read into one fixed buffer as it arrives and decompressed only as the caller takes it. It holds a source credit for
at most 30 s. A cut body ends the stream early; a 404 `invalid_protocol` means an older agent.
DNS completes before one pinned address is used. Abort prevents late DNS delivery.
Calls retain DNS/request/response/socket ownership until actual native completion.
Complete valid EOF is retained through abort/deadline and cleanup errors while
resources drain; schema/identity/status validation must still succeed before a
positive reply escapes. Incomplete/malformed evidence never becomes positive.
Close fences calls, aborts active requests, and retains one drain promise.
Requests: Offer <=2 MiB, ordinary <=64 KiB. Replies <=1 MiB/4096 fragments.
Source chunk requests <=1024 bytes. Source envelope/chunk native replies allocate
and admit at most 75776/90112 bytes respectively, before parse. Shared source codecs
verify manifest/result integrity, exact original binding/receipt and declared ranges.
The caller supplies one verified artifact's byte length; no manifest cache is held.
Headers <=16 KiB/32 fields. Logical deadline: 5000 ms; it never releases credit.
Failures expose fixed typed categories; native exceptions/configuration stay private.
Capacity mapping and freshness remain the capacity adapter's responsibility.
Focused checks: `npx vitest run app/test/runner --maxWorkers=1`.
Internal `gateway`/`native` seams exist for controlled original-custody tests only.

Live reads use two of the same ordinary credits, separate from source transfer;
fixed path,64 KiB frame/freshness and late-abort checks follow actual native close.
`capacity-policy.ts`: PUT /runner/v1/capacity-policy on an ordinary credit with the observed journal authority; the reply's receipt must match the request.
With trace export on (decision 054) `nativeCall` is one client span and adds `traceparent`; off, nothing is added.
`input-supply.ts` (remote agents only): lists a run's inputs to the agent and sends the missing ones before the offer; one 10 s credit of the ordinary eight per piece.
