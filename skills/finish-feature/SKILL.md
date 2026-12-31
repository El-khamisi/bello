---
name: finish-feature
description: Use when a feature or fix branch is approved, done or ready to merge, when the user says it was merged, or when they ask to close, wrap up, finish or clean it up. Reviews the branch, tidies its commits, opens or merges the request only when told to, then removes the worktree.
---

# Finish a feature branch

The tool is `python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py"`, called `worktrees.py` below. `worktrees.py settings` gives the project's `base`, its `check` command and its `forge` (github, gitlab or none). If the project has its own skill or rules for finishing a branch, follow those instead.

If the user says the branch is already merged, go to step 5.

## 1. Get the branch ready

Work in the branch's worktree.

- **Uncommitted changes:** ask before committing them.
- **Behind the base:** fetch, then ask before rebasing.
- **Already pushed:** tidying commits rewrites them and then needs a force-push. Ask now.

## 2. Review

Give the `bello:feature-reviewer` agent the branch, the base, the worktree path and the `check` command. Then tell the user the verdict and the findings, most severe first.

- **Blockers and majors:** fix each in its own commit, run the check, and have the result reviewed again.
- **Minors:** ask which to fix.

## 3. Tidy the commits

Give the `bello:branch-finalizer` agent the same details, and say whether the user agreed to rewrite pushed commits. Tell the user the new log and the backup branch's name. If it stopped, say why.

## 4. Merge or open a request, only when the user says to

- **github:** `git push -u <remote> <branch>`, then `gh pr create`.
- **gitlab:** `git push -u <remote> <branch>`, then `glab mr create`.
- **none:** in the main checkout, `git merge --no-ff <branch>`, then run the check.

After a rewrite, push with `--force-with-lease`, never `--force`.

## 5. Clean up, only when the user says to

Removing a worktree deletes its folder and, through `teardown`, its database and uploads. Say so and get a yes first. The user can also do this from `/worktrees`.

1. Leave the worktree with `ExitWorktree`, keeping it. A session can't remove the folder it is in.
2. From the main checkout, run `worktrees.py rm <branch>`.
3. Tell the user what it reports: whether the branch was kept and the base updated.

It refuses if there is uncommitted work or if it can't confirm the merge. Don't work around a refusal: no `git worktree remove --force`, and `--unmerged` only if the user, told that the work isn't known to be merged, still wants it gone.
