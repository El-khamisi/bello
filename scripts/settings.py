"""A project's bello settings: .bello.json in its main checkout, then BELLO_* variables."""
import hashlib
import json
import os
import re

FILE = ".bello.json"
DEFAULTS = {
    "base": "",               # branch to start from and merge into; "" = the remote's default
    "path": "../{slug}",      # where a new worktree goes, from the main checkout
    "envFile": ".env",        # copied from the main checkout, then given the values below
    "ports": {},              # variable -> "4000+n" or "9000+2n"
    "env": {},                # variable -> text; {slug}, {slug_}, {branch}, {repo}, {n}, {PORT}…
    "copy": [],               # files or folders to copy from the main checkout
    "start": "",              # starts the worktree's services
    "setup": "",              # installs, migrates, seeds
    "serve": "",              # runs the app, and keeps running; bello puts it in the background
    "check": "",              # what must pass before a merge; read by the skills, never run by bello
    "teardown": "",           # deletes the worktree's services and data
    "merged": "",             # exits 0 if $BELLO_BRANCH is merged, 1 if not
    "forge": "auto",          # auto, github, gitlab or none
    "deleteBranch": False,    # delete a merged branch with its worktree
}
COMMANDS = ("start", "setup", "serve", "teardown", "merged")  # the ones bello runs itself
PORT = re.compile(r"(\d+)(?:\+(\d*)n)?")
NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


class Problem(Exception):
    """Something to tell the user, in one line."""


def variable(key):
    return "BELLO_" + re.sub(r"([A-Z])", r"_\1", key).upper()


def override(key, text):
    default = DEFAULTS[key]
    if isinstance(default, str):
        return text
    try:
        return json.loads(text)
    except ValueError:
        raise Problem(f"{variable(key)} must be JSON, such as {json.dumps(default)}")


def inside(path):
    parts = os.path.normpath(path).split(os.sep)
    return bool(path) and not os.path.isabs(path) and ".." not in parts and parts != ["."]


def check(found):
    for key, value in found.items():
        if key not in DEFAULTS:
            raise Problem(f"unknown setting \"{key}\"; use one of {', '.join(DEFAULTS)}")
        if type(value) is not type(DEFAULTS[key]):
            raise Problem(f"\"{key}\" must look like {json.dumps(DEFAULTS[key])}")
    for key in ("ports", "env"):
        for name, value in found[key].items():
            if not NAME.fullmatch(name) or not isinstance(value, str):
                raise Problem(f"\"{key}\" must map variable names to text; check \"{name}\"")
    for name, value in found["ports"].items():
        if not PORT.fullmatch(value):
            raise Problem(f"port {name} must look like \"4000+n\" or \"9000+2n\"")
    for path in [*found["copy"], found["envFile"]]:
        if not isinstance(path, str) or not inside(path):
            raise Problem(f"{path!r} must be a path inside the project")
    if found["forge"] not in ("auto", "github", "gitlab", "none"):
        raise Problem("\"forge\" must be auto, github, gitlab or none")


def load(main):
    """The settings of the project whose main checkout is `main`."""
    found = dict(DEFAULTS)
    try:
        with open(os.path.join(main, FILE), encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            raise Problem(f"{FILE} must hold a JSON object")
        found.update(data)
    except FileNotFoundError:
        pass
    except (OSError, ValueError) as e:
        raise Problem(f"can't read {FILE}: {e}")
    for key in DEFAULTS:
        if os.environ.get(variable(key)):
            found[key] = override(key, os.environ[variable(key)])
    check(found)
    return found


# A cloned project's settings can hold any command, so none runs until the person
# has allowed these exact settings. Any change to them asks again.

def trust_file():
    state = os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state")
    return os.path.join(state, "bello", "trusted.json")


def trusted():
    try:
        with open(trust_file(), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def digest(settings):
    # Left out while it is empty, so that projects allowed before it existed aren't asked again.
    shown = {key: value for key, value in settings.items() if key != "serve" or value}
    return hashlib.sha256(json.dumps(shown, sort_keys=True).encode()).hexdigest()


def commands(settings):
    return [{"name": name, "command": settings[name]} for name in COMMANDS if settings[name]]


def is_trusted(main, settings):
    return not commands(settings) or trusted().get(main) == digest(settings)


def trust(main, settings):
    path = trust_file()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = {**trusted(), main: digest(settings)}
    with open(path + ".new", "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(path + ".new", path)
