---
name: setup
description: Use when the user asks to set up, configure or start using bello in a project, or to write or change its .bello.json. Looks at the project, writes the settings that give each worktree its own ports, services and data, and checks them.
allowed-tools: Bash(python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py" settings)
---

# Set up bello in a project

Write a `.bello.json` in the project's main checkout. Everything you need about the format is here, so there is no need to read bello's own files.

**Keep it quick: a few minutes at most.** Read files; don't run the project. No installs, builds, tests, containers or scratch copies: the first worktree is the test, and it is easy to remove. Use what you can read, and list what you couldn't confirm in step 4 instead of proving it.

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
  "check": "npm test",
  "teardown": "docker compose down -v"
}
```

- `ports`: variable to rule. Worktree `n` gets `3000+n`; use `9000+2n` for two ports in a row. The main checkout is 0.
- `env`: other variables. May use any port by name, `{n}`, `{repo}`, `{branch}`, `{slug}` (`shop-login`), `{slug_}` (`shop_login`).
- `envFile`: default `.env`; `.env.local` for Vite. It must be in `.gitignore`.
- `copy`: ignored folders worth copying from the main checkout, such as compiled dependencies.
- `start`: starts background services and returns. It is not the dev server, which would never return.
- `setup`: installs, migrates, seeds. It must work in a fresh checkout.
- `check`: what must pass before a merge.
- `teardown`: deletes this worktree's services and data. Never write one that could reach the main checkout's data.
- `base`: only if it isn't the remote's default branch.

## 3. Check by reading that the project can use it

- The app reads its port from the variable, and something loads the env file. Vite, for one, ignores `PORT` unless `vite.config` uses it.
- Compose takes its ports from the variables (`"${DB_PORT:-5432}:5432"`) and sets no `container_name`. A fixed `name:` is fine for the commands above, because bello sets `COMPOSE_PROJECT_NAME`. For a file elsewhere, such as in `.devcontainer`, use `docker compose -f <file>` in both `start` and `teardown`.
- The env file isn't tracked by git. If the one bello needs is, say so and ask; don't untrack it yourself.

If the project needs a change for this, propose it and make it only if the user agrees.

Then run this, which only reads, and fix any error:

```bash
python3 "${CLAUDE_PLUGIN_ROOT}/scripts/worktrees.py" settings
```

## 4. Tell the user what's next

In a few lines: what each worktree will get, what you couldn't confirm, and any problem you noticed that isn't about bello (don't fix it). Then

1. Commit `.bello.json`.
2. If it has `start`, `setup`, `teardown` or `merged`: open `/worktrees`, read the commands and press Allow. Only the user can do this.
3. Say "start a feature for ..." to try it.
