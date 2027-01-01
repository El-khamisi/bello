---
name: start-feature
description: Use before the first edit of a new feature or fix when the user wants it in its own worktree, when starting a feature or fix branch, or when asked to set up, run or test work in a separate git worktree, or to start, restart, stop or reset the app of one. Creates a worktree with its own ports, services and data from the project's .bello.json, then moves the session into it.
---

# Start a feature in its own worktree

The tool is `python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py"`, called `worktrees.py` below. Run it from inside the project.

## 1. Check where you are

```bash
git worktree list
worktrees.py settings
```

- **Already in a worktree for this work:** use it. Don't create another.
- **No `.bello.json` in the main checkout:** `new` still makes a plain worktree. If the project has a server or a database, offer to run the `bello:setup` skill first.

- **Uncommitted changes in the main checkout** (`git status --short`): a worktree starts from the last commit, so it won't have them. If the worktree needs them, such as `.bello.json`'s Compose changes, ask to commit those files first. If they are the start of this feature, offer to move them: `git stash push -- <files>`, create the worktree, then `git stash pop` inside it. Leave anything else alone.

## 2. Create it

Pick a short kebab-case branch name. Ask only if the request doesn't make one clear.

```bash
worktrees.py new <branch> [base]
```

An existing branch is checked out instead of created. Setup can take minutes, so run it in the background and check that it ended with `ready:`.

- **"not allowed yet":** the project's commands need the user's permission. Ask them to read the commands and press Allow, above the prompt or in `/worktrees`. Never run `worktrees.py trust` yourself.
- **"start" or "setup" failed:** fix the cause, then run `worktrees.py setup <branch>`.

## 3. Move the session into it

Call `EnterWorktree` with the worktree's path before touching any code. Claude Code may ask the user to approve this. If you can't switch, use absolute paths and `cd <worktree> && ...` for every command.

Tell the user the path and the ports.

## 4. Run the app

If `settings` shows a `serve` command, use these instead of starting the server yourself, so that `/services` knows about it:

```bash
worktrees.py serve <branch>   # start, or restart
worktrees.py stop <branch>    # nothing is removed
worktrees.py log <branch>     # the last lines it printed
worktrees.py reset <branch>   # deletes the worktree's data, then sets it up again
```

`serve` returns once the app listens; `"state": "starting"` means it hasn't yet after 90 seconds, so look at the log. Give the user the link. Before `reset`, say that it deletes this worktree's database and uploads, and get a yes, unless they asked for exactly that.

**"adopt it first":** bello didn't make this worktree. `worktrees.py adopt <branch>` only looks, and prints what adopting would mean. Show the user its `teardown` and `volumes`, and say that Clean up and reset will then delete that data. On a yes, run it again with `--seen <digest>`. If it refuses, tell the user why. Don't edit the env file to get past it, unless the user agrees that the worktree should get its own ports and data.

## 5. Finish

When the work is approved or ready to merge, use the `finish-feature` skill.
