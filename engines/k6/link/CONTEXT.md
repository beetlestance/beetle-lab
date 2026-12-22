# Engine reporting link (decision 074)

The engine image reports to the agent over HTTP. reporter.ts runs as root with only SETUID/SETGID, holds the run's
token in memory and never gives it to the core; core.ts runs the wrapper and k6 as uid 1000 behind two pipes
(commands and inputs in; frames and files out, framed by frames.ts). inputs.ts is the one place inputs arrive,
so a later provider reads them from elsewhere by replacing it. `AgentLink.download` in client.ts is the one place an input
is fetched: a file with a `url` (put in the artefact store by the agent) is read from it with no token sent, any other file from the agent. outputs.ts lists the result files, `engine-result.json`
last, and hashes each before sending. stream-mailbox.ts is the in-memory live mailbox: the committed frame goes up
and only the newest is kept. client.ts speaks the callback API (register, renew, files, live, output, complete).
Exit 75: the token could not be renewed, k6 was hard-stopped. Exit 76: an upload was torn or refused.
