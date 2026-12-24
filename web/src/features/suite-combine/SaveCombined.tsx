import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { CombineProposal, SuiteCombination } from '@beetle/contracts/api';
import { errorMessage } from '../../app/api.js';
import { queryKeys } from '../../app/queries.js';
import { routes } from '../../app/routes.js';
import { Button } from '../../components/Button.js';
import { TextInput } from '../../components/Fields.js';
import { useSaveCombined } from './useSaveCombined.js';
import type { Save } from './useSaveCombined.js';

/** Saves the proposal as the first suite's next revision, or as a new suite, and opens the result. */
export function SaveCombined({
  combination,
  proposal,
  recombine,
}: {
  combination: SuiteCombination;
  proposal: CombineProposal;
  recombine: () => unknown;
}) {
  const [name, setName] = useState('');
  const client = useQueryClient();
  const navigate = useNavigate();
  const { organizationId, workspaceId } = combination.scope;
  const base = combination.sources[0]!;
  const open = async (suiteId: string) => {
    await client.invalidateQueries({ queryKey: queryKeys.suites(organizationId, workspaceId) });
    await client.invalidateQueries({ queryKey: queryKeys.folders(organizationId, workspaceId) });
    void navigate(routes.suite(organizationId, workspaceId, suiteId));
  };
  const write = useSaveCombined(combination, proposal, open);
  const save = (fresh: string | null): Save => ({
    name: fresh,
    createId: crypto.randomUUID(),
    saveId: crypto.randomUUID(),
  });
  return (
    <section className="combine-save" aria-label="Save the combined suite">
      <p>
        The other suites and their run history stay as they are. Beetle does not delete suites one at a time, so rename
        or move the copies you no longer need.
      </p>
      <Button
        variant="primary"
        disabled={write.locked}
        loading={write.pending}
        loadingLabel="Saving…"
        onClick={() => void write.submit(save(null))}
      >
        Save to {base.suiteName}
      </Button>
      <form
        className="combine-new"
        onSubmit={(event) => {
          event.preventDefault();
          void write.submit(save(name.trim()));
        }}
      >
        <TextInput
          label="Or save as a new suite named"
          required
          maxLength={128}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" disabled={write.locked || !name.trim()}>
          Save as new suite
        </Button>
      </form>
      <Failure write={write} recombine={recombine} />
    </section>
  );
}
function Failure({ write, recombine }: { write: ReturnType<typeof useSaveCombined>; recombine: () => unknown }) {
  if (!write.failure) return null;
  return (
    <div className="notice error" role="alert">
      <p>{errorMessage(write.failure)}</p>
      {write.unknown && <Button onClick={write.replay}>Retry identical request</Button>}
      {write.failure.protocol?.code === 'conflict' && (
        <>
          <p>
            The first suite may have changed since these differences were read, or the name is taken. Compare again
            before saving.
          </p>
          <Button
            onClick={() => {
              write.newIntent();
              recombine();
            }}
          >
            Compare again
          </Button>
        </>
      )}
    </div>
  );
}
