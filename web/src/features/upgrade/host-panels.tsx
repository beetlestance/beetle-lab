import type { ReactNode } from 'react';
import type { UpgradeHealth, UpgradeHostRecord, UpgradeStatus } from '@beetle/contracts/api';
import { Button } from '../../components/Button.js';
import { ActivateButton } from './confirm.js';
import {
  RESTORE_COMMAND,
  causeText,
  failureChain,
  fixForwardCommand,
  healthLines,
  healthWhen,
  historyCodes,
  hostView,
  releasePath,
  rollbackReason,
  stepText,
} from './host.js';
import { command } from './model.js';
import { UpgradePanel } from './panel.js';

/** A collapsible detail row, as in the Blocked list. */
function Row({ title, open = false, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <li>
      <details open={open}>
        <summary>{title}</summary>
        <div className="upgrade-blocker-body">{children}</div>
      </details>
    </li>
  );
}

function HealthChecks({ health }: { health: UpgradeHealth }) {
  return (
    <>
      <ul className="upgrade-health" aria-label="Health checks">
        {healthLines(health).map((line) => (
          <li key={line.check} data-result={line.result}>
            <span>{line.label}</span>
            <strong>{line.text}</strong>
          </li>
        ))}
      </ul>
      <p>{healthWhen(health)}</p>
    </>
  );
}

const Command = ({ text }: { text: string }) => <code className="upgrade-command">{text}</code>;

/** The earlier failures of this operation, oldest first, ending in its outcome; nothing without history. */
function FailureChain({ host }: { host: UpgradeHostRecord }) {
  const chain = failureChain(host);
  if (!chain) return null;
  return (
    <Row title="What went wrong" open>
      <p>{chain}</p>
    </Row>
  );
}

/** Awaiting activation: from → to, the health result, the backup, Activate and the rollback command. */
function AwaitingActivation(props: {
  host: UpgradeHostRecord;
  activate: () => void;
  busy: boolean;
  refresh: () => void;
}) {
  const { host } = props;
  return (
    <UpgradePanel
      title="Awaiting activation"
      summary={`${releasePath(host)} is running behind the pause${host.health?.result === 'passed' ? ' and passed its health check' : ''}. Check it, then activate or roll back.`}
      actions={
        <>
          <Button size="sm" onClick={props.refresh}>
            Refresh
          </Button>
          <ActivateButton activate={props.activate} busy={props.busy} />
        </>
      }
    >
      <ul className="upgrade-blockers" aria-label="Upgrade details">
        <Row title={host.health ? `Health check ${host.health.result}` : 'Health check not recorded'} open>
          {host.health ? <HealthChecks health={host.health} /> : <p>The host did not record a health check.</p>}
        </Row>
        <Row title="Backup" open>
          <p>The sealed backup of the previous release:</p>
          <Command text={host.backupPath} />
        </Row>
        <Row title="Roll back instead">
          <p>Before activation only, with the services stopped, on the host:</p>
          <Command text={command('rollback')} />
        </Row>
      </ul>
    </UpgradePanel>
  );
}

function ActivatedWithHealth({ host }: { host: UpgradeHostRecord }) {
  return (
    <UpgradePanel
      tone="info"
      title="Activated"
      summary={`${releasePath(host)}: new work is open on this release. Setup records the activation on the host the next time the services start.`}
    >
      {host.health && (
        <ul className="upgrade-blockers" aria-label="Upgrade details">
          <Row title={`Health check ${host.health.result}`}>
            <HealthChecks health={host.health} />
          </Row>
        </ul>
      )}
    </UpgradePanel>
  );
}

/** Rolled back: previous release restored, why, the failed check, the pause lifted, and the images to restore. */
function RolledBack({ host }: { host: UpgradeHostRecord }) {
  return (
    <UpgradePanel
      tone="info"
      title="Previous release restored from the backup"
      summary={`${rollbackReason(host)} The pause is lifted; ${host.from ?? 'the previous release'}’s data is back as it was before the upgrade.`}
    >
      <ul className="upgrade-blockers" aria-label="Rollback details">
        <Row title="Start the previous release" open>
          <p>
            Rollback restores the data and the old image pins, but the installation directory still holds the new
            release’s Compose file, so Beetle refuses to start. Start the previous release from its file, on the host:
          </p>
          <Command text={RESTORE_COMMAND} />
          <p>
            A release file’s digests select exactly the old images, pulled again if Docker removed them. If it is still
            refused, the old images are gone: prepare the upgrade again.
          </p>
        </Row>
        <FailureChain host={host} />
        {host.health && host.health.result === 'failed' && (
          <Row title="Failed health check">
            <HealthChecks health={host.health} />
          </Row>
        )}
        <Row title="Details">
          <p>
            Operation {host.operationId} · {releasePath(host)} · cause {host.cause ?? 'none'}
            {historyCodes(host)}
          </p>
          <Command text={host.backupPath} />
        </Row>
      </ul>
    </UpgradePanel>
  );
}

/** Recovery required: the failed step, the cause and the fix-forward command on the host. */
function RecoveryRequired({ host, refresh }: { host: UpgradeHostRecord; refresh: () => void }) {
  return (
    <UpgradePanel
      tone="danger"
      title="The upgrade needs recovery on the host"
      summary={`${stepText(host.failedStep)} failed. ${causeText(host.cause)}`}
      actions={
        <Button size="sm" onClick={refresh}>
          Refresh
        </Button>
      }
    >
      <ul className="upgrade-blockers" aria-label="Recovery details">
        <FailureChain host={host} />
        <Row title="Fix forward" open>
          <p>
            Fix the cause, then run the step again on the host. Keep the installation directory and the backup as they
            are.
          </p>
          <Command text={fixForwardCommand(host.failedStep)} />
        </Row>
        <Row title="Details">
          <p>
            Operation {host.operationId} · {releasePath(host)} · step {host.failedStep ?? 'none'} · cause{' '}
            {host.cause ?? 'none'}
            {historyCodes(host)}
          </p>
          <Command text={host.backupPath} />
        </Row>
      </ul>
    </UpgradePanel>
  );
}

/**
 * The host record's panel for this status (`hostView`), else the phase's own panel. A
 * rollback is reported above the open phase's controls, which stay usable.
 */
export function HostPanel(props: {
  status: UpgradeStatus;
  activate: () => void;
  busy: boolean;
  refresh: () => void;
  fallback: ReactNode;
}) {
  const host = props.status.host;
  const view = hostView(props.status);
  if (!host || !view) return <>{props.fallback}</>;
  if (view === 'awaiting_activation')
    return <AwaitingActivation host={host} activate={props.activate} busy={props.busy} refresh={props.refresh} />;
  if (view === 'activated') return <ActivatedWithHealth host={host} />;
  if (view === 'recovery_required') return <RecoveryRequired host={host} refresh={props.refresh} />;
  return (
    <>
      <RolledBack host={host} />
      {props.fallback}
    </>
  );
}
