import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClientResult } from '@beetle/contracts/api';
import { ApiFailure, readResult } from '../../app/api.js';

/**
 * One write against the access API: busy while it runs, the server's own words when it is
 * refused, and the listed reads refreshed once it succeeded. Resolves to whether it worked.
 * With `missing`, someone or something not found is told in those words.
 * With `conflict`, a change made elsewhere meanwhile shows those words and refreshes the reads too.
 */
export function useAccessAction(
  refresh: readonly (readonly unknown[])[],
  words: { conflict?: string; missing?: string } = {},
) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const refreshAll = () => Promise.all(refresh.map((queryKey) => client.invalidateQueries({ queryKey })));
  const run = async (call: () => Promise<ApiClientResult<unknown>>): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      await readResult(call());
      await refreshAll();
      return true;
    } catch (error) {
      const code = error instanceof ApiFailure ? error.failure.protocol?.code : undefined;
      if (code === 'not_found' && words.missing) setFailure(words.missing);
      else if (code === 'conflict' && words.conflict) {
        setFailure(words.conflict);
        void refreshAll();
      } else setFailure(error instanceof ApiFailure ? error.message : 'The change was not saved. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, run, clear: () => setFailure(null) };
}
