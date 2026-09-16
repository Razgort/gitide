import { Service, inject } from '@angular/core';
import type { Commit, MergeMode, Ref, ResetMode, StashEntry } from '@gitide/ipc';
import { RepoStore } from '@gitide/state';
import { ConfirmService, PromptService, ToastService } from '@gitide/ui';
import { OperationsStore } from './operations-store';

/**
 * The user-facing actions, each one prompt plus one operation.
 *
 * Kept apart from [`OperationsStore`], which only talks to the backend: this
 * is where the questions get asked and the destructive ones get confirmed, so
 * a menu entry is a single call.
 */
@Service()
export class GitActions {
  private readonly operations = inject(OperationsStore);
  private readonly repos = inject(RepoStore);
  private readonly prompt = inject(PromptService);
  private readonly confirm = inject(ConfirmService);
  private readonly toasts = inject(ToastService);

  // ------------------------------------------------------------- branches

  async checkoutBranch(ref: Ref): Promise<void> {
    if (ref.worktreePath) {
      this.toasts.warning(`${ref.shortName} is checked out in ${ref.worktreePath}.`);
      return;
    }
    const target =
      ref.kind === 'remoteBranch'
        ? ({ kind: 'remoteBranch', name: ref.shortName } as const)
        : ({ kind: 'branch', name: ref.shortName } as const);

    // Try without touching local work first; only offer to stash if git
    // refuses, so a clean switch never asks a pointless question.
    if (await this.operations.checkout(target, false)) return;

    const stash = await this.confirm.ask({
      title: 'Stash your changes and switch?',
      message:
        'Local changes would be overwritten by this switch. They can be stashed and restored on the new branch.',
      confirmLabel: 'Stash and switch',
    });
    if (stash) await this.operations.checkout(target, true);
  }

  async checkoutCommit(oid: string): Promise<void> {
    const confirmed = await this.confirm.ask({
      title: 'Check out this commit?',
      message:
        'HEAD will be detached: new commits will not belong to any branch until you create one.',
      confirmLabel: 'Detach HEAD',
    });
    if (confirmed) await this.operations.checkout({ kind: 'detach', oid }, false);
  }

  async createBranch(startPoint: string | null, startLabel?: string): Promise<void> {
    const values = await this.prompt.ask({
      title: 'New branch',
      message: startLabel ? `Starting from ${startLabel}.` : null,
      fields: [
        {
          name: 'name',
          label: 'Branch name',
          placeholder: 'feature/something',
          validate: validateBranchName,
        },
        { name: 'checkout', label: 'Check it out', kind: 'checkbox', value: true },
      ],
      confirmLabel: 'Create',
    });
    if (!values) return;
    await this.operations.createBranch(
      String(values['name']).trim(),
      startPoint,
      values['checkout'] === true,
    );
  }

  async renameBranch(ref: Ref): Promise<void> {
    const values = await this.prompt.ask({
      title: `Rename ${ref.shortName}`,
      fields: [
        {
          name: 'name',
          label: 'New name',
          value: ref.shortName,
          validate: validateBranchName,
        },
      ],
      confirmLabel: 'Rename',
    });
    if (!values) return;
    await this.operations.renameBranch(ref.shortName, String(values['name']).trim());
  }

  async deleteBranch(ref: Ref): Promise<void> {
    if (ref.isHead) {
      this.toasts.warning('You cannot delete the branch you are on.');
      return;
    }
    const confirmed = await this.confirm.ask({
      title: `Delete ${ref.shortName}?`,
      message: 'Only the branch label is removed; its commits stay until git garbage-collects them.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!confirmed) return;

    // Git refuses to delete unmerged work, which is a question worth asking
    // rather than a failure worth reporting.
    if (await this.operations.deleteBranch(ref.shortName, false)) return;

    const force = await this.confirm.ask({
      title: `${ref.shortName} is not fully merged`,
      message: 'Its commits are not reachable from any other branch. Deleting it loses them.',
      confirmLabel: 'Delete anyway',
      destructive: true,
    });
    if (force) await this.operations.deleteBranch(ref.shortName, true);
  }

  async setUpstream(ref: Ref, remoteBranches: readonly Ref[]): Promise<void> {
    const options = [
      { value: '', label: 'No upstream' },
      ...remoteBranches.map((r) => ({ value: r.shortName, label: r.shortName })),
    ];
    const values = await this.prompt.ask({
      title: `Upstream of ${ref.shortName}`,
      fields: [
        {
          name: 'upstream',
          label: 'Track',
          kind: 'select',
          value: ref.upstream?.fullName.replace('refs/remotes/', '') ?? '',
          options,
        },
      ],
      confirmLabel: 'Set',
    });
    if (!values) return;
    const upstream = String(values['upstream']);
    await this.operations.setUpstream(ref.shortName, upstream === '' ? null : upstream);
  }

  async createTag(oid: string | null, label?: string): Promise<void> {
    const values = await this.prompt.ask({
      title: 'New tag',
      message: label ? `On ${label}.` : null,
      fields: [
        { name: 'name', label: 'Tag name', placeholder: 'v1.0.0', validate: validateBranchName },
        {
          name: 'message',
          label: 'Message',
          kind: 'textarea',
          hint: 'A message makes it an annotated tag, which can be signed.',
        },
      ],
      confirmLabel: 'Create',
    });
    if (!values) return;
    const message = String(values['message']).trim();
    await this.operations.createTag(String(values['name']).trim(), oid, message || null);
  }

  async deleteTag(ref: Ref): Promise<void> {
    const confirmed = await this.confirm.ask({
      title: `Delete tag ${ref.shortName}?`,
      message: 'The tag is removed locally. Any remote still carrying it is unaffected.',
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (confirmed) await this.operations.deleteTag(ref.shortName);
  }

  // -------------------------------------------------------------- history

  async merge(source: string): Promise<void> {
    const current = this.repos.headLabel() ?? 'the current branch';
    const values = await this.prompt.ask({
      title: `Merge ${source} into ${current}`,
      fields: [
        {
          name: 'mode',
          label: 'How',
          kind: 'select',
          value: 'default',
          options: [
            { value: 'default', label: 'Fast-forward when possible' },
            { value: 'noFf', label: 'Always create a merge commit' },
            { value: 'ffOnly', label: 'Only if it fast-forwards' },
            { value: 'squash', label: 'Squash, without committing' },
          ],
        },
      ],
      confirmLabel: 'Merge',
    });
    if (!values) return;
    await this.operations.merge(source, String(values['mode']) as MergeMode);
  }

  async rebase(branch: string | null, onto: string): Promise<void> {
    const what = branch ?? this.repos.headLabel() ?? 'the current branch';
    const confirmed = await this.confirm.ask({
      title: `Rebase ${what} onto ${onto}?`,
      message:
        'The commits are replayed on top of the target, which rewrites them. If they have been pushed, anyone who pulled them will have to reconcile.',
      confirmLabel: 'Rebase',
    });
    if (confirmed) await this.operations.rebase(branch, onto);
  }

  async cherryPick(commit: Commit): Promise<void> {
    const confirmed = await this.confirm.ask({
      title: 'Cherry-pick this commit?',
      message: `${commit.subject}\n\nA copy of it is applied on top of the current branch.`,
      confirmLabel: 'Cherry-pick',
    });
    if (confirmed) await this.operations.cherryPick([commit.oid]);
  }

  async revert(commit: Commit): Promise<void> {
    const isMerge = commit.parents.length > 1;
    const confirmed = await this.confirm.ask({
      title: 'Revert this commit?',
      message: isMerge
        ? `${commit.subject}\n\nThis is a merge; it will be reverted keeping the first parent's side.`
        : `${commit.subject}\n\nA new commit undoing these changes is created.`,
      confirmLabel: 'Revert',
    });
    if (confirmed) await this.operations.revert([commit.oid], isMerge ? 1 : null);
  }

  async reset(oid: string, label: string): Promise<void> {
    const values = await this.prompt.ask({
      title: `Reset ${this.repos.headLabel() ?? 'HEAD'} to ${label}`,
      fields: [
        {
          name: 'mode',
          label: 'How far',
          kind: 'select',
          value: 'mixed',
          options: [
            { value: 'soft', label: 'Soft — keep the index and the working tree' },
            { value: 'mixed', label: 'Mixed — keep the working tree, clear the index' },
            { value: 'hard', label: 'Hard — discard everything uncommitted' },
          ],
        },
      ],
      confirmLabel: 'Reset',
    });
    if (!values) return;

    const mode = String(values['mode']) as ResetMode;
    // A hard reset is the one action here that destroys work no git command
    // can bring back, so it gets its own confirmation.
    if (mode === 'hard') {
      const confirmed = await this.confirm.ask({
        title: 'Discard all uncommitted work?',
        message:
          'A hard reset rewrites the working tree. Anything not committed is lost and cannot be recovered.',
        confirmLabel: 'Discard and reset',
        destructive: true,
      });
      if (!confirmed) return;
    }
    await this.operations.reset(oid, mode);
  }

  // --------------------------------------------------------------- remote

  async push(force = false): Promise<void> {
    const branch = this.repos.headLabel();
    if (!branch || this.repos.isDetached()) {
      this.toasts.warning('HEAD is detached; there is no branch to push.');
      return;
    }
    await this.operations.push({
      remote: 'origin',
      source: branch,
      setUpstream: true,
      forceWithLease: force,
    });
  }

  async forcePush(): Promise<void> {
    const confirmed = await this.confirm.ask({
      title: 'Force push?',
      message:
        'The remote branch is overwritten, but only if it is still where it was when you last fetched. If someone else has pushed since, the push is refused rather than losing their work.',
      confirmLabel: 'Force push',
      destructive: true,
    });
    if (confirmed) await this.push(true);
  }

  async deleteRemoteBranch(ref: Ref): Promise<void> {
    const remote = ref.remote ?? 'origin';
    const branch = ref.shortName.startsWith(`${remote}/`)
      ? ref.shortName.slice(remote.length + 1)
      : ref.shortName;

    const confirmed = await this.confirm.ask({
      title: `Delete ${branch} on ${remote}?`,
      message: 'The branch is removed from the remote. Everyone else will see it disappear.',
      confirmLabel: 'Delete remote branch',
      destructive: true,
    });
    if (confirmed) {
      await this.operations.push({ remote, source: branch, delete: true });
    }
  }

  // ---------------------------------------------------------------- stash

  async stash(): Promise<void> {
    const values = await this.prompt.ask({
      title: 'Stash changes',
      fields: [
        { name: 'message', label: 'Message', placeholder: 'What you were doing' },
        {
          name: 'untracked',
          label: 'Include untracked files',
          kind: 'checkbox',
          value: true,
        },
        { name: 'keepIndex', label: 'Keep the staged changes staged', kind: 'checkbox' },
      ],
      confirmLabel: 'Stash',
    });
    if (!values) return;
    await this.operations.stashPush({
      message: String(values['message']).trim() || null,
      includeUntracked: values['untracked'] === true,
      keepIndex: values['keepIndex'] === true,
    });
  }

  async applyStash(stash: StashEntry, pop: boolean): Promise<void> {
    await this.operations.stashApply(stash.oid, pop);
  }

  async dropStash(stash: StashEntry): Promise<void> {
    const confirmed = await this.confirm.ask({
      title: 'Drop this stash?',
      message: `${stash.message}\n\nThe stashed changes are lost.`,
      confirmLabel: 'Drop',
      destructive: true,
    });
    if (confirmed) await this.operations.stashDrop(stash.oid);
  }
}

/** The rules git itself applies to a ref name, checked before we run it. */
export function validateBranchName(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return 'A name is required.';
  if (trimmed.startsWith('-') || trimmed.startsWith('/')) return 'It cannot start with - or /.';
  if (trimmed.endsWith('/') || trimmed.endsWith('.')) return 'It cannot end with / or a dot.';
  if (trimmed.endsWith('.lock')) return 'It cannot end with .lock.';
  if (trimmed.includes('..')) return 'It cannot contain two dots in a row.';
  if (trimmed.includes('//')) return 'It cannot contain two slashes in a row.';
  if (trimmed.includes('@{')) return 'It cannot contain @{.';
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(trimmed)) {
    return 'It cannot contain spaces or any of ~ ^ : ? * [ \\.';
  }
  return null;
}
