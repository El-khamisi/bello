---
name: finish-feature
description: Use when a feature or fix branch is approved, done or ready to merge, when the user says it was merged, or when they ask to close, wrap up, finish or clean it up. Reviews the branch, tidies its commits, offers to open a pull or merge request on GitHub or GitLab, then removes the worktree.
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

Give the `bello:branch-finalizer` agent the same details, and say whether the user agreed to rewrite pushed commits. Tell the user the new log and what it did with the backup branch: deleted, with the command that restores it, or kept, and why. If it stopped, say why.

## 4. Offer the next step, and wait for a yes

Say in a line or two that the branch is ready: its commits and the result of the check. If the check failed or a blocker is open, say that instead and don't make the offer.

Then ask one question, with `AskUserQuestion` if you have it. It depends on `forge`:

- **github:** "Push it and open a pull request on GitHub?"
- **gitlab:** "Push it and open a merge request on GitLab?"
- **none:** "Merge it into `<base>` here?"

Always give "not now" as a choice. If the user has already asked for exactly this step, don't ask again. If they said not to push or merge, don't offer it.

Before offering github or gitlab, find out, only by reading:

- **Is the tool ready?** Run `worktrees.py tools`. If `gh` or `glab` isn't installed, offer to install it with the package manager the computer already has, showing the command, and wait for a yes. If it needs a password, or the tool isn't `ready`, give the user the command to run (`gh auth login`, or `glab auth login --hostname <host>`). Until then, offer to push only.
- **Is there an open request already?** `gh pr list --head <branch>`, or `glab mr list --source-branch <branch>`. If so, offer to push to it and give its link.
- **Does pushing do more than push?** If the project's CI deploys branches, say so in the question.

On a yes:

- **github:** `git push -u <remote> <branch>`, then `gh pr create --base <base>` with a title and a body.
- **gitlab:** `git push -u <remote> <branch>`, then `glab mr create --target-branch <base>` with a title and a description.
- **none:** in the main checkout, `git merge --no-ff <branch>`, then run the check.

Follow the project's request template if it has one. After a rewrite, push with `--force-with-lease`, never `--force`. A yes to opening a request is not a yes to merging it.

Give the user the link, and tell them to say "it's merged, clean it up" once it is.

## 5. Clean up, only when the user says to

Removing a worktree deletes its folder and, through `teardown`, its database and uploads. Say so and get a yes first. The user can also do this from `/worktrees`.

1. Leave the worktree with `ExitWorktree`, keeping it. A session can't remove the folder it is in.
2. From the main checkout, run `worktrees.py rm <branch>`.
3. Tell the user what it reports: whether the branch was kept and the base updated.

If bello didn't make the worktree, its database and uploads are left behind. To delete those too, adopt it before removing it, as the `start-feature` skill describes.

It refuses if there is uncommitted work or if it can't confirm the merge. Don't work around a refusal: no `git worktree remove --force`, and `--unmerged` only if the user, told that the work isn't known to be merged, still wants it gone.
