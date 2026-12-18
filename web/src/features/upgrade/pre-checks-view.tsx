import type { Outcome, PreCheck } from './pre-checks.js';

const outcomeLabels: Record<Outcome, string> = {
  pass: 'Passed',
  refused: 'Refused',
  unknown: 'Not known',
  warning: 'Back up first',
};

/** Decision 071's pre-checks as a list: each check's outcome and why; a refusal's host code in Details. */
export function PreCheckList({ checks }: { checks: readonly PreCheck[] }) {
  return (
    <ul className="upgrade-prechecks" aria-label="Pre-checks">
      {checks.map((check) => (
        <li key={check.id} data-outcome={check.outcome}>
          <span className="upgrade-precheck-label">{check.label}</span>
          <span className="upgrade-precheck-outcome">{outcomeLabels[check.outcome]}</span>
          <span className="upgrade-precheck-text">
            {check.text}
            {check.code && (
              <details>
                <summary>Details</summary>
                <code>{check.code}</code>
              </details>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
