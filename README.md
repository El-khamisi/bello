<img src=".claude-plugin/icon.png" alt="Bob, your helpful minion for environment setup" width="140">

# bello

Your Claude Code sessions start dev servers and containers, then forget about them. **bello** shows what each session left running and stops it with one click. It can also give each feature its own git worktree, with its own ports and database, and clean it up after the merge.

A strip above the prompt shows the current session's services:

![The strip: a server on port 4020, 2 containers, 1 other session running, with Show all and Stop all buttons](docs/strip.png)

**Show all**, or `/services`, lists what each session has running:

![The services panel: two sessions, each with its servers, containers and ports, and Stop, Restart and Reset data buttons](docs/services.png)

## Features

- **See what's running, and stop it.** `/services` lists every session with something running, each with links to its ports and [its own Stop button](#what-stop-does).
- **Start, restart, reset.** One click [runs a worktree's app](#start-restart-and-reset), restarts it, or gives it fresh data. If it crashes, you see why.
- **One feature, one worktree.** Ask for a feature, and Claude offers [a worktree](#worktrees) with its own ports, services, database and dependencies.
- **Setup in one command.** `/bello:setup` writes your `.bello.json`, shows any other change as one diff, and commits on your yes.
- **Adopt the ones you already have.** [Adopt](#adopting-a-worktree) gives a worktree you made yourself the same buttons, once it is sure its data is its own.
- **Clean up without losing work.** `/worktrees` shows what's merged, uncommitted or running. [Clean up](#what-clean-up-does) refuses if there is uncommitted work.
- **From done to pull request.** Say "finish it" for a review, tidy commits and an offer to open a pull or merge request, or merge locally. Nothing is pushed without your yes.
- **Knows what's merged.** Merge commits, squashes and rebases, from git first, then `gh` or `glab`.
- **You allow the commands.** bello runs none of a project's `start`, `setup`, `serve`, `teardown` or `merged` commands until you press **Allow**.
- **Any stack.** Describe yours in [`.bello.json`](#worktrees), override it with `BELLO_*`, or start from [an example](examples).

## Install

At the prompt of a terminal session:

```
/plugin install bello --marketplace El-khamisi/bello
```

From a shell:

```
claude plugin install bello --marketplace El-khamisi/bello
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `El-khamisi/bello`, then Add plugin.

## Getting started

Open Claude Code in your project, then:

1. Type `/bello:setup`. Claude writes the project's `.bello.json`, shows any change the project needs, and makes and commits them if you agree.
2. bello shows the commands it will run for this project above the prompt. Read them and press **Allow**. It asks once per project.
3. Ask for a feature or a fix. Claude offers a new worktree with its own ports, database and dependencies before it edits anything. To skip the question, say "start a feature for the login page".
4. When it's done, say "finish it". Claude reviews the branch and offers to open a pull or merge request. Once it's merged, say "clean it up".

To only see and stop what's running, skip all of that and type `/services`.

## Requirements

Linux or macOS. It finds what is running with `/proc` and `ss` on Linux, and with `lsof` and `ps` on macOS. It also needs Python 3.9 or later (on macOS, `xcode-select --install` includes it), and Docker if you want containers listed. To ask GitHub or GitLab whether a branch was merged, it uses `gh` or `glab`, signed in. `/bello:setup` checks which of these your project needs, and offers to install a missing one.

## How it decides whose service it is

- **Servers:** any process of yours listening on a TCP port below the ephemeral range (usually 32768 on Linux and 49152 on macOS). Claude Code puts the session's id in the environment of what it starts, so the match is exact. macOS hides the environment of some programs. Without the id, the process goes by its git folder.
- **Containers:** Docker Compose containers go by their project folder, since they carry no session id. Worktrees made with bello are matched to the session that made them. To tie any other folder to a session, put this line in its `.env`:

  ```
  export WORKTREE_SESSION=<the value of CLAUDE_CODE_SESSION_ID>
  ```

- Anything else is listed under its folder, marked "No known session".

## Links to ports

Ports are links to `http://localhost:<port>`, in the strip and in `/services`. Ports that usually aren't plain HTTP, such as a database's 5432, are shown without a link. So is a container's port that is published on an address other than localhost.

## What Stop does

Stop acts at once, with no confirmation. It sends SIGTERM to the servers and runs `docker stop` on the containers. Nothing is removed, so volumes and data stay. Check rows marked "No known session" first, as other sessions may be using them.

## Worktrees

Ask Claude to start a feature, and the `start-feature` skill creates a worktree, picks free ports, starts its services and moves the session into it. When you say it's done, `finish-feature` has the branch reviewed, tidies its commits (keeping a backup branch until every check has passed), offers to open a pull request on GitHub or a merge request on GitLab, and cleans up after the merge. It pushes nothing without your yes.

It isn't tied to a language or tool. Each project says what it needs in a `.bello.json` in its main checkout, such as this one for Node:

```json
{
  "ports": { "PORT": "3000+n", "DB_PORT": "5432+n" },
  "env": { "DATABASE_URL": "postgres://postgres:postgres@localhost:{DB_PORT}/postgres" },
  "start": "docker compose up -d --wait",
  "setup": "npm ci && npm run migrate --if-present",
  "serve": "npm run dev",
  "check": "npm test",
  "teardown": "docker compose down -v"
}
```

There are [examples for Node, React, Django and Phoenix](examples). Without the file, bello still creates and removes plain worktrees.

| Setting | What it does | Default |
|---|---|---|
| `base` | Branch to start from and merge into | the remote's default |
| `path` | Where a worktree goes, from the main checkout | `../{slug}` |
| `ports` | Variables that get a free port: worktree `n` gets `3000+n`, or `9000+2n` when it needs two in a row | none |
| `env` | Other variables. They can use any port by name, `{n}`, `{repo}`, `{branch}`, `{slug}` (`shop-login`) and `{slug_}` (`shop_login`) | none |
| `envFile` | Copied from the main checkout, then given the values above | `.env` |
| `copy` | Ignored files or folders to copy from the main checkout | none |
| `start`, `setup` | Commands run in a new worktree, in that order | none |
| `serve` | Runs the app, for the [Start button](#start-restart-and-reset). It must keep running, not put itself in the background | none |
| `check` | What must pass before a merge | none |
| `teardown` | Deletes the worktree's services and data | none |
| `forge` | `github`, `gitlab` or `none` | from the remote's address |
| `merged` | Your own merge check instead: exit 0 if `$BELLO_BRANCH` is merged, 1 if not | none |
| `deleteBranch` | Delete a merged branch along with its worktree | `false` |

Any setting can be overridden by a variable: `BELLO_BASE`, `BELLO_ENV_FILE`, or JSON for the others, such as `BELLO_PORTS='{"PORT": "5000+n"}'`.

**Commands need your permission.** A project you cloned could put anything in its `.bello.json`, so bello shows you the commands above the prompt, and in `/worktrees`, and runs none until you press Allow. It asks once per project, and again if the settings change.

### Start, Restart and Reset

With `serve` or `start` in `.bello.json`, `/services` also lists the project's worktrees that bello made or adopted, running or not:

- **Start** runs `start`, for the services, then `serve`, for the app, in the background. It waits up to 90 seconds for the app to open a port. The app keeps running when the session ends.
- **Restart** does the same after stopping every server in the worktree, including one you started yourself. Containers stay up.
- **Reset data** asks first. It stops everything, runs `teardown`, then `start` and `setup`, and starts the app again if it was running. It needs a `teardown`.
- If the app stops by itself, the panel shows the last line it printed, and **Show log** the last 200. The log is replaced at each start and lives in git's own folder for the worktree.

Each can take ten minutes at most from the panel. Claude can do the same: ask it to start, restart or reset the app.

The main checkout has no such buttons. A worktree bello didn't make gets them once you [adopt it](#adopting-a-worktree), since its ports and data may be shared.

### Adopting a worktree

`/worktrees` shows an **Adopt** button on worktrees bello didn't make, if `.bello.json` has a `start`, `serve` or `teardown`. Adopting changes nothing in the worktree: bello notes its ports, variables and Compose project, and from then on treats it like one it made. Clean up then deletes its data too.

![Adopting a worktree: the teardown command, its Docker volume, and the buttons Not now and Adopt](docs/adopt.png)

It first shows the `teardown` command and the Docker volumes that are the worktree's own, and asks. It refuses, and says why, unless it can tell that nothing is shared:

- The worktree's env file sets every variable in `ports`, and every one in `env` that differs between worktrees, to values that neither the main checkout nor another worktree has.
- With Docker, its Compose project has no containers from another folder, its volumes are used by no other container, and the name isn't the main checkout's. `COMPOSE_PROJECT_NAME` must be in the env file, unless the worktree's containers already show it.

It can't see inside your `teardown`. If yours deletes something by a fixed name, such as one shared database, don't adopt.

### What Clean up does

It asks first. Then it stops the worktree's services, runs `teardown`, deletes the folder with its ignored files, and brings your local base branch up to date if the work was merged.

- It refuses if there is uncommitted work, if a Claude session is open in the worktree, or if it can't check what is running there.
- It recognises merge commits, squashes and rebases from git, then asks GitHub or GitLab. If it can't confirm the merge, it warns you and keeps the branch.
- It runs `teardown` only for worktrees bello made or [adopted](#adopting-a-worktree), because others may share your main checkout's database.

Claude Code asks for your approval when a session enters a worktree outside `.claude/worktrees/`. To avoid that, set `"path": ".claude/worktrees/{branch}"` and add that folder to `.gitignore`.

## Privacy

bello sends nothing about you anywhere. Opening `/worktrees`, creating a worktree and cleaning one up run `git fetch`, and may ask GitHub or GitLab about your branches through `gh` or `glab`. Everything else stays on your machine. To show session titles it reads the Claude desktop app's session files in `~/.config/Claude`, or `~/Library/Application Support/Claude` on macOS. Without them it shows a short session id.

## Not listed

Containers started without Compose, servers on ephemeral ports, and other users' processes.

## Development

```
claude plugin validate .
claude plugin test .
python3 -m unittest discover tests
claude --plugin-dir .
```

MIT licensed.
