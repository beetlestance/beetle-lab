# Environments

Pure rules behind environments ([decision 087](../../../../docs/decisions.md#087-environments)).

- `resolveEnvironment` turns a saved revision, one environment and the values of each level into the configuration that
  runs, with a list of problems. Saving, preview, run creation and export all call it. It never substitutes a default
  or another level's value for something missing.
- `.env` text is read by `parseValues`. Values cannot contain `{` or `}`, so a value cannot become a template.
- `only` (`select.ts`) removes requests, scenarios and probes before variables are filled, so what an environment
  does not run needs no value.
- A string that is only a variable takes its field's type (`field-types.ts`). Text in JSON bodies and data rows stays
  text.
- `secrets.ts` gives each declared name one answer, or a problem: stored secrets (names only here), references and
  their conflicts, destinations, and no secret in a path or query (decision 088).
- The schema check and the limits need a filled configuration and are applied by the caller.
- `combine/` (`combineSuites`, decision 095) makes one suite with environments from copies, and returns it only when
  `resolveEnvironment` gives every environment its copy back (`proof.ts`). A new configuration field or a new place a
  variable may go must be handled there (`merge.ts`, `shared.ts`), or the proof refuses the copies.
