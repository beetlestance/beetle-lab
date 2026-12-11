import { useSearchParams } from 'react-router-dom';
import { readSuitePage, suitePageSearch } from '../../app/routes.js';
import type { SuitePage } from '../../app/routes.js';

/**
 * The suite page's tab, editor view, open request and Start run flag, read from
 * and written to the URL (routes.suitePage). Dialog changes replace the entry; tab
 * and editor view changes push one (`push`), so back and forward move between them.
 */
export function useSuitePage() {
  const [search, setSearch] = useSearchParams();
  const update = (changes: SuitePage, options: { push?: boolean } = {}) =>
    setSearch((current) => suitePageSearch(changes, current), { replace: !options.push });
  return { page: readSuitePage(search), update };
}
