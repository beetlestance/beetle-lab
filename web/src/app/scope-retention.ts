import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from './queries.js';
import { shellScope } from './navigation.js';

/**
 * Organization departure: entering another organization cancels and removes every query
 * of the one left (namespace reads and its settings levels), so nothing of it can render
 * or repaint there. Moving within one organization, or to pages outside any organization
 * (Engines, installation Settings, Docs), keeps its queries until GC so returning shows
 * them at once while they refresh. Session transitions retire the whole client.
 */
export function useScopeRetention(pathname: string) {
  const client = useQueryClient();
  const current = useRef<string | undefined>(undefined);
  const organizationId = shellScope(pathname).organizationId;
  useEffect(() => {
    if (!organizationId) return;
    const left = current.current;
    current.current = organizationId;
    if (left === undefined || left.toLowerCase() === organizationId.toLowerCase()) return;
    for (const queryKey of [queryKeys.organization(left), queryKeys.organizationSettings(left)]) {
      void client.cancelQueries({ queryKey });
      client.removeQueries({ queryKey });
    }
  }, [client, organizationId]);
}
