import { useState } from 'react';
import type { Suite, WorkspaceScope } from '@beetle/contracts/api';
import { Button } from '../../components/Button.js';
import { Dialog } from '../../components/Dialog.js';
import { Select } from '../../components/Fields.js';
import { QueryState } from '../../components/QueryState.js';
import { environmentsOf, typeText, useWorkspaceEnvironments } from '../environments/useEnvironments.js';
import { CombineResult } from './CombineResult.js';
import './suite-combine.css';

/** Which environment each copy stands for, then what combining them would do. */
export function CombineDialog({ suites, close }: { suites: readonly Suite[]; close: () => void }) {
  const scope = suites[0]!.scope as WorkspaceScope;
  const query = useWorkspaceEnvironments(scope);
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const ids = suites.map((suite) => chosen[suite.id] ?? '');
  const ready = ids.every(Boolean) && new Set(ids).size === ids.length;
  return (
    <Dialog
      className="combine-dialog"
      title="Combine suites"
      description="Makes one suite that runs in each environment exactly what that environment's copy runs. Nothing is saved until you choose to."
      onClose={close}
      actions={
        <Button variant="text" onClick={close}>
          Close
        </Button>
      }
    >
      <QueryState query={query}>
        {(data) => {
          const environments = environmentsOf(data.items);
          return environments.length < suites.length ? (
            <p>
              Each copy needs its own environment. This organisation has {environments.length}; one of its Admins adds
              them under Environments.
            </p>
          ) : (
            <fieldset className="combine-sources">
              <legend>The environment each suite stands for</legend>
              {suites.map((suite, index) => (
                <Select
                  key={suite.id}
                  label={index === 0 ? `${suite.name} (first: its ids are kept)` : suite.name}
                  value={chosen[suite.id] ?? ''}
                  placeholder="Choose an environment"
                  onChange={(event) => setChosen({ ...chosen, [suite.id]: event.target.value })}
                >
                  {environments.map((item) => (
                    <option
                      key={item.id}
                      value={item.id}
                      disabled={ids.includes(item.id) && chosen[suite.id] !== item.id}
                    >
                      {item.name} ({typeText[item.type]})
                    </option>
                  ))}
                </Select>
              ))}
            </fieldset>
          );
        }}
      </QueryState>
      {ready && (
        <CombineResult
          scope={scope}
          sources={suites.map((suite, index) => ({ suiteId: suite.id, environmentId: ids[index]! }))}
          environments={environmentsOf(query.data?.items)}
        />
      )}
    </Dialog>
  );
}
