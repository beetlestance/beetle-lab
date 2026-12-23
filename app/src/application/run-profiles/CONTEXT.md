# Run profiles (decision 084)
Public entry `index.ts`: `runProfiles(options, key)` lists what became of each recording an attempt
chose, from its `recordings.json` report, and summarizes the recorded files one at a time through
`ports/profiles.ts`. It lists nothing for a run that chose none, or one not ended and unpublished.
`not_collected` means the run ended with no report. A missing recording never changes the outcome.
