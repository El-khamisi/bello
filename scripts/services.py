#!/usr/bin/env python3
"""Find and stop the dev services each Claude session has running (Linux and macOS).

  services.py list              JSON: groups of services, one per session or folder
  services.py stop <group key>  stop that group's servers and containers

A server is a process of yours listening on a TCP port below the ephemeral range.
It belongs to the session whose id is in its environment, else to the session that
owns its folder (the one that created the worktree with bello, or WORKTREE_SESSION
in .env), else to the folder. Containers have no
session id, so they go by their compose folder. Containers are stopped, not removed.
"""
import glob
import json
import os
import re
import signal
import subprocess
import sys
import time

MAC = sys.platform == "darwin"
HOME = os.path.expanduser("~")
SKIP = {"claude", "claude-desktop", "com.docker.backend", "epmd", "docker-proxy", "sshd", "code"}
NAMES = {"beam.smp": "Phoenix"}
# Ports that don't speak plain HTTP, so they get no link: TLS, mail and the usual databases and queues.
NOT_WEB = {22, 25, 443, 465, 587, 1025, 1433, 1521, 3306, 4317, 5432, 5672, 6379, 6432, 8443, 9092, 11211, 27017}
# The addresses a published port has when localhost reaches it.
LOCAL = {"0.0.0.0", "[::]", "::", "127.0.0.1", "[::1]"}


class Unseen(Exception):
    """What is running could not be read, which is not the same as nothing running."""


def look(*argv):
    try:
        # No check of the exit code: lsof also fails when it finds nothing.
        return subprocess.run(argv, capture_output=True, text=True, errors="replace", timeout=20).stdout
    except (OSError, subprocess.TimeoutExpired) as e:
        raise Unseen(f"can't run {argv[0]}: {e}")


def run(*argv):
    try:
        return look(*argv)
    except Unseen:
        return ""


def read(path):
    try:
        with open(path, "rb") as f:
            return f.read().decode("utf-8", "replace")
    except OSError:
        return ""


def app_sessions():
    """Claude Code session id -> (key, title), from the desktop app's session files."""
    found = {}
    app = f"{HOME}/Library/Application Support" if MAC else f"{HOME}/.config"
    for path in glob.glob(f"{app}/Claude/claude-code-sessions/**/*.json", recursive=True):
        try:
            s = json.loads(read(path))
            ids = [s.get("cliSessionId"), *(s.get("priorCliSessionIds") or [])]
            for cli in ids:
                if isinstance(cli, str):
                    found[cli] = (s["sessionId"], s.get("title") or "Untitled session")
        except (ValueError, KeyError, TypeError, AttributeError):
            continue
    return found


def session_group(cli, sessions):
    key, title = sessions.get(cli, (cli, f"Session {cli[:8]}"))
    return f"session:{key}", title


def folder_owner(folder):
    line = re.search(r"^(?:export )?WORKTREE_SESSION=(\S+)$", read(f"{folder}/.env"), re.M)
    if line:
        return line.group(1)
    # bello's own note on a worktree it made is in git's folder for that worktree.
    pointer = read(f"{repo_root(folder)}/.git").removeprefix("gitdir:").strip()
    try:
        return json.loads(read(f"{pointer}/bello.json")).get("session") if pointer else None
    except (ValueError, AttributeError):
        return None


def folder_group(folder, sessions):
    owner = folder_owner(folder)
    if owner:
        return session_group(owner, sessions)
    return f"folder:{folder}", os.path.basename(folder)


def repo_root(path):
    while path.startswith(HOME + "/"):
        if os.path.exists(f"{path}/.git"):
            return path
        path = os.path.dirname(path)
    return None


# Reading processes. Linux has /proc and ss; macOS has lsof and ps.

def listeners():
    """(pid, name, port) for each of your processes that listens on a TCP port."""
    if not MAC:
        for line in look("ss", "-Hltnp").splitlines():
            port = int(line.split()[3].rsplit(":", 1)[1])
            for name, pid in re.findall(r'\("([^"]+)",pid=(\d+)', line):
                yield int(pid), name, port
        return
    pid = name = None
    for line in look("lsof", "-nP", "+c", "0", "-a", "-u", str(os.getuid()),
                     "-iTCP", "-sTCP:LISTEN", "-Fpcn").splitlines():
        kind, value = line[:1], line[1:]
        if kind == "p":
            pid = int(value)
        elif kind == "c":
            name = value
        elif kind == "n" and value.rpartition(":")[2].isdigit():
            yield pid, name, int(value.rpartition(":")[2])


def folders(pids):
    """pid -> the folder it runs in, for those that can be read."""
    found = {}
    if not MAC:
        for pid in pids:
            try:
                found[pid] = os.readlink(f"/proc/{pid}/cwd")
            except OSError:
                pass
    elif pids:
        pid = None
        for line in look("lsof", "-a", "-d", "cwd", "-p", ",".join(map(str, pids)), "-Fpn").splitlines():
            if line[:1] == "p":
                pid = int(line[1:])
            elif line[:1] == "n":
                found[pid] = line[1:]
    return found


def session_of(pid):
    """The Claude session that started it. macOS hides this for some programs."""
    if MAC:
        found = re.search(r"(?:^|\s)CLAUDE_CODE_SESSION_ID=(\S+)", run("ps", "-Eww", "-o", "command=", "-p", str(pid)))
    else:
        found = re.search(r"(?:^|\0)CLAUDE_CODE_SESSION_ID=([^\0]+)", read(f"/proc/{pid}/environ"))
    return found and found.group(1)


def claudes():
    """The pids of running Claude Code sessions."""
    if MAC:
        lines = look("ps", "-xww", "-o", "pid=,args=").splitlines()
        ours = re.compile(r"\s*(\d+)\s+(?:\S*/)?(?:.*/claude/versions/|.*/claude-code/|claude(?:\s|$))")
        return [int(m.group(1)) for m in map(ours.match, lines) if m]
    if not os.path.isdir("/proc"):
        raise Unseen("can't read /proc")
    return [int(pid) for pid in os.listdir("/proc")
            if pid.isdigit() and read(f"/proc/{pid}/comm").strip() == "claude"]


# The app bello itself started in a worktree ("serve"). A note in git's folder for the
# worktree says which process it is, and whether it was stopped on purpose.

def git_folder(folder):
    path = f"{folder}/.git"
    if os.path.isdir(path):
        return path
    pointer = read(path).removeprefix("gitdir:").strip()
    return os.path.join(folder, pointer) if pointer else None


def boot():
    """Names this run of the computer: after a restart, old pids mean nothing."""
    return (run("sysctl", "-n", "kern.boottime") if MAC else read("/proc/sys/kernel/random/boot_id")).strip()


def started(pid):
    """When the process began, or "" if it is gone. With the pid, it names one process for good."""
    if MAC:
        found = run("ps", "-o", "stat=,lstart=", "-p", str(pid)).split(None, 1)
        return found[1].strip() if len(found) == 2 and found[0][0] != "Z" else ""
    fields = read(f"/proc/{pid}/stat").rpartition(")")[2].split()
    return fields[19] if len(fields) > 19 and fields[0] != "Z" else ""


def served(folder):
    try:
        found = json.loads(read(f"{git_folder(folder)}/bello-serve.json"))
        return found if isinstance(found, dict) else None
    except ValueError:
        return None


def note_served(folder, note):
    path = f"{git_folder(folder)}/bello-serve.json"
    with open(path + ".new", "w", encoding="utf-8") as f:
        json.dump(note, f)
    os.replace(path + ".new", path)


def is_up(note):
    return bool(note) and note.get("boot") == boot() and started(note.get("pid")) == note.get("started") != ""


def end_served(folder):
    """Stop the app bello started there, with all it started in turn, such as a file watcher."""
    note = served(folder)
    if not note:
        return
    note_served(folder, {**note, "stopped": True})
    if is_up(note):
        try:
            os.killpg(note["pid"], signal.SIGTERM)
        except OSError:
            pass


def first_ephemeral_port():
    found = run("sysctl", "-n", "net.inet.ip.portrange.first") if MAC else \
        read("/proc/sys/net/ipv4/ip_local_port_range")
    return int((found.split() or ["49152" if MAC else "32768"])[0])


def servers():
    low, ports = first_ephemeral_port(), {}
    for pid, name, port in listeners():
        if port < low and name not in SKIP:
            ports.setdefault((pid, name), set()).add(port)
    cwds = folders([pid for pid, _ in ports])
    for (pid, name), used in ports.items():
        if pid in cwds:
            yield pid, NAMES.get(name, name), sorted(used), cwds[pid], session_of(pid)


def published(text):
    """The host ports in Docker's Ports column, and those of them a browser can open."""
    ports, web = set(), set()
    found = re.findall(r"(\S+):(\d+)(?:-(\d+))?->(\d+)(?:-\d+)?/tcp", text)
    for host, first, last, inside in found:
        for i, port in enumerate(range(int(first), int(last or first) + 1)):
            ports.add(port)
            if host in LOCAL and int(inside) + i not in NOT_WEB:
                web.add(port)
    return sorted(ports), sorted(web)


def containers():
    """(id, service, folder, ports column) for each running Compose container."""
    fmt = '{{.ID}}\t{{.Label "com.docker.compose.service"}}\t{{.Label "com.docker.compose.project.working_dir"}}\t{{.Ports}}'
    for line in run("docker", "ps", "--format", fmt).splitlines():
        cid, service, folder, ports = line.split("\t")
        if folder:
            yield cid, service, folder, ports


def scan():
    sessions, groups = app_sessions(), {}

    def add(group, folder, service):
        key, title = group
        g = groups.setdefault(key, {"key": key, "title": title, "folders": [], "services": []})
        name = os.path.basename(folder)
        if name not in g["folders"]:
            g["folders"].append(name)
        g["services"].append({**service, "folder": folder})

    for pid, name, ports, cwd, cli in servers():
        root = repo_root(cwd)
        if not cli and not root:
            continue
        group = session_group(cli, sessions) if cli else folder_group(root, sessions)
        add(group, root or cwd, {"kind": "server", "id": str(pid), "name": name, "ports": ports,
                                  "web": [port for port in ports if port not in NOT_WEB]})
    for cid, service, folder, text in containers():
        ports, web = published(text)
        add(folder_group(folder, sessions), folder,
            {"kind": "container", "id": cid, "name": service, "ports": ports, "web": web})

    cli = os.environ.get("CLAUDE_CODE_SESSION_ID")
    current = session_group(cli, sessions)[0] if cli else None
    return {"current": current, "groups": sorted(groups.values(), key=lambda g: g["key"] != current)}


def stop(key):
    # Scan again instead of trusting ids from an old drawing: a pid can be reused.
    group = next((g for g in scan()["groups"] if g["key"] == key), None)
    if not group:
        return {"stopped": 0, "failed": []}
    for folder in {s["folder"] for s in group["services"] if s["kind"] == "server"}:
        end_served(folder)
    for s in group["services"]:
        if s["kind"] == "server":
            try:
                os.kill(int(s["id"]), signal.SIGTERM)
            except OSError:
                pass
    ids = [s["id"] for s in group["services"] if s["kind"] == "container"]
    if ids:
        subprocess.run(["docker", "stop", *ids], capture_output=True, timeout=90)
    wanted = {s["id"] for s in group["services"]}
    for _ in range(20):
        left = [s for g in scan()["groups"] for s in g["services"] if s["id"] in wanted]
        if not left:
            break
        time.sleep(0.5)
    return {"stopped": len(wanted) - len(left), "failed": [s["name"] for s in left]}


def main():
    if sys.argv[1:] == ["list"]:
        print(json.dumps(scan()))
    elif len(sys.argv) == 3 and sys.argv[1] == "stop":
        print(json.dumps(stop(sys.argv[2])))
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    try:
        main()
    except Unseen as e:
        sys.exit(f"error: {e}")
