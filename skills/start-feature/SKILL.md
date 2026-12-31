---
name: start-feature
description: Use when starting a new feature or fix branch, or when asked to set up, run or test work in a separate git worktree. Creates a worktree with its own ports, services and data from the project's .bello.json, then moves the session into it.
---

# Start a feature in its own worktree

The tool is `python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py"`, called `worktrees.py` below. Run it from inside the project.

## 1. Check where you are

```bash
git worktree list
worktrees.py settings
```

- **Already in a worktree for this work:** use it. Don't create another.
- **No `.bello.json` in the main checkout:** `new` still makes a plain worktree. If the project has a server or a database, offer to write the file first. The examples are in `${CLAUDE_PLUGIN_ROOT}/examples`; read its README.md for what the project itself needs.

## 2. Create it

Pick a short kebab-case branch name. Ask only if the request doesn't make one clear.

```bash
worktrees.py new <branch> [base]
```

An existing branch is checked out instead of created. Setup can take minutes, so run it in the background and check that it ended with `ready:`.

- **"not allowed yet":** the project's commands need the user's permission. Ask them to open `/worktrees`, read the commands and press Allow. Never run `worktrees.py trust` yourself.
- **"start" or "setup" failed:** fix the cause, then run `worktrees.py setup <branch>`.

## 3. Move the session into it

Call `EnterWorktree` with the worktree's path before touching any code. Claude Code may ask the user to approve this. If you can't switch, use absolute paths and `cd <worktree> && ...` for every command.

Tell the user the path and the ports.

## 4. Finish

When the work is approved or ready to merge, use the `finish-feature` skill.
