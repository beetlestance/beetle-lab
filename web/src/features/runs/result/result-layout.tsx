import type { EngineResult } from '@beetle/contracts';
import type { Run } from '@beetle/contracts/api';
import type { ReactNode } from 'react';
import { PhoneDisclosure } from './PhoneDisclosure.js';
import { useWriteLocked } from '../../../app/access.js';
import { RunNote, useResultNote } from './RunNote.js';

export function useResultLayout({
  run,
  engine,
  phone,
  readOnly,
  phaseView,
}: {
  run: Run;
  engine: EngineResult | null;
  phone: boolean;
  readOnly: boolean;
  phaseView: boolean;
}) {
  const incomplete = run.reason === 'artifact_incomplete';
  const nativeLayout = incomplete && !!engine?.nativeOverview;
  const recordedTarget = engine?.artifacts.some((artifact) => artifact.kind === 'target-runtime') === true;
  // Incomplete results show Target runtime only when its report was published (or by phase).
  const showTarget = phaseView || !nativeLayout || recordedTarget;
  const state = useResultNote(run);
  const locked = useWriteLocked(run.scope.workspaceId);
  const note = (
    <PhoneDisclosure
      id="result-notes"
      title="Notes"
      description="One note per run"
      expanded={!phone && !incomplete}
      className="result-note-disclosure"
    >
      <RunNote state={state} readOnly={readOnly || locked} />
    </PhoneDisclosure>
  );
  const notes: Record<'beforeNote' | 'afterNote' | 'phoneNote', ReactNode> = {
    beforeNote: null,
    afterNote: null,
    phoneNote: null,
  };
  notes[phone ? 'phoneNote' : incomplete ? 'afterNote' : 'beforeNote'] = note;
  return { showTarget, recordedTarget, nativeLayout, ...notes };
}
