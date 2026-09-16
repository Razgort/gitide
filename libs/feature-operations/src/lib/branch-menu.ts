import type { Ref } from '@gitide/ipc';
import type { MenuItem } from '@gitide/ui';
import type { GitActions } from './git-actions';

export interface BranchMenuContext {
  readonly actions: GitActions;
  /** The branch currently checked out, or null when HEAD is detached. */
  readonly currentBranch: string | null;
  /** Used to populate the upstream picker. */
  readonly remoteBranches: readonly Ref[];
  /** Offered only where a graph is on screen to narrow. */
  readonly onShowOnly?: (ref: Ref) => void;
}

/**
 * The actions available on a branch.
 *
 * Shared by the sidebar and the graph badges rather than written twice: the
 * two would drift, and a menu that offers different things depending on where
 * you right-clicked is worse than either version.
 */
export function branchMenuItems(ref: Ref, context: BranchMenuContext): (MenuItem | false)[] {
  const { actions, currentBranch, remoteBranches } = context;
  const isRemote = ref.kind === 'remoteBranch';
  const target = currentBranch ?? 'HEAD';
  // Merging or rebasing a branch onto itself is not a thing.
  const otherBranch = !ref.isHead && ref.shortName !== currentBranch;

  return [
    {
      label: ref.isHead ? 'Already checked out' : `Check out ${ref.shortName}`,
      disabled: ref.isHead,
      run: () => actions.checkoutBranch(ref),
    },
    Boolean(context.onShowOnly) && {
      label: 'Show only this branch',
      run: () => context.onShowOnly?.(ref),
    },
    { separator: true, label: '' },

    {
      label: `Merge ${ref.shortName} into ${target}`,
      disabled: !otherBranch || !currentBranch,
      hint: otherBranch ? undefined : 'You are on this branch.',
      run: () => actions.merge(ref.shortName),
    },
    {
      label: `Rebase ${target} onto ${ref.shortName}`,
      disabled: !otherBranch || !currentBranch,
      hint: otherBranch ? undefined : 'You are on this branch.',
      run: () => actions.rebase(null, ref.shortName),
    },
    { separator: true, label: '' },

    {
      label: 'Create a branch here…',
      run: () => actions.createBranch(ref.shortName, ref.shortName),
    },
    { label: 'Create a tag here…', run: () => actions.createTag(ref.oid, ref.shortName) },
    {
      label: `Reset ${target} to here…`,
      disabled: !currentBranch,
      destructive: true,
      run: () => actions.reset(ref.oid, ref.shortName),
    },
    { separator: true, label: '' },

    !isRemote && { label: 'Rename…', run: () => actions.renameBranch(ref) },
    !isRemote && {
      label: 'Set upstream…',
      run: () => actions.setUpstream(ref, remoteBranches),
    },
    !isRemote && {
      label: 'Delete…',
      disabled: ref.isHead,
      hint: ref.isHead ? 'You cannot delete the branch you are on.' : undefined,
      destructive: true,
      run: () => actions.deleteBranch(ref),
    },
    isRemote && {
      label: 'Delete on the remote…',
      destructive: true,
      run: () => actions.deleteRemoteBranch(ref),
    },
  ];
}

/** The actions available on a tag. */
export function tagMenuItems(ref: Ref, actions: GitActions): (MenuItem | false)[] {
  return [
    {
      label: 'Check out this tag',
      run: () => actions.checkoutCommit(ref.peeledOid ?? ref.oid),
    },
    {
      label: 'Create a branch here…',
      run: () => actions.createBranch(ref.shortName, ref.shortName),
    },
    { separator: true, label: '' },
    { label: 'Delete tag…', destructive: true, run: () => actions.deleteTag(ref) },
  ];
}
