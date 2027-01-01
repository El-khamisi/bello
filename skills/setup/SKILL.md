---
name: setup
description: Use when the user asks to set up, configure or start using bello in a project, or to write or change its .bello.json. Looks at the project, writes the settings that give each worktree its own ports, services and data, and checks them.
allowed-tools: Bash(python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py" settings), Bash(python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py" tools)
---

# Set up bello in a project

Write a `.bello.json` in the project's main checkout. Everything you need about the format is here, so there is no need to read bello's own files.

**Keep it quick: a few minutes at most.** Read files; don't run the project. No builds, tests, containers, scratch copies or installs of the project's dependencies: the first worktree is the test, and it is easy to remove. Use what you can read, and list what you couldn't confirm in step 6 instead of proving it.

## 1. Look at the project

Find out how it installs, runs, tests and migrates, which ports and services it uses, and which variables its app and its Compose file read. Use the names they already use. Show only the names in env files, never the values.

## 2. Write `.bello.json`

Leave out what the project doesn't need. A project with Postgres in Docker Compose:

```json
{
  "ports": { "PORT": "3000+n", "DB_PORT": "5432+n" },
  "env": { "DATABASE_URL": "postgres://postgres:postgres@localhost:{DB_PORT}/postgres" },
  "start": "docker compose up -d --wait",
  "setup": "npm ci && npm run migrate",
  "serve": "npm run dev",
  "check": "npm test",
  "teardown": "docker compose down -v"
}
```

- `ports`: variable to rule. Worktree `n` gets `3000+n`; use `9000+2n` for two ports in a row. The main checkout is 0.
- `env`: other variables. May use any port by name, `{n}`, `{repo}`, `{branch}`, `{slug}` (`shop-login`), `{slug_}` (`shop_login`).
- `envFile`: default `.env`; `.env.local` for Vite. It must be in `.gitignore`.
- `copy`: ignored folders worth copying from the main checkout, such as compiled dependencies.
- `start`: starts background services and returns. It is not the dev server, which would never return: that is `serve`.
- `setup`: installs, migrates, seeds. It must work in a fresh checkout.
- `serve`: the dev server, in the foreground; bello puts it in the background. It gets `ports` and `env` as variables. If the app needs more of the env file and doesn't load it, start with `set -a; . ./.env; set +a;`. It has no terminal, so nothing interactive such as `iex`.
- `check`: what must pass before a merge.
- `teardown`: deletes this worktree's services and data. Never write one that could reach the main checkout's data.
- `base`: only if it isn't the remote's default branch.

## 3. Check by reading that the project can use it

- The app reads its port from the variable, and something loads the env file. Vite, for one, ignores `PORT` unless `vite.config` uses it.
- Compose takes its ports from the variables (`"${DB_PORT:-5432}:5432"`) and sets no `container_name`. A fixed `name:` is fine for the commands above, because bello sets `COMPOSE_PROJECT_NAME`. For a file elsewhere, such as in `.devcontainer`, use `docker compose -f <file>` in both `start` and `teardown`.
- The env file isn't tracked by git. If the one bello needs is, say so and ask; don't untrack it yourself.

Run this, which only reads, and fix any error:

```bash
python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py" settings
```

## 4. Propose everything once

Most projects need a small change, such as a Compose port that reads a variable. Don't leave the user a list of chores. Show one short diff with every change a worktree needs to work, and say in a line why, and that the main checkout behaves as before: each variable's default is today's value.

- Include only what a worktree needs. Other problems go in step 6.
- If the app runs in a container as root, say that the files it creates could stop the worktree from being removed.
- If worktrees would share live services or credentials with the main checkout, say so here, before the user agrees.

Then ask one question, with `AskUserQuestion` if you have it: make these changes and commit them with `.bello.json` (recommended), make them without committing, or change nothing.

On a yes, make exactly those changes, check a Compose file with `docker compose -f <file> config -q`, and commit only the files you changed. If one of them already had uncommitted work, don't commit it; say so. If no change is needed, ask only whether to commit `.bello.json`.

## 5. Offer to install what is missing

```bash
python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py" tools
```

This only reads. For each tool the project needs, it says whether it is `installed`, and `ready`: signed in for `gh` and `glab`, running for `docker`. If everything is, say nothing about it.

**Missing:** say what each tool is for, then ask once whether to install them, showing the exact commands. Installing changes the user's computer, so never do it without a yes.

- Use the package manager the computer already has, and check first that it offers the tool, for example with `brew info glab` or `apt-cache policy glab`. If it doesn't, give the link to the tool's own install page. Don't pipe a download into a shell, and don't add a package source or a package manager.
- If the command needs `sudo` and asks for a password, give it to the user to run in their own terminal.
- Docker is a bigger choice: point to Docker's install page and let the user do it.
- Afterwards, run `tools` again to check.

**Not ready:** signing in is the user's to do, since it opens a browser or asks for a token. Give the command, `gh auth login` or `glab auth login --hostname <host>`, and never ask for a token in the chat. For Docker, ask them to start it.

A no is fine: bello works without `gh` and `glab`. It then can't open requests, and finds merges with git alone.

## 6. Tell the user what's next

In a few lines: what each worktree will get, what you couldn't confirm, and any problem you noticed that isn't about bello (don't fix it). Then

1. Anything from step 4 they still have to do or commit. A new worktree starts from the last commit.
2. If it has `start`, `setup`, `serve`, `teardown` or `merged`: read the commands bello shows above the prompt and press Allow (they are also in `/worktrees`). Only the user can do this.
3. Say "start a feature for ..." to try it.
