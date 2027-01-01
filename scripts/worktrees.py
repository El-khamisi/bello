#!/usr/bin/env python3
"""Create, list and remove git worktrees that each have their own ports, services and data.

  worktrees.py new <branch> [base]    create a worktree, then run "start" and "setup"
  worktrees.py setup <branch>         run "start" and "setup" again in it
  worktrees.py adopt <branch>         JSON: what adopting a worktree bello didn't make would mean
  worktrees.py adopt <branch> --seen <digest>
                                      adopt it, if that is still what it means
  worktrees.py serve <branch>         start its services and its app ("serve"), or restart the app
  worktrees.py stop <branch>          stop its app and services; nothing is removed
  worktrees.py reset <branch>         delete its data with "teardown", then run "start" and "setup"
  worktrees.py log <branch>           JSON: the last lines its app printed
  worktrees.py list [--online]        JSON: the worktrees and whether each is merged
  worktrees.py rm <branch or path> [--unmerged] [--tip <commit>]
                                      stop its services, run "teardown", remove it
  worktrees.py pending                JSON: the project, commands that wait for permission, and
                                      which worktrees' apps are running
  worktrees.py tools                  JSON: the programs it needs, and if they are ready
  worktrees.py settings               JSON: the project's settings, defaults included
  worktrees.py trust [digest]         allow the commands in the project's settings

Settings are in .bello.json in the main checkout; see the README.
"""
import contextlib
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor

import services
import settings
from settings import Problem

BLOCK = ("# >>> bello (this worktree's own values)", "# <<< bello")
WAIT = 90  # seconds for an app to open its port before we stop watching
COMPOSE_FILES = ("compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml")


def run(argv, cwd, timeout=30, env=None):
    """Run without a terminal, so nothing can stop to ask for a password."""
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", **(env or {})}
    try:
        return subprocess.run(argv, cwd=cwd, env=env, timeout=timeout, text=True, errors="replace",
                              capture_output=True, stdin=subprocess.DEVNULL, start_new_session=True)
    except (OSError, subprocess.TimeoutExpired) as e:
        return subprocess.CompletedProcess(argv, 127, "", str(e))


def git(cwd, *args, timeout=30):
    return run(["git", *args], cwd, timeout)


def out(cwd, *args):
    """What git printed, or None if it failed."""
    ran = git(cwd, *args)
    return ran.stdout.strip() if ran.returncode == 0 else None


def last_line(ran):
    lines = (ran.stderr.strip() or ran.stdout.strip()).splitlines()
    return lines[-1] if lines else f"exit code {ran.returncode}"


def under(path, folder):
    path, folder = os.path.realpath(path), os.path.realpath(folder)
    return path == folder or path.startswith(folder + os.sep)


def slugify(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


# The project

class Project:
    def __init__(self, cwd):
        listed = out(cwd, "worktree", "list", "--porcelain")
        if listed is None:
            raise Problem("not in a git repository")
        self.trees = []
        for part in listed.split("\n\n"):
            fields = dict(line.partition(" ")[::2] for line in part.splitlines())
            if "bare" in fields:
                raise Problem("bare repositories are not supported")
            self.trees.append({
                "path": fields["worktree"],
                "tip": fields.get("HEAD", ""),
                "branch": fields.get("branch", "").removeprefix("refs/heads/"),
            })
        self.main = self.trees[0]["path"]
        self.trees = [t for t in self.trees if os.path.isdir(t["path"])]
        self.name = os.path.basename(self.main)
        self.common = os.path.realpath(os.path.join(cwd, out(cwd, "rev-parse", "--git-common-dir")))
        self.problem = ""
        try:
            self.settings = settings.load(self.main)
        except Problem as e:
            self.settings, self.problem = dict(settings.DEFAULTS), str(e)
        self.remote, self.base = self.find_base()

    def find_base(self):
        remotes = (out(self.main, "remote") or "").split()
        remote = "origin" if "origin" in remotes else (remotes or [""])[0]
        base = self.settings["base"]
        if not base and remote:
            head = out(self.main, "symbolic-ref", "--short", f"refs/remotes/{remote}/HEAD")
            base = (head or "").removeprefix(f"{remote}/")
        if not base:
            names = ("main", "master", self.trees[0]["branch"])
            base = next((n for n in names if n and self.has(f"refs/heads/{n}")), "main")
        return remote, base

    def has(self, ref):
        return git(self.main, "show-ref", "--verify", "--quiet", ref).returncode == 0

    def bases(self):
        refs = [f"refs/heads/{self.base}", f"refs/remotes/{self.remote}/{self.base}"]
        return [ref for ref in refs if self.has(ref)]

    def fetch(self):
        if not self.remote:
            return ""
        ran = git(self.main, "fetch", "--quiet", self.remote, self.base, timeout=45)
        return "" if ran.returncode == 0 else f"can't fetch {self.base}: {last_line(ran)}"

    def usable(self):
        """Fail unless the settings are valid and their commands allowed."""
        if self.problem:
            raise Problem(self.problem)
        if not settings.is_trusted(self.main, self.settings):
            raise Problem(f"the commands in {settings.FILE} are not allowed yet: "
                          "read them and press Allow, above the prompt or in /worktrees")

    def tree(self, name):
        for t in self.trees:
            if t["path"] == self.main:
                continue
            if name == t["branch"] or os.path.realpath(name) == os.path.realpath(t["path"]):
                return t
        raise Problem(f"no worktree for {name}")


# What bello wrote down about a worktree it made. It lives in git's own folder for
# that worktree, so it never shows up as a change and goes away with the worktree.

def record_path(path):
    return os.path.join(out(path, "rev-parse", "--absolute-git-dir") or path, "bello.json")


def record(path):
    try:
        with open(record_path(path), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


# Is it merged?

def ancestor(cwd, commit, ref):
    return git(cwd, "merge-base", "--is-ancestor", commit, ref).returncode == 0


def merged_in_git(project, tree):
    """'yes', 'empty' (no commits of its own) or 'unknown'. Git alone can't prove a no."""
    cwd, tip = project.main, tree["tip"]
    for ref in project.bases():
        if ancestor(cwd, tip, ref):
            line = (out(cwd, "rev-list", "--first-parent", ref) or "").split()
            if tip not in line:
                return "yes"
            # On the base's own line: a fast-forward merge, or a branch nobody has
            # committed to. The branch's first reflog entry tells which.
            log = (out(cwd, "reflog", "show", "--format=%H", f"refs/heads/{tree['branch']}") or "").split()
            return "yes" if tree["branch"] and log and log[-1] != tip else "empty"
        # A squash or rebase leaves other commits with the same change. Make the
        # squashed commit ourselves and ask git whether the base has its like.
        fork = out(cwd, "merge-base", tip, ref)
        if not fork or git(cwd, "diff", "--quiet", fork, tip).returncode != 1:
            continue
        who = {f"GIT_{r}_{k}": v for r in ("AUTHOR", "COMMITTER")
               for k, v in (("NAME", "bello"), ("EMAIL", "bello@localhost"))}
        made = run(["git", "commit-tree", f"{tip}^{{tree}}", "-p", fork, "-m", "squash"], cwd, env=who)
        if (out(cwd, "cherry", ref, made.stdout.strip()) or "+").startswith("-"):
            return "yes"
        picked = (out(cwd, "cherry", ref, tip) or "+").splitlines()
        if all(line.startswith("-") for line in picked):
            return "yes"
    return "unknown"


def remote_host(project):
    url = out(project.main, "remote", "get-url", project.remote) if project.remote else ""
    host = re.sub(r"^\w+://", "", url or "")
    host = re.sub(r"^[^/@]*@", "", host)
    return re.split(r"[/:]", host)[0].lower()


def forge(project):
    kind = project.settings["forge"]
    if kind != "auto":
        return kind
    return next((k for k in ("github", "gitlab") if k in remote_host(project)), "none")


def tools(project):
    """The programs this project needs from bello's side, and whether they are ready."""
    found = []

    def need(name, why):
        found.append({"name": name, "why": why, "installed": bool(shutil.which(name))})
        return found[-1]

    need("lsof" if services.MAC else "ss", "to see which servers are running")
    text = " ".join(project.settings[name] for name in ("start", "setup", "serve", "check", "teardown"))
    if "docker" in text or any(os.path.exists(os.path.join(project.main, f)) for f in COMPOSE_FILES):
        docker = need("docker", "to run the project's services")
        if docker["installed"]:
            docker["ready"] = run(["docker", "compose", "version"], project.main).returncode == 0 and \
                run(["docker", "info"], project.main).returncode == 0
    kind = forge(project)
    if kind != "none":
        name, title = ("gh", "GitHub") if kind == "github" else ("glab", "GitLab")
        tool = need(name, f"to open requests on {title} and see which are merged")
        if tool["installed"]:
            host = remote_host(project)
            tool["ready"] = run([name, "auth", "status", *(["--hostname", host] if host else [])],
                                project.main).returncode == 0
    return found


def merged_on_forge(project, tree):
    """Ask GitHub or GitLab for merged requests of this branch, through gh or glab."""
    kind, branch = forge(project), tree["branch"]
    if kind == "none" or not branch:
        return "unknown"
    if kind == "github":
        ran = run(["gh", "pr", "list", "--state", "merged", "--head", branch, "--base", project.base,
                   "--json", "headRefOid"], project.main)
        field = "headRefOid"
    else:
        query = urllib.parse.urlencode(
            {"state": "merged", "source_branch": branch, "target_branch": project.base})
        ran = run(["glab", "api", f"projects/:fullpath/merge_requests?{query}"], project.main)
        field = "sha"
    try:
        heads = [request[field] for request in json.loads(ran.stdout)] if ran.returncode == 0 else None
    except (ValueError, KeyError, TypeError):
        heads = None
    if heads is None:
        return "unknown"
    # A branch name can be used twice, and work can go on after a merge, so only a
    # request that held this very commit counts.
    return "yes" if any(h == tree["tip"] or ancestor(project.main, tree["tip"], h) for h in heads) else "no"


def merged(project, tree, online):
    state = merged_in_git(project, tree)
    if state != "unknown" or not online:
        return state
    command = project.settings["merged"]
    if command:
        if not settings.is_trusted(project.main, project.settings):
            return "unknown"
        env = {"BELLO_BRANCH": tree["branch"], "BELLO_BASE": project.base, "BELLO_TIP": tree["tip"]}
        code = run(["sh", "-c", command], project.main, env=env).returncode
        return {0: "yes", 1: "no"}.get(code, "unknown")
    return merged_on_forge(project, tree)


# What runs in it

def running(path):
    servers = [(pid, name) for pid, name, _, cwd, _ in services.servers() if under(cwd, path)]
    boxes = [cid for cid, _, folder, _ in services.containers() if under(folder, path)]
    return servers, boxes


def claude_inside(path):
    return any(under(cwd, path) for cwd in services.folders(services.claudes()).values())


def dirty(path):
    ran = git(path, "status", "--porcelain")
    if ran.returncode != 0:
        raise Problem(f"can't read the state of {path}: {last_line(ran)}")
    return len(ran.stdout.splitlines())


# Ports and variables

def assignments(text):
    found = re.findall(r"^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$", text, re.M)
    return {name: value.strip("'\"") for name, value in found}


def ports_at(rules, n):
    found = {}
    for name, rule in rules.items():
        start, step = settings.PORT.fullmatch(rule).groups()
        found[name] = int(start) + (0 if step is None else int(step or 1) * n)
    return found


def used_ports(project):
    rules, used = project.settings["ports"], set(ports_at(project.settings["ports"], 0).values())
    for t in project.trees:
        values = assignments(services.read(os.path.join(t["path"], project.settings["envFile"])))
        values.update((record(t["path"]) or {}).get("env", {}))
        used.update(int(values[name]) for name in rules if values.get(name, "").isdigit())
    return used


def is_free(port):
    # Ask first: a bind alone can succeed beside a server on one address only.
    for family, host in ((socket.AF_INET, "127.0.0.1"), (socket.AF_INET6, "::1")):
        try:
            with socket.socket(family) as s:
                s.settimeout(0.5)
                if s.connect_ex((host, port)) == 0:
                    return False
        except OSError:
            continue
    with socket.socket() as s:
        if not services.MAC:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("0.0.0.0", port))
            return True
        except OSError:
            return False


def pick_ports(project):
    rules = project.settings["ports"]
    fixed = [name for name, rule in rules.items() if settings.PORT.fullmatch(rule).group(2) is None]
    if fixed:
        raise Problem(f"port {fixed[0]} is the same in every worktree; add \"+n\" to it")
    used = used_ports(project)
    taken = {int((record(t["path"]) or {}).get("n", 0)) for t in project.trees}
    for n in range(1, 500):
        ports = ports_at(rules, n)
        values = list(ports.values())
        if n not in taken and len(set(values)) == len(values) and not used & set(values) \
                and max(values, default=0) < 65536 and all(map(is_free, values)):
            return n, ports
    raise Problem("no free ports found")


def fill(template, values):
    def value(match):
        if match.group(1) not in values:
            raise Problem(f"unknown {match.group(0)} in {template!r}")
        return str(values[match.group(1)])
    return re.sub(r"\{(\w+)\}", value, template)


def quoted(value):
    if re.fullmatch(r"[\w./:@%+,=-]*", value):
        return value
    if "'" in value or "\n" in value:
        raise Problem(f"can't write {value!r} to an env file: it holds a quote or a line break")
    return f"'{value}'"


def write_env(project, path, values):
    name = project.settings["envFile"]
    source, target = os.path.join(project.main, name), os.path.join(path, name)
    text = services.read(source)
    export = "export " if re.search(r"^export ", text, re.M) else ""
    ours = "|".join(map(re.escape, values)) or "(?!)"
    kept = [line for line in text.splitlines() if not re.match(rf"\s*(?:export\s+)?(?:{ours})\s*=", line)]
    block = [BLOCK[0], *(f"{export}{k}={quoted(v)}" for k, v in values.items()), BLOCK[1]]
    os.makedirs(os.path.dirname(target), exist_ok=True)
    mode = os.stat(source).st_mode & 0o777 if os.path.exists(source) else 0o600
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write("\n".join([*kept, "", *block]).lstrip("\n") + "\n")


def command_env(project, tree, values):
    return {
        "COMPOSE_PROJECT_NAME": slugify(os.path.basename(tree["path"])), **values,
        "BELLO_BRANCH": tree["branch"], "BELLO_BASE": project.base,
        "BELLO_MAIN": project.main, "BELLO_WORKTREE": tree["path"],
    }


def main_compose_names(project):
    values = assignments(services.read(os.path.join(project.main, project.settings["envFile"])))
    values = {**assignments(services.read(os.path.join(project.main, ".env"))), **values}
    return {values.get("COMPOSE_PROJECT_NAME", ""), re.sub(r"[^a-z0-9_-]", "", project.name.lower())}


# Commands

def new(project, branch, start=""):
    project.usable()
    s, main = project.settings, project.main
    if branch.startswith("-") or git(main, "check-ref-format", "--branch", branch).returncode != 0:
        raise Problem(f"{branch!r} is not a valid branch name")
    names = {"repo": project.name, "branch": slugify(branch)}
    if not names["branch"]:
        raise Problem("the branch name needs a letter or a digit")
    names["slug"] = f"{slugify(project.name)}-{names['branch']}"
    names["slug_"] = names["slug"].replace("-", "_")
    path = os.path.normpath(os.path.join(main, fill(s["path"], names)))
    if os.path.lexists(path):
        raise Problem(f"{path} already exists")

    has_env = os.path.exists(os.path.join(main, s["envFile"]))
    wants_env = bool(s["ports"] or s["env"])
    if (has_env or wants_env) and git(main, "check-ignore", "-q", s["envFile"]).returncode != 0:
        if wants_env:
            raise Problem(f"add {s['envFile']} to .gitignore first: bello writes a worktree's ports to it")
        has_env = False

    note = project.fetch()
    if note:
        print(f"note: {note}", file=sys.stderr)
    # One at a time, so two sessions can't pick the same ports.
    with open(os.path.join(project.common, "bello.lock"), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        project.trees = Project(main).trees
        n, ports = pick_ports(project)
        values = {name: str(port) for name, port in ports.items()}
        if any(os.path.exists(os.path.join(main, f)) for f in COMPOSE_FILES):
            values["COMPOSE_PROJECT_NAME"] = names["slug"]
        for name, template in s["env"].items():
            values[name] = fill(template, {**names, "n": n, **ports})
        for value in values.values():
            quoted(value)
        if values.get("COMPOSE_PROJECT_NAME") in main_compose_names(project):
            raise Problem("COMPOSE_PROJECT_NAME must differ from the main checkout's; use {slug}")

        remote = f"refs/remotes/{project.remote}/{branch}"
        if project.has(f"refs/heads/{branch}"):
            args = [path, branch]
        elif project.remote and project.has(remote):
            args = ["--track", "-b", branch, path, f"{project.remote}/{branch}"]
        else:
            args = ["--no-track", "-b", branch, path, start or newest_base(project)]
        ran = git(main, "worktree", "add", *args, timeout=300)
        if ran.returncode != 0:
            raise Problem(last_line(ran))
        with open(record_path(path), "w", encoding="utf-8") as f:
            json.dump({"n": n, "env": values, "session": os.environ.get("CLAUDE_CODE_SESSION_ID"),
                       "path": os.environ.get("PATH", "")}, f)
        if has_env or wants_env:
            write_env(project, path, values)

    for item in s["copy"]:
        source, target = os.path.join(main, item), os.path.join(path, item)
        if os.path.lexists(source) and not os.path.lexists(target):
            os.makedirs(os.path.dirname(target), exist_ok=True)
            ran = run(["cp", "-a", source, target], main, timeout=900)
            if ran.returncode != 0:
                raise Problem(f"can't copy {item}: {last_line(ran)}")
    print(f"created {path}")
    for name, port in ports.items():
        print(f"  {name}={port}")
    setup(project, {"path": path, "branch": branch})


def newest_base(project):
    refs = project.bases()
    if not refs:
        raise Problem(f"no branch {project.base} to start from; set \"base\" in {settings.FILE}")
    # The local base is often behind the remote one; start from whichever has more.
    return refs[-1] if ancestor(project.main, refs[0], refs[-1]) else refs[0]


def setup(project, tree):
    project.usable()
    made = record(tree["path"])
    if made is None:
        raise Problem("bello did not create this worktree, so its ports and data may be shared: adopt it first")
    env = {**os.environ, **command_env(project, tree, made["env"])}
    for name in ("start", "setup"):
        command = project.settings[name]
        if not command:
            continue
        print(f"{name}: {command}", flush=True)
        if subprocess.run(["sh", "-c", command], cwd=tree["path"], env=env).returncode != 0:
            raise Problem(f"\"{name}\" failed in {tree['path']}; fix the cause, then run: "
                          f"worktrees.py setup {tree['branch']}")
    print(f"ready: {tree['path']}")


# Adopting a worktree that bello didn't make. From then on "teardown" runs in it, so it
# must be certain that its ports, services and data are not the main checkout's or
# another worktree's. When in doubt it refuses, and says what is missing.

def uses_compose(project, path):
    text = " ".join(project.settings[name] for name in ("start", "setup", "serve", "teardown"))
    return "docker" in text or any(os.path.exists(os.path.join(path, f)) for f in COMPOSE_FILES)


def own_values(project, tree):
    """The values in its env file for the variables bello would have set. All must be its own."""
    s, name = project.settings, project.settings["envFile"]
    mine = assignments(services.read(os.path.join(tree["path"], name)))
    main = assignments(services.read(os.path.join(project.main, name)))
    first = {key: str(port) for key, port in ports_at(s["ports"], 0).items()}
    # A template such as {slug} gives each worktree its own value; plain text is the same in all.
    varied = [key for key, text in s["env"].items() if re.search(r"\{(?!repo\})\w+\}", text)]
    others = [(t, {**assignments(services.read(os.path.join(t["path"], name))),
                   **(record(t["path"]) or {}).get("env", {})})
              for t in project.trees if t["path"] not in (project.main, tree["path"])]
    values = {}
    for key in [*s["ports"], *varied]:
        value = mine.get(key, "")
        if not value or key in s["ports"] and not value.isdigit():
            raise Problem(f"its {name} doesn't set {key}, so it may use the main checkout's")
        if value in (main.get(key), first.get(key)):
            raise Problem(f"its {key} is the same as the main checkout's")
        for other, theirs in others:
            if theirs.get(key) == value:
                raise Problem(f"its {key} is the same as in {os.path.basename(other['path'])}")
        values[key] = value
    values.update({key: mine[key] for key in s["env"] if key in mine})
    if mine.get("COMPOSE_PROJECT_NAME"):
        values["COMPOSE_PROJECT_NAME"] = mine["COMPOSE_PROJECT_NAME"]
    return values, mine.get("WORKTREE_SESSION")


def own_compose(project, tree, name):
    """Its Compose project, and the volumes of it, once no other folder or project uses them."""
    label = '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}'
    ran = run(["docker", "ps", "-a", "--no-trunc", "--format", label + "\t{{.Mounts}}"], project.main)
    if ran.returncode != 0:
        raise Problem(f"can't ask Docker what it runs: {last_line(ran)}")
    boxes = [line.split("\t") for line in ran.stdout.splitlines()]
    here = {found for found, folder, _ in boxes if folder and under(folder, tree["path"])}
    if len(here) > 1 or name and here - {name}:
        raise Problem(f"its containers are in the Compose project {', '.join(sorted(here))}, "
                      f"not in {name or 'one of its own'}")
    name = name or "".join(here)
    if not name:
        raise Problem(f"set COMPOSE_PROJECT_NAME in its {project.settings['envFile']}, "
                      "so that its containers can be told from others")
    elsewhere = [folder for found, folder, _ in boxes if found == name and not (folder and under(folder, tree["path"]))]
    if name in main_compose_names(project) or elsewhere:
        raise Problem(f"its Compose project {name} is also used by {(elsewhere or [project.main])[0] or 'others'}")
    ran = run(["docker", "volume", "ls", "--filter", f"label=com.docker.compose.project={name}",
               "--format", "{{.Name}}"], project.main)
    if ran.returncode != 0:
        raise Problem(f"can't ask Docker for its volumes: {last_line(ran)}")
    volumes = sorted(ran.stdout.split())
    for found, _, mounts in boxes:
        shared = set(volumes) & set(mounts.split(","))
        if found != name and shared:
            raise Problem(f"its volume {min(shared)} is also used by {found or 'another container'}")
    return name, volumes


def adopt(project, name, seen):
    project.usable()
    tree, s = project.tree(name), project.settings
    path = tree["path"]
    if record(path) is not None:
        raise Problem("bello already looks after this worktree")
    if not any(s[key] for key in ("start", "serve", "teardown")):
        raise Problem(f"{settings.FILE} has no start, serve or teardown, so there is nothing to adopt it for")
    values, session = own_values(project, tree)
    volumes = []
    if uses_compose(project, path):
        values["COMPOSE_PROJECT_NAME"], volumes = own_compose(project, tree, values.get("COMPOSE_PROJECT_NAME", ""))
    means = json.dumps([path, values, volumes, settings.digest(s)], sort_keys=True)
    digest = hashlib.sha256(means.encode()).hexdigest()
    if not seen:
        return {"path": path, "digest": digest, "teardown": s["teardown"],
                "ports": [int(values[key]) for key in s["ports"]],
                "volumes": volumes}
    if seen != digest:
        raise Problem("it has changed since you looked; look again")
    n = next((n for n in range(1, 500) if s["ports"] and all(
        values[key] == str(port) for key, port in ports_at(s["ports"], n).items())), 0)
    with open(record_path(path), "x", encoding="utf-8") as f:
        json.dump({"n": n, "env": values, "session": session, "path": os.environ.get("PATH", ""), "adopted": True}, f)
    return {"adopted": path}


# Its app

def own(project, name):
    """A worktree bello made, with what it wrote down. Others may share the main checkout's ports and data."""
    project.usable()
    tree = project.tree(name)
    made = record(tree["path"])
    if made is None:
        raise Problem("bello did not create this worktree, so its ports and data may be shared: adopt it first")
    return tree, made


@contextlib.contextmanager
def alone(path):
    """One start or reset of a worktree at a time."""
    with open(os.path.join(services.git_folder(path), "bello-serve.lock"), "w") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise Problem("it is already being started or reset")
        yield


def log_path(path):
    return os.path.join(services.git_folder(path), "bello-serve.log")


def log_lines(path, count):
    """The last lines of its log, without colors and other things a terminal acts on."""
    try:
        with open(log_path(path), "rb") as f:
            f.seek(max(0, os.fstat(f.fileno()).st_size - 65536))
            text = f.read().decode("utf-8", "replace")
    except OSError:
        return []
    text = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)", "", text)
    lines = ["".join(c if c.isprintable() else " " for c in line).rstrip()[:300]
             for line in re.split(r"[\r\n]+", text)]
    return [line for line in lines if line.strip()][-count:]


def app_env(project, tree, made):
    # The panel may run with a shorter PATH than the shell that made the worktree.
    now = os.environ.get("PATH", "").split(os.pathsep)
    more = [p for p in made.get("path", "").split(os.pathsep) if p and p not in now]
    env = {**os.environ, **command_env(project, tree, made["env"]), "PATH": os.pathsep.join([*now, *more])}
    # With its containers, whoever starts it: under the session that made it, else under its folder.
    env.pop("CLAUDE_CODE_SESSION_ID", None)
    if made.get("session"):
        env["CLAUDE_CODE_SESSION_ID"] = made["session"]
    return env


def logged(project, tree, made, *names):
    """Run these of the project's commands, with what they print in the log."""
    for name in names:
        command = project.settings[name]
        if not command:
            continue
        with open(log_path(tree["path"]), "a") as log:
            code = subprocess.run(["sh", "-c", command], cwd=tree["path"], env=app_env(project, tree, made),
                                  stdin=subprocess.DEVNULL, stdout=log, stderr=log).returncode
        if code != 0:
            raise Problem(f"\"{name}\" failed: {''.join(log_lines(tree['path'], 1)) or f'exit code {code}'}")


def new_log(path):
    # It can hold what the app prints about its data, so only its owner may read it.
    os.close(os.open(log_path(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600))


def launch(project, tree, made):
    """Put the app in the background and wait until it listens. Returns its state."""
    path, command = tree["path"], project.settings["serve"]
    if not command:
        return "running"
    with open(log_path(path), "a") as log:
        app = subprocess.Popen(["sh", "-c", command], cwd=path, env=app_env(project, tree, made),
                               stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    services.note_served(path, {"pid": app.pid, "started": services.started(app.pid), "boot": services.boot()})
    end = time.monotonic() + WAIT
    while time.monotonic() < end:
        ended = app.poll() is not None
        if running(path)[0]:
            return "running"
        if ended:
            raise Problem(f"\"serve\" ended: {''.join(log_lines(path, 1)) or f'exit code {app.returncode}'}")
        time.sleep(0.3)
    return "starting"


def serve(project, name):
    tree, made = own(project, name)
    if not project.settings["serve"] and not project.settings["start"]:
        raise Problem(f"add \"serve\" to {settings.FILE}: the command that runs the app")
    with alone(tree["path"]):
        stop_all(tree["path"], boxes_too=False)
        new_log(tree["path"])
        logged(project, tree, made, "start")
        return {"state": launch(project, tree, made), "ports": own_ports(project, made)}


def reset(project, name):
    tree, made = own(project, name)
    path = tree["path"]
    if not project.settings["teardown"]:
        raise Problem(f"add \"teardown\" to {settings.FILE}: the command that deletes a worktree's data")
    with alone(path):
        was_up = bool(running(path)[0]) or services.is_up(services.served(path))
        keep_apart(project, tree, made)
        stop_all(path)
        tear_down(project, tree, made)
        new_log(path)
        logged(project, tree, made, "start", "setup")
        return {"state": launch(project, tree, made) if was_up else "stopped", "ports": own_ports(project, made)}


def own_ports(project, made):
    return [int(v) for k, v in made.get("env", {}).items() if k in project.settings["ports"]]


def apps(project):
    """Each worktree bello made, and whether its app is running, starting, failed or stopped."""
    s = project.settings
    if not s["serve"] and not s["start"] or waiting(project) or project.problem:
        return []
    made = [(t, record(t["path"])) for t in project.trees if t["path"] != project.main]
    made = [(t, m) for t, m in made if m]
    if not made:
        return []
    servers = [cwd for _, _, _, cwd, _ in services.servers()]
    boxes = [folder for _, _, folder, _ in services.containers()]
    now, found = services.boot(), []
    for tree, m in made:
        path, why = tree["path"], ""
        note = services.served(path)
        state = "stopped"
        if any(under(cwd, path) for cwd in servers) or not s["serve"] and any(under(b, path) for b in boxes):
            state = "running"
        elif s["serve"] and services.is_up(note):
            state = "starting"
        elif s["serve"] and note and not note.get("stopped") and note.get("boot") == now:
            state, why = "failed", "".join(log_lines(path, 1))
        found.append({"path": path, "branch": tree["branch"], "state": state, "why": why,
                      "ports": own_ports(project, m), "canReset": bool(s["teardown"])})
    return found


def waiting(project):
    """The commands that wait for the person's permission, or None."""
    if project.problem or settings.is_trusted(project.main, project.settings):
        return None
    shown = settings.commands(project.settings)
    # Variables can change what a command does (PATH, for one), so they are shown too.
    if project.settings["env"]:
        values = " ".join(f"{k}={v}" for k, v in project.settings["env"].items())
        shown.append({"name": "with", "command": values})
    return {"repo": project.name, "digest": settings.digest(project.settings), "commands": shown}


def is_set_up(project):
    return project.settings != settings.DEFAULTS or bool(project.problem)


def pending(cwd):
    try:
        project = Project(cwd)
    except Problem:
        return {"allow": None, "project": None, "apps": []}
    # The base can come from the project's file and ends up in Claude's prompt,
    # so only a plain branch name goes through.
    plain = re.fullmatch(r"[\w./-]{1,100}", project.base)
    ready = is_set_up(project) and not project.problem and plain
    try:
        found = apps(project)
    except services.Unseen:
        found = []  # the services panel says what can't be read
    return {"allow": waiting(project), "apps": found,
            "project": {"main": project.main, "base": project.base} if ready else None}


def listing(cwd, online):
    try:
        project = Project(cwd)
    except Problem:
        return {"repo": None, "base": "", "behind": 0, "problem": "", "allow": None,
                "isSetUp": False, "worktrees": []}
    note = project.fetch() if online else ""
    allowed = not project.problem and settings.is_trusted(project.main, project.settings)
    worth = any(project.settings[name] for name in ("start", "serve", "teardown"))

    def row(tree):
        made = record(tree["path"]) or {}
        try:
            servers, boxes = running(tree["path"])
        except services.Unseen:
            servers, boxes = [], []
        try:
            changes = dirty(tree["path"])
        except Problem:
            changes = -1
        return {
            **tree,
            "ports": own_ports(project, made),
            "changes": changes,
            "merged": merged(project, tree, online),
            "running": len(servers) + len(boxes),
            "isCurrent": under(cwd, tree["path"]),
            "hasTeardown": bool(made and project.settings["teardown"]),
            "canAdopt": bool(not made and allowed and worth),
            "keepsData": bool(not made and project.settings["teardown"]),
        }

    with ThreadPoolExecutor(8) as pool:
        rows = list(pool.map(row, [t for t in project.trees if t["path"] != project.main]))
    refs, behind = project.bases(), 0
    if len(refs) == 2:
        behind = int(out(project.main, "rev-list", "--count", f"{refs[0]}..{refs[1]}") or 0)
    return {"repo": project.name, "base": project.base, "behind": behind,
            "problem": project.problem or note, "allow": waiting(project),
            "isSetUp": is_set_up(project), "worktrees": rows}


def stop_all(path, boxes_too=True):
    services.end_served(path)
    servers, boxes = running(path)
    for pid, _ in servers:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    if boxes and boxes_too:
        run(["docker", "stop", *boxes], path, timeout=90)
    for _ in range(20):
        servers, boxes = running(path)
        if not servers and not (boxes and boxes_too) and not services.is_up(services.served(path)):
            return
        time.sleep(0.5)
    raise Problem("some services did not stop; nothing was removed")


def keep_apart(project, tree, made):
    if command_env(project, tree, made["env"])["COMPOSE_PROJECT_NAME"] in main_compose_names(project):
        raise Problem("it shares the main checkout's Compose project, so \"teardown\" was not run")


def tear_down(project, tree, made):
    keep_apart(project, tree, made)
    ran = run(["sh", "-c", project.settings["teardown"]], tree["path"], timeout=240,
              env=command_env(project, tree, made["env"]))
    if ran.returncode != 0:
        raise Problem(f"\"teardown\" failed, so the worktree was kept: {last_line(ran)}")


def remove(project, tree, cwd, allow_unmerged, tip):
    project.usable()
    path, branch, s = tree["path"], tree["branch"], project.settings
    if under(cwd, path):
        raise Problem("this session is in that worktree; leave it first")
    if claude_inside(path):
        raise Problem("a Claude session is open in that worktree; close it first")
    if tip and tip != tree["tip"]:
        raise Problem("the branch has changed since you looked; check it again")
    changes = dirty(path)
    if changes:
        raise Problem(f"{changes} uncommitted change{'s' if changes > 1 else ''} in {path}; nothing was removed")
    project.fetch()
    state = merged(project, tree, online=True)
    if state in ("no", "unknown"):
        if not branch:
            raise Problem("its commits are on no branch and would be lost; make a branch first")
        if not allow_unmerged:
            raise Problem(f"can't confirm that {branch} is merged; nothing was removed")

    notes = []
    made = record(path)
    stop_all(path)
    if s["teardown"] and made:
        # Only for worktrees bello made: another one may share the main checkout's data.
        tear_down(project, tree, made)
    elif s["teardown"]:
        notes.append("bello did not create or adopt it, so its services were stopped but their data kept")
    ran = git(project.main, "worktree", "remove", path, timeout=300)
    if ran.returncode != 0:
        raise Problem(last_line(ran))
    if branch and state == "yes" and s["deleteBranch"] and branch != project.base:
        ran = git(project.main, "branch", "-D", "--", branch)
        notes.append(f"branch {branch} deleted" if ran.returncode == 0 else last_line(ran))
    elif branch:
        notes.append(f"branch {branch} kept")
    if state == "yes":
        notes.extend(update_base(project))
    return {"removed": path, "notes": notes}


def update_base(project):
    refs = project.bases()
    if len(refs) < 2 or not ancestor(project.main, refs[0], refs[1]):
        return []
    count = int(out(project.main, "rev-list", "--count", f"{refs[0]}..{refs[1]}") or 0)
    if not count:
        return []
    if out(project.main, "symbolic-ref", "--short", "HEAD") != project.base:
        return [f"{project.base} is {count} behind"]
    ran = git(project.main, "merge", "--ff-only", "--quiet", refs[1], timeout=120)
    return [f"{project.base} updated" if ran.returncode == 0 else f"{project.base} is {count} behind"]


def trust(project, seen):
    if project.problem:
        raise Problem(project.problem)
    if seen:
        if seen != settings.digest(project.settings):
            raise Problem("the settings have changed since you read them; check them again")
    else:
        if not sys.stdin.isatty():
            raise Problem("a person has to allow these: press Allow above the prompt or in /worktrees")
        for c in settings.commands(project.settings):
            print(f"{c['name']}: {c['command']}")
        if input("Allow bello to run these commands for this project? [y/N] ").strip().lower() != "y":
            raise Problem("not allowed")
    settings.trust(project.main, project.settings)
    return {"trusted": True}


def main(args):
    cwd = os.getcwd()
    online, unmerged = "--online" in args, "--unmerged" in args
    args = [a for a in args if a not in ("--online", "--unmerged")]
    tip = ""
    if "--tip" in args[:-1]:
        at = args.index("--tip")
        tip = args[at + 1]
        del args[at:at + 2]
    seen = ""
    if "--seen" in args[:-1]:
        at = args.index("--seen")
        seen = args[at + 1]
        del args[at:at + 2]
    command, rest = (args or [""])[0], args[1:]
    if command == "list" and not rest:
        return listing(cwd, online)
    if command == "pending" and not rest:
        return pending(cwd)
    if command == "tools" and not rest:
        return {"tools": tools(Project(cwd))}
    if command == "settings" and not rest:
        project = Project(cwd)
        if project.problem:
            raise Problem(project.problem)
        return {**project.settings, "base": project.base, "main": project.main, "forge": forge(project)}
    if command == "trust" and len(rest) < 2:
        return trust(Project(cwd), "".join(rest))
    if command == "new" and len(rest) in (1, 2):
        return new(Project(cwd), *rest)
    if command == "setup" and len(rest) == 1:
        project = Project(cwd)
        return setup(project, project.tree(rest[0]))
    if command == "adopt" and len(rest) == 1:
        return adopt(Project(cwd), *rest, seen)
    if command == "serve" and len(rest) == 1:
        return serve(Project(cwd), *rest)
    if command == "reset" and len(rest) == 1:
        return reset(Project(cwd), *rest)
    if command == "stop" and len(rest) == 1:
        project = Project(cwd)
        stop_all(project.tree(rest[0])["path"])
        return {"state": "stopped"}
    if command == "log" and len(rest) == 1:
        project = Project(cwd)
        return {"lines": log_lines(project.tree(rest[0])["path"], 200)}
    if command == "rm" and len(rest) == 1:
        project = Project(cwd)
        return remove(project, project.tree(rest[0]), cwd, unmerged, tip)
    sys.exit(__doc__)


if __name__ == "__main__":
    try:
        result = main(sys.argv[1:])
        if result is not None:
            print(json.dumps(result))
    except (Problem, services.Unseen) as e:
        sys.exit(f"error: {e}")
