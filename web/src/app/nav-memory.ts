import { createContext, useContext, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { navMemoryKeys } from './navigation.js';
import type { Recall, ShellScope } from './navigation.js';

/** Remembered locations, in memory for one App (one session); never in browser storage. */
export type NavMemory = { recall: Recall; remember(keys: readonly string[], location: string): void };

const limit = 200;

export function createNavMemory(): NavMemory {
  const locations = new Map<string, string>();
  return {
    recall: (key) => locations.get(key),
    remember(keys, location) {
      for (const key of keys) {
        locations.delete(key);
        locations.set(key, location);
      }
      // Bounded: the least recently remembered keys go first.
      for (const key of locations.keys()) {
        if (locations.size <= limit) break;
        locations.delete(key);
      }
    },
  };
}

export const NavMemoryContext = createContext<NavMemory>(createNavMemory());
export const useNavMemory = () => useContext(NavMemoryContext);

/** Remembers each visited location under its header item and workspace section. */
export function useRememberLocation(rememberedScope: ShellScope) {
  const memory = useNavMemory();
  const { pathname, search } = useLocation();
  const organizationId = rememberedScope.organizationId;
  useEffect(() => {
    memory.remember(navMemoryKeys(pathname, organizationId ? { organizationId } : {}), pathname + search);
  }, [memory, pathname, search, organizationId]);
}
