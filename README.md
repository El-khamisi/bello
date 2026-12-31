<img src=".claude-plugin/icon.png" alt="Bob, your helpful minion for environment setup" width="140">

# bello

Your Claude Code sessions start dev servers and containers, then forget about them. **bello** shows what each session left running and stops it with one click.

A strip above the prompt shows the current session's services:

```
● Phoenix :4004 · 3 containers · 1 other session running    [Show all] [Stop all]
```

**Show all**, or `/services`, opens a panel that lists every session with something running, each with its own Stop button.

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

## Requirements

Linux only for now: it reads `/proc` and uses `ss`. It also needs Python 3, and Docker if you want containers listed.

## How it decides whose service it is

- **Servers:** any process of yours listening on a TCP port below the ephemeral range (usually 32768). Claude Code puts the session's id in the environment of what it starts, so the match is exact. Otherwise the process goes by its git folder.
- **Containers:** Docker Compose containers go by their project folder, since they carry no session id. To tie a folder to a session, put this line in its `.env`, for example from the script that creates your worktrees:

  ```
  export WORKTREE_SESSION=<the value of CLAUDE_CODE_SESSION_ID>
  ```

- Anything else is listed under its folder, marked "No known session".

## What Stop does

Stop acts at once, with no confirmation. It sends SIGTERM to the servers and runs `docker stop` on the containers. Nothing is removed, so volumes and data stay. Check rows marked "No known session" first, as other sessions may be using them.

## Privacy

Everything stays on your machine; bello makes no network requests. To show session titles it reads the Claude desktop app's session files in `~/.config/Claude`. Without them it shows a short session id.

## Not listed

Containers started without Compose, servers on ephemeral ports, and other users' processes.

## Development

```
claude plugin validate .
claude plugin test .
claude --plugin-dir .
```

MIT licensed.
