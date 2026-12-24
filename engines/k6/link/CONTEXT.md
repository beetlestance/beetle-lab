# Engine reporting link (decision 074)

The engine image reports to the agent over HTTP. reporter.ts runs as root with only SETUID/SETGID, holds the run's
token in memory and never gives it to the core; core.ts runs the wrapper and k6 as uid 1000 behind two pipes
(commands and inputs in; frames and files out, framed by frames.ts). inputs.ts is the one place inputs arrive,
so a later provider reads them from elsewhere by replacing it. `AgentLink.download` in client.ts is the one place an input
is fetched: a file with a `url` (put in the artefact store by the agent) is read from it with no token sent, any other file from the agent. outputs.ts lists the result files, `engine-result.json`
last, and hashes each before sending. stream-mailbox.ts is the in-memory live mailbox: the committed frame goes up
and only the newest is kept. When k6 exits the core sends an `E` frame and the reporter
calls load-ended once (two tries), ignoring failure. client.ts speaks the callback API (register, renew, files, live, output, complete).
Exit 75: the token could not be renewed (or the agent was unreachable), k6 was hard-stopped. Exit 76: an upload was torn or refused. Exit 77: an input
was not the size and bytes offered, or its store refused it (`InputRefused`). Every call is bounded in client.ts (connect 5 s, idle 10 s, overall 15 s, a file
60 s plus 1 s per 256 KiB; an upload may be idle 40 s, decision 085; renew twice, download start three times, nothing else retried), and main.ts ends the process whatever the core is doing, so
an engine never outlives its run: the container stopping is what ends k6 (the reporter has no right to signal uid 1000).
