<img src=".claude-plugin/icon.png" alt="Bob, your helpful minion for environment setup" width="140">

# bello

Your Claude Code sessions start dev servers and containers, then forget about them. **bello** shows what each session left running and stops it with one click. It can also give each feature its own git worktree, with its own ports and database, and clean it up after the merge.

A strip above the prompt shows the current session's services:

```
● Phoenix :4004 · 3 containers · 1 other session running    [Show all] [Stop all]
```

## Features

- **See and stop what's running.** The strip shows this session's dev servers and containers, and how many other sessions have something running. **Show all**, or `/services`, opens a panel that lists every session with something running, each with its own Stop button. Servers are matched by the session id Claude Code gives them, or by their folder; containers by their folder. More: [how it decides](#how-it-decides-whose-service-it-is), [what Stop does](#what-stop-does).
- **A worktree per feature.** In a project set up for bello, ask for a feature or a fix on the base branch and Claude offers a new git worktree before its first edit. The worktree gets the ports, services, database and dependencies your settings describe. To skip the question, say "start a feature for the login page". More: [Worktrees](#worktrees).
- **Setup by Claude.** Type `/bello:setup`. Claude reads the project, writes its `.bello.json` and shows any other change the project needs as one diff. If you say yes, it makes the changes and commits them; you can also have them made without a commit, or change nothing. More: [Getting started](#getting-started).
- **Every worktree at a glance.** `/worktrees` shows whether each one is merged, its uncommitted changes, its ports and how many services it is running. **Clean up** asks first, then stops the worktree's services and deletes its folder and, if your settings say so, its database. It refuses if there is uncommitted work or a Claude session is open there, and warns you if it can't confirm the merge. More: [what Clean up does](#what-clean-up-does).
- **Finish a branch.** Say "finish it". Claude has the branch reviewed, tidies its commits and keeps a backup branch. Then it offers to push and open a GitHub pull request or a GitLab merge request, or to merge locally if the project uses neither. It pushes nothing without your yes. Once it's merged, say "clean it up". More: [Worktrees](#worktrees).
- **Knows what was merged.** bello recognises merge commits, squashes and rebases from git. If git can't tell, it asks GitHub or GitLab through `gh` or `glab`. It checks when you open `/worktrees` or clean up a worktree. To use your own check in place of theirs, set [`merged`](#worktrees).
- **Asks before running a project's commands.** bello shows the `start`, `setup`, `teardown` and `merged` commands from the project's settings above the prompt, and runs none of them until you press **Allow**. It asks once per project, and again if the settings change. More: [Worktrees](#worktrees).
- **Works with any stack.** Each project lists its ports, variables and commands in `.bello.json`, and `BELLO_*` variables override any setting. Start from the [examples for Node, React, Django and Phoenix](examples), or see [all the settings](#worktrees).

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

Linux only for now: it reads `/proc` and uses `ss`. It also needs Python 3, and Docker if you want containers listed. To ask GitHub or GitLab whether a branch was merged, it uses `gh` or `glab`, signed in.

## How it decides whose service it is

- **Servers:** any process of yours listening on a TCP port below the ephemeral range (usually 32768). Claude Code puts the session's id in the environment of what it starts, so the match is exact. Otherwise the process goes by its git folder.
- **Containers:** Docker Compose containers go by their project folder, since they carry no session id. Worktrees made with bello are matched to the session that made them. To tie any other folder to a session, put this line in its `.env`:

  ```
  export WORKTREE_SESSION=<the value of CLAUDE_CODE_SESSION_ID>
  ```

- Anything else is listed under its folder, marked "No known session".

## What Stop does

Stop acts at once, with no confirmation. It sends SIGTERM to the servers and runs `docker stop` on the containers. Nothing is removed, so volumes and data stay. Check rows marked "No known session" first, as other sessions may be using them.

## Worktrees

Ask Claude to start a feature, and the `start-feature` skill creates a worktree, picks free ports, starts its services and moves the session into it. When you say it's done, `finish-feature` has the branch reviewed, tidies its commits, offers to open a pull request on GitHub or a merge request on GitLab, and cleans up after the merge. It pushes nothing without your yes.

It isn't tied to a language or tool. Each project says what it needs in a `.bello.json` in its main checkout, such as this one for Node:

```json
{
  "ports": { "PORT": "3000+n", "DB_PORT": "5432+n" },
  "env": { "DATABASE_URL": "postgres://postgres:postgres@localhost:{DB_PORT}/postgres" },
  "start": "docker compose up -d --wait",
  "setup": "npm ci && npm run migrate --if-present",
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
| `check` | What must pass before a merge | none |
| `teardown` | Deletes the worktree's services and data | none |
| `forge` | `github`, `gitlab` or `none` | from the remote's address |
| `merged` | Your own merge check instead: exit 0 if `$BELLO_BRANCH` is merged, 1 if not | none |
| `deleteBranch` | Delete a merged branch along with its worktree | `false` |

Any setting can be overridden by a variable: `BELLO_BASE`, `BELLO_ENV_FILE`, or JSON for the others, such as `BELLO_PORTS='{"PORT": "5000+n"}'`.

**Commands need your permission.** A project you cloned could put anything in its `.bello.json`, so bello shows you the commands above the prompt, and in `/worktrees`, and runs none until you press Allow. It asks once per project, and again if the settings change.

### What Clean up does

It asks first. Then it stops the worktree's services, runs `teardown`, deletes the folder with its ignored files, and brings your local base branch up to date if the work was merged.

- It refuses if there is uncommitted work, or a Claude session is open in the worktree.
- It recognises merge commits, squashes and rebases from git, then asks GitHub or GitLab. If it can't confirm the merge, it warns you and keeps the branch.
- It runs `teardown` only for worktrees bello made, because others may share your main checkout's database.

Claude Code asks for your approval when a session enters a worktree outside `.claude/worktrees/`. To avoid that, set `"path": ".claude/worktrees/{branch}"` and add that folder to `.gitignore`.

## Privacy

bello sends nothing about you anywhere. Opening `/worktrees`, creating a worktree and cleaning one up run `git fetch`, and may ask GitHub or GitLab about your branches through `gh` or `glab`. Everything else stays on your machine. To show session titles it reads the Claude desktop app's session files in `~/.config/Claude`. Without them it shows a short session id.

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
