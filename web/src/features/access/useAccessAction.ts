import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ApiClientResult } from '@beetle/contracts/api';
import { ApiFailure, readResult } from '../../app/api.js';

/**
 * One write against the access API: busy while it runs, the server's own words when it is
 * refused, and the listed reads refreshed once it succeeded. Resolves to whether it worked.
 */
export function useAccessAction(refresh: readonly (readonly unknown[])[]) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const run = async (call: () => Promise<ApiClientResult<unknown>>): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      await readResult(call());
      await Promise.all(refresh.map((queryKey) => client.invalidateQueries({ queryKey })));
      return true;
    } catch (error) {
      setFailure(error instanceof ApiFailure ? error.message : 'The change was not saved. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, failure, run, clear: () => setFailure(null) };
}
