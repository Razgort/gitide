import type { Ref } from '@gitide/ipc';
import type { MenuItem } from '@gitide/ui';
import type { GitActions } from './git-actions';

/** What the branch was dropped on, already resolved. */
export type DropLanding =
  | { readonly kind: 'ref'; readonly ref: Ref }
  | { readonly kind: 'commit'; readonly oid: string; readonly label: string };

export interface DropMenuContext {
  readonly actions: GitActions;
  /** The branch currently checked out, or null when HEAD is detached. */
  readonly currentBranch: string | null;
}

/**
 * What dropping one branch onto another can mean.
 *
 * A menu rather than a fixed gesture: dragging A onto B is equally readable
 * as "rebase A onto B" and as "merge A into B", and guessing wrong is a
 * rewrite of someone's history. The menu opens where the pointer let go, so
 * the answer is one short move away.
 */
export function dropMenuItems(
  source: Ref,
  landing: DropLanding,
  context: DropMenuContext,
): (MenuItem | false)[] {
  const { actions, currentBranch } = context;
  const target = landing.kind === 'ref' ? landing.ref.shortName : landing.label;
  const onto = landing.kind === 'ref' ? landing.ref.shortName : landing.oid;

  // Only a local branch has a position of its own to move; a remote branch
  // belongs to the remote and a tag is meant to stay where it was put.
  const movable = source.kind === 'localBranch';
  const targetIsCurrent = landing.kind === 'ref' && landing.ref.shortName === currentBranch;

  return [
    {
      label: `Rebase ${source.shortName} onto ${target}`,
      disabled: !movable,
      hint: movable ? undefined : 'Only a local branch can be rebased.',
      run: () => actions.rebase(source.shortName, onto),
    },
    landing.kind === 'ref' && {
      label: `Merge ${source.shortName} into ${target}`,
      disabled: !targetIsCurrent,
      hint: targetIsCurrent ? undefined : `Check out ${target} first.`,
      run: () => actions.merge(source.shortName),
    },
    { separator: true, label: '' },
    {
      label: `Reset ${currentBranch ?? 'HEAD'} to ${target}`,
      disabled: currentBranch === null,
      destructive: true,
      run: () => actions.reset(onto, target),
    },
    {
      label: `Create a branch at ${target}…`,
      run: () => actions.createBranch(onto, target),
    },
  ];
}
