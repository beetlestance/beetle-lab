import type { Target } from './useDeletion.js';

export type Mode = 'delete' | 'retire';

export interface Copy {
  title: string;
  body: string;
  cancel: string;
  action: string;
  refused: string;
  /** Plain-words reason for a refusal, shown above whatever Beetle lets the page list. */
  refusedBody: string;
}

/** Board copy: Overlay / Delete workspace, Retire workspace, Retire organization, and the Refused / Blocked / Not empty titles. */
export function copyFor(target: Target, mode: Mode): Copy {
  const name = target.entity.name;
  if (target.kind === 'workspace' && mode === 'retire')
    return {
      title: `Retire ${name}?`,
      body: 'The workspace disappears from lists and search, and everything in it is removed: suites, runs and their results, pinned runs and runs with notes, and inputs. You cannot undo this.',
      cancel: 'Cancel',
      action: 'Retire workspace',
      refused: `${name} can’t be retired yet`,
      refusedBody: 'Finish or stop this work first, then try again.',
    };
  if (target.kind === 'workspace')
    return {
      title: `Delete ${name}?`,
      body: `${name} leaves every list and its name becomes free to reuse. Everything in it is removed, pinned runs and runs with notes included, and its storage is freed. You cannot undo this.`,
      cancel: 'Not now',
      action: `Delete ${name}`,
      refused: `${name} can't be deleted yet`,
      refusedBody: 'Work that is still running would lose its home. Let it finish or cancel it, then try again.',
    };
  if (target.kind === 'organization' && mode === 'retire')
    return {
      title: `Retire ${name}?`,
      body: `${name} disappears from the organization menu and search, and its address becomes free to reuse. Retire its workspaces first; an organization with active workspaces is refused. Retiring a workspace already removed its contents, so this frees nothing more. You cannot undo this.`,
      cancel: 'Cancel',
      action: 'Retire organization',
      refused: `${name} couldn’t be retired`,
      refusedBody: 'Beetle refused to retire it.',
    };
  if (target.kind === 'organization')
    return {
      title: `Delete ${name}?`,
      body: `${name} leaves every list and its address becomes free to reuse. Delete its workspaces first; an organization with active workspaces is refused. Retiring a workspace already removed its contents, so this frees nothing more.`,
      cancel: 'Not now',
      action: `Delete ${name}`,
      refused: `${name} couldn’t be deleted`,
      refusedBody: 'Beetle refused to delete it.',
    };
  if (target.kind === 'suite')
    return {
      title: `Delete ${name}?`,
      body: 'The suite and every saved revision are removed for good. Input files stay in the workspace. A suite that still has runs or script exports is refused. You cannot undo this.',
      cancel: 'Cancel',
      action: 'Delete suite',
      refused: `${name} can’t be deleted`,
      refusedBody:
        'It still has runs or script exports, which show what they were made from. Runs can be deleted, or are removed by the workspace’s retention; script exports are kept, so a suite that was exported stays.',
    };
  return {
    title: `Delete ${name}?`,
    body: 'Only an empty folder can be deleted. Deleting never removes suites or inputs for you.',
    cancel: 'Not now',
    action: `Delete ${name}`,
    refused: `${name} isn't empty`,
    refusedBody:
      'Only an empty folder can be deleted. Move or delete what is inside first; deleting never removes suites or inputs for you.',
  };
}
