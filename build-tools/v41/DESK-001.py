"""DESK-001: align Yuki-Desktop to the official main, inventory its storage inside the host's build
slot, plan a dry-run cleanup and govern the build slot through yuki-core's K16 tools (stage A); then
build it cold and warm, probe one package of this Mac's OS and arch, and remove what the build made,
each run measured under K16 in the same slot (stage B).

node build-tools/check-v41.mjs DESK-001 --out DIR                      # the formal run, with its manifest
python3.12 -I build-tools/v41/DESK-001.py --workspace DIR --out DIR    # the same case without the manifest

Either way build-tools/v41/core_tools.py loads yuki-core's locked files from verified bytes before any
check runs. The K00 checks run first, on fake inputs in a temporary folder. The host's own state then
fills the named artifacts, inventoried and measured inside the host's build slot: the one a driver
holds and names in YUKI_V4_LEASE, else one this run takes. A host whose roots.json registers no Desktop
checkout is not observed by stage A. Stage B runs only once every K00 check passed and stage A let it
start: npm ci and npm run build in the checkout this case runs from, then, on macOS, electron-builder's
--dir package and, when the host has room for it, the DMG. Nothing outside what stage B made is
deleted, and what it made is gone when it ends.

A K00 check starts the wrapper itself with DESK001_K00_PROBE set: a case started that way stops
once the tools are loaded, so no check ever runs the whole case again."""

import argparse
import contextlib
import ctypes
import getpass
import hashlib
import inspect
import json
import os
import plistlib
import re
import shlex
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import uuid
from pathlib import Path, PureWindowsPath
from unittest import mock

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
CARD = "DESK-001"
LOCK = ROOT / "ci/v4/core-tools.lock.json"
ARTIFACTS = ("desktop-baseline-lock.json", "desktop-inventory-before-after.json", "desktop-cleanup-plan.json",
             "desktop-protected-evidence-index.json", "desktop-slot-receipt.json", "desktop-cold-warm-build.json")
GIT_LOCATORS = ("GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY",
                "GIT_ALTERNATE_OBJECT_DIRECTORIES")
PROBE = "DESK001_K00_PROBE"  # set by wrapper_lock for each wrapper it starts
CHECKS = []
TOOLS = budget = inventory = clean = desktop = POLICY = FAST = None
FIXTURE_GIT = {}  # an empty hooks folder and empty global and system configurations the fixtures own


def k00(test):
    CHECKS.append(test)
    return test


class Context:
    def __init__(self):
        self.assertions = []
        self.group = "K00"

    def check(self, name, passed, detail=None):
        entry = {"group": self.group, "name": name, "passed": bool(passed)}
        if not passed and detail is not None:
            entry["detail"] = detail
        self.assertions.append(entry)

    def equal(self, name, actual, expected):
        self.check(name, actual == expected, {"actual": actual, "expected": expected})

    def rejects(self, name, error, action):
        try:
            action()
        except error:
            self.check(name, True)
            return
        self.check(name, False, f"no {error.__name__}")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def git(cwd, *args):
    """git in a fixture repository. The repository, index, hooks and configuration the caller's
    environment names never reach it."""
    env = {k: v for k, v in os.environ.items() if k.upper() not in GIT_LOCATORS and not k.upper().startswith("GIT_CONFIG")}
    env.update(GIT_CONFIG_GLOBAL=FIXTURE_GIT["global"], GIT_CONFIG_SYSTEM=FIXTURE_GIT["system"])
    done = subprocess.run(["git", "-c", f"core.hooksPath={FIXTURE_GIT['hooks']}", "-c", "user.name=fixture",
                           "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false",
                           "-c", "init.defaultBranch=main", "-c", "core.autocrlf=false", *args],
                          cwd=cwd, env=env, check=True, capture_output=True, text=True)
    return done.stdout.strip()


def commit(repo, name, text):
    write(repo / name, text.encode("utf-8"))
    git(repo, "add", name)
    git(repo, "commit", "-q", "-m", name)
    return git(repo, "rev-parse", "HEAD")


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def tree(top):
    """Every file below top with its bytes' digest, .git folders left out."""
    return sorted((str(p.relative_to(top)), sha256(p.read_bytes())) for p in Path(top).rglob("*")
                  if p.is_file() and ".git" not in p.relative_to(top).parts)


def fake_host(base, name, repos=("desktop",), env_root=False):
    """A host of its own under base/name: a controlled root, an env root (made when env_root), a lock
    and git repositories that ignore dist/, out/, docs/local/, .cache/ and target/, each with an
    origin/main at its first commit, as a fetched checkout has. Its lock lies outside its controlled
    root, so a lease's files never count in its total."""
    folder = base / name
    (folder / "controlled").mkdir(parents=True)
    if env_root:
        (folder / "env").mkdir()
    for repo in repos:
        (folder / repo).mkdir()
        git(folder / repo, "init", "-q")
        commit(folder / repo, ".gitignore", "dist/\nout/\ndocs/local/\n.cache/\ntarget/\n")
        git(folder / repo, "update-ref", "refs/remotes/origin/main", "HEAD")
    return folder, budget.host(fake_roots(name, repos), name, folder)


def fake_roots(name, repos=("desktop",)):
    """The roots.json fake_host() gives its host, whose {workspace} is the host's own folder."""
    return {"format": 1, "hosts": {name: {
        "platforms": {"any": {"controlled_root": "{workspace}/controlled", "env_root": "{workspace}/env"}},
        "repos": {repo: "{workspace}/" + repo for repo in repos}, "protected": [], "toolchains": [],
        "archive": "{workspace}/archive", "lock": "{workspace}/lock"}}}


def pinned(repo, commit=None):
    """yuki-core's verified files with the Desktop pin moved to commit, repo's HEAD unless given, and
    origin/main moved there too: with HEAD, a main checkout aligned with its pin."""
    head = commit or git(repo, "rev-parse", "HEAD")
    git(repo, "update-ref", "refs/remotes/origin/main", head)
    lock = json.loads(TOOLS.files[desktop.INTEGRATION])
    lock["desktop_main"] = head
    return dict(TOOLS.files, **{desktop.INTEGRATION: json.dumps(lock).encode()})


def placed(path, places):
    """path as the checks name it: its most specific placeholder, then "/" and the rest."""
    for mark, top in sorted(places.items(), key=lambda item: len(str(item[1])), reverse=True):
        try:
            return mark + "/" + path.relative_to(top).as_posix()
        except ValueError:
            continue
    return str(path)


def entry_at(plan, path, places):
    """The action of plan at path, the fixture's own path, {} when there is none: each action found by
    the bytes it records through desktop.located(), as clean.py would find it, whatever separator the
    plan was published with."""
    return next((a for a in plan["actions"] if desktop.located(a, places) == path), {})


PATH_END = r"(?=$|[\\/\s\"',:;)\]}])"  # where a path or a component of one ends in text
PATH_START = r"(?<![^\s\"'(\[{=,;:])"  # where a path starts in text: nothing but a delimiter before it


def personal(value, hosts, login):
    """Why value names something personal, [] when it does not: one of hosts, as given or resolved and
    written with either separator, starting where a path starts and ending where one ends; the login as
    a whole component of a path; or a string that is the login. Keys and values are read. A file-system
    root names nobody, and text that holds the login's letters, such as npm ci or ci/v4/roots.json, is
    no personal data. Case is ignored where the file system ignores it."""
    flags = re.IGNORECASE if os.name == "nt" else 0
    forms = set()
    for host in hosts:
        for path in (Path(host), Path(host).resolve()):
            if path != Path(path.anchor):
                forms |= {str(path), path.as_posix()}
    checks = [(f"names the host path {form}", re.compile(PATH_START + re.escape(form) + PATH_END, flags))
              for form in sorted(forms, key=len, reverse=True)]
    checks.append((f"names the login {login} as a path component",
                   re.compile(r"(?<=[\\/])" + re.escape(login) + PATH_END, flags)))
    found, stack = set(), [value]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            stack += [*item.keys(), *item.values()]
        elif isinstance(item, (list, tuple)):
            stack += item
        elif isinstance(item, str):
            found |= {why for why, pattern in checks if pattern.search(item)}
            if (item.casefold() == login.casefold()) if flags else item == login:
                found.add(f"is the login {login}")
    return sorted(found)


def fake_probe(held=(), seen=None):
    """An open-file probe that sees every process and finds a fake Electron holding the paths in held;
    each call is noted in seen."""
    held = {str(Path(p)) for p in held}

    def probe(paths):
        if seen is not None:
            seen.append(list(map(str, paths)))
        return {"held": {p: ["Electron"] for p in paths if str(Path(p)) in held}, "complete": True, "gaps": [],
                "failures": [], "method": "fake", "scope": "fake"}
    return probe


def releases(*assets, readable=True):
    """A fake Release list: (id, name, digest or None, state) of each published asset."""
    return lambda: {"readable": readable, "why": None if readable else "fake: the list could not be read",
                    "assets": [{"id": i, "name": n, "digest": d, "state": s, "tag": "v1.0.0"} for i, n, d, s in assets]}


def facts(**changes):
    return {"mounted": [], "probe": fake_probe(), "releases": releases(), **changes}


def slot_owner(lock):
    """(owner, verdict) of the current generation of the slot at lock, as a waiter judges it."""
    if not Path(lock).is_dir():
        return None, "absent"
    lease = budget.Lease(lock, "observer", POLICY)
    n = lease.current()
    if n < 0:
        return None, "none"
    return (lease._generation(n)[1] or {}).get("owner"), lease.judge(n)[0]


def generation(lock):
    """The slot's current generation, -1 while its lock directory does not exist yet."""
    return budget.Lease(lock, "reader", POLICY).current() if Path(lock).is_dir() else -1


def recording(cfg, seen, held=(), mounted=(), assets=None, fails=False):
    """Host reads for stage_a() that note the slot's holder each time they inventory or observe, and an
    observer doing the same, which raises when fails."""
    probe = fake_probe(held)

    def noted(paths):
        seen.append(("inventory", slot_owner(cfg["lock"])))
        return probe(paths)

    def observe():
        seen.append(("observe", slot_owner(cfg["lock"])))
        if fails:
            raise OSError("the walk could not finish")
        return budget.observe_host(cfg)
    return {"mounted": lambda: list(mounted), "probe": noted, "releases": assets or releases()}, observe


def logged_recovery(lock, n):
    """What the slot's own log records generation n's holder recovered when it took the slot: the entry of
    each "recovered" or "recovery skipped" line it wrote right before its "acquired" line, waiters' "busy"
    lines between them passed over; None when that line says nothing was recovered or is not found."""
    try:
        lines = [json.loads(line) for line in (Path(lock) / "lease-log.jsonl").read_text(encoding="utf-8").splitlines()]
    except (OSError, ValueError):
        return None
    at = next((i for i in range(len(lines) - 1, -1, -1)
               if lines[i].get("event") == "acquired" and lines[i].get("generation") == n), None)
    if at is None or not lines[at].get("recovered"):
        return None
    found = []
    for line in reversed(lines[:at]):
        if line.get("event") == "busy":
            continue
        if line.get("event") not in ("recovered", "recovery skipped") or line.get("owner") != lines[at].get("owner"):
            break
        found.insert(0, {key: value for key, value in line.items() if key not in ("at", "event", "owner")})
    return found or None


def logged(lock, n, owner):
    """The events the slot's append-only log records for generation n under owner, in order."""
    try:
        text = (Path(lock) / "lease-log.jsonl").read_text(encoding="utf-8")
    except OSError:
        return []
    events = []
    for line in text.splitlines():
        with contextlib.suppress(ValueError):
            entry = json.loads(line)
            if isinstance(entry, dict) and entry.get("generation") == n and entry.get("owner") == owner:
                events.append(entry.get("event"))
    return events


def slot_problems(receipt, lock, policy, places, token=None):
    """Why the slot a receipt records is not this run's own, [] when it is. A slot this run took is the
    generation the receipt names: its record names this process as the holder its generation file
    recorded while it held the slot, and the release its marker recorded right after, with the slot
    never lost; the slot's append-only log records that owner acquiring and releasing that generation;
    and the recovery the receipt shows beside the plan's deleted_bytes is the one the log records for
    it. Nothing is read from the generation's own files, which a later holder prunes. An inherited slot
    is the live generation of the token this run was given, held by the holder the receipt names. No
    generation is found by its owner's name alone."""
    slot, cleanup = receipt["slot"], receipt.get("cleanup") or {}
    problems = []
    if cleanup.get("slot_recovery") != slot.get("recovery"):
        problems.append("the recovery beside deleted_bytes is not the slot record's")
    if slot.get("slot") == "taken":
        n = slot.get("generation")
        holder, released = slot.get("holder") or {}, slot.get("released") or {}
        if [holder.get("generation"), holder.get("owner"), holder.get("pid"), holder.get("start")] \
                != [n, slot.get("owner"), os.getpid(), budget.process_start(os.getpid())]:
            problems.append(f"generation {n} is not held by this run")
        if released.get("generation") != n or not released.get("at") or released.get("lost") is not None:
            problems.append(f"generation {n} was not released")
        events = logged(lock, n, slot.get("owner"))
        if "acquired" not in events or "released" not in events[events.index("acquired"):]:
            problems.append(f"the slot's log records no acquiring and releasing of generation {n} by {slot.get('owner')}")
        if desktop.published(logged_recovery(lock, n), places) != slot.get("recovery"):
            problems.append(f"the slot's log records another recovery for generation {n}")
    elif slot.get("slot") == "inherited":
        try:
            holder = budget.held_by(lock, token, policy)
        except budget.Busy as error:
            return problems + [f"the inherited slot is not the token's: {error}"]
        if [holder.get("generation"), holder.get("owner")] != [slot.get("generation"), slot.get("holder")]:
            problems.append("the inherited slot is not the live generation of this run's token")
        if slot.get("recovery") is not None:
            problems.append("an inherited slot records a recovery of its own")
    else:
        problems.append(f"no slot: {slot.get('slot')}")
    return problems


FAKE_NPM = """import json, os, re, subprocess, sys, time
plan = json.loads(os.environ["FAKE_NPM"])
key = " ".join(sys.argv[1:])
LINGER = ("import os, sys, time\\n"
          "open(sys.argv[1], 'w').write(str(os.getpid()))\\n"
          "while True:\\n"
          "    os.makedirs(os.path.join('out', 'main'), exist_ok=True)\\n"
          "    with open(os.path.join('out', 'main', 'late.log'), 'a') as handle:\\n"
          "        handle.write('x')\\n"
          "    time.sleep(0.05)\\n")


def matching(table):
    return [value for pattern, value in table.items() if re.fullmatch(pattern, key)]


with open(plan["record"], "a", encoding="utf-8") as handle:
    handle.write(json.dumps({"args": sys.argv[1:], "cwd": os.getcwd(), "env": dict(os.environ)}) + "\\n")
for pid_file in matching(plan.get("linger", {})):  # a grandchild that keeps writing in the checkout until killed
    subprocess.Popen([sys.executable, "-c", LINGER, pid_file], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
for found in matching(plan.get("links", {})):
    for link, target in [(link, target) for link, target in found if not os.path.lexists(link)]:
        os.makedirs(os.path.dirname(link) or ".", exist_ok=True)
        try:
            os.symlink(target, link, target_is_directory=True)
        except OSError:
            import _winapi
            _winapi.CreateJunction(target, link)
time.sleep(max([0.5] + matching(plan.get("sleep", {}))))  # long enough for the stage to observe it working
children = [{}] if plan.get("spawn", True) else []
for found in matching(plan.get("children", {})):
    children += found
os.makedirs(plan["programs"], exist_ok=True)
for child in children:
    script = os.path.join(plan["programs"], child.get("program", "npm") + ".js")
    open(script, "a").close()
    env = dict(os.environ)
    for name, value in child.get("env", {}).items():
        for old in [old for old in env if os.name == "nt" and old.upper() == name.upper()]:
            del env[old]
        env[name] = os.path.expandvars(value)
    subprocess.run([plan["node"], script], env=env, check=True)
for found in matching(plan.get("files", {})):
    for target, size in found:
        path = os.path.expandvars(target)
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        with open(path, "wb") as handle:
            handle.write(size.encode() if isinstance(size, str) else b"x" * size)
for code in matching(plan.get("exit", {})):
    sys.exit(code)
"""


# hdiutil and ditto as the packaging probe runs them, each call recorded: create writes a small image,
# attach mounts it at a folder outside every measured root, notes it as attached on /dev/disk90 and prints
# hdiutil's plist, ditto copies the app there, detach forgets the disk it names, info lists what is
# attached, resize shrinks the image and convert writes the compressed one. plan["fail"] maps a pattern
# the whole call matches ("hdiutil detach .*") to the code it exits with instead; plan["tool_sleep"] makes
# a tool take that many seconds; plan["reattach"] has convert leave the staging image attached again, on
# /dev/disk91, as another process would; plan["reused"] names an image that, at the first detach, has
# taken /dev/disk90 once the staging image was detached elsewhere; plan["unlisted"] has attach leave the
# staging image unlisted, as one detached elsewhere at once.
FAKE_TOOL = """import json, os, plistlib, re, shutil, sys, time
plan = json.loads(os.environ["FAKE_NPM"])
tool = os.path.basename(sys.argv[0]).split(".")[0]
args = sys.argv[1:]
with open(plan["tools"], "a", encoding="utf-8") as handle:
    handle.write(json.dumps({"tool": tool, "args": args}) + "\\n")


def attached(images=None):
    if images is not None:
        with open(plan["attached"], "w", encoding="utf-8") as handle:
            json.dump(images, handle)
    try:
        with open(plan["attached"], encoding="utf-8") as handle:
            return json.load(handle)
    except OSError:
        return []


if plan.get("reused") and args[:1] == ["detach"] and not os.path.exists(plan["attached"] + ".reused"):
    attached([{"image-path": plan["reused"], "system-entities": [{"dev-entry": "/dev/disk90"}]}])
    open(plan["attached"] + ".reused", "w").close()
for pattern, code in plan.get("fail", {}).items():
    if re.fullmatch(pattern, " ".join([tool] + args)):
        sys.exit(code)
time.sleep(plan.get("tool_sleep", {}).get(tool, 0))
mount = os.path.join(plan["volumes"], "DESK001")


if tool == "ditto":
    shutil.copytree(args[0], args[1], symlinks=True)
elif args[0] == "create":
    with open(args[-1], "wb") as handle:
        handle.write(b"s" * 65536)
elif args[0] == "attach":
    os.makedirs(mount, exist_ok=True)
    entities = [{"dev-entry": "/dev/disk90", "content-hint": "GUID_partition_scheme"},
                {"dev-entry": "/dev/disk90s1", "content-hint": "Apple_HFS", "mount-point": mount}]
    if not plan.get("unlisted"):
        attached(attached() + [{"image-path": os.path.realpath(args[-1]), "system-entities": entities}])
    sys.stdout.buffer.write(plistlib.dumps({"system-entities": entities}))
elif args[0] == "detach":
    attached([image for image in attached()
              if args[-1] not in [entity["dev-entry"] for entity in image["system-entities"]]])
    shutil.rmtree(mount, ignore_errors=True)
elif args[0] == "info":
    sys.stdout.buffer.write(plistlib.dumps({"images": attached()}))
elif args[0] == "resize":
    os.truncate(args[-1], 32768)
elif args[0] == "convert":
    with open(args[args.index("-o") + 1], "wb") as handle:
        handle.write(b"z" * 16384)
    if plan.get("reattach"):
        attached(attached() + [{"image-path": os.path.realpath(args[1]),
                                "system-entities": [{"dev-entry": "/dev/disk91"}]}])
"""


def fake_npm(base):
    """A folder holding an npm that records its arguments, working directory and environment, starts a
    Node process for itself and each child FAKE_NPM's plan names for its arguments, each running a script
    named after the program it stands for, with the variables the plan gives it, then writes the files
    the plan names and exits as the plan says. Each plan key is a pattern the whole argument line
    matches. Beside it, hdiutil and ditto as FAKE_TOOL makes them."""
    folder = base / "fake-bin"
    folder.mkdir()
    for name, script in (("npm", FAKE_NPM), ("hdiutil", FAKE_TOOL), ("ditto", FAKE_TOOL)):
        (folder / f"{name}.py").write_text(script, encoding="utf-8")
        if os.name == "nt":
            (folder / f"{name}.cmd").write_text(f'@"{sys.executable}" "%~dp0{name}.py" %*\r\n', encoding="utf-8")
        else:
            (folder / name).write_text(f"#!{sys.executable}\n" + script, encoding="utf-8")
            (folder / name).chmod(0o755)
    return folder


def npm_env(folder, record, files, **plan):
    node = os.environ.get("YUKI_V4_NODE") or shutil.which("node")
    return {"PATH": str(folder) + os.pathsep + os.environ.get("PATH", ""),
            "FAKE_NPM": json.dumps({"record": str(record), "files": files, "node": node,
                                    "programs": str(folder / "programs"), "tools": str(folder / "tools.jsonl"),
                                    "volumes": str(folder / "volumes"), "attached": str(folder / "attached.json"),
                                    **plan})}


def calls(record):
    return [json.loads(line) for line in record.read_text(encoding="utf-8").splitlines()] if record.exists() else []


def inside(path, top):
    path, top = Path(path).resolve(), Path(top).resolve()
    return path == top or top in path.parents


def dir_link(link, target):
    """link as a link to the folder target: a symbolic link, or on Windows without the right to make one
    a junction, which the shared scanner counts as a link too."""
    try:
        link.symlink_to(target, target_is_directory=True)
    except OSError:
        if os.name != "nt":
            raise
        import _winapi
        _winapi.CreateJunction(str(target), str(link))


def sealable(base):
    """Whether a file whose permissions are taken away cannot be read here: not on Windows, nor as root."""
    probe = base / "sealed-probe"
    probe.write_bytes(b"x")
    probe.chmod(0)
    try:
        probe.read_bytes()
        return False
    except PermissionError:
        return True
    finally:
        probe.chmod(0o644)


@k00
def alignment(ctx, base):
    """The checkout fast-forwards only when it is clean, on main, holds no commit of its own and the pin
    is origin/main; the check itself changes nothing."""
    root = base / "align"
    seed = root / "seed"
    seed.mkdir(parents=True)
    git(seed, "init", "-q")
    c1 = commit(seed, "README.md", "one\n")
    origin = root / "origin.git"
    git(root, "clone", "-q", "--bare", str(seed), str(origin))
    git(seed, "remote", "add", "origin", str(origin))

    def clone(name, *extra):
        git(root, "clone", "-q", *extra, str(origin), str(root / name))
        return root / name
    early = {name: clone(name) for name in ("behind", "stale")}
    git(seed, "switch", "-q", "-c", "side")
    commit(seed, "side.txt", "side\n")
    git(seed, "push", "-q", "origin", "side")
    git(seed, "switch", "-q", "main")
    c2 = commit(seed, "README.md", "two\n")
    git(seed, "push", "-q", "origin", "main")
    for repo in early.values():
        git(repo, "fetch", "-q", "origin")
    late = {name: clone(name) for name in ("aligned", "dirty", "untracked", "local", "branch")}
    diverged = clone("diverged", "-b", "side")
    git(diverged, "branch", "-m", "side", "main")
    (late["dirty"] / "README.md").write_text("edited\n", encoding="utf-8")
    (late["untracked"] / "new.txt").write_text("new\n", encoding="utf-8")
    commit(late["local"], "local.txt", "mine\n")
    git(late["branch"], "switch", "-q", "-c", "feature")
    cases = {
        "a clean main at the pin is aligned": (late["aligned"], c2, "aligned", []),
        "a clean main behind the pin fast-forwards": (early["behind"], c2, "fast-forward", []),
        "a dirty checkout is refused": (late["dirty"], c2, "refuse", ["dirty"]),
        "an untracked file is refused": (late["untracked"], c2, "refuse", ["untracked"]),
        "a local-only commit is refused": (late["local"], c2, "refuse", ["local-only", "not-ancestor"]),
        "a HEAD origin/main does not descend from is refused": (diverged, c2, "refuse", ["not-ancestor"]),
        "a pin origin/main has moved past is stale": (early["stale"], c1, "refuse", ["stale-pin"]),
        "a pin that is no commit here is refused": (late["aligned"], "0" * 40, "refuse", ["pin-missing", "stale-pin"]),
        "another branch is refused": (late["branch"], c2, "refuse", ["not-on-branch"]),
    }
    for name, (repo, pin, action, problems) in cases.items():
        head, status = git(repo, "rev-parse", "HEAD"), git(repo, "status", "--porcelain=v1")
        result = desktop.alignment(repo, pin)
        ctx.equal(name, [result["action"], sorted(p["check"] for p in result["problems"])], [action, problems])
        ctx.equal(name + ", and the check changes nothing", [git(repo, "rev-parse", "HEAD"),
                                                              git(repo, "status", "--porcelain=v1")], [head, status])
    ctx.equal("a stale pin names the new origin/main", desktop.alignment(early["stale"], c1)["origin"], c2)


@k00
def fixture_git(ctx, base):
    """A fixture's git never reaches the repository, index, hooks or configuration the caller's
    environment names (review B13)."""
    caller = base / "caller"
    caller.mkdir()
    git(caller, "init", "-q")
    head = commit(caller, "a.txt", "caller\n")
    hooks, marker, index = base / "caller-hooks", base / "hook-ran", base / "caller-index"
    write(hooks / "pre-commit", f"#!/bin/sh\necho ran > '{marker.as_posix()}'\n".encode())
    (hooks / "pre-commit").chmod(0o755)
    write(base / "caller.gitconfig", f"[core]\n\thooksPath = {hooks.as_posix()}\n".encode())
    names = (*GIT_LOCATORS, "GIT_CONFIG_GLOBAL")
    saved = {name: os.environ.get(name) for name in names}
    os.environ.update(GIT_DIR=str(caller / ".git"), GIT_WORK_TREE=str(caller), GIT_INDEX_FILE=str(index),
                      GIT_CONFIG_GLOBAL=str(base / "caller.gitconfig"))
    repo = base / "fixture"
    repo.mkdir()
    try:
        git(repo, "init", "-q")
        commit(repo, "b.txt", "fixture\n")
    except subprocess.CalledProcessError as error:
        ctx.check("the fixture's git ran", False, error.stderr)
    finally:
        for name, value in saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
    ctx.check("the fixture committed in its own repository",
              (repo / ".git").is_dir() and git(repo, "log", "--format=%s") == "b.txt")
    ctx.equal("the caller's repository is untouched", [git(caller, "rev-parse", "HEAD"),
                                                        git(caller, "status", "--porcelain=v1")], [head, ""])
    ctx.check("the caller's index file is never written", not index.exists())
    ctx.check("the caller's hooks never run", not marker.exists())


def plan_fixture(base):
    """The fake host the dry-run plan checks read: every kind of Desktop storage, and the receipts that
    name some of it."""
    folder, cfg = fake_host(base, "plan")
    repo, home, tmp = folder / "desktop", folder / "home", folder / "tmp"
    dist, gone = repo / "dist", folder / "archive/0123456789abcdef/Yuki-Desktop"
    commit(repo, "docs/report.md", "打包結果見dist/tracked-named.zip，已上傳。\n")
    # This card's own plan names every candidate; it is no receipt in any checkout that holds it.
    commit(repo, "build-tools/v41-cleanup-plan.json", '{"actions": [{"path": "{workspace}/desktop/dist/loose.sparseimage"}]}\n')
    git(repo, "worktree", "add", "-q", "-b", "card", str(folder / "card"))
    git(repo, "worktree", "add", "-q", "-b", "other", str(folder / "other"))
    # A tracked receipt deleted from the working tree is still read, as HEAD holds it; no worktree has it.
    commit(repo, "docs/gone.md", "映像在dist/git-named.sparseimage\n")
    (repo / "docs/gone.md").unlink()
    # An ordinary receipt in the card's worktree counts like any other.
    write(folder / "card/notes.md", "dist/card-named.sparseimage 由本卡worktree裡的筆記點名\n".encode())
    # An earlier DESK-001 attempt's plan and inventory name the candidates they judged: its manifest
    # lists them, or names the card while listing none, as a run that failed early writes it. They vouch
    # for nothing; a note someone wrote in that folder still does.
    attempts = folder / "card/artifacts/DESK-001"
    named = {"desktop-cleanup-plan.json": "{workspace}/desktop/dist/vouched.sparseimage",
             "desktop-inventory-before-after.json": "{workspace}/desktop/dist/vouched.sparseimage"}
    for name, path in named.items():
        write(attempts / "r1" / name, json.dumps({"actions": [{"path": path}]}).encode())
    write(attempts / "r1/manifest.json", json.dumps({"card": "DESK-001", "status": "verified", "artifacts": {
        name: sha256((attempts / "r1" / name).read_bytes()) for name in named}}).encode())
    write(attempts / "r2/desktop-cleanup-plan.json", b'{"actions": [{"path": "dist/unlisted-attempt.sparseimage"}]}')
    write(attempts / "r2/manifest.json", json.dumps({"card": "DESK-001", "status": "failed", "artifacts": {}}).encode())
    write(attempts / "r2/notes.md", "dist/attempt-notes.sparseimage 是手寫的收據\n".encode())
    source = git(repo, "rev-parse", "--short=7", "HEAD")
    bundle = plistlib.dumps({"diskimage-bundle-type": "com.apple.diskimage.sparsebundle", "band-size": 8388608,
                             "bundle-backingstore-version": 1, "size": 1048576})
    files = {
        dist / "mounted.sparseimage": b"m" * 64,
        dist / "held.sparseimage": b"h" * 64,
        dist / "named.sparseimage": b"n" * 64,
        dist / "period.sparseimage": b"p" * 64,
        dist / "comma.sparseimage": b"c" * 64,
        dist / "extended.sparseimage": b"e" * 64,
        dist / "loose.sparseimage": b"l" * 64,
        dist / "card-named.sparseimage": b"a" * 64,
        dist / "git-named.sparseimage": b"i" * 64,
        dist / "原件.sparseimage": b"j" * 64,
        dist / "vouched.sparseimage": b"v" * 64,
        dist / "unlisted-attempt.sparseimage": b"w" * 64,
        dist / "attempt-notes.sparseimage": b"q" * 64,
        dist / "行.sparseimage": b"r" * 64,
        dist / "folder.sparseimage/notes.txt": b"a folder named like an image\n",
        dist / "real.sparsebundle/Info.plist": bundle,
        dist / "real.sparsebundle/token": b"",
        dist / "real.sparsebundle/bands/0": b"band",
        dist / "stuffed.sparsebundle/Info.plist": bundle,
        dist / "stuffed.sparsebundle/bands/0": b"band",
        dist / "stuffed.sparsebundle/notes.md": b"not a band\n",
        dist / "mac-arm64/Yuki.app/Contents/Info.plist": b"app",
        dist / "named-def5678.zip": b"z" * 64,
        dist / f"loose-{source}.zip": b"y" * 64,
        dist / "live.zip": b"live-dist",
        dist / "same-name.zip": b"same",
        dist / "Yuki.dmg": b"d" * 64,
        dist / "tracked-named.zip": b"t" * 64,
        dist / "untracked-named.zip": b"u" * 64,
        dist / "big-named.zip": b"b" * 64,
        dist / "digest-named.zip": b"g" * 64,
        repo / "notes.md": "封存了dist/untracked-named.zip（原件）\n".encode(),
        repo / "docs/local/progress.md": ("映像保存在dist/named.sparseimage後，named-def5678.zip的雜湊已核對\n"
                                          "另一份保存dist/period.sparseimage.\n見dist/comma.sparseimage，\n"
                                          "副本是dist/extended.sparseimage.bak\n"
                                          f"SHA-256 {sha256(b'g' * 64).upper()}\n").encode(),
        repo / "docs/local/big.log": b"x" * (33 * 2 ** 20) + b"\nsee dist/big-named.zip\n",
        # json.dumps writes the CJK name as \\u escapes; the receipt names it all the same.
        repo / "docs/local/receipt.json": json.dumps({"image": "dist/原件.sparseimage"}).encode(),
        repo / "docs/local/events.jsonl": (json.dumps({"event": "start"}) + "\n"
                                           + json.dumps({"kept": "dist/行.sparseimage"}) + "\n").encode(),
        repo / "docs/local/unpacked.md": "解開的包在dist/mac-arm64/，沒有雜湊。\n".encode(),
        repo / ".cache/target/only.zip": b"only",
        repo / ".cache/build.log": b"a build's log\n",
        home / ".electron-gyp/42.11.15/include/node.h": b"h",
        home / "Library/Caches/electron-builder/build.log": b"log",
        home / ".npm/_cacache/index-v5/00": b"i",
        home / "Library/Application Support/yuki-desktop/desktop.sqlite3": b"s",
        home / "Library/Caches/yuki-desktop-updater/pending/Yuki-live.zip": b"live",
        home / "Library/Caches/yuki-desktop-updater/pending/Yuki-dead.zip": b"dead",
        tmp / "yuki-desktop-e2e/run/trace.zip": b"t",
        gone / "docs/evidence/receipt.json": b'{"package": "kept-9cb1089.zip"}',
        gone / "dist/kept-9cb1089.zip": b"k" * 64,
        gone / "dist/old-hfs.sparseimage": b"o" * 64,
    }
    for path, data in files.items():
        write(path, data)
    places = desktop.places(folder, home=home, tmp=tmp)
    assets = releases((11, "live.zip", sha256(b"live-dist"), "uploaded"), (12, "same-name.zip", None, "uploaded"),
                      (13, "Yuki-live.zip", sha256(b"live"), "uploaded"))
    return folder, cfg, places, source, assets


def executor_refusals(plan, cfg, places):
    """[path, reason] of each action the plan would reclaim that the pinned clean.py refuses before it
    acts: a decision that does not fit its unit (clean.unfit) or paths where it may not act
    (clean.refusal), found by the bytes the plan records."""
    standing, found = clean.standing_roots(cfg), []
    for action in plan["actions"]:
        if action["action"] in ("keep", "review"):
            continue
        targets = [inventory.norm(path) for path in desktop.targets(action, places)]
        why = clean.unfit(action) or clean.refusal(action, cfg, targets, standing)
        if why:
            found.append([action["path"], why])
    return found


@k00
def dry_run_plan(ctx, base):
    """The plan keeps a mounted image, a file Electron holds, a unique trace, a dead Release download,
    product data, local originals, evidence and every artifact a receipt names, wherever the receipt is,
    however its sentence ends and however JSON or JSON Lines escape the name. A receipt in any checkout
    counts, a tracked one deleted from its working tree as git holds it, but never this card's own plan,
    nor the plan and inventory an earlier DESK-001 attempt wrote beside its manifest. A folder named
    like an image is no image, a sparse bundle is one only as hdiutil lays it out, and an expanded
    package a receipt names has no digest to keep it by. What clean.py would refuse to delete is a
    review with clean.py's reason, so scratch images, Release assets and caches outside the repositories
    only reach review; the plan is evidence clean.py never applies. Planning deletes nothing. Every
    action is found at the fixture's own path (review r1 B4, B5, B7; r2 B2, B3, B4, B5, B7; r3 B2, B5,
    B6)."""
    folder, cfg, places, source, assets = plan_fixture(base)
    dist, home, tmp = folder / "desktop/dist", places["{home}"], places["{tmp}"]
    gone = folder / "archive/0123456789abcdef/Yuki-Desktop"
    before = tree(folder)
    plan = desktop.plan(cfg, "macos", places, facts(mounted=[dist / "mounted.sparseimage"],
                                                   probe=fake_probe([dist / "held.sparseimage"]), releases=assets),
                        own=folder / "card")
    image, package = "delete does not apply to a unit of kind desktop-image", \
        "delete does not apply to a unit of kind desktop-package"
    outside = "outside the host's repositories and controlled root"
    expected = {
        dist / "mounted.sparseimage": ("keep", ["mounted"]),
        dist / "held.sparseimage": ("keep", ["in_use"]),
        dist / "named.sparseimage": ("review", ["named-by-receipt"]),
        dist / "period.sparseimage": ("review", ["named-by-receipt"]),
        dist / "comma.sparseimage": ("review", ["named-by-receipt"]),
        dist / "extended.sparseimage": ("review", ["scratch-image", image]),
        dist / "loose.sparseimage": ("review", ["scratch-image", image]),
        dist / "card-named.sparseimage": ("review", ["named-by-receipt"]),
        dist / "git-named.sparseimage": ("review", ["named-by-receipt"]),
        dist / "原件.sparseimage": ("review", ["named-by-receipt"]),
        dist / "行.sparseimage": ("review", ["named-by-receipt"]),
        dist / "vouched.sparseimage": ("review", ["scratch-image", image]),
        dist / "unlisted-attempt.sparseimage": ("review", ["scratch-image", image]),
        dist / "attempt-notes.sparseimage": ("review", ["named-by-receipt"]),
        dist / "folder.sparseimage": ("review", ["unclassified-artifact"]),
        dist / "real.sparsebundle": ("review", ["scratch-image", image]),
        dist / "stuffed.sparsebundle": ("review", ["unclassified-artifact"]),
        dist / "mac-arm64": ("review", ["named-by-receipt"]),
        folder / "card": ("keep", ["card-worktree"]),
        dist / "named-def5678.zip": ("keep", ["named-by-receipt"]),
        dist / f"loose-{source}.zip": ("review", ["source-unknown"]),
        dist / "live.zip": ("review", ["release-asset", package]),
        dist / "same-name.zip": ("keep", ["release-asset-differs"]),
        dist / "Yuki.dmg": ("keep", ["product-image"]),
        dist / "tracked-named.zip": ("keep", ["named-by-receipt"]),
        dist / "untracked-named.zip": ("keep", ["named-by-receipt"]),
        dist / "big-named.zip": ("keep", ["named-by-receipt"]),
        dist / "digest-named.zip": ("keep", ["named-by-receipt"]),
        folder / "desktop/docs/local": ("keep", ["local-original"]),
        folder / "desktop/.cache/target": ("review", ["unrecognized_files"]),
        folder / "desktop/.cache/*": ("delete", []),
        home / ".electron-gyp": ("review", ["unrecognized_files"]),
        home / "Library/Caches/electron-builder": ("review", ["escaped-cache", outside]),
        home / ".npm": ("review", ["shared-cache"]),
        home / "Library/Application Support/yuki-desktop": ("keep", ["product-data"]),
        home / "Library/Caches/yuki-desktop-updater/pending/Yuki-live.zip":
            ("review", ["release-asset", "delete does not apply to a unit of kind release-download"]),
        home / "Library/Caches/yuki-desktop-updater/pending/Yuki-dead.zip": ("keep", ["dead-release-download"]),
        tmp / "yuki-desktop-e2e": ("keep", ["unique-trace"]),
        gone / "docs": ("keep", ["evidence"]),
        gone / "dist/kept-9cb1089.zip": ("keep", ["named-by-receipt"]),
        gone / "dist/old-hfs.sparseimage": ("review", ["scratch-image", image]),
    }
    for path, (action, reasons) in expected.items():
        entry = entry_at(plan, path, places)
        ctx.equal(f"the plan's {action} of {placed(path, places)}" + (f" for {', '.join(reasons)}" if reasons else ""),
                  [entry.get("action"), [r for r in reasons if r not in entry.get("reasons", [])]], [action, []])
    ctx.equal("a Release asset is recorded beside the package that matches it by digest",
              entry_at(plan, dist / "live.zip", places).get("release"),
              {"id": 11, "name": "live.zip", "digest": sha256(b"live-dist"), "tag": "v1.0.0"})
    ctx.check("a commit in a package's name is no evidence it can be rebuilt",
              entry_at(plan, dist / f"loose-{source}.zip", places).get("action") in ("review", "keep"))
    ctx.check("a folder named like an image is never judged a scratch image",
              "scratch-image" not in entry_at(plan, dist / "folder.sparseimage", places).get("reasons", ["scratch-image"]))
    ctx.equal("an earlier DESK-001 attempt's plan and inventory vouch for nothing",
              [label for a in plan["actions"] for label in a.get("named_by") or []
               if Path(label).name in ("desktop-cleanup-plan.json", "desktop-inventory-before-after.json")], [])
    ctx.equal("every action the plan would reclaim is one the pinned clean.py accepts",
              executor_refusals(plan, cfg, places), [])
    ctx.rejects("the plan is evidence the pinned clean.py refuses to apply", clean.Refused, lambda: clean.native(plan))
    unreadable = desktop.plan(cfg, "macos", places, facts(releases=releases(readable=False)))
    ctx.equal("a package stays while the Release list cannot be read",
              entry_at(unreadable, dist / "live.zip", places).get("action"), "keep")
    ctx.equal("the plan is a dry run that deleted nothing", [plan.get("dry_run"), plan.get("deleted_bytes")], [True, 0])
    ctx.equal("planning changed no file", tree(folder), before)
    text = desktop.dump(plan).decode("utf-8")
    ctx.check("the plan names no host path", str(folder) not in text and str(Path.home()) not in text)


@k00
def missing_receipt(ctx, base):
    """A tracked receipt missing from the working tree is read as git's index holds it, and as HEAD holds
    it where that differs: what either version names is kept. A staged receipt HEAD never held is read
    from the index alone, and one whose index blob cannot be read keeps every candidate (review r2 B4,
    r3 B7)."""
    folder, cfg = fake_host(base, "missing")
    repo = folder / "desktop"
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    for name in ("head-named", "index-named", "staged-named", "loose"):
        write(repo / f"dist/{name}.sparseimage", name.encode() * 8)
    commit(repo, "docs/receipt.md", "dist/head-named.sparseimage\n")
    write(repo / "docs/receipt.md", b"dist/index-named.sparseimage\n")
    write(repo / "docs/staged.md", b"dist/staged-named.sparseimage\n")
    git(repo, "add", "docs/receipt.md", "docs/staged.md")
    (repo / "docs/receipt.md").unlink()
    (repo / "docs/staged.md").unlink()
    plan = desktop.plan(cfg, "macos", places, facts())
    dist = repo / "dist"
    ctx.equal("a tracked receipt missing from the working tree names what its index and HEAD versions name, and a "
              "staged one what its index version names",
              {name: [entry_at(plan, dist / f"{name}.sparseimage", places).get("action"),
                      "named-by-receipt" in entry_at(plan, dist / f"{name}.sparseimage", places).get("reasons", [])]
               for name in ("head-named", "index-named", "staged-named")},
              {name: ["review", True] for name in ("head-named", "index-named", "staged-named")})
    ctx.equal("both versions are read, and nothing is left unread", plan["receipts"]["unread"], [])

    folder, cfg = fake_host(base, "lost-blob")
    repo = folder / "desktop"
    write(repo / "dist/loose.sparseimage", b"l" * 64)
    write(repo / "docs/staged.md", b"dist/loose.sparseimage\n")
    git(repo, "add", "docs/staged.md")
    blob = git(repo, "rev-parse", ":docs/staged.md")
    (repo / "docs/staged.md").unlink()
    lost = repo / ".git/objects" / blob[:2] / blob[2:]  # the fixture's own object, made just above
    lost.chmod(0o644)  # git writes objects read-only, which Windows will not unlink
    lost.unlink()
    plan = desktop.plan(cfg, "macos", desktop.places(folder, home=folder / "home", tmp=folder / "tmp"), facts())
    entry = entry_at(plan, repo / "dist/loose.sparseimage", desktop.places(folder, home=folder / "home",
                                                                          tmp=folder / "tmp"))
    ctx.equal("a tracked receipt whose index blob cannot be read keeps every candidate",
              [entry.get("action"), "receipt-source-unread" in entry.get("reasons", []),
               any("staged.md" in u for u in plan.get("receipts", {}).get("unread", []))], ["keep", True, True])


@k00
def receipt_encodings(ctx, base):
    """A receipt is decoded as the JSON or JSON Lines it is, besides its raw text: a document with a UTF-8
    byte order mark, one whose whole value is a string, a .jsonl file and a log of JSON lines all name a
    file by the decoded string, escapes and all. A name whose bytes are not UTF-8 is matched by those
    bytes, never through a replacement character. A document nested deeper than Python's recursion limit
    is still read; one deeper than the decoder reads is a source left unread, which keeps every
    candidate, and never stops the plan (review r2 B5, r3 B6)."""
    escaped, lined, marked, whole, jsonl = ("原件.sparseimage", "副本.sparseimage", "標記.sparseimage",
                                            "字串.sparseimage", "事件.sparseimage")
    raw = "\udcff-raw.sparseimage" if os.name == "nt" else os.fsdecode(b"\xff-raw.sparseimage")
    decoy = "\ufffd-raw.sparseimage"  # what decoding raw's bytes with "replace" would make of it
    files = {"escaped.json": json.dumps({"image": "dist/" + escaped}).encode(),
             "lines.log": (json.dumps({"event": "start"}) + "\n" + json.dumps({"kept": "dist/" + lined}) + "\n").encode(),
             "raw.md": b"kept dist/" + os.fsencode(raw) + b"\n",
             "marked.json": b"\xef\xbb\xbf" + json.dumps({"image": "dist/" + marked}).encode(),
             "whole.json": json.dumps("dist/" + whole).encode(),
             "events.jsonl": (json.dumps("start") + "\n" + json.dumps({"kept": "dist/" + jsonl}) + "\n").encode()}
    for name, data in files.items():
        write(base / name, data)
    found = desktop.read_receipts([base / name for name in files], {escaped, lined, marked, whole, jsonl, raw, decoy},
                                  set())
    labels = {"escaped": escaped, "lined": lined, "marked": marked, "whole": whole, "jsonl": jsonl, "raw": raw,
              "decoy": decoy}  # raw is no text the result can hold
    ctx.equal("a JSON receipt names a file through its escapes, with a byte order mark or as its whole value, a JSON "
              "Lines receipt through each line, and a name that is not UTF-8 through its bytes alone",
              {label: [Path(p).name for p in found["names"].get(name, [])] for label, name in labels.items()},
              {"escaped": ["escaped.json"], "lined": ["lines.log"], "marked": ["marked.json"], "whole": ["whole.json"],
               "jsonl": ["events.jsonl"], "raw": ["raw.md"], "decoy": []})
    ctx.check("a .jsonl file is a receipt", ".jsonl" in desktop.RECEIPTS)
    # 1100 levels decode, deeper than Python's own recursion limit walks; 100000 the decoder refuses.
    for depth, expected in ((1100, "named"), (100000, "unread")):
        deep = base / f"deep-{depth}.json"
        write(deep, b"[" * depth + json.dumps("dist/" + escaped).encode() + b"]" * depth)
        try:
            found = desktop.read_receipts([deep], {escaped}, set())
            ctx.equal(f"a document nested {depth} levels deep is {expected}",
                      ["named" if found["names"].get(escaped) else "unread" if found["unread"] else "neither",
                       len(found["unread"])], [expected, 0 if expected == "named" else 1])
        except RecursionError as error:
            ctx.check(f"a document nested {depth} levels deep is {expected}", False, f"{type(error).__name__}: {error}")


@k00
def sealed_receipts(ctx, base):
    """A receipt source that cannot be read whole keeps every candidate it could name, and a package whose
    digest cannot be read goes to review with the reason, never with a missing digest beside a delete
    (review B5, B8)."""
    if not sealable(base):
        return
    folder, cfg = fake_host(base, "unread")
    write(folder / "desktop/dist/loose.sparseimage", b"l" * 64)
    sealed = folder / "desktop/docs/local/sealed"
    write(sealed / "receipt.md", b"dist/loose.sparseimage\n")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    sealed.chmod(0)
    try:
        plan = desktop.plan(cfg, "macos", places, facts())
    finally:
        sealed.chmod(0o755)
    entry = entry_at(plan, folder / "desktop/dist/loose.sparseimage", places)
    ctx.equal("a receipt source that cannot be read keeps every candidate",
              [entry.get("action"), "receipt-source-unread" in entry.get("reasons", [])], ["keep", True])
    ctx.check("the plan names the receipt source it could not read", plan.get("receipts", {}).get("unread"))

    folder, cfg = fake_host(base, "locked")
    locked = folder / "desktop/dist/locked.zip"
    write(locked, b"z" * 64)
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    locked.chmod(0)
    try:
        plan = desktop.plan(cfg, "macos", places, facts(releases=releases((1, "locked.zip", sha256(b"z" * 64), "uploaded"))))
    finally:
        locked.chmod(0o644)
    entry = entry_at(plan, locked, places)
    ctx.equal("a package whose digest cannot be read goes to review with the reason, and no digest",
              [entry.get("action"), "digest-unreadable" in entry.get("reasons", []), "sha256" in entry],
              ["review", True, False])


@k00
def receipt_chunks(ctx, base):
    """A receipt is read in chunks: a name or digest split across two of them is still found, and a name
    another name character runs into across the split is not (review B5)."""
    chunk, digest = desktop.CHUNK, sha256(b"split")
    files = {"split": b"a" * (chunk - 4) + " 見split.zip。".encode(),  # the name and a CJK character cross the split
             "joined": b"a" * (chunk - 1) + b"xjoined.zip\n",  # x ends the first chunk and runs into the name
             "digest": b"a" * (chunk - 30) + b" " + digest.upper().encode() + b"\n",
             "tail": b"a" * (2 * chunk - 8) + b" tail.zip"}  # the name ends the file
    for name, data in files.items():
        write(base / f"{name}.md", data)
    found = desktop.read_receipts([base / f"{name}.md" for name in files], {"split.zip", "joined.zip", "tail.zip"},
                                  {digest})
    ctx.equal("names and digests across a chunk boundary are found, and a name run into is not",
              [sorted(found["names"]), sorted(found["digests"]), found["unread"]],
              [["split.zip", "tail.zip"], [digest], []])


@k00
def vanished_package(ctx, base):
    """A package that goes between listing and digest is judged for review, not for deletion without a
    digest, and the judgement does not crash (review B8)."""
    path = base / "dist/gone.zip"
    write(path, b"z" * 64)
    item = desktop.artifact(path, "k16")
    path.unlink()
    desktop.digest_artifacts([item])
    desktop.classify(item, {"names": {}, "digests": {}, "unread": []}, [],
                     releases((1, "gone.zip", sha256(b"z" * 64), "uploaded")))
    ctx.equal("a vanished package goes to review with the reason, and no digest",
              [item["classification"], "digest-unreadable" in item["reasons"], item.get("sha256")],
              ["needs_review", True, None])


@k00
def linked_artifacts(ctx, base):
    """A dist/ or archived dist/ that is a link is one unit, judged whole as the shared scanner judges a
    link; nothing it points to is planned (review B3)."""
    folder, cfg = fake_host(base, "links")
    outside, archived = base / "elsewhere", base / "archived-elsewhere"
    write(outside / "stray.sparseimage", b"s" * 64)
    write(archived / "stray2.sparseimage", b"s" * 64)
    dir_link(folder / "desktop/dist", outside)
    gone = folder / "archive/0123456789abcdef/Yuki-Desktop"
    gone.mkdir(parents=True)
    dir_link(gone / "dist", archived)
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    plan = desktop.plan(cfg, "macos", places, facts())
    for path in (folder / "desktop/dist", gone / "dist"):
        ctx.equal(f"{placed(path, places)}, a link, stays one unit for review", entry_at(plan, path, places).get("action"),
                  "review")
    ctx.equal("nothing behind a link is planned",
              [a["path"] for a in plan["actions"] if "stray" in a["path"] or str(outside) in a["path"]
               or str(archived) in a["path"]], [])


@k00
def counted_once(ctx, base):
    """A file with two names, one kept and one planned for deletion, counts once in the total and frees
    nothing. One whose other name lies outside the scan frees nothing either: the reclaimable sum counts
    a file only when the plan's deletions take its every name, while the total still counts it once
    (review r1 B15, r2 B14)."""
    folder, cfg = fake_host(base, "inodes")
    linked = folder / "desktop/.cache/linked.log"
    write(linked, b"x" * 4096)
    write(folder / "desktop/docs/local/keep.md", b"kept\n")
    os.link(linked, folder / "desktop/docs/local/linked-copy.log")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    plan = desktop.plan(cfg, "macos", places, facts())
    entry = entry_at(plan, folder / "desktop/.cache/*", places)
    ctx.equal("a deletion that leaves another name of its file frees nothing",
              [entry.get("action"), entry.get("bytes"), plan["totals"]["reclaimable"]], ["delete", 0, 0])
    ctx.equal("the total counts every action's bytes once", plan["totals"]["all"],
              sum(a["bytes"] for a in plan["actions"]))

    folder, cfg = fake_host(base, "outside-name")
    linked = folder / "desktop/.cache/outside.log"
    write(linked, b"x" * 4096)
    os.link(linked, base / "outside-name.log")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    plan = desktop.plan(cfg, "macos", places, facts())
    entry = entry_at(plan, folder / "desktop/.cache/*", places)
    ctx.equal("a deletion that leaves a name outside the scan frees nothing, and the total still counts it once",
              [entry.get("action"), plan["totals"]["reclaimable"], plan["totals"]["all"] >= 4096,
               plan["totals"]["all"] == sum(a["bytes"] for a in plan["actions"])], ["delete", 0, True, True])
    ctx.equal("what the plan counts as reclaimable is what the pinned clean.py frees",
              plan["totals"]["reclaimable"],
              sum(clean.freed([a for a in plan["actions"] if a["action"] not in ("keep", "review")])))


@k00
def merged_worktree(ctx, base):
    """Under status.showUntrackedFiles=no, a merged worktree whose only copy of a package lies in its
    ignored target/ is held for review: every git status the supplementary scan runs lists ignored and
    untracked paths as k16_paths() does (review r2 B6)."""
    folder, cfg = fake_host(base, "merged")
    tree_path = folder / "controlled/worktrees/merged"
    git(folder / "desktop", "worktree", "add", "-q", "-b", "merged", str(tree_path))
    write(tree_path / "target/only.zip", b"the only copy")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    config = {"GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "status.showUntrackedFiles", "GIT_CONFIG_VALUE_0": "no"}
    saved = {name: os.environ.get(name) for name in config}
    os.environ.update(config)
    try:
        plan = desktop.plan(cfg, "macos", places, facts())
    finally:
        for name, value in saved.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value
    entry = entry_at(plan, tree_path, places)
    ctx.equal("a merged worktree holding the only target/only.zip stays for review where git hides untracked files",
              [entry.get("action"), "unrecognized_files" in entry.get("reasons", [])], ["review", True])


@k00
def special_files(ctx, base):
    """A FIFO named like a package is a special file: planning never opens it, so it never waits on one,
    and holds it for review. A device handed in as a package gets no digest (review r2 B7)."""
    if os.name == "nt":
        return  # Windows has no FIFO or device file in a folder
    item = {"path": os.devnull, "artifact": "package", "reasons": []}
    desktop.digest_artifacts([item])
    ctx.equal("a device read as a package gets no digest", ["sha256" in item, "digest_error" in item], [False, True])
    folder, cfg = fake_host(base, "fifo")
    fifo = folder / "desktop/dist/a.zip"
    write(folder / "desktop/dist/latest-mac.yml", b"version: 1.0.0\n")  # git lists no folder holding a FIFO alone
    os.mkfifo(fifo)
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    result = {}
    worker = threading.Thread(target=lambda: result.update(plan=desktop.plan(cfg, "macos", places, facts())),
                              daemon=True)
    worker.start()
    worker.join(timeout=60)
    waited = worker.is_alive()
    if waited:  # release a planner blocked opening the FIFO, so the case goes on
        os.close(os.open(fifo, os.O_WRONLY))
        worker.join(timeout=60)
    entry = entry_at(result.get("plan") or {"actions": []}, fifo, places)
    ctx.equal("planning never waits on a FIFO named like a package, and holds it for review as a special file",
              [waited, entry.get("action"), "special-file" in entry.get("reasons", [])], [False, "review", True])


@k00
def unlisted_root(ctx, base):
    """A registered archive that cannot be read is a unit kept unread and an inventory error, whether it
    can be looked at but not listed or not even looked at, its parent closed to this user: every
    candidate a receipt there could name is kept, and stage A still writes its six artifacts, with a
    blocker. Only an archive that is not there is no unit (review r2 B8, r3 B8)."""
    if not sealable(base):
        return
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    for case, sealed in (("unlisted", lambda archive: archive), ("unreachable", lambda archive: archive.parent)):
        folder, cfg = fake_host(base, case, env_root=True)
        cfg = dict(cfg, archive=folder / "vault/archive")
        files = pinned(folder / "desktop")
        write(folder / "desktop/dist/loose.sparseimage", b"l" * 64)
        archive = Path(cfg["archive"])
        write(archive / "0123456789abcdef/Yuki-Desktop/docs/receipt.md", b"dist/loose.sparseimage\n")
        places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
        reads, observe = recording(cfg, [])
        closed = sealed(archive)
        closed.chmod(0)
        try:
            record = desktop.stage_a(CARD, cfg, FAST, places, files, lock, ROOT, reads=reads, observe=observe)
        except Exception as error:
            record = {}
            ctx.check(f"stage A runs with a registered root it cannot read ({case})", False,
                      f"{type(error).__name__}: {error}")
        finally:
            closed.chmod(0o755)
        ctx.equal(f"stage A writes its six artifacts with a registered root it cannot read ({case})", sorted(record),
                  sorted(ARTIFACTS))
        if not record:
            continue
        plan, receipt = record["desktop-cleanup-plan.json"], record["desktop-slot-receipt.json"]
        unit = entry_at(plan, archive, places)
        shown = desktop.published(str(archive), places)
        ctx.equal(f"the root it cannot read is a unit kept unread and an inventory error ({case})",
                  [unit.get("action"), "unreadable" in unit.get("reasons", []),
                   any(shown in e for e in plan.get("inventory_errors", [])),
                   any(shown in u for u in plan["receipts"]["unread"])], ["keep", True, True, True])
        ctx.equal(f"every candidate a receipt there could name is kept ({case})",
                  entry_at(plan, folder / "desktop/dist/loose.sparseimage", places).get("action"), "keep")
        ctx.check(f"the root it cannot read blocks stage B ({case})",
                  not receipt["stage_b"]["ready"] and any(shown in b for b in receipt["stage_b"]["blockers"]))
    folder, cfg = fake_host(base, "no-archive", env_root=True)
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    plan = desktop.plan(dict(cfg, archive=folder / "nowhere/archive"), "macos", places, facts())
    ctx.equal("an archive that is not there is no unit and no error",
              [entry_at(plan, folder / "nowhere/archive", places), plan["inventory_errors"]], [{}, []])


@k00
def recovered_slot(ctx, base):
    """Taking the slot after a holder died recovers it by the shared K16 slot protocol, which empties that
    holder's temporaries. The receipt shows that recovery as slot_recovery beside the plan's
    deleted_bytes of 0, and it is the recovery the slot records (review r2 B1)."""
    folder, cfg = fake_host(base, "recover", env_root=True)
    files = pinned(folder / "desktop")
    tmp = Path(budget.controlled_env(POLICY, cfg["controlled_root"], cfg["env_root"])["TMPDIR"])
    write(tmp / "left-by-a-dead-run.bin", b"x" * 64)
    dead = subprocess.Popen([sys.executable, "-c", "pass"])
    dead.wait()
    budget.make_real_dir(cfg["lock"])
    holder = {"format": 2, "generation": 0, "token": uuid.uuid4().hex, "owner": "core:killed",
              "platform": budget.platform_name(), "machine": socket.gethostname(), "pid": dead.pid, "start": "gone",
              "started": budget.now(), "heartbeat": 0, "job": None,
              "roots": {"controlled_root": str(cfg["controlled_root"]), "env_root": str(cfg["env_root"])}}
    (Path(cfg["lock"]) / "lease.0").write_text(json.dumps(holder), encoding="utf-8")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    reads, observe = recording(cfg, [])
    record = desktop.stage_a(CARD, cfg, FAST, places, files, json.loads(LOCK.read_text(encoding="utf-8")), ROOT,
                             reads=reads, observe=observe)
    plan, receipt = record["desktop-cleanup-plan.json"], record["desktop-slot-receipt.json"]
    recovered = [{"generation": 0, "stale_owner": "core:killed", "platform": budget.platform_name(),
                  "aborted_stages": [], "cleared_temporary_entries": 1}]
    ctx.equal("the slot's recovery of a dead holder is shown as slot_recovery beside the plan's deleted_bytes",
              [plan.get("deleted_bytes"), plan.get("slot_recovery"), (receipt.get("cleanup") or {}).get("deleted_bytes"),
               (receipt.get("cleanup") or {}).get("slot_recovery")], [0, recovered, 0, recovered])
    ctx.equal("the recovery the receipt shows is the one the slot records",
              slot_problems(receipt, cfg["lock"], FAST, places), [])
    ctx.check("the dead holder's temporaries went by the shared slot protocol", not (tmp / "left-by-a-dead-run.bin").exists())


@k00
def queued_runs(ctx, base):
    """The artifact check verifies the slot generation this run recorded, or the holder it inherited:
    runs queued after it on the same lock never fail it, not even the second one, whose taking the slot
    prunes this run's generation files as the shared K16 slot protocol does (review r2 B10, r3 B12)."""
    folder, cfg = fake_host(base, "queued", env_root=True)
    files = pinned(folder / "desktop")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    lock = json.loads(LOCK.read_text(encoding="utf-8"))

    def run(token=None):
        reads, observe = recording(cfg, [])
        return desktop.stage_a(CARD, cfg, FAST, places, files, lock, ROOT, token=token, reads=reads,
                               observe=observe)["desktop-slot-receipt.json"]
    first = run()
    run()
    ctx.equal("a run's own released generation passes, whatever run took the slot after it",
              slot_problems(first, cfg["lock"], FAST, places), [])
    run()
    ctx.equal("a run's own released generation passes once a later holder pruned its generation files",
              [(Path(cfg["lock"]) / f"lease.{first['slot'].get('generation')}").exists(),
               slot_problems(first, cfg["lock"], FAST, places)], [False, []])
    forged = json.loads(json.dumps(first))
    forged["slot"]["generation"] = (first["slot"].get("generation") or 0) + 5
    ctx.check("a generation this run never held fails", slot_problems(forged, cfg["lock"], FAST, places))
    holder = budget.Lease(cfg["lock"], "core:suite", POLICY)
    holder.acquire(timeout=0)
    try:
        joined = run(token=holder.token)
        ctx.equal("an inherited slot passes as the live generation of this run's token",
                  slot_problems(joined, cfg["lock"], FAST, places, token=holder.token), [])
        ctx.check("an inherited slot fails against another token",
                  slot_problems(joined, cfg["lock"], FAST, places, token=uuid.uuid4().hex))
    finally:
        holder.release()


@k00
def raw_names(ctx, base):
    """Paths are located by the bytes path_hex and members_hex record, never by their display text
    (review B6)."""
    places = desktop.places(base / "ws", home=base / "home", tmp=base / "tmp")
    workspace = os.fsencode(str(base / "ws"))
    raw = "é".encode() if os.name == "nt" else b"\xff"  # Windows names are Unicode; POSIX names any bytes
    entry = {"path": "{workspace}/a/\\xff", "path_hex": (b"{workspace}/a/" + raw).hex()}
    ctx.equal("a published path_hex is located by its bytes, not its display text", desktop.located(entry, places),
              Path(os.fsdecode(workspace + b"/a/" + raw)))
    group = {"path": "{workspace}/a/._*", "members": ["\\xff", "b"], "members_hex": [raw.hex(), b"b".hex()]}
    ctx.equal("a group's members are located by members_hex", desktop.targets(group, places),
              [Path(os.fsdecode(workspace + b"/a/" + raw)), Path(os.fsdecode(workspace + b"/a/b"))])
    if os.name == "nt":
        return
    folder, cfg = fake_host(base, "raw")
    repo = folder / "desktop"
    try:
        os.mkdir(os.fsencode(str(repo)) + b"/\xff")
    except OSError:
        return  # this file system takes only UTF-8 names (APFS): the contract above is the check
    write(Path(os.fsdecode(os.fsencode(str(repo)) + b"/\xff/receipt.md")), b"dist/raw-named.zip\n")
    write(repo / "\\xff/receipt.md", b"nothing named here\n")
    write(repo / "dist/raw-named.zip", b"r" * 64)
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    plan = desktop.plan(cfg, "linux", places, facts())
    entry = entry_at(plan, repo / "dist/raw-named.zip", places)
    ctx.equal("a receipt in a folder whose name is not UTF-8 is read there, not in its display twin",
              [entry.get("action"), "named-by-receipt" in entry.get("reasons", [])], ["keep", True])


@k00
def host_slot(ctx, base):
    """The Desktop slot is this host's lock alone: another host's held lock never blocks it, and a
    second holder on this host waits."""
    _, mine = fake_host(base, "host-a")
    _, theirs = fake_host(base, "host-b")
    ctx.check("each host has a lock of its own", Path(mine["lock"]) != Path(theirs["lock"]))
    other = budget.Lease(theirs["lock"], "extensions", POLICY)
    other.acquire(timeout=0)
    try:
        with desktop.build_slot(mine, FAST, None) as (slot, held, _):
            ctx.equal("the Desktop slot is this host's lock, taken under the shared owner name",
                      [slot.get("slot"), slot_owner(mine["lock"])], ["taken", (desktop.OWNER, "live")])
            ctx.check("another host's held slot does not block this host", held())
            with desktop.build_slot(mine, FAST, None) as (second, _, _):
                ctx.equal("a second holder on this host waits, and gets no slot", second.get("slot"), "unavailable")
    finally:
        other.release()


@k00
def stage_a_in_slot(ctx, base):
    """Stage A inventories, plans and observes inside the host's build slot, scans every registered root
    for leftover images, and signs stage B ready only from a complete observation within H, made inside
    a held slot, of a main checkout that may fast-forward to its pin. A busy slot, a failed
    measurement, a refused alignment or a repository git cannot list is a blocker (review r1 B9, r2 B9)."""
    folder, cfg = fake_host(base, "slot", env_root=True)
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    files = pinned(folder / "desktop")
    write(folder / "desktop/out/notes.md", b"an ignored file\n")
    write(folder / "desktop/out/report.txt", b"another ignored file\n")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")

    def run(cfg=cfg, token=None, policy=None, **kwargs):
        seen = []
        reads, observe = recording(cfg, seen, **kwargs)
        record = desktop.stage_a(CARD, cfg, policy or FAST, places, files, lock, ROOT, token=token, reads=reads,
                                 observe=observe)
        return record, seen
    before = generation(cfg["lock"])
    record, seen = run()
    receipt = record["desktop-slot-receipt.json"]
    ctx.equal("stage A writes its six artifacts", sorted(record), sorted(ARTIFACTS))
    ctx.check("inventory and observation run inside this run's own slot",
              {what for what, _ in seen} == {"inventory", "observe"}
              and all(owner == (desktop.OWNER, "live") for _, owner in seen))
    ctx.equal("the slot is released after the run", [generation(cfg["lock"]) - before, slot_owner(cfg["lock"])[1]],
              [1, "ended"])
    ctx.equal("a complete observation within H signs stage B ready",
              [receipt["slot"].get("slot"), receipt["k16"]["observed"], receipt["stage_b"]["ready"],
               receipt["stage_b"]["blockers"]], ["taken", True, True, []])
    image = Path(cfg["env_root"]) / "tmp/left.sparseimage"
    write(image, b"x" * 64)
    receipt = run()[0]["desktop-slot-receipt.json"]
    ctx.check("a sparseimage left in the separate env root is a blocker",
              not receipt["stage_b"]["ready"] and any("left.sparseimage" in b for b in receipt["stage_b"]["blockers"]))
    image.unlink()
    stray = folder / "desktop/out/stray.sparseimage"
    write(stray, b"x" * 64)
    receipt = run()[0]["desktop-slot-receipt.json"]
    ctx.equal("a sparseimage left ignored in a checkout is the only blocker",
              [receipt["stage_b"]["ready"], [b for b in receipt["stage_b"]["blockers"] if "stray.sparseimage" not in b]],
              [False, []])
    stray.unlink()
    receipt = run(fails=True)[0]["desktop-slot-receipt.json"]
    ctx.equal("a measurement that fails is never observed, and blocks stage B",
              [receipt["k16"]["observed"], receipt["k16"]["host_total_bytes"], receipt["stage_b"]["ready"],
               any("could not be measured" in b for b in receipt["stage_b"]["blockers"])], [False, None, False, True])
    untracked = folder / "desktop/notes.md"
    write(untracked, b"an untracked file\n")
    record = run()[0]
    receipt = record["desktop-slot-receipt.json"]
    ctx.equal("a main checkout that may not fast-forward to its pin blocks stage B",
              [record["desktop-baseline-lock.json"]["alignment"]["action"], receipt["stage_b"]["ready"],
               any("untracked" in b for b in receipt["stage_b"]["blockers"])], ["refuse", False, True])
    untracked.unlink()
    holder = budget.Lease(cfg["lock"], "core:suite", POLICY)
    holder.acquire(timeout=0)
    try:
        held_at = generation(cfg["lock"])
        busy, busy_seen = run()
        joined, joined_seen = run(token=holder.token)
        foreign, foreign_seen = run(token=uuid.uuid4().hex)
        during = generation(cfg["lock"])
    finally:
        holder.release()
    stale, stale_seen = run(token=holder.token)
    receipt = busy["desktop-slot-receipt.json"]
    ctx.check("while another run holds the slot nothing is inventoried or measured and stage B stays pending",
              busy_seen == [] and receipt["slot"].get("slot") == "unavailable" and not receipt["stage_b"]["ready"]
              and receipt["stage_b"]["blockers"] and busy["desktop-cleanup-plan.json"].get("observed") is False)
    receipt = joined["desktop-slot-receipt.json"]
    ctx.check("a run started with the live slot's token joins that slot instead of waiting on it",
              receipt["slot"].get("slot") == "inherited" and receipt["slot"].get("holder") == "core:suite"
              and {what for what, _ in joined_seen} == {"inventory", "observe"}
              and all(owner == ("core:suite", "live") for _, owner in joined_seen) and receipt["stage_b"]["ready"])
    ctx.equal("waiting, joining or refusing takes no slot of its own", during, held_at)
    for why, (result, seen) in (("foreign", (foreign, foreign_seen)), ("stale", (stale, stale_seen))):
        receipt = result["desktop-slot-receipt.json"]
        ctx.check(f"a {why} token is refused: nothing is measured and stage B stays pending",
                  seen == [] and receipt["slot"].get("slot") == "unavailable" and not receipt["stage_b"]["ready"])
    broken, cfg2 = fake_host(base, "broken", repos=("desktop", "core"), env_root=True)
    (broken / "core/.git/HEAD").unlink()
    receipt = run(cfg=cfg2)[0]["desktop-slot-receipt.json"]
    ctx.check("a registered repository git cannot list is a blocker, not an empty list",
              not receipt["stage_b"]["ready"] and any("core" in b for b in receipt["stage_b"]["blockers"]))


@k00
def other_hosts(ctx, base):
    """A host whose roots.json registers no Desktop checkout is not observed here: no slot, no inventory,
    no observation, and a blocker that the Mac's run judges this card. A fresh host with no lock folder
    yet writes all six artifacts (coordinator's hjw directive; review B8)."""
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    folder, cfg = fake_host(base, "hjw-like", repos=())
    write(folder / "archive/0123456789abcdef/Yuki-Desktop/dist/old.sparseimage", b"o" * 64)
    seen = []
    reads, observe = recording(cfg, seen)
    record = desktop.stage_a(CARD, cfg, FAST, desktop.places(folder, home=folder / "home", tmp=folder / "tmp"),
                             TOOLS.files, lock, ROOT, reads=reads, observe=observe)
    receipt = record["desktop-slot-receipt.json"]
    ctx.equal("a host without a Desktop checkout writes the six artifacts", sorted(record), sorted(ARTIFACTS))
    ctx.equal("it is not observed here: no slot, no inventory, no observation, no total",
              [receipt["k16"]["observed"], receipt["k16"]["host_total_bytes"], seen, slot_owner(cfg["lock"]),
               receipt["slot"].get("slot"), record["desktop-cleanup-plan.json"]["actions"]],
              [False, None, [], (None, "absent"), "not taken", []])
    ctx.check("its blocker says the Mac's run judges this card",
              not receipt["stage_b"]["ready"] and any("the Mac's run judges this card" in b
                                                      for b in receipt["stage_b"]["blockers"]))
    folder, cfg = fake_host(base, "fresh")
    ctx.equal("a fresh host has no lock folder yet", generation(cfg["lock"]), -1)
    reads, observe = recording(cfg, [])
    try:
        record = desktop.stage_a(CARD, cfg, FAST, desktop.places(folder, home=folder / "home", tmp=folder / "tmp"),
                                 TOOLS.files, lock, ROOT, reads=reads, observe=observe)
        ctx.equal("a fresh host's first run writes the six artifacts from inside its slot",
                  [sorted(record), record["desktop-slot-receipt.json"]["slot"].get("slot")], [sorted(ARTIFACTS), "taken"])
    except Exception as error:
        ctx.check("a fresh host's first run writes the six artifacts from inside its slot", False,
                  f"{type(error).__name__}: {error}")


@k00
def windows_paths(ctx, base):
    """A plan made on Windows publishes its paths with "\\" as yuki-core's inventory.published() writes
    them there. Every plan check finds an action at the fixture's own path, so the same checks hold on
    Windows: a file, a merged worktree and a group of loose files such as the hardlink checks read
    (review r3 B2)."""
    workspace = PureWindowsPath("D:/probe")
    places = {"{workspace}": workspace, "{home}": PureWindowsPath("C:/Users/probe"),
              "{tmp}": PureWindowsPath("D:/probe/tmp")}
    natives = [workspace / "desktop/dist/live.zip", workspace / "controlled/worktrees/merged",
               workspace / "desktop/.cache/*", places["{home}"] / ".npm", places["{tmp}"] / "yuki-desktop-e2e"]
    with mock.patch.object(inventory, "Path", PureWindowsPath), mock.patch.object(desktop, "Path", PureWindowsPath):
        plan = inventory.evidence_plan({"actions": [{"path": str(path), "action": "review"} for path in natives]},
                                       desktop.ordered(places))
        found = [entry_at(plan, path, places).get("path") for path in natives]
    ctx.equal("a plan published with Windows separators is found at the fixture's own paths",
              found, [a["path"] for a in plan["actions"]])
    ctx.check("Windows publishes those paths with \\", all("\\" in a["path"] for a in plan["actions"]))


@k00
def private_data(ctx, base):
    """No artifact names a host path or the login: not the workspace, the home or another path of this
    host, nor the login as a whole component of a path or as a whole string. A command or a repository
    path holding the login's letters (npm ci, ci/v4/...) is no personal data, so stage A passes under the
    login ci, as hjw's Linux runner runs it, with and without a Desktop checkout (review r3 B3)."""
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    runs, home, tmp = base / "runs", base / "home/ci", base / "tmp"
    places = desktop.places(runs, home=home, tmp=tmp)
    with mock.patch.object(sys, "platform", "linux"):
        cfg = budget.host(budget.load_roots(), "hjw", runs)
        record = desktop.stage_a(CARD, cfg, FAST, places, TOOLS.files, lock, ROOT)
    ctx.equal("stage A on hjw's Linux under the login ci names nothing personal",
              {name: found for name, value in record.items() if (found := personal(value, [runs, home, tmp], "ci"))},
              {})
    folder, cfg = fake_host(base, "ci-host", env_root=True)
    files = pinned(folder / "desktop")
    home, tmp = base / "users/ci", base / "ci-tmp"
    places = desktop.places(folder, home=home, tmp=tmp)
    reads, observe = recording(cfg, [])
    record = desktop.stage_a(CARD, cfg, FAST, places, files, lock, ROOT, reads=reads, observe=observe)
    ctx.equal("stage A on a host with a Desktop checkout under the login ci names nothing personal",
              {name: found for name, value in record.items() if (found := personal(value, [folder, home, tmp], "ci"))},
              {})
    samples = {"the workspace": {"path": str(folder / "desktop/x")}, "the home": {"where": [str(home)]},
               "another host path": {"note": f"left at {tmp / 'y'}: kept"},
               "the login as a path component": {"path": "/srv/users/ci/x"},
               "the login as a string": {"user": "ci"}}
    ctx.equal("each kind of personal data is found",
              {why: bool(personal(value, [folder, home, tmp], "ci")) for why, value in samples.items()},
              {why: True for why in samples})
    ctx.equal("a command or repository path holding the login's letters is no personal data",
              personal({"commands": ["npm ci"], "path": "ci/v4/budget.py", "note": "ci/v4/roots.json is read",
                        "name": "circle", "other": "a/cia/b"}, [folder, home, tmp], "ci"), [])


@k00
def raw_leftover(ctx, base):
    """A leftover or mounted image whose name is not UTF-8 never stops an artifact being written: every
    artifact is valid UTF-8 JSON, and the receipt keeps each such path's exact bytes beside its text
    (review r3 B9)."""
    folder, cfg = fake_host(base, "raw-left", env_root=True)
    files = pinned(folder / "desktop")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    name = "\udcff.sparseimage" if os.name == "nt" else os.fsdecode(b"\xff.sparseimage")
    left, mounted = Path(cfg["env_root"]) / "tmp" / name, folder / "mnt" / name
    try:  # a file system that takes such a name holds the image itself
        write(left, b"x" * 64)
        given = None
    except OSError:  # APFS takes UTF-8 names alone: the scan is given the name such a file system lists
        real = desktop.leftover_images

        def given(paths):
            found, unreadable = real(paths)
            return found + [left], unreadable
    reads, observe = recording(cfg, [], mounted=[mounted])
    with mock.patch.object(desktop, "leftover_images", given or desktop.leftover_images):
        record = desktop.stage_a(CARD, cfg, FAST, places, files, json.loads(LOCK.read_text(encoding="utf-8")), ROOT,
                                 reads=reads, observe=observe)
    written = {}
    for artifact, value in record.items():
        try:
            written[artifact] = json.loads(desktop.dump(value).decode("utf-8"))
        except (UnicodeError, ValueError) as error:
            ctx.check(f"{artifact} is written with a name that is not UTF-8", False, f"{type(error).__name__}: {error}")
    ctx.equal("every artifact is written as UTF-8 JSON and parses", sorted(written), sorted(ARTIFACTS))
    receipt = written.get("desktop-slot-receipt.json", {})
    for key, path in (("leftover_images", left), ("mounted_images", mounted)):
        entries = [e for e in receipt.get(key, []) if isinstance(e, dict) and e.get("path_hex")]
        ctx.equal(f"the receipt's {key} keep the exact bytes of a name that is not UTF-8",
                  [desktop.located(e, places) for e in entries], [path])


@k00
def image_forms(ctx, base):
    """The leftover-image scan judges an image by its own form, as the plan does: a .sparseimage regular
    file or a sparse bundle hdiutil laid out. A folder, a FIFO or a link named like one is no image,
    whether it is a path the scan is given or one it finds below (review r3 B10)."""
    top = base / "scan"
    bundle = plistlib.dumps({"diskimage-bundle-type": "com.apple.diskimage.sparsebundle", "band-size": 8388608})
    write(top / "real.sparseimage", b"x" * 64)
    write(top / "report.sparseimage/notes.txt", b"a folder named like an image\n")
    write(top / "real.sparsebundle/Info.plist", bundle)
    write(top / "real.sparsebundle/bands/0", b"band")
    write(top / "stuffed.sparsebundle/Info.plist", bundle)
    write(top / "stuffed.sparsebundle/notes.md", b"not a band\n")
    if os.name != "nt":
        os.mkfifo(top / "fifo.sparseimage")
        (top / "link.sparseimage").symlink_to(top / "real.sparseimage")
    images = {top / "real.sparseimage", top / "real.sparsebundle"}
    below, _ = desktop.leftover_images([top])
    given, _ = desktop.leftover_images(sorted(top.iterdir()))
    ctx.equal("only an image in its own form is a leftover image, below a path the scan walks and as a path it is given",
              [sorted(map(str, below)), sorted(map(str, given))], [sorted(map(str, images))] * 2)


@k00
def behind_pin(ctx, base):
    """Stage B is signed ready only for a main checkout aligned at its pin. One that may fast-forward to
    the pin has not been aligned yet: its baseline says so and the receipt has a blocker, so the two
    never disagree (review r3 B11)."""
    folder, cfg = fake_host(base, "behind", env_root=True)
    repo = folder / "desktop"
    head = git(repo, "rev-parse", "HEAD")
    git(repo, "switch", "-q", "-c", "next")
    pin = commit(repo, "next.txt", "the pinned commit\n")
    git(repo, "switch", "-q", "main")
    files = pinned(repo, pin)
    reads, observe = recording(cfg, [])
    record = desktop.stage_a(CARD, cfg, FAST, desktop.places(folder, home=folder / "home", tmp=folder / "tmp"),
                             files, json.loads(LOCK.read_text(encoding="utf-8")), ROOT, reads=reads, observe=observe)
    aligned, receipt = record["desktop-baseline-lock.json"]["alignment"], record["desktop-slot-receipt.json"]
    ctx.equal("a main checkout behind its pin is not ready for stage B, and the receipt says why",
              [aligned["action"], aligned["head"] == head, receipt["stage_b"]["ready"],
               any("fast-forward" in b for b in receipt["stage_b"]["blockers"])], ["fast-forward", True, False, True])


@k00
def devdir_config(ctx, base):
    """npm hands a package.json's config to its scripts flattened, a nested object's keys joined by "_"
    (@npmcli/run-script 9.0.2 lib/package-envs.js, in npm 10.9.2), so config.node_gyp.devdir reaches
    node-gyp as npm_package_config_node_gyp_devdir, which wins over every variable the stage sets. The
    stage finds the devdir node-gyp takes from that before npm runs, and refuses one outside the env
    root; one inside it, or an empty one, runs (review r3 B13)."""
    folder, cfg = fake_host(base, "devdir", env_root=True)
    repo = folder / "desktop"
    bin_folder, record = fake_npm(base), base / "npm-record.jsonl"
    outside, inside = str(base / "outside-headers"), str(Path(cfg["env_root"]) / "cache/headers")
    cases = {"config.node_gyp.devdir outside": ({"node_gyp": {"devdir": outside}}, False),
             "config.node.gyp_devdir outside": ({"node": {"gyp_devdir": outside}}, False),
             "config.node.gyp.devdir outside": ({"node": {"gyp": {"devdir": outside}}}, False),
             "config.Node_Gyp.DevDir outside": ({"Node_Gyp": {"DevDir": outside}}, False),
             "config.node_gyp_devdir true": ({"node_gyp_devdir": True}, False),
             "config.node_gyp.devdir in the env root": ({"node_gyp": {"devdir": inside}}, True),
             "config.node_gyp.devdir null": ({"node_gyp": {"devdir": None}}, True)}
    for name, (config, runs) in cases.items():
        write(repo / "package.json", json.dumps({"name": "fixture", "version": "1.0.0", "config": config}).encode())
        record.unlink(missing_ok=True)
        result = desktop.stage(CARD, cfg, dict(FAST, hard_limit_bytes=2 ** 40, warning_bytes=2 ** 40), [["ci"]],
                               cwd=repo, mounted=lambda: [], env=npm_env(bin_folder, record, {}))
        ran = bool(calls(record))
        ctx.equal(f"a package.json with {name} " + ("runs npm" if runs else "is refused before npm runs"),
                  [ran, result["status"] == "green" if runs else any("node-gyp" in p for p in result["problems"])],
                  [runs, True])
    (repo / "package.json").unlink()
    node = os.environ.get("YUKI_V4_NODE") or shutil.which("node")
    scripts = [Path(node).resolve().parents[1] / "lib/node_modules/npm", Path(node).resolve().parent / "node_modules/npm"]
    npm = next((s for s in scripts if (s / "package.json").is_file()
                and json.loads((s / "package.json").read_text(encoding="utf-8")).get("version") == "10.9.2"), None)
    if npm is None:
        return  # only npm 10.9.2's own package-envs.js is the reference
    package = {"name": "fixture", "version": "1.0.0", "engines": {"node": ">=22"}, "bin": {"fixture": "cli.js"},
               # JavaScript lists integer keys first and writes 2.0 as 2: the later of two keys flattened
               # alike wins, so "1" then "1_a" leaves p.
               "config": {"node_gyp": {"devdir": "/h", "list": ["a", {"b": False}]}, "n": 1, "t": True, "z": None,
                          "f": 2.0, "g": 1.5, "1_a": "p", "1": {"a": "q"}, "a_b": "r", "a": {"b": "s"}}}
    envs = npm / "node_modules/@npmcli/run-script/lib/package-envs.js"
    expected = json.loads(subprocess.run([node, "-e", "process.stdout.write(JSON.stringify(require(process.argv[1])"
                                                      "(JSON.parse(process.argv[2]))))", str(envs), json.dumps(package)],
                                         capture_output=True, check=True).stdout)
    ctx.equal("the variables npm hands a package's scripts are those npm 10.9.2's own package-envs.js makes",
              desktop.npm_package_env(package), expected)


@k00
def build_stage(ctx, base):
    """A build stage composes npm scripts in the controlled environment, with every place the pinned
    Electron tools write routed into the env root before anything runs. Three repositories at H + 1
    byte, a cache that escapes, a mounted or leftover image or an escaping variable turn it red, and its
    cleanup empties only the temporary folder it made (review B2, B10)."""
    folder, cfg = fake_host(base, "three", repos=("core", "extensions", "desktop"))
    repo, home = folder / "desktop", folder / "home"
    bin_folder, record = fake_npm(base), base / "npm-record.jsonl"
    budget.controlled_env(POLICY, cfg["controlled_root"], cfg["env_root"])
    parts = [(folder / name / "out/part.bin", 40000) for name in ("core", "extensions", "desktop")]
    grow = {"run build": [[str(path), size] for path, size in parts]}
    sites = [s for s in desktop.sites("macos", desktop.places(folder, home=home, tmp=folder / "tmp"))
             if s["rule"] == "escape"]

    def stage(h, steps, files, env=None):
        policy = dict(FAST, hard_limit_bytes=h, warning_bytes=h)
        receipt = desktop.stage(CARD, cfg, policy, steps, cwd=repo, sites=sites, mounted=lambda: [],
                                env=env or npm_env(bin_folder, record, files))
        for path, _ in parts:
            path.unlink(missing_ok=True)
        return receipt

    # The peak of a build that writes the parts, its own probe and records included, which come to the
    # same bytes on every run: the post-stage observation sees all of them.
    full = stage(2 ** 40, [["run", "build"]], grow)["record"]["peak_observed"]
    over = stage(full - 1, [["run", "build"]], grow)
    ctx.equal("three repositories at H + 1 byte turn the stage red", over["status"], "red")
    ctx.equal("the peak is H + 1", (over["record"] or {}).get("peak_observed"), full)
    ctx.equal("exactly H stays green", stage(full, [["run", "build"]], grow)["status"], "green")

    record.unlink(missing_ok=True)
    tmp = Path(cfg["env_root"]) / "tmp"
    write(tmp / "another-run.txt", b"theirs")
    # node-gyp 12.4.0 takes npm_package_config_node_gyp_devdir over npm_config_devdir: one inherited from
    # the caller would win against the controlled devdir.
    inherited = "npm_package_config_node_gyp_devdir"
    os.environ[inherited] = str(base / "outside-headers")
    try:
        green = stage(full + 2 ** 20, [["ci"], ["run", "build"]], {"ci": [["$npm_config_cache/_cacache/pkg", 1024]]})
    finally:
        os.environ.pop(inherited, None)
    ctx.equal("npm ci then npm run build pass in one stage", green["status"], "green")
    ran = calls(record)
    ctx.equal("the stage runs the existing npm scripts in order", [c["args"] for c in ran], [["ci"], ["run", "build"]])
    ctx.check("npm runs in the Desktop checkout", all(Path(c["cwd"]).resolve() == repo.resolve() for c in ran))
    envs = [{key.upper(): value for key, value in c["env"].items()} for c in ran]
    names = ["npm_config_cache", "ELECTRON_CACHE", "ELECTRON_BUILDER_CACHE", "PLAYWRIGHT_BROWSERS_PATH", "TMPDIR",
             "electron_config_cache", "HOME", "XDG_CACHE_HOME", "npm_config_devdir"] + (
        ["USERPROFILE", "LOCALAPPDATA", "APPDATA"] if os.name == "nt" else [])
    for name in names:
        ctx.check(f"npm gets {name} inside the env root",
                  bool(envs) and all(inside(env.get(name.upper(), "/"), cfg["env_root"]) for env in envs))
    ctx.check("an inherited variable that would win against the controlled node-gyp devdir never reaches npm",
              bool(envs) and all(inherited.upper() not in env for env in envs))
    # Where the pinned tools write when npm runs them, by their sources at the versions package-lock.json pins.
    for env in envs:
        user = Path(env["USERPROFILE" if os.name == "nt" else "HOME"])
        cache = {"macos": user / "Library/Caches", "linux": Path(env.get("XDG_CACHE_HOME", user / ".cache"))}.get(
            budget.platform_name(), Path(env.get("LOCALAPPDATA", user)))
        routed = {"electron install.js:46 electron_config_cache": env["ELECTRON_CONFIG_CACHE"],
                  "@electron/get Cache.js default (env-paths electron cache)": cache / "electron",
                  "@electron/rebuild constants.js:3 ~/.electron-gyp": user / ".electron-gyp",
                  "@electron/rebuild rebuild.js:48 ~/.electron-rebuild-cache": user / ".electron-rebuild-cache",
                  "node-gyp lib/node-gyp.js:136-157 and bin/node-gyp.js:19-25 devdir":
                      env.get("NPM_CONFIG_DEVDIR") or cache / "node-gyp",
                  "electron-builder electronGet.js:39 ELECTRON_BUILDER_CACHE": env["ELECTRON_BUILDER_CACHE"]}
        ctx.equal("every place the pinned Electron tools write lies in the env root before npm runs",
                  [name for name, path in routed.items() if not inside(path, cfg["env_root"])], [])
        break
    for platform, needed in (("windows", ("USERPROFILE", "LOCALAPPDATA", "APPDATA")), ("linux", ("HOME", "XDG_CACHE_HOME"))):
        child, problems = desktop.child_env(FAST, cfg, platform=platform)
        ctx.check(f"on {platform} the stage gives npm {', '.join(needed)} inside the env root",
                  not problems and all(inside(child.get(n) or child.get(n.upper()) or "/", cfg["env_root"]) for n in needed))
    child, _ = desktop.child_env(FAST, cfg)
    ctx.check("a devdir that wins against the controlled one is found before npm runs",
              any("node-gyp" in p for p in desktop.routing_problems(
                  dict(child, npm_package_config_node_gyp_devdir=str(base / "outside-headers")),
                  budget.platform_name(), cfg["env_root"])))
    # npm passes package.json's config to its scripts as npm_package_config_<key>: no variable the stage
    # sets wins against config.node_gyp_devdir, so the stage refuses such a package.
    write(base / "configured/package.json", json.dumps({"config": {"node_gyp_devdir": "/headers"}}).encode())

    def moved(folder):
        package, unreadable = desktop.package_json(folder)
        return unreadable + [p for p in desktop.child_env(FAST, cfg, package=desktop.npm_package_env(package))[1]
                             if "node-gyp" in p]
    ctx.check("a package.json config that would move node-gyp's devdir is found before npm runs",
              moved(base / "configured") and moved(ROOT) == [])
    own = [Path(env["TMPDIR"]) for env in envs]
    ctx.check("npm's temporary folder is one this run made in the controlled TMPDIR, and it is gone after",
              own and all(inside(path, tmp) and path.resolve() != tmp.resolve() and not path.exists()
                          and sorted(p.name for p in tmp.iterdir()) == ["another-run.txt"] for path in own))
    ctx.check("the cleanup leaves another run's temporary file", (tmp / "another-run.txt").exists())

    record.unlink(missing_ok=True)
    outside = base / "outside-tmp"
    write(outside / "keep.txt", b"keep")
    refused = stage(full + 2 ** 20, [["ci"]], {}, env={**npm_env(bin_folder, record, {}), "TMPDIR": str(outside)})
    ctx.check("a caller's TMPDIR outside the env root is refused before the stage runs",
              refused["status"] == "red" and refused["record"] is None and calls(record) == []
              and any("TMPDIR" in p for p in refused["problems"]))
    ctx.equal("a refused TMPDIR is never emptied", sorted(p.name for p in outside.iterdir()), ["keep.txt"])
    home_var = "USERPROFILE" if os.name == "nt" else "HOME"  # what Node's os.homedir() reads
    escaped_home = stage(full + 2 ** 20, [["ci"]], {}, env={**npm_env(bin_folder, record, {}), home_var: str(base / "home")})
    ctx.check(f"a {home_var} outside the env root, where @electron/rebuild would write its headers, is refused "
              "before npm runs",
              escaped_home["status"] == "red" and calls(record) == [])
    escaped = stage(full + 2 ** 20, [["ci"]], {}, env={**npm_env(bin_folder, record, {}),
                                                     "ELECTRON_CACHE": str(base / "outside")})
    ctx.check("an Electron cache variable outside the env root turns the stage red",
              escaped["status"] == "red" and any("ELECTRON_CACHE" in p for p in escaped["problems"]))
    ctx.equal("a stage with an escaping variable never runs npm", calls(record), [])

    gyp = {"ci": [[str(home / ".electron-gyp/42.11.15/include/node.h"), 16]]}
    written = stage(full + 2 ** 20, [["ci"]], gyp)
    ctx.check("a write to the real home's Electron headers cache still turns the stage red",
              written["status"] == "red" and any("electron-gyp" in p for p in written["problems"]))

    image = {"run build": [[str(repo / "dist/staging-hfs.sparseimage"), 64]]}
    left = stage(full + 2 ** 20, [["run", "build"]], image)
    ctx.check("a sparseimage left in the Desktop checkout turns the stage red",
              left["status"] == "red" and any("sparseimage" in p for p in left["problems"]))
    shutil.rmtree(repo / "dist")
    mounted = desktop.stage(CARD, cfg, dict(FAST, hard_limit_bytes=full + 2 ** 20), [["ci"]], cwd=repo,
                            sites=sites, mounted=lambda: [Path(cfg["env_root"]) / "tmp/build.sparseimage"],
                            env=npm_env(bin_folder, record, {}))
    ctx.check("an image still mounted after the stage turns it red",
              mounted["status"] == "red" and any("mounted" in p for p in mounted["problems"]))


# Stage B: the cold and warm build, the packaging probe and the cleanup, on a fake npm. The fixture's
# package.json names the programs its postinstall and build scripts start, as Desktop's does; the fake
# npm starts a Node process for each, so the probe the stage loads into every Node child records them.
B_PACKAGE = {"name": "fixture", "version": "1.0.0",
             "scripts": {"postinstall": "patch-package --error-on-fail && electron-builder install-app-deps",
                         "build": "electron-vite build"}}
B_FILES = {"ci": [["node_modules/pkg/index.js", 4096], ["$npm_config_cache/_cacache/index-v5/a", 1024],
                  ["$electron_config_cache/electron-v42.zip", 2048]],
           "run build": [["out/main/app.js", 2048], ["out/renderer/index.html", 512],
                         ["resources/icons/app/icon.icns", 256]],
           r"exec .* --dir .*": [["dist/mac-arm64/Yuki.app/Contents/MacOS/Yuki", 8192],
                                 ["dist/mac-arm64/Yuki.app/Contents/Resources/app.asar", 5000],
                                 ["dist/builder-debug.yml", 64], ["$ELECTRON_BUILDER_CACHE/electron.zip", 1024]]}
B_CHILDREN = {"ci": [{"program": "patch-package", "env": {"npm_lifecycle_event": "postinstall"}},
                     {"program": "electron-builder", "env": {"npm_lifecycle_event": "postinstall"}}],
              "run build": [{"program": "electron-vite", "env": {"npm_lifecycle_event": "build"}}],
              r"exec .* --dir .*": [{"program": "electron-builder", "env": {"npm_lifecycle_event": "npx"}}]}
READY = {"stage_b": {"status": "ready", "ready": True, "blockers": []}}
# The image size dmg-builder 26.15.6's dmgbuild (dmg-builder@1.2.5, bundle 75c8a6c) gives the fake --dir app,
# by its own build_dmg run offline on the same app with hdiutil intercepted, as dmg-builder's default contents
# hold it: the app, and a link to /Applications. An oracle apart from staging_kib(), so both cannot be wrong
# alike (review r2 S2).
DMGBUILD_KIB = "157310K"


def bhost_policy():
    """The policy a BHost runs stage B with unless a check gives one: H far above any fixture."""
    return dict(FAST, hard_limit_bytes=2 ** 40, warning_bytes=2 ** 39)


class BHost:
    """A host for stage B: a Desktop checkout holding B_PACKAGE, registered in its roots.json as git,
    or as the runner unpacks a snapshot on a host that registers none: a folder without git at checkout
    below the host's folder, by default in its controlled root, which K16 measures."""

    def __init__(self, base, name, registered=True, checkout="controlled/snapshot"):
        self.folder, self.cfg = fake_host(base, name, repos=("desktop",) if registered else (), env_root=True)
        self.repo = self.folder / ("desktop" if registered else checkout)
        files = {"package.json": json.dumps(B_PACKAGE, indent=2) + "\n", "package-lock.json": '{"lockfileVersion": 3}\n'}
        if registered:
            for name_, text in files.items():
                commit(self.repo, name_, text)
        else:
            for name_, text in {**files, ".gitignore": "node_modules/\nout/\ndist/\n"}.items():
                write(self.repo / name_, text.encode())
        self.bin, self.record = fake_npm(self.folder), self.folder / "npm-record.jsonl"
        self.places = desktop.places(self.folder, home=base / "home" / "ci", tmp=base / "tmp")

    def run(self, receipt=READY, policy=None, plan=None, flow="macos", mounted=None, **kwargs):
        """stage_b on this host with the fake npm, and the npm calls it made. The --dir app holds a folder
        link, Contents/Current, as an Electron app's frameworks do. hdiutil and ditto are the fakes for this
        process too, so nothing here ever reaches the real ones."""
        self.record.unlink(missing_ok=True)
        (self.bin / "tools.jsonl").unlink(missing_ok=True)
        (self.bin / "attached.json").unlink(missing_ok=True)
        (self.bin / "attached.json.reused").unlink(missing_ok=True)
        contents = "dist/mac-arm64/Yuki.app/Contents"
        plan = {"files": B_FILES, "children": B_CHILDREN,
                "links": {r"exec .* --dir .*": [[f"{contents}/Current", str(self.repo / contents)]]}, **(plan or {})}
        env = npm_env(self.bin, self.record, plan.pop("files"), **plan)
        policy = policy or bhost_policy()
        with mock.patch.dict(os.environ, {"PATH": env["PATH"], "FAKE_NPM": env["FAKE_NPM"]}):
            artifact = desktop.stage_b(CARD, self.cfg, policy, self.places, receipt, cwd=self.repo, env=env,
                                       mounted=mounted or (lambda: []), flow=flow, **kwargs)
        return artifact, [c["args"] for c in calls(self.record)]

    def attached(self):
        """The backing files of the images the fake hdiutil holds attached."""
        state = self.bin / "attached.json"
        return [Path(image["image-path"]) for image in json.loads(state.read_text(encoding="utf-8"))] \
            if state.exists() else []

    def outputs(self):
        return [name for name in desktop.OUTPUTS if os.path.lexists(self.repo / name)]

    def tools(self):
        """Each hdiutil and ditto call of the last run, as [tool, *arguments]."""
        return [[c["tool"], *c["args"]] for c in calls(self.bin / "tools.jsonl")]

    def clear(self):
        """Remove what a run that was refused its cleanup left in the checkout, links never followed."""
        for name in [*desktop.OUTPUTS, "out", "resources"]:
            if os.path.lexists(self.repo / name):
                budget.inventory_remove(self.repo / name)


def run_names(artifact):
    return [run.get("run") for run in artifact.get("runs", [])]


def rounds(artifact):
    """(round, status) of each K16 precheck stage B asked."""
    return [(c.get("round"), c.get("status")) for c in artifact.get("precheck") or []]


def left(artifact):
    """What stage B's cleanup left, by path, with why."""
    return {entry.get("path"): entry.get("why") for entry in (artifact.get("cleanup") or {}).get("left", [])}


def b_problems(artifact):
    return " | ".join(artifact.get("problems", []) + [p for run in artifact.get("runs", []) for p in run.get("problems", [])])


@k00
def b_green(ctx, base):
    """Stage B on this Mac: in the build slot, a cold run (npm ci, then npm run build), a warm run (npm
    run build on the dependencies the cold run left) and the --dir package of the shell, each after K16's
    precheck of what it adds; then, with only the .app kept, the hdiutil staging probe: a read-write image
    of the size dmgbuild gives it, the app copied in, detached, shrunk and compressed. Each run is one K16
    stage with its four measurements. Every Node child is recorded with its caches and temporaries in the
    env root, the postinstall, build and packaging programs included. The cleanup removes node_modules,
    the build and package output, the images and every cache the stage made, and the checkout lists what
    it listed before."""
    host = BHost(base, "b-green")
    before = generation(host.cfg["lock"])
    artifact, ran = host.run()
    ctx.equal("stage B is green", [artifact.get("status"), b_problems(artifact)], ["green", ""])
    ctx.equal("cold, warm, the --dir package and the hdiutil probe run in that order", run_names(artifact),
              ["cold", "warm", "package", "dmg"])
    ctx.equal("each round starts after K16's precheck of what it adds", rounds(artifact),
              [("cold", "pass"), ("package", "pass"), ("dmg", "pass")])
    ctx.equal("npm runs ci, build, build, then electron-builder --dir", [args[:2] for args in ran],
              [["ci"], ["run", "build"], ["run", "build"], ["exec", "--no"]])
    package = next((args for args in ran if "--dir" in args), [])
    config = (artifact.get("packaging") or {}).get("shell_config", "")
    ctx.check("the package is unsigned and never published",
              "--publish" in package and package[package.index("--publish") + 1] == "never"
              and "identity: null" in config and "notarize: false" in config)
    tools = host.tools()
    ctx.equal("the probe makes the image, attaches it, copies the app in and detaches it, each once hdiutil info still "
              "lists the image there, then shrinks and compresses it (review r3 B5)",
              [call[:2] if call[0] == "hdiutil" else call[:1] for call in tools],
              [["hdiutil", "create"], ["hdiutil", "attach"], ["hdiutil", "info"], ["ditto"], ["hdiutil", "info"],
               ["hdiutil", "detach"], ["hdiutil", "resize"], ["hdiutil", "convert"]])
    created = next((call for call in tools if call[:2] == ["hdiutil", "create"]), [])
    ctx.equal("the image is made at the size the locked dmgbuild gives this app (review r2 S2)",
              created[created.index("-size") + 1] if "-size" in created else None, DMGBUILD_KIB)
    dmg = (artifact.get("packaging") or {}).get("dmg") or {}
    ctx.check("the probe records the image's staging apart from the host's increase, and its image detached",
              dmg.get("status") == "run" and type(dmg.get("staging_bytes")) is int and dmg["staging_bytes"] > 0
              and type(dmg.get("host_increase_bytes")) is int and dmg.get("detached") is True, dmg)
    envs = [c["env"] for c in calls(host.record)]
    ctx.check("every npm child runs with code signing discovery off and no signing or publishing secret",
              envs and all(env.get("CSC_IDENTITY_AUTO_DISCOVERY") == "false"
                           and not any(re.match(r"(?i)^(CSC_LINK|CSC_KEY_PASSWORD|APPLE_ID|GH_TOKEN|GITHUB_TOKEN)$", k)
                                       for k in env) for env in envs))
    for run in artifact.get("runs", []):
        k16 = run.get("k16") or {}
        ctx.check(f"the {run['run']} run records pre_stage, post_stage, peak_observed and post_cleanup",
                  all(type(k16.get(key)) is int for key in ("pre_stage", "post_stage", "peak_observed", "post_cleanup"))
                  and budget.validate(k16, FAST) == [] and k16.get("status") == "pass")
        ctx.check(f"the {run['run']} run's steps carry their timeouts and seconds",
                  run.get("steps") and all(isinstance(s.get("timeout_seconds"), int) and s.get("seconds") is not None
                                           for s in run["steps"]))
    cold = (artifact.get("runs") or [{}])[0]
    programs = {p.get("program", "").split(" ")[0].rsplit("/", 1)[-1] + "@" + str(p.get("event"))
                for step in cold.get("steps", []) for p in (step.get("children") or {}).get("programs", [])}
    ctx.check("the cold run records npm ci's postinstall children, patch-package and electron-builder",
              {"patch-package.js@postinstall", "electron-builder.js@postinstall"} <= programs, sorted(programs))
    tmp = Path(host.cfg["env_root"]) / "tmp"
    shared = {"CARGO_TARGET_DIR", "CARGO_HOME", "UV_CACHE_DIR", "PIP_CACHE_DIR", "YUKI_E2E_OUTPUT"}
    places = [(name, path) for run in artifact.get("runs", []) for step in run.get("steps", [])
              for name, paths in ((step.get("children") or {}).get("places") or {}).items() for path in paths]
    ctx.check("every cache and temporary place a child named lies in a folder the stage made in the controlled "
              "TMPDIR, K16's shared roots in the env root",
              places and all(re.match(r"\{workspace\}[\\/]env[\\/]" + ("" if name in shared else r"tmp[\\/]desktop-stage-b-"),
                                      path) for name, path in places), places[:5])
    ctx.equal("the cleanup leaves no output, no cache and no temporary of the stage", [host.outputs(),
              sorted(p.name for p in tmp.iterdir()), os.path.lexists(host.repo / "out")], [[], [], False])
    ctx.equal("the checkout lists after the stage what it listed before",
              [artifact["cleanup"].get("listing_unchanged"), git(host.repo, "status", "--porcelain=v1", "--ignored")],
              [True, ""])
    ctx.equal("the last post_cleanup is the host's level before the cold run",
              artifact["runs"][-1]["k16"]["post_cleanup"], artifact["runs"][0]["k16"]["pre_stage"])
    ctx.equal("stage B takes one slot generation and releases it",
              [generation(host.cfg["lock"]) - before, slot_owner(host.cfg["lock"])[1], artifact["slot"].get("slot"),
               bool((artifact["slot"].get("released") or {}).get("at"))], [1, "ended", "taken", True])
    ctx.equal("the judge finds nothing in a green stage B", desktop.stage_b_problems(artifact, bhost_policy()), [])
    cold = artifact.get("cold_means") or ""
    ctx.check("stage B never says the cold run downloads Electron's executable: electron-builder fetches its zip "
              "in the package round (review S1)",
              not re.search(r"download[^.]*Electron itself", cold) and "package round" in cold, cold)
    receipt = desktop.receipt_with_b(READY, artifact)
    ctx.equal("the slot receipt carries stage B's outcome",
              [receipt["stage_b"].get("result"), (receipt.get("cold_warm_build") or {}).get("status"),
               [r.get("run") for r in (receipt.get("cold_warm_build") or {}).get("runs", [])]],
              ["green", "green", ["cold", "warm", "package", "dmg"]])


@k00
def b_measurements(ctx, base):
    """A stage-B record without one of the four measurements is no evidence: the judge refuses it, and a
    measurement that fails turns the stage red."""
    host = BHost(base, "b-measure")
    artifact, _ = host.run(flow="linux")
    for key in ("pre_stage", "post_stage", "peak_observed", "post_cleanup"):
        for how, change in (("missing", lambda k16: k16.pop(key)), ("null", lambda k16: k16.update({key: None}))):
            tampered = json.loads(json.dumps(artifact))
            change(tampered["runs"][1]["k16"])
            ctx.check(f"a warm run whose {key} is {how} is refused",
                      any(key in p for p in desktop.stage_b_problems(tampered, bhost_policy())))

    def broken():
        raise OSError("the walk could not finish")
    failed, ran = host.run(flow="linux", measure=broken)
    ctx.check("a measurement that fails turns stage B red before npm runs",
              failed.get("status") == "red" and ran == [] and "missing pre_stage" in b_problems(failed))


@k00
def b_escape(ctx, base):
    """Every Node child of a build, the postinstall's included, keeps its caches and temporaries in the
    env root: one that would write elsewhere, a build no child of which reported where it writes, or a
    postinstall program that never ran with the probe turns stage B red. Records made on Windows are
    judged with Windows paths (PureWindowsPath), case ignored."""
    host = BHost(base, "b-escape")
    outside = base / "outside"
    postinstall = {"npm_lifecycle_event": "postinstall"}
    cases = {
        "a postinstall child whose TMPDIR escapes": (
            dict(B_CHILDREN, ci=[{"program": "patch-package", "env": dict(postinstall, TMPDIR=str(outside),
                                                                          TEMP=str(outside), TMP=str(outside))},
                                 {"program": "electron-builder", "env": postinstall}]), "os.tmpdir()"),
        "a build child whose npm cache escapes": (
            dict(B_CHILDREN, **{"run build": [{"program": "electron-vite",
                                               "env": {"npm_lifecycle_event": "build", "npm_config_cache": str(outside)}}]}),
            "npm cache"),
        "an install-app-deps child whose electron-builder cache escapes": (
            dict(B_CHILDREN, ci=[{"program": "patch-package", "env": postinstall},
                                 {"program": "electron-builder",
                                  "env": dict(postinstall, ELECTRON_BUILDER_CACHE=str(outside))}]),
            "ELECTRON_BUILDER_CACHE"),
        "a postinstall that never ran electron-builder with the probe": (
            dict(B_CHILDREN, ci=[{"program": "patch-package", "env": postinstall}]), "electron-builder")}
    for name, (children, needle) in cases.items():
        artifact, _ = host.run(plan={"children": children}, flow="linux")
        ctx.check(f"{name} turns stage B red", artifact.get("status") == "red" and needle in b_problems(artifact),
                  b_problems(artifact))
        ctx.equal(f"{name}: the cleanup still removes every output", host.outputs(), [])
    artifact, _ = host.run(plan={"spawn": False, "children": {}}, flow="linux")
    ctx.check("a build no child of which reported where it writes turns stage B red",
              artifact.get("status") == "red" and "no child" in b_problems(artifact))
    root = PureWindowsPath("D:/yuki-v41/windows")
    run = r"D:\yuki-v41\windows\tmp\desktop-stage-b-0\cold"

    def record(**changes):
        env = {"TEMP": run + r"\tmp", "TMP": run + r"\tmp", "USERPROFILE": run + r"\home",
               "LOCALAPPDATA": run + r"\home\AppData\Local", "APPDATA": run + r"\home\AppData\Roaming",
               "npm_config_cache": run + r"\npm-cache", "electron_config_cache": run + r"\electron",
               "ELECTRON_BUILDER_CACHE": run + r"\electron-builder", "npm_config_devdir": run + r"\node-gyp",
               "npm_lifecycle_event": "postinstall", **desktop.git_env(run)}
        value = {"argv": [r"D:\yuki-v41\windows\runs\t\node_modules\patch-package\index.js"], "env": env,
                 "tmpdir": run + r"\tmp", "homedir": run + r"\home"}
        for key, item in changes.items():
            (env if key in env else value)[key] = item
        return value
    judged = {
        "records inside the controlled root": ([record()], False),
        "a drive letter and folders in another case": ([record(TEMP="d:" + run[2:].upper() + r"\tmp",
                                                               tmpdir=run.upper() + r"\TMP")], False),
        "the login's own temporary folder": ([record(TEMP=r"C:\Users\ci\AppData\Local\Temp",
                                                     tmpdir=r"C:\Users\ci\AppData\Local\Temp")], True),
        "a sibling folder sharing the root's name": ([record(npm_config_cache=r"D:\yuki-v41\windows-old\npm")], True),
        "a relative cache": ([record(ELECTRON_BUILDER_CACHE=r"cache\electron-builder")], True)}
    for name, (records, escapes) in judged.items():
        problems = desktop.child_problems(records, root, "windows")
        ctx.equal(f"on Windows, {name} " + ("escape" if escapes else "stay inside"), bool(problems), escapes)


@k00
def b_over_h(ctx, base):
    """An observation over H, from a build that makes more than desktop_build's allowance (here none), so
    that the precheck finds room, turns the run and stage B red; nothing after it runs, and its cleanup
    still removes what the stage made. The host stays well under H until the fake build has written its
    output, then is observed at H + 1: taking the slot writes the env root's slot-id first, and on exFAT
    any write moves the total by a cluster (review r2 B1)."""
    host = BHost(base, "b-over")
    h = budget.observe_host(host.cfg) + (64 << 20)
    built = host.repo / "out/main/app.js"

    def measure():
        return h + 1 if built.exists() else budget.observe_host(host.cfg)
    categories = dict(FAST["categories"], desktop_build=dict(FAST["categories"]["desktop_build"], soft_guidance_bytes=0))
    policy = dict(FAST, hard_limit_bytes=h, warning_bytes=h, categories=categories)
    artifact, ran = host.run(policy=policy, flow="linux", measure=measure)
    cold = (artifact.get("runs") or [{}])[0]
    ctx.check("an observation over H turns stage B red",
              artifact.get("status") == "red" and (cold.get("k16") or {}).get("over_h") is True
              and "over H" in b_problems(artifact), b_problems(artifact))
    ctx.equal("no run follows a run over H, and its cleanup removes every output",
              [run_names(artifact), ran, host.outputs()], [["cold"], [["ci"], ["run", "build"]], []])
    ctx.check("the judge refuses a record over H", any("over H" in p for p in desktop.stage_b_problems(artifact, policy)))
    ctx.equal("a run over H whose steps passed removes the outputs in its own K16 cleanup, back to its pre_stage",
              [(artifact.get("cleanup") or {}).get("in_k16_stage"), cold.get("k16", {}).get("post_cleanup")],
              [True, (cold.get("k16") or {}).get("pre_stage")])


@k00
def b_precheck(ctx, base):
    """Before the cold run stage B asks K16's precheck (budget.precheck) whether the host has room under
    H for desktop_build's allowance in budget-policy.json, the size a Desktop build may make. Without
    room it does not start: no npm runs, nothing is made and the precheck's record is in the artifact.
    Above the warning line, where the cold run's K16 stage reclaims first, the cold run checks again
    after the reclaim and runs no npm while there is still no room."""
    host = BHost(base, "b-precheck")
    allowance = FAST["categories"]["desktop_build"]["soft_guidance_bytes"]
    roomy = dict(FAST, hard_limit_bytes=2 ** 40, warning_bytes=2 ** 39)
    artifact, _ = host.run(policy=roomy, flow="linux")
    checked = artifact.get("precheck") or [{}]
    ctx.equal("a stage B with room records the passing precheck of desktop_build's allowance",
              [artifact.get("status"), [c.get("status") for c in checked], checked[0].get("planned_bytes")],
              ["green", ["pass"], allowance])
    ctx.check("the judge refuses a stage B without a passing precheck",
              any("precheck" in p for p in desktop.stage_b_problems(dict(artifact, precheck=[]), roomy)))
    pre = budget.observe_host(host.cfg)
    tight = dict(FAST, hard_limit_bytes=pre + (2 << 20), warning_bytes=pre + (1 << 20))
    artifact, ran = host.run(policy=tight, flow="linux")
    checked = artifact.get("precheck") or [{}]
    ctx.check("below the warning line, a host without room for the allowance under H does not start stage B",
              artifact.get("status") == desktop.PENDING and ran == [] and artifact.get("runs") == []
              and any("precheck" in b for b in (artifact.get("gate") or {}).get("blockers", [])),
              {"status": artifact.get("status"), "ran": ran, "gate": artifact.get("gate")})
    ctx.equal("the refused precheck names the allowance and the level it measured, and nothing is made",
              [checked[0].get("status"), checked[0].get("planned_bytes"), checked[0].get("pre_stage"), host.outputs()],
              ["fail", allowance, pre, []])
    slot = artifact.get("slot") or {}
    ctx.check("a stage B the precheck refused released the slot it took before writing its artifact",
              isinstance(slot.get("generation"), int) and (slot.get("released") or {}).get("generation")
              == slot.get("generation") and bool((slot.get("released") or {}).get("at")), slot)
    big = Path(host.cfg["env_root"]) / "cargo-target/ci/big.bin"

    def target():
        big.parent.mkdir(parents=True, exist_ok=True)
        with open(big, "wb") as handle:
            handle.truncate(8 << 20)
        level = budget.observe_host(host.cfg)
        return dict(FAST, hard_limit_bytes=level - (8 << 20) + allowance + (1 << 20), warning_bytes=level - 1)

    def emptied(self, *args, **kwargs):
        big.unlink(missing_ok=True)
        return {"removed": 1, "skipped": {}, "running_generations": []}

    def kept(self, *args, **kwargs):
        return {"removed": 0, "skipped": {}, "running_generations": []}
    policy = target()
    with mock.patch.object(budget.Lease, "reclaim", emptied):
        artifact, ran = host.run(policy=policy, flow="linux")
    cold = (artifact.get("runs") or [{}])[0]
    ctx.equal("above the warning line the cold run's K16 stage reclaims, a second precheck finds room, and "
              "stage B runs",
              [artifact.get("status"), (cold.get("k16") or {}).get("reclaimed"),
               [c.get("status") for c in artifact.get("precheck") or []], ran[:1]],
              ["green", True, ["fail", "pass"], [["ci"]]])
    policy = target()
    with mock.patch.object(budget.Lease, "reclaim", kept):
        artifact, ran = host.run(policy=policy, flow="linux")
    ctx.check("when the reclaim makes no room the cold run runs no npm and stage B is red",
              artifact.get("status") == "red" and ran == [] and "precheck" in b_problems(artifact)
              and [c.get("status") for c in artifact.get("precheck") or []] == ["fail", "fail"],
              {"ran": ran, "problems": b_problems(artifact), "precheck": artifact.get("precheck")})
    ctx.equal("a cold run refused after the reclaim leaves nothing", host.outputs(), [])
    big.unlink(missing_ok=True)


@k00
def b_images(ctx, base):
    """A disk image still mounted after a run, or a sparse image left where the K16 roots or the checkout
    hold it, turns stage B red."""
    host = BHost(base, "b-images")
    files = dict(B_FILES, **{"run build": B_FILES["run build"] + [["staging-hfs.sparseimage", 64]]})
    artifact, _ = host.run(plan={"files": files}, flow="linux")
    ctx.check("a sparse image left in the checkout turns stage B red",
              artifact.get("status") == "red" and "sparseimage" in b_problems(artifact), b_problems(artifact))
    (host.repo / "staging-hfs.sparseimage").unlink(missing_ok=True)
    files = dict(B_FILES, **{"ci": B_FILES["ci"] + [[str(Path(host.cfg["env_root"]) / "e2e/build.sparseimage"), 64]]})
    artifact, _ = host.run(plan={"files": files}, flow="linux")
    ctx.check("a sparse image left in the env root turns stage B red",
              artifact.get("status") == "red" and "build.sparseimage" in b_problems(artifact), b_problems(artifact))
    (Path(host.cfg["env_root"]) / "e2e/build.sparseimage").unlink(missing_ok=True)
    image = Path(host.cfg["env_root"]) / "tmp/attached.sparseimage"  # attached once the cold run has begun
    artifact, _ = host.run(mounted=lambda: [image] if (host.repo / "node_modules").exists() else [])
    ctx.check("an image still mounted after a run turns stage B red",
              artifact.get("status") == "red" and "mounted" in b_problems(artifact), b_problems(artifact))
    cleanup = artifact.get("cleanup") or {}
    ctx.equal("outputs a run kept before it was judged red are removed in a K16 cleanup stage of their own, "
              "back to the cold run's pre_stage",
              [cleanup.get("in_k16_stage"), (cleanup.get("k16") or {}).get("post_cleanup")],
              [True, ((artifact.get("runs") or [{}])[0].get("k16") or {}).get("pre_stage")])
    ctx.equal("after a red run every output is still removed", host.outputs(), [])


@k00
def b_gate(ctx, base):
    """Stage B starts only when stage A signed it ready, or, on a host whose roots.json registers no
    Desktop checkout, when that is stage A's one blocker; and only on a checkout without node_modules
    or build output, which it would otherwise take for its own. Otherwise npm never runs, no slot is
    taken and nothing is removed."""
    host = BHost(base, "b-gate")
    before = generation(host.cfg["lock"])
    for name, receipt in (("stage A is not ready", {"stage_b": {"ready": False, "blockers": ["over H: 4 > 3"]}}),
                          ("stage A signed no receipt", {}),
                          ("stage A is ready yet names a blocker", {"stage_b": {"ready": True, "blockers": ["x"]}})):
        artifact, ran = host.run(receipt=receipt)
        ctx.check(f"stage B refuses to start when {name}",
                  artifact.get("status") == "pending" and ran == [] and artifact.get("runs") == []
                  and (artifact.get("gate") or {}).get("blockers"))
    ctx.equal("a refused stage B takes no slot", generation(host.cfg["lock"]), before)
    other = BHost(base, "b-gate-other", registered=False)
    unobserved = desktop.unobserved(other.cfg)["blockers"]
    artifact, ran = other.run(receipt={"stage_b": {"ready": False, "blockers": unobserved + ["over H: 4 > 3"]}},
                              flow="linux")
    ctx.check("on a host without a Desktop checkout, a blocker besides that one refuses stage B",
              artifact.get("status") == "pending" and ran == [])
    write(host.repo / "node_modules/theirs/index.js", b"not this stage's")
    artifact, ran = host.run()
    ctx.check("a checkout that already holds node_modules is not cold: stage B refuses it and removes nothing",
              artifact.get("status") == "pending" and ran == [] and (host.repo / "node_modules/theirs/index.js").exists())


@k00
def b_cleanup(ctx, base):
    """The cleanup at the end of stage B leaves no node_modules and no build or package output: a build
    file it does not know, or an output it could not remove, turns stage B red and is named."""
    host = BHost(base, "b-cleanup")
    files = dict(B_FILES, **{"run build": B_FILES["run build"] + [["tsconfig.tsbuildinfo", 128]]})
    artifact, _ = host.run(plan={"files": files}, flow="linux")
    ctx.check("a build file the cleanup does not know turns stage B red and is named",
              artifact.get("status") == "red" and "tsconfig.tsbuildinfo" in b_problems(artifact), b_problems(artifact))
    (host.repo / "tsconfig.tsbuildinfo").unlink(missing_ok=True)
    real = os.rmdir

    def stuck(path, *args, **kwargs):  # the system refuses to remove these folders, as when a process holds them
        if Path(path).name in ("node_modules", "out", "main"):
            raise PermissionError(13, "held by another process", str(path))
        return real(path, *args, **kwargs)
    with mock.patch.object(os, "rmdir", stuck):
        artifact, _ = host.run(flow="linux")
    ctx.check("node_modules or build output the cleanup could not remove turns stage B red and is named",
              artifact.get("status") == "red" and "node_modules" in b_problems(artifact)
              and "out/main" in b_problems(artifact), b_problems(artifact))
    for name in ("node_modules", "out"):
        if os.path.lexists(host.repo / name):
            budget.inventory_remove(host.repo / name)


@k00
def b_timeout(ctx, base):
    """Each step runs under an explicit timeout: one that runs over is ended with its process tree, and
    the run is red with the timeout named; the cleanup still runs."""
    host = BHost(base, "b-timeout")
    started = time.monotonic()
    artifact, ran = host.run(plan={"sleep": {"run build": 60}}, timeouts={"npm run build": 1}, flow="linux")
    cold = (artifact.get("runs") or [{}])[0]
    step = next((s for s in cold.get("steps", []) if s.get("step") == "npm run build"), {})
    ctx.check("a step over its timeout is ended and turns stage B red",
              artifact.get("status") == "red" and step.get("timed_out_after") == 1 and "timed out" in b_problems(artifact)
              and time.monotonic() - started < 30, {"step": step, "problems": b_problems(artifact)})
    ctx.equal("the timed-out run is the last, and its cleanup removes every output", [run_names(artifact), host.outputs()],
              [["cold"], []])
    ctx.check("every timeout is explicit in the artifact",
              {"npm ci", "npm run build", "electron-builder --dir", "hdiutil create", "hdiutil staging", "hdiutil resize",
               "hdiutil convert", "build slot wait"} <= set(artifact.get("timeouts_seconds") or {}))


@k00
def b_dmg(ctx, base):
    """The hdiutil probe runs only when K16's precheck finds room under H for its estimate beside the host's
    level once only the .app is kept: the staging image dmgbuild would make and a compressed copy no larger
    than the app. Otherwise the estimate and the refused precheck are recorded and the probe stays pending,
    with the --dir package measured either way."""
    host = BHost(base, "b-dmg")
    pre = budget.observe_host(host.cfg)
    categories = dict(FAST["categories"], desktop_build=dict(FAST["categories"]["desktop_build"],
                                                             soft_guidance_bytes=1 << 20))
    policy = dict(FAST, hard_limit_bytes=pre + (64 << 20), warning_bytes=pre + (64 << 20), categories=categories)
    with mock.patch.object(desktop, "PACKAGE_BYTES", 1 << 20, create=True):
        artifact, ran = host.run(policy=policy)
        judged = desktop.stage_b_problems(artifact, policy)
    packaging = artifact.get("packaging") or {}
    dmg, folder = packaging.get("dmg") or {}, packaging.get("dir") or {}
    app = 8192 + 8192  # the two files of the fake app, each rounded up to 4096; dmgbuild counts no folder link
    staging = int(DMGBUILD_KIB[:-1]) * 1024
    ctx.equal("the --dir app is measured as dmgbuild sums it", folder.get("app_bytes_4k"), app)
    ctx.equal("without room for its estimate the hdiutil probe stays pending with the estimate and K16's refused "
              "precheck", [dmg.get("status"), dmg.get("estimate_bytes"), rounds(artifact)[-1:], host.tools()],
              [desktop.PENDING, staging + app, [("dmg", "fail")], []])
    ctx.equal("the stage ends with the package run and is green", [run_names(artifact), artifact.get("status")],
              [["cold", "warm", "package"], "green"])
    ctx.equal("the package output is removed after it is measured", host.outputs(), [])
    ctx.equal("the judge accepts a stage B whose probe had no room", judged, [])
    other = BHost(base, "b-dmg-linux", registered=False)
    artifact, ran = other.run(receipt={"stage_b": {"ready": False, "blockers": desktop.unobserved(other.cfg)["blockers"]}},
                              flow="linux")
    ctx.equal("off macOS the packaging probe is recorded as not run, a fact and no failure",
              [artifact.get("status"), (artifact.get("packaging") or {}).get("status"), [a for a in ran if a[:1] == ["exec"]]],
              ["green", desktop.NOT_RUN, []])


@k00
def b_judge(ctx, base):
    """The judge holds each K16 precheck to its round: cold, package and dmg in that order, each with the H it
    is judged by, the bytes that round plans (desktop_build's allowance, PACKAGE_BYTES, the hdiutil estimate
    of the measured app) and the status those give; every round that ran had its own passing precheck, and a
    round counts as refused only by a precheck that found no room. A cleanup stage of its own measures its
    real removal, and its record must pass budget.validate (review r2 B8)."""
    host = BHost(base, "b-judge")
    policy = bhost_policy()
    h = policy["hard_limit_bytes"]
    artifact, _ = host.run(policy=policy)
    linux, _ = host.run(policy=policy, flow="linux")
    ctx.equal("the judge accepts green macOS and Linux stage Bs",
              [desktop.stage_b_problems(artifact, policy), desktop.stage_b_problems(linux, policy)], [[], []])

    def judged(source, change):
        tampered = json.loads(json.dumps(source))
        change(tampered)
        return desktop.stage_b_problems(tampered, policy)

    def of(a, round_):
        return next(c for c in a["precheck"] if c.get("round") == round_)

    def refused_dmg(a):  # the probe recorded as refused by a precheck of 0 + 0 bytes, which had room
        a["precheck"] = [c for c in a["precheck"] if c.get("round") != "dmg"]
        a["precheck"].append(dict(of(a, "package"), round="dmg", status="fail", pre_stage=0, planned_bytes=0))
        a["runs"] = a["runs"][:3]
        a["packaging"]["dmg"] = {"status": desktop.PENDING}

    def over_with_pass(a):
        of(a, "package").update(pre_stage=h - 1)
    cases = [
        ("a package round run without a precheck of its own", artifact,
         lambda a: a["precheck"].remove(of(a, "package"))),
        ("a dmg precheck in the Linux flow, refused at 0 + 0 bytes (the review's repro)", linux,
         lambda a: a["precheck"].append(dict(round="dmg", status="fail", pre_stage=0, planned_bytes=0))),
        ("a probe counted as refused by a precheck of 0 + 0 bytes", artifact, refused_dmg),
        ("a cold precheck of 0 bytes, not desktop_build's allowance", artifact,
         lambda a: of(a, "cold").update(planned_bytes=0)),
        ("a package precheck against another H", artifact, lambda a: of(a, "package").update(h_bytes=h * 2)),
        ("a package precheck before the cold one", artifact,
         lambda a: a["precheck"].insert(0, a["precheck"].pop(a["precheck"].index(of(a, "package"))))),
        ("a passing package precheck whose level and plan exceed H", artifact, over_with_pass),
        ("a dmg precheck of other bytes than the estimate of the measured app", artifact,
         lambda a: of(a, "dmg").update(planned_bytes=of(a, "dmg")["planned_bytes"] - 4096)),
        ("a cleanup stage whose work is empty, which budget.validate fails", linux,
         lambda a: a["cleanup"].update(k16=budget.stage("cleanup", lambda: None, lambda: 0, policy,
                                                        cleanup=lambda: None))),
    ]
    for name, source, change in cases:
        found = judged(source, change)
        ctx.check(f"the judge refuses {name}", bool(found), found)
    pre = budget.observe_host(host.cfg)
    categories = dict(FAST["categories"], desktop_build=dict(FAST["categories"]["desktop_build"],
                                                             soft_guidance_bytes=1 << 20))
    tight = dict(FAST, hard_limit_bytes=pre + (64 << 20), warning_bytes=pre + (64 << 20), categories=categories)
    with mock.patch.object(desktop, "PACKAGE_BYTES", 1 << 20, create=True):
        refused, _ = host.run(policy=tight)
        found = desktop.stage_b_problems(refused, tight)
    final = (refused.get("cleanup") or {}).get("k16") or {}
    ctx.equal("a probe without room leaves the .app to a cleanup stage of its own, which measures the removal, "
              "validates and passes, and the judge accepts it",
              [rounds(refused)[-1:], budget.validate(final, tight), final.get("status"),
               (refused.get("cleanup") or {}).get("in_k16_stage"), found],
              [[("dmg", "fail")], [], "pass", True, []])


@k00
def b_runner(ctx, base):
    """Stage B as hjw's runner starts the card: a host whose roots.json registers no Desktop checkout, a
    snapshot without git, the slot the runner holds under desktop:DESK-001 joined through its token, and
    the card's attempt folder the checkout's own out/, where electron-vite writes too. The cold and warm
    build run, the attempt folder and its files stay, and the artifact names nothing personal under
    the login ci."""
    plain = budget.platform_name() if budget.platform_name() != "macos" else "linux"
    host = BHost(base / "home" / "ci", "hjw-like", registered=False, checkout="controlled/runs/unpacked")
    runner = budget.Lease(host.cfg["lock"], desktop.OWNER, POLICY, host.cfg)
    host.repo = host.repo.rename(host.repo.with_name(runner.token))  # runs/<token>, as the runner names it
    attempt = host.repo / "out"
    write(attempt / "case-result.json", b"{}\n")
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    receipt = desktop.stage_a(CARD, host.cfg, FAST, host.places, TOOLS.files, lock, ROOT)["desktop-slot-receipt.json"]
    runner.acquire(timeout=0)
    try:
        held = generation(host.cfg["lock"])
        artifact, ran = host.run(receipt=receipt, flow=plain, token=runner.token, attempt=attempt)
        during = generation(host.cfg["lock"])
    finally:
        runner.release()
    ctx.equal("on the runner's host stage B runs the cold and warm build in the runner's slot",
              [artifact.get("status"), b_problems(artifact), run_names(artifact), ran, artifact["slot"].get("slot"),
               artifact["slot"].get("holder"), during - held],
              ["green", "", ["cold", "warm"], [["ci"], ["run", "build"], ["run", "build"]], "inherited", desktop.OWNER, 0])
    ctx.equal("the attempt folder and its files stay, the build output in it goes",
              [(attempt / "case-result.json").exists(), sorted(p.name for p in attempt.iterdir()), host.outputs()],
              [True, ["case-result.json"], []])
    ctx.equal("stage B names nothing personal under the login ci",
              personal(artifact, [host.folder, base / "home" / "ci", base / "tmp"], "ci"), [])
    ctx.check("stage B names the runner's checkout {checkout} and never its lease token, which names that checkout "
              "while the runner still holds the slot (review B11)",
              (artifact.get("checkout") or {}).get("path") == "{checkout}" and runner.token not in json.dumps(artifact),
              (artifact.get("checkout") or {}).get("path"))


@k00
def b_slot_lost(ctx, base):
    """Once the slot is no longer this run's nothing is deleted: a newer generation that takes it during the
    cold run, from a slot stage B took or from one it joined through its driver's token, leaves every
    output where it is, recorded for the slot's reclaim, and stage B red (review B1). Nor does a next step
    start: a slot lost during npm ci never runs npm run build (review r2 B2)."""
    for how, step in (("taken", "run build"), ("joined", "run build"), ("taken", "ci"), ("joined", "ci")):
        host = BHost(base, f"b-lost-{how}-{step.replace(' ', '-')}")
        lock = Path(host.cfg["lock"])
        runner = budget.Lease(lock, desktop.OWNER, POLICY, host.cfg) if how == "joined" else None
        if runner:
            runner.acquire(timeout=0)
        # The generation after the one stage B runs in, written while its build runs.
        newer = generation(lock) + (1 if runner else 2)
        files = dict(B_FILES, **{step: B_FILES[step] + [[str(lock / f"lease.{newer}"), 16]]})
        try:
            artifact, ran = host.run(plan={"files": files}, flow="linux", token=runner.token if runner else None)
        finally:
            if runner:
                runner.release()
        found = left(artifact)
        if step == "ci":
            ctx.check(f"a slot {how} and lost during npm ci starts no next step and deletes nothing",
                      artifact.get("status") == "red" and ran == [["ci"]] and "node_modules" in host.outputs()
                      and "lost" in str(found.get("node_modules")),
                      {"ran": ran, "outputs": host.outputs(), "left": found})
            host.clear()
            continue
        ctx.check(f"a slot {how} and lost during the cold run deletes no output",
                  artifact.get("status") == "red" and {"node_modules", "out/main"} <= set(host.outputs()),
                  {"outputs": host.outputs(), "problems": b_problems(artifact)})
        ctx.check(f"a slot {how} and lost during the cold run records what it left for the slot's reclaim",
                  "lost" in str(found.get("node_modules")) and "lost" in str(found.get("out/main")), found)
        host.clear()


@k00
def b_lost_depth(ctx, base):
    """A removal asks whether the slot is still this run's before every entry it removes, at every depth, and
    removes through the folders it checked: a slot lost once a removal has begun stops it at the next entry,
    and a folder swapped for a link meanwhile leads nowhere else (review r2 B2)."""
    cwd = base / "checkout"
    for name in ("a", "b"):
        for index in range(5):
            write(cwd / f"node_modules/{name}/{index}.js", b"x")
    total = len(list((cwd / "node_modules").rglob("*")))
    removed, kept = desktop.remove_paths(cwd, ["node_modules"], blocked=lambda: "the build slot was lost" if len(
        list((cwd / "node_modules").rglob("*"))) < total else None)
    ctx.check("a slot lost once a removal has begun removes no further entry, and what stayed is named",
              len(list((cwd / "node_modules").rglob("*"))) >= total - 1 and removed == []
              and "lost" in str(kept), {"left": len(list((cwd / "node_modules").rglob("*"))), "of": total, "kept": kept})
    budget.inventory_remove(cwd / "node_modules")
    outside = base / "outside"
    write(outside / "preload/theirs.js", b"not the checkout's")
    for name in ("main", "preload"):
        write(cwd / f"out/{name}/index.js", b"the build's")

    def swapped():  # once out/main is gone, out becomes a link to a folder elsewhere
        if not (cwd / "out/main").exists() and not os.path.islink(cwd / "out"):
            (cwd / "out").rename(cwd / "out-moved")
            dir_link(cwd / "out", outside)
        return None
    removed, kept = desktop.remove_paths(cwd, ["out/main", "out/preload"], blocked=swapped)
    ctx.check("a folder swapped for a link during the removal is never removed through",
              (outside / "preload/theirs.js").exists() and [entry["path"] for entry in removed] == ["out/main"],
              {"removed": removed, "kept": kept})
    for name in ("out", "out-moved"):
        if os.path.lexists(cwd / name):
            budget.inventory_remove(cwd / name)


@k00
def b_remove_empty(ctx, base):
    """A folder the build made goes only by rmdir, so a file that arrives once it was found empty keeps it; a
    removal asks for the slot before it changes a folder's mode; and once the slot is lost the checkout's last
    listing is no longer stage B's to judge, as a later holder may have written there (review r3 B1)."""
    cwd = base / "checkout"
    write(cwd / "out/theirs.txt", b"arrived once out was found empty")
    real = Path.iterdir
    with mock.patch.object(Path, "iterdir", lambda path: iter(()) if path.name == "out" else real(path)):
        removed, kept = desktop.remove_made(cwd, ["out"])
    ctx.check("a file that arrives in a made folder once it was found empty keeps the folder and itself",
              (cwd / "out/theirs.txt").exists() and removed == [],
              {"removed": removed, "kept": kept, "file": (cwd / "out/theirs.txt").exists()})
    if os.name != "nt":  # POSIX removes by the folder's mode, which the removal changes only in the slot
        write(cwd / "node_modules/pkg/index.js", b"x")
        (cwd / "node_modules").chmod(0o555)
        asked = []
        removed, kept = desktop.remove_paths(cwd, ["node_modules"], blocked=lambda: asked.append(1) or (
            "the build slot was lost" if len(asked) > 1 else None))
        mode = stat.S_IMODE(os.lstat(cwd / "node_modules").st_mode)
        (cwd / "node_modules").chmod(0o755)
        ctx.check("a read-only folder keeps its mode once the slot is lost before its entries go",
                  mode == 0o555 and removed == [] and "lost" in str(kept), {"mode": oct(mode), "kept": kept})
    host = BHost(base, "b-listing-lost")
    lock = Path(host.cfg["lock"])
    newer = generation(lock) + 2
    files = dict(B_FILES, ci=B_FILES["ci"] + [[str(lock / f"lease.{newer}"), 16], ["next-holder.txt", 8]])
    artifact, _ = host.run(plan={"files": files}, flow="linux")
    cleanup = artifact.get("cleanup") or {}
    ctx.check("what a later holder writes once the slot is lost is not judged as stage B's: the last listing is "
              "recorded as not stage B's, and stage B is red", artifact.get("status") == "red"
              and "next-holder.txt" not in b_problems(artifact) and cleanup.get("listing_unchanged") is None
              and "lost" in str(cleanup.get("listing")),
              {"problems": b_problems(artifact), "listing": cleanup.get("listing"),
               "listing_unchanged": cleanup.get("listing_unchanged")})
    host.clear()
    (host.repo / "next-holder.txt").unlink(missing_ok=True)


@k00
def b_interrupt(ctx, base):
    """An interrupt between rounds, Ctrl-C at the package round's precheck here, still removes in a K16
    stage, in the slot, the outputs the cold and warm runs kept, saves stage B's artifact red with the
    interruption named, then propagates (review r2 B7)."""
    host = BHost(base, "b-interrupt")
    real = budget.precheck

    def interrupted(cfg, planned, policy, *args, **kwargs):
        if planned == desktop.PACKAGE_BYTES:
            raise KeyboardInterrupt
        return real(cfg, planned, policy, *args, **kwargs)
    raised = False
    with mock.patch.object(budget, "precheck", interrupted):
        try:
            host.run()
        except KeyboardInterrupt:
            raised = True
    ctx.equal("an interrupt between rounds propagates once the outputs are removed and the slot released",
              [raised, host.outputs(), slot_owner(host.cfg["lock"])[1]], [True, [], "ended"])
    host.clear()
    saved = []
    with mock.patch.object(budget, "precheck", interrupted):
        try:
            host.run(save=saved.append)
        except KeyboardInterrupt:
            pass
    artifact = saved[0] if saved else {}
    cleanup = artifact.get("cleanup") or {}
    ctx.check("an interrupted stage B saves its artifact first: red, the interruption named, the outputs removed in "
              "a K16 stage", artifact.get("status") == "red" and "interrupted" in b_problems(artifact)
              and cleanup.get("in_k16_stage") is True and cleanup.get("left") == [],
              {"status": artifact.get("status"), "problems": b_problems(artifact), "cleanup": cleanup})
    host.clear()


@k00
def b_step_interrupt(ctx, base):
    """Ctrl-C in the middle of a step, once npm ci exited but before the card ended its group: the group is
    ended and confirmed gone before anything is removed, and a group not confirmed gone keeps the outputs;
    the interrupted run's K16 record, what it measured so far, is in the saved artifact (review r3 B3). On
    Windows a step runs in a job: b_job_wait."""
    if os.name == "nt":
        return
    host = BHost(base, "b-step-interrupt")
    real_exit, real_gone, asked = desktop.exit_code, desktop.gone, []

    def interrupted(link, timeout):
        code = real_exit(link, timeout)
        if not asked:
            raise KeyboardInterrupt  # npm ci exited; its group is the keeper's until the card ends it
        return code

    def unconfirmed(group, grace=None):  # the first group asked about is not seen to end in time
        asked.append(group)
        return False if len(asked) == 1 else real_gone(group, grace)
    saved, raised = [], False
    with mock.patch.object(desktop, "exit_code", interrupted), mock.patch.object(desktop, "gone", unconfirmed):
        try:
            host.run(flow="linux", save=saved.append)
        except KeyboardInterrupt:
            raised = True
    artifact = saved[0] if saved else {}
    ctx.check("Ctrl-C during npm ci asks whether its group has ended, and a group not confirmed gone keeps the "
              "outputs, named, and propagates", raised and len(asked) >= 1 and "node_modules" in host.outputs()
              and "still runs" in str(left(artifact).get("node_modules")),
              {"raised": raised, "asked": len(asked), "outputs": host.outputs(), "left": left(artifact)})
    cold = next((run for run in artifact.get("runs") or [] if run.get("run") == "cold"), {})
    k16 = cold.get("k16") or {}
    ctx.check("the cold run interrupted mid-step is in the saved artifact with its K16 record, red",
              run_names(artifact) == ["cold"] and cold.get("status") == "red" and type(k16.get("peak_observed")) is int
              and type(k16.get("pre_stage")) is int and "interrupted" in str(k16.get("problems")),
              {"runs": run_names(artifact), "status": cold.get("status"), "k16": {k: k16.get(k) for k in (
                  "pre_stage", "peak_observed", "problems")}})
    host.clear()


@k00
def b_baselines(ctx, base):
    """Stage B judges the checkout cold and lists it only once it holds the slot, and compares it with that
    list before it releases the slot: what an earlier holder left while stage B waited is not stage B's to
    build on or remove, and what a later holder writes once the slot is released is not stage B's to
    report (review B2)."""
    host = BHost(base, "b-baselines")
    other = budget.Lease(host.cfg["lock"], "core:CORE-061", POLICY, host.cfg)
    other.acquire(timeout=0)
    theirs = host.repo / "node_modules/theirs/index.js"

    def leave():
        time.sleep(1)
        write(theirs, b"the earlier holder's")
        other.release()
    waiting = threading.Thread(target=leave)
    waiting.start()
    policy = dict(FAST, hard_limit_bytes=2 ** 40, warning_bytes=2 ** 39, lease=dict(FAST["lease"], wait_seconds=60))
    try:
        artifact, ran = host.run(policy=policy, flow="linux")
    finally:
        waiting.join()
    ctx.check("node_modules an earlier holder left while stage B waited for the slot refuses the cold build and stays",
              artifact.get("status") == desktop.PENDING and ran == [] and theirs.exists()
              and any("node_modules" in b for b in (artifact.get("gate") or {}).get("blockers", [])),
              {"status": artifact.get("status"), "ran": ran, "gate": artifact.get("gate")})
    host.clear()
    real = budget.Lease.release

    def released(self):
        real(self)
        if self.owner == desktop.OWNER:
            write(host.repo / "next-holder.txt", b"written once the slot was released")
    with mock.patch.object(budget.Lease, "release", released):
        artifact, _ = host.run(flow="linux")
    ctx.equal("what a later holder writes once stage B released the slot is not reported as stage B's",
              [artifact.get("status"), b_problems(artifact)], ["green", ""])
    (host.repo / "next-holder.txt").unlink(missing_ok=True)

    def theirs_in_dist(self):
        real(self)
        if self.owner == desktop.OWNER:
            write(host.repo / "dist/next.txt", b"an output a later holder made once the slot was released")
    with mock.patch.object(budget.Lease, "release", theirs_in_dist):
        artifact, _ = host.run(flow="linux")
    ctx.equal("an output a later holder makes once the slot is released is not stage B's: the outputs are judged as "
              "stage B recorded them in the slot (review r2 B4)",
              [artifact.get("status"), b_problems(artifact), (artifact.get("cleanup") or {}).get("outputs_left")],
              ["green", "", []])
    host.clear()


@k00
def b_links(ctx, base):
    """Stage B builds and deletes only through real directories of the checkout: a link or junction at out,
    or any folder between the checkout and an output, refuses the cold build before npm runs, and one a
    build makes there is never deleted through: what lies behind it stays (review B3)."""
    host = BHost(base, "b-links")
    outside = base / "outside"
    write(outside / "keep/theirs.txt", b"not the checkout's")
    dir_link(host.repo / "out", outside)
    artifact, ran = host.run(flow="linux")
    ctx.check("an out folder that is a link refuses the cold build before npm runs",
              artifact.get("status") == desktop.PENDING and ran == []
              and any("out" in b and "link" in b for b in (artifact.get("gate") or {}).get("blockers", [])),
              {"status": artifact.get("status"), "ran": ran, "gate": artifact.get("gate")})
    ctx.equal("nothing behind that link is made or removed",
              sorted(p.relative_to(outside).as_posix() for p in outside.rglob("*")), ["keep", "keep/theirs.txt"])
    host.clear()
    write(outside / "main/theirs.txt", b"not the checkout's")
    artifact, _ = host.run(plan={"links": {"run build": [[str(host.repo / "out"), str(outside)]]}}, flow="linux")
    found = left(artifact)
    ctx.check("an out folder the build made a link is never deleted through, and what it left is named",
              artifact.get("status") == "red" and (outside / "main/theirs.txt").exists()
              and "link" in str(found.get("out/main")), {"left": found, "problems": b_problems(artifact)})
    host.clear()


@k00
def b_mounts(ctx, base):
    """Stage B reads the mount state before it deletes anything: dist, where it makes its images, goes only
    once no attached image is backed there; the hdiutil probe runs only after the package round is green
    to its last check; and a mount state that cannot be read turns the run red with its outputs still
    handled and the artifact written, in the slot (review B4)."""
    host = BHost(base, "b-mounts")
    image = host.repo / "dist/desk001-staging.dmg"
    artifact, _ = host.run(mounted=lambda: [image] if (host.repo / "dist").exists() else [])
    ctx.check("dist stays while an image backed there is attached, and stage B is red",
              artifact.get("status") == "red" and (host.repo / "dist").exists() and "attached" in str(left(artifact).get("dist")),
              {"left": left(artifact), "problems": b_problems(artifact)})
    ctx.check("the hdiutil probe never runs after the package round turned red at its last check",
              "dmg" not in run_names(artifact) and not host.tools(), {"runs": run_names(artifact), "tools": host.tools()})
    host.clear()

    def unreadable():
        if (host.repo / "node_modules").exists():
            raise RuntimeError("hdiutil info failed")
        return []
    try:
        artifact, _ = host.run(mounted=unreadable, flow="linux")
    except Exception as error:  # what stage B must never do: end without its artifact
        artifact = {"raised": f"{type(error).__name__}: {error}"}
    ctx.check("a mount state that cannot be read turns stage B red, with its outputs handled and its artifact written",
              artifact.get("status") == "red" and "hdiutil info failed" in b_problems(artifact) and host.outputs() == [],
              {"artifact": artifact.get("raised") or b_problems(artifact), "outputs": host.outputs()})
    host.clear()


@k00
def b_own_images(ctx, base):
    """Stage B detaches only the image it attached itself and can still name by its backing file and its
    disk; any other image backed in dist keeps dist and turns stage B red. The probe copies the app in only
    once the image's mount point lies outside every root K16 measures (review r2 B3)."""
    host = BHost(base, "b-own-images")
    state, dist = host.bin / "attached.json", host.repo / "dist"

    def theirs():  # an image another process attaches in dist once the package round has made it
        if dist.exists() and not any(p.name == "unrelated.dmg" for p in host.attached()):
            images = json.loads(state.read_text(encoding="utf-8")) if state.exists() else []
            state.write_text(json.dumps(images + [{"image-path": os.path.realpath(dist / "unrelated.dmg"),
                                                   "system-entities": [{"dev-entry": "/dev/disk77"}]}]))
        return host.attached()
    artifact, _ = host.run(mounted=theirs)
    detached = [call for call in host.tools() if call[:2] == ["hdiutil", "detach"]]
    ctx.check("an image this run did not attach is never detached: dist stays and stage B is red",
              not any("/dev/disk77" in call for call in detached) and dist.exists()
              and artifact.get("status") == "red" and "attached" in str(left(artifact).get("dist")),
              {"detached": detached, "left": left(artifact), "problems": b_problems(artifact)})
    state.unlink(missing_ok=True)
    host.clear()
    artifact, _ = host.run(mounted=host.attached, plan={"reattach": True})
    detached = [call for call in host.tools() if call[:2] == ["hdiutil", "detach"]]
    ctx.check("the staging image attached again on another disk once this run detached it is not this run's: "
              "dist stays and stage B is red",
              not any("/dev/disk91" in call for call in detached) and dist.exists() and artifact.get("status") == "red",
              {"detached": detached, "left": left(artifact), "problems": b_problems(artifact)})
    state.unlink(missing_ok=True)
    host.clear()
    artifact, _ = host.run(mounted=host.attached, plan={"tool_sleep": {"ditto": 5}}, timeouts={"hdiutil staging": 2})
    ctx.check("the staging image a timed-out probe left attached is this run's: its disk is detached by force and "
              "dist removed", ["hdiutil", "detach", "-force", "/dev/disk90"] in host.tools() and not dist.exists()
              and host.attached() == [] and "timed out" in b_problems(artifact),
              {"tools": host.tools(), "left": left(artifact), "problems": b_problems(artifact)})
    host.clear()
    inside_root = Path(host.cfg["env_root"]) / "volumes"
    artifact, _ = host.run(mounted=host.attached, plan={"volumes": str(inside_root)})
    ctx.check("a mount point inside a root K16 measures gets no copy of the app, and stage B is red",
              not any(call[0] == "ditto" for call in host.tools()) and artifact.get("status") == "red"
              and host.attached() == [] and "mount point" in b_problems(artifact),
              {"tools": host.tools(), "problems": b_problems(artifact)})
    shutil.rmtree(inside_root, ignore_errors=True)
    host.clear()
    other = str(host.bin / "other.dmg")
    artifact, _ = host.run(mounted=host.attached, plan={"reused": other, "fail": {"hdiutil detach /dev/disk90": 16}})
    ctx.check("a busy disk whose image was detached elsewhere and whose number another image took is never detached "
              "again, by force least of all: that image stays attached and stage B is red (review r3 B5)",
              ["hdiutil", "detach", "-force", "/dev/disk90"] not in host.tools()
              and [str(path) for path in host.attached()] == [other] and artifact.get("status") == "red",
              {"tools": host.tools(), "attached": host.attached(), "problems": b_problems(artifact)})
    state.unlink(missing_ok=True)
    host.clear()
    artifact, _ = host.run(mounted=host.attached, plan={"unlisted": True})
    ctx.check("a staging image hdiutil info no longer lists at its mount point gets no copy of the app, and stage B "
              "is red (review r3 B5)", not any(call[0] == "ditto" for call in host.tools())
              and artifact.get("status") == "red", {"tools": host.tools(), "problems": b_problems(artifact)})
    host.clear()


@k00
def b_writes(ctx, base):
    """Every inherited variable that names where a build child writes is routed into the run's own folder
    or never reaches a child: npm's logs folder is routed beside its cache, Node's compile cache, coverage
    folder and options are dropped. Each child is judged by every such value it saw, Playwright's browsers
    and npm's logs included, and the packaging step must record electron-builder's own process (review B5)."""
    host = BHost(base, "b-writes")
    outside = base / "outside"
    inherited = {"npm_config_logs_dir": str(outside / "npm-logs"), "NODE_COMPILE_CACHE": str(outside / "compile"),
                 "NODE_V8_COVERAGE": str(outside / "coverage"), "NODE_OPTIONS": f"--diagnostic-dir={outside / 'reports'}"}
    with mock.patch.dict(os.environ, inherited):
        artifact, _ = host.run(flow="linux")
    envs = [{key.lower(): value for key, value in c["env"].items()} for c in calls(host.record)]
    ctx.check("an inherited npm logs folder is routed into the run's own folder",
              envs and all(inside(env.get("npm_config_logs_dir") or "/", host.cfg["env_root"]) for env in envs),
              [env.get("npm_config_logs_dir") for env in envs])
    ctx.check("Node's inherited compile cache, coverage folder and options never reach npm",
              envs and all("node_compile_cache" not in env and "node_v8_coverage" not in env
                           and "--diagnostic-dir" not in env.get("node_options", "") for env in envs))
    ctx.equal("stage B with them routed or dropped is green", [artifact.get("status"), b_problems(artifact)], ["green", ""])
    cases = {
        "a build child that keeps Playwright's browsers outside the env root": (
            dict(B_CHILDREN, **{"run build": [{"program": "electron-vite", "env": {
                "npm_lifecycle_event": "build", "PLAYWRIGHT_BROWSERS_PATH": str(outside / "browsers")}}]}),
            "PLAYWRIGHT_BROWSERS_PATH", "linux"),
        "a postinstall child that keeps npm's logs outside the env root": (
            dict(B_CHILDREN, ci=[{"program": "patch-package", "env": {"npm_lifecycle_event": "postinstall",
                                                                      "npm_config_logs_dir": str(outside / "logs")}},
                                 {"program": "electron-builder", "env": {"npm_lifecycle_event": "postinstall"}}]),
            "npm_config_logs_dir", "linux"),
        "a --dir package that never ran electron-builder with the probe": (
            dict(B_CHILDREN, **{r"exec .* --dir .*": []}), "electron-builder with the probe", "macos")}
    for name, (children, needle, flow) in cases.items():
        artifact, _ = host.run(plan={"children": children}, flow=flow)
        ctx.check(f"{name} turns stage B red", artifact.get("status") == "red" and needle in b_problems(artifact),
                  b_problems(artifact))
        ctx.equal(f"{name}: the cleanup still removes every output", host.outputs(), [])


@k00
def b_package_room(ctx, base):
    """Before the package round K16's precheck asks again, with the host's level then and what the --dir
    package adds (desktop.PACKAGE_BYTES). Without room the cold and warm results stay, the package round
    is pending with the precheck's numbers, the cleanup removes the outputs in a K16 stage of its own, and
    the judge accepts such a stage B (review B6)."""
    host = BHost(base, "b-package-room")
    pre = budget.observe_host(host.cfg)
    allowance = FAST["categories"]["desktop_build"]["soft_guidance_bytes"]
    line = pre + allowance + (64 << 20)
    policy = dict(FAST, hard_limit_bytes=line, warning_bytes=line)
    with mock.patch.object(desktop, "PACKAGE_BYTES", allowance + (128 << 20), create=True):
        artifact, ran = host.run(policy=policy)
        judged = desktop.stage_b_problems(artifact, policy)
    packaging, checked = artifact.get("packaging") or {}, (artifact.get("precheck") or [{}])[-1]
    ctx.equal("without room for the package the cold and warm runs stay green and the package round is pending",
              [artifact.get("status"), run_names(artifact), [a[:1] for a in ran], packaging.get("status")],
              ["green", ["cold", "warm"], [["ci"], ["run"], ["run"]], desktop.PENDING])
    ctx.equal("the package round's refused precheck names what it would add and the level it measured",
              [rounds(artifact), checked.get("planned_bytes"), isinstance(checked.get("pre_stage"), int)],
              [[("cold", "pass"), ("package", "fail")], allowance + (128 << 20), True])
    ctx.equal("the outputs the warm run kept go in a K16 cleanup stage of their own",
              [host.outputs(), (artifact.get("cleanup") or {}).get("in_k16_stage")], [[], True])
    ctx.equal("the judge accepts a stage B whose package round had no room", judged, [])


    def judge(change):
        tampered = json.loads(json.dumps(artifact))
        change(tampered)
        with mock.patch.object(desktop, "PACKAGE_BYTES", allowance + (128 << 20), create=True):
            return desktop.stage_b_problems(tampered, policy)
    found = {"no cleanup stage": judge(lambda a: a["cleanup"].pop("k16", None)),
             "package measured": judge(lambda a: a["packaging"].update(
                 status="measured", dir={"app": "ghost.app", "app_bytes_4k": 4096})),
             "probe run": judge(lambda a: a["packaging"].update(dmg={"status": "run"}))}
    ctx.check("the judge refuses such a stage B without the K16 record of the cleanup stage it needs, or with the "
              "package or the hdiutil probe its refused precheck kept from running recorded as run (review r3 B11)",
              all(found.values()), found)
    real = budget.stage

    def heavy(name, run, measure, policy, **kwargs):  # only the cleanup stage observes the host over H
        if name.endswith(":cleanup"):
            measure = lambda: policy["hard_limit_bytes"] + 1  # noqa: E731
        return real(name, run, measure, policy, **kwargs)
    host.clear()
    with mock.patch.object(desktop, "PACKAGE_BYTES", allowance + (128 << 20), create=True), \
            mock.patch.object(budget, "stage", heavy):
        artifact, _ = host.run(policy=policy)
    receipt = desktop.receipt_with_b(READY, artifact)
    ctx.check("a cleanup stage over H turns stage B red by the judge's own reading, and the slot receipt with it "
              "(review r3 B11)", artifact.get("status") == "red" and receipt["stage_b"].get("result") == "red"
              and receipt["cold_warm_build"].get("status") == "red" and "cleanup stage" in b_problems(artifact),
              {"status": artifact.get("status"), "receipt": receipt["stage_b"].get("result"),
               "problems": b_problems(artifact)})


@k00
def b_observations(ctx, base):
    """Every host observation stage B makes counts for H, its prechecks' and the hdiutil probe's included,
    and a package round is measured only with a .app and its size: stage B and its judge hold a record to
    both (review B7)."""
    host = BHost(base, "b-observations")
    artifact, _ = host.run()
    h = 2 ** 40  # BHost's H
    policy = dict(FAST, hard_limit_bytes=h, warning_bytes=2 ** 39)

    def over(change):
        tampered = json.loads(json.dumps(artifact))
        change(tampered)
        return any("over H" in p for p in desktop.stage_b_problems(tampered, policy))
    ctx.check("a precheck's observation over H is refused",
              over(lambda a: [c.update(pre_stage=h + 1) for c in a.get("precheck") or []]))
    ctx.check("the hdiutil probe's observation over H, as the packaging record states it, is refused",
              over(lambda a: a["packaging"]["dmg"].update(pre_stage=h + 1)))
    tampered = json.loads(json.dumps(artifact))
    tampered["packaging"]["dir"]["app"] = None
    ctx.check("a package round recorded as measured without its .app is refused",
              any(".app" in p for p in desktop.stage_b_problems(tampered, policy)))
    files = dict(B_FILES, **{r"exec .* --dir .*": [["dist/builder-debug.yml", 64]]})
    artifact, _ = host.run(plan={"files": files, "links": {}})
    ctx.check("a --dir package that exits 0 and makes no .app turns stage B red",
              artifact.get("status") == "red" and (artifact.get("packaging") or {}).get("status") == "red"
              and ".app" in b_problems(artifact), {"packaging": artifact.get("packaging"), "problems": b_problems(artifact)})
    ctx.equal("a --dir package without its .app still leaves nothing", host.outputs(), [])


@k00
def b_measured(ctx, base):
    """Stage B builds only a checkout whose outputs observe_host counts. On a host that registers no Desktop
    checkout, the snapshot must lie in a measured root, as the runner unpacks it into its controlled root;
    one outside every root refuses stage B before npm runs (review B8)."""
    host = BHost(base, "b-measured", registered=False)
    before = budget.observe_host(host.cfg)
    write(host.repo / "node_modules/pkg/index.js", b"x" * 65536)
    after = budget.observe_host(host.cfg)
    host.clear()
    ctx.check("the runner's snapshot in the controlled root counts: the host total rises once outputs are added",
              after - before >= 65536, [before, after])
    receipt = {"stage_b": {"ready": False, "blockers": desktop.unobserved(host.cfg)["blockers"]}}
    artifact, _ = host.run(receipt=receipt, flow="linux")
    ctx.equal("stage B builds a snapshot in a measured root", [artifact.get("status"), b_problems(artifact)], ["green", ""])
    elsewhere = BHost(base, "b-unmeasured", registered=False, checkout="snapshot")
    receipt = {"stage_b": {"ready": False, "blockers": desktop.unobserved(elsewhere.cfg)["blockers"]}}
    artifact, ran = elsewhere.run(receipt=receipt, flow="linux")
    ctx.check("a snapshot outside every measured root refuses stage B before npm runs",
              artifact.get("status") == desktop.PENDING and ran == []
              and any("measure" in b for b in (artifact.get("gate") or {}).get("blockers", [])),
              {"status": artifact.get("status"), "ran": ran, "gate": artifact.get("gate")})


@k00
def b_git_snapshot(ctx, base):
    """A snapshot inside a registered repository's .git lies where K16 counts nothing, git's own files not
    being build output, though it lies below a registered repository: stage B refuses it before npm runs.
    The gate is asked again once stage B holds the slot (review r2 B10)."""
    host = BHost(base, "b-git-snapshot")
    snapshot = host.repo / ".git/review-snapshot"
    for name in ("package.json", "package-lock.json"):
        write(snapshot / name, (host.repo / name).read_bytes())
    checkout, host.repo = host.repo, snapshot
    artifact, ran = host.run(flow="linux")
    host.repo = checkout
    ctx.check("a snapshot in a registered repository's .git refuses stage B before npm runs",
              artifact.get("status") == desktop.PENDING and ran == []
              and any("measure" in b for b in (artifact.get("gate") or {}).get("blockers", [])),
              {"status": artifact.get("status"), "ran": ran, "gate": artifact.get("gate")})
    asked = []

    def moved(cfg, cwd):  # measured when the gate asks before the slot, no longer once stage B holds it
        asked.append(cwd)
        return None if len(asked) == 1 else "the checkout no longer lies where K16 measures"
    with mock.patch.object(desktop, "unmeasured", moved):
        artifact, ran = host.run(flow="linux")
    ctx.check("the checkout is judged measured again once stage B holds the slot",
              artifact.get("status") == desktop.PENDING and ran == [] and len(asked) == 2
              and any(b.startswith("with the slot held") and "measures" in b
                      for b in (artifact.get("gate") or {}).get("blockers", [])),
              {"status": artifact.get("status"), "ran": ran, "gate": artifact.get("gate")})


@k00
def b_slot_setup(ctx, base):
    """A slot taken whose setup then fails, its recovery or its log unwritable, is still released, and the
    record says so; stage B does not start (review r2 B6)."""
    host = BHost(base, "b-slot-setup")
    with mock.patch.object(budget.Lease, "_recover", side_effect=OSError(5, "the recovery could not be written")):
        artifact, ran = host.run(flow="linux")
    stuck = [lease for lease in budget.HELD if Path(lease.directory) == Path(host.cfg["lock"])]
    ctx.check("a slot that fails once taken is released: its generation ends and stage B does not start",
              ran == [] and slot_owner(host.cfg["lock"])[1] == "ended" and not stuck
              and (artifact.get("slot") or {}).get("released") is not None
              and any("could not be had" in b for b in (artifact.get("gate") or {}).get("blockers", [])),
              {"ran": ran, "slot": artifact.get("slot"), "verdict": slot_owner(host.cfg["lock"]), "held": len(stuck)})
    for lease in stuck:  # a lease the old code kept held: release it here so it beats no longer
        lease.release()
    host = BHost(base, "b-slot-setup-interrupt")
    raised = False
    with mock.patch.object(budget.Lease, "_recover", side_effect=KeyboardInterrupt):
        try:
            host.run(flow="linux")
        except KeyboardInterrupt:
            raised = True
    stuck = [lease for lease in budget.HELD if Path(lease.directory) == Path(host.cfg["lock"])]
    ctx.check("Ctrl-C once the slot is taken, before its heartbeat starts, still releases it, then propagates "
              "(review r3 B2)", raised and slot_owner(host.cfg["lock"])[1] == "ended" and not stuck,
              {"raised": raised, "verdict": slot_owner(host.cfg["lock"]), "held": len(stuck)})
    for lease in stuck:
        lease.release()


@k00
def b_junction(ctx, base):
    """The checkout's listing never goes into a junction, as it never goes through a link: what lies
    beyond is not the checkout's (review r2 B11). A junction is simulated here as os.path.isjunction
    reports one."""
    top = base / "junction-listing"
    write(top / "package.json", b"{}")
    write(top / "src/junction/other.txt", b"outside the checkout")
    real = os.path.isjunction
    with mock.patch.object(os.path, "isjunction", lambda path: Path(path).name == "junction" or real(path)):
        names = desktop.checkout_names(top)
    ctx.equal("a junction is listed, and nothing below it",
              sorted(names), ["package.json", "src", "src/junction"])


# What a build run's parent may carry that sends git's or ssh's own writes, or its configuration, out of the
# run's folder: trace targets, a global configuration naming one more, configuration given in variables,
# and an ssh that accepts new host keys into the login account's known_hosts.
GIT_OUTSIDE = ("GIT_TRACE2_EVENT", "GIT_TRACE", "GIT_TRACE_PACKET", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_COUNT",
               "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0", "GIT_SSH_COMMAND", "GIT_CONFIG_NOSYSTEM")


@k00
def b_git(ctx, base):
    """npm runs git for a git dependency such as Desktop's meniscus-glass, and git may run ssh: native
    children the Node probe never sees. Every build child gets a git whose configuration is the run's home
    alone, the system's left out, that prompts for nothing and traces nowhere the parent said, and an ssh
    that reads no user configuration, keeps any host key it accepts in the run's home and shares no
    connection. Proved by the environment a child gets, by git's own --show-origin and by ssh -G with
    that environment, offline (review r2 B9)."""
    folder, cfg = fake_host(base, "b-git", repos=(), env_root=True)
    outside = base / "git-outside"
    outside.mkdir()
    (outside / "gitconfig").write_text(f"[trace2]\n\teventTarget = {(outside / 'from-config.json').as_posix()}\n",
                                       encoding="utf-8")
    inherited = {"GIT_TRACE2_EVENT": str(outside / "trace2.json"), "GIT_TRACE": str(outside / "trace.txt"),
                 "GIT_TRACE_PACKET": str(outside / "packet.txt"), "GIT_CONFIG_GLOBAL": str(outside / "gitconfig"),
                 "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "core.sshCommand",
                 "GIT_CONFIG_VALUE_0": "ssh -oStrictHostKeyChecking=no", "GIT_CONFIG_NOSYSTEM": "0",
                 "GIT_SSH_COMMAND": "ssh -oStrictHostKeyChecking=accept-new"}
    run = Path(budget.controlled_env(FAST, cfg["controlled_root"], cfg["env_root"])["TMPDIR"]) / "git-run"
    with mock.patch.dict(os.environ, inherited):
        child, problems = desktop.child_env(FAST, cfg, folder=run)
    made = getattr(desktop, "make_home", None)
    if made:
        made(run)
    ctx.equal("no git variable the parent carries reaches a build child but the four stage B sets",
              [problems, sorted(name for name in child if name.upper().startswith("GIT_"))],
              [[], ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_SSH_COMMAND", "GIT_TERMINAL_PROMPT"]])
    ctx.check("git's global configuration is the run's home, the system's is left out, and nothing prompts",
              inside(child.get("GIT_CONFIG_GLOBAL") or "/", run) and child.get("GIT_CONFIG_NOSYSTEM") == "1"
              and child.get("GIT_TERMINAL_PROMPT") == "0", {k: child.get(k) for k in GIT_OUTSIDE})
    git = shutil.which("git")
    if git:
        done = subprocess.run([git, "config", "--list", "--show-origin"], cwd=base, env=child, capture_output=True)
        origins = [line.split("\t", 1)[0] for line in done.stdout.decode("utf-8", "replace").splitlines()]
        files = [origin[len("file:"):] for origin in origins if origin.startswith("file:")]
        ctx.check("git, run with that environment, reads configuration from no file outside the run's folder and "
                  "traces nowhere the parent named",
                  done.returncode in (0, 1) and all(inside(Path(f) if Path(f).is_absolute() else base / f, run)
                                                    for f in files)
                  and not any(path.exists() for path in outside.iterdir() if path.name != "gitconfig"),
                  {"origins": origins, "outside": sorted(p.name for p in outside.iterdir()),
                   "stderr": done.stderr.decode("utf-8", "replace")[-500:]})
    ssh = shutil.which("ssh")
    if ssh:
        words = shlex.split(child.get("GIT_SSH_COMMAND") or "ssh", posix=True)
        done = subprocess.run([*words, "-G", "github.com"], env=child, capture_output=True, timeout=30,
                              stdin=subprocess.DEVNULL)
        settings = dict(line.split(" ", 1) for line in done.stdout.decode("utf-8", "replace").splitlines() if " " in line)
        known = settings.get("userknownhostsfile", "").split()
        ctx.check("the ssh git runs, as ssh -G reads that environment, keeps host keys only in the run's folder, "
                  "accepts a new one there alone and shares no connection",
                  done.returncode == 0 and known and all(inside(path, run) for path in known)
                  and settings.get("controlpath") in (None, "none")  # ssh -G prints no ControlPath=none
                  and settings.get("controlmaster") in ("false", "no") and settings.get("updatehostkeys") in ("false", "no")
                  and settings.get("stricthostkeychecking") in ("accept-new", "true", "yes"),
                  {"known": known, "controlpath": settings.get("controlpath"), "updatehostkeys": settings.get("updatehostkeys"),
                   "strict": settings.get("stricthostkeychecking"),
                   "stderr": done.stderr.decode("utf-8", "replace")[-500:]})
    host = BHost(base, "b-git-run", registered=False)
    with mock.patch.dict(os.environ, inherited):
        artifact, _ = host.run(flow="linux")
    npm = calls(host.record)[0]["env"] if calls(host.record) else {}
    ctx.check("npm, and so each git it runs, gets that environment in a real stage B run, and stage B is green",
              artifact.get("status") == "green" and npm.get("GIT_CONFIG_NOSYSTEM") == "1"
              and not any(npm.get(name) == value for name, value in inherited.items()),
              {"status": artifact.get("status"), "problems": b_problems(artifact),
               "git": {name: value for name, value in npm.items() if name.upper().startswith("GIT_")}})
    real = desktop.child_env

    def leaky(*args, **kwargs):  # an environment that slipped past child_env's own check
        child, problems = real(*args, **kwargs)
        return {**child, "GIT_TRACE2_EVENT": str(outside / "late.json")}, problems
    with mock.patch.object(desktop, "child_env", leaky):
        artifact, ran = host.run(flow="linux")
    ctx.check("a Node child that would hand git a trace target outside the run turns stage B red",
              artifact.get("status") == "red" and "GIT_TRACE2_EVENT" in b_problems(artifact), b_problems(artifact))


@k00
def b_ssh_quoting(ctx, base):
    """The ssh git runs takes every option from the run's own ssh configuration, which names the run's
    known_hosts as OpenSSH reads an argument, and GIT_SSH_COMMAND is ssh -F with that file, its path quoted
    once for the shell git runs it through. Proved offline with a real sh and ssh -G, as git starts it, on
    run folders whose paths hold a space and a single quote; the judge takes the same on Windows paths
    (review r3 B6)."""
    sh, ssh = shutil.which("sh"), shutil.which("ssh")
    for name in ("Desk Build", "O'Brien"):
        run = base / name / "run"
        env = desktop.git_env(run)
        if os.name == "nt" or not (sh and ssh):  # the shell git runs it through is Git's own there
            continue
        desktop.make_home(run)
        command = env["GIT_SSH_COMMAND"]
        done = subprocess.run([sh, "-c", command + ' "$@"', command, "-G", "github.com"], env={**os.environ, **env},
                              capture_output=True, timeout=30, stdin=subprocess.DEVNULL)
        settings = dict(line.split(" ", 1) for line in done.stdout.decode("utf-8", "replace").splitlines() if " " in line)
        ctx.check(f"ssh, started through sh as git starts it in a run folder below {name!r}, keeps host keys only in "
                  "the run's known_hosts, accepts a new one there alone and shares no connection",
                  done.returncode == 0 and settings.get("userknownhostsfile") == (run / "home/.ssh/known_hosts").as_posix()
                  and settings.get("stricthostkeychecking") == "accept-new" and settings.get("controlpath") is None
                  and settings.get("controlmaster") in ("false", "no") and settings.get("updatehostkeys") in ("false", "no"),
                  {"exit": done.returncode, "settings": {k: settings.get(k) for k in (
                      "userknownhostsfile", "stricthostkeychecking", "controlpath", "controlmaster", "updatehostkeys")},
                   "stderr": done.stderr.decode("utf-8", "replace")[-300:]})
    ctx.equal("the judge takes stage B's own git environment in a Windows run folder whose path holds a space or a "
              "single quote", {root: desktop.git_problems(desktop.git_env(root), root, "windows")
                               for root in ("D:/Desk Build/run", "D:/O'Brien/run")},
              {"D:/Desk Build/run": [], "D:/O'Brien/run": []})


# What npm 10's @npmcli/config makes of an environment, as the npm on PATH loads it: NODE_OPTIONS as npm hands
# it to every lifecycle script, once its config has set the environment (lib/set-envs.js). argv: the npm
# package's folder and the folder npm runs in; the environment comes on stdin.
NPM_CONFIG = """const { join } = require('node:path')
const [npm, cwd] = process.argv.slice(1)
const Config = require(join(npm, 'node_modules/@npmcli/config'))
const { definitions, flatten, shorthands } = require(join(npm, 'node_modules/@npmcli/config/lib/definitions'))
let input = ''
process.stdin.on('data', (data) => (input += data)).on('end', async () => {
  const env = JSON.parse(input)
  const config = new Config({ npmPath: npm, definitions, flatten, shorthands, env, cwd,
                              argv: [process.execPath, join(npm, 'bin/npm-cli.js'), 'ci'] })
  await config.load()
  console.log(JSON.stringify({ NODE_OPTIONS: env.NODE_OPTIONS ?? null }))
})
"""


def npm_root():
    """The folder of the npm package the npm on PATH runs, None when it cannot be found."""
    found = shutil.which("npm")
    real = Path(os.path.realpath(found)) if found else None
    if real and real.name == "npm-cli.js":
        return real.parents[1]
    node = Path(os.path.realpath(os.environ.get("YUKI_V4_NODE") or shutil.which("node") or "node"))
    for candidate in ([real.parent / "node_modules/npm"] if real else []) + [node.parent / "node_modules/npm",
                                                                              node.parents[1] / "lib/node_modules/npm"]:
        if (candidate / "package.json").is_file():
            return candidate
    return None


@k00
def b_npm_env(ctx, base):
    """npm hands a lifecycle script NODE_OPTIONS from its own node-options when that is set, as an inherited
    npm_config_node_options or a project's .npmrc sets it: once the probe is in place stage B sets both to it,
    so the NODE_OPTIONS npm's own config module gives the scripts of stage B's npm ci, read without running
    npm install, still loads the probe (review r3 B7). No build child gets the lease token the runner hands
    this card (review r3 S2)."""
    host = BHost(base, "b-npm-env")
    with mock.patch.dict(os.environ, {"npm_config_node_options": "--no-warnings", "YUKI_V4_LEASE": "f" * 32}):
        host.run(flow="linux")
    envs = [c["env"] for c in calls(host.record)]
    project = base / "npmrc-project"
    write(project / "package.json", b"{}\n")
    write(project / ".npmrc", b"node-options=--no-deprecation\n")
    npm, node = npm_root(), os.environ.get("YUKI_V4_NODE") or shutil.which("node")
    done = subprocess.run([node, "-e", NPM_CONFIG, str(npm), str(project)], input=json.dumps(envs[0] if envs else {}),
                          capture_output=True, text=True, timeout=120) if npm and node else None
    final = json.loads(done.stdout).get("NODE_OPTIONS") if done and done.returncode == 0 else None
    ctx.check("the NODE_OPTIONS npm's config gives the scripts of stage B's npm ci loads the probe, an inherited "
              "npm_config_node_options and a project's .npmrc notwithstanding",
              bool(final) and "--require" in final and "child-probe.cjs" in final,
              {"npm": str(npm), "final": final, "stderr": done.stderr[-500:] if done else None,
               "given": {k: v for k, v in (envs[0] if envs else {}).items() if "node_options" in k.lower()}})
    ctx.check("no npm child gets the lease token", envs and not any("YUKI_V4_LEASE" in env for env in envs),
              sorted({k for env in envs for k in env if k.upper().startswith("YUKI_")}))


# A git dependency as Desktop's package-lock.json locks meniscus-glass since #103: pacote prepares its source,
# running its prepare script, npm run build, whose build runs tsc.
GLASS = {"name": "glass", "version": "0.1.1", "scripts": {"prepare": "npm run build", "build": "tsc -p ."}}
GLASS_LOCK = {"lockfileVersion": 3, "packages": {
    "": {"name": "fixture", "version": "1.0.0", "dependencies": {"glass": "github:example/glass#v0.1.1"}},
    "node_modules/glass": {"version": "0.1.1", "resolved": "github:example/glass#" + "0e" * 20}}}
GLASS_CHILDREN = [{"program": "npm", "env": {"npm_lifecycle_event": "prepare", "npm_package_name": "glass"}},
                  {"program": "tsc", "env": {"npm_lifecycle_event": "build", "npm_package_name": "glass"}}]


# npm-registry-fetch's line in npm's debug log for pacote's codeload tarball of glass, with its HTTP status.
GLASS_FETCH = "12 http fetch GET {} https://codeload.github.com/example/glass/tar.gz/" + "0e" * 20 + " 120ms (cache miss)\n"


@k00
def b_git_prepare(ctx, base):
    """The cold round records, once npm ci has passed, each git dependency package-lock.json locks, the
    prepare script pacote runs on its source, the children that script must start, and how npm fetched it
    by npm's debug log, and holds its Node children to the env root as every other: a prepare that never ran
    with the probe leaves where it writes unproven, and stage B red, as does an installed package.json that
    cannot be read. Each step records its own peak, npm ci's apart from the run's (review r2 B9, r3 B8, S1)."""
    host = BHost(base, "b-git-prepare", registered=False)
    (host.repo / "package-lock.json").write_text(json.dumps(GLASS_LOCK, indent=2) + "\n", encoding="utf-8")
    manifest = ["node_modules/glass/package.json", json.dumps(GLASS)]
    files = dict(B_FILES, ci=B_FILES["ci"] + [manifest])
    artifact, _ = host.run(flow="linux", plan={"files": files})
    ctx.check("a git dependency whose prepare never ran with the probe turns stage B red",
              artifact.get("status") == "red" and "prepare" in b_problems(artifact) and "glass" in b_problems(artifact),
              b_problems(artifact))
    host.clear()
    children = dict(B_CHILDREN, ci=B_CHILDREN["ci"] + GLASS_CHILDREN)
    sampled = dict(bhost_policy(), observation=dict(FAST["observation"], interval_seconds=0.1))
    fetched = dict(files, ci=files["ci"] + [["$npm_config_logs_dir/fake-debug-0.log", GLASS_FETCH.format(200)]])
    artifact, _ = host.run(flow="linux", policy=sampled, plan={"files": fetched, "children": children})
    cold = (artifact.get("runs") or [{}])[0]
    ci = next((s for s in cold.get("steps", []) if s.get("step") == "npm ci"), {})
    programs = {(p.get("program"), p.get("event"), p.get("package"))
                for p in (ci.get("children") or {}).get("programs", [])}
    ctx.check("with its prepare run the cold round is green, and records, from npm ci's own result, the dependency, "
              "its prepare, the children that must run for it, and that npm fetched its tarball", artifact.get("status") == "green"
              and ci.get("git_dependencies") == [{"package": "glass", "path": "node_modules/glass",
                                                  "resolved": GLASS_LOCK["packages"]["node_modules/glass"]["resolved"],
                                                  "prepare": "npm run build", "expects": [["prepare", "npm"], ["build", "tsc"]],
                                                  "fetched": {"method": "tarball", "requests": [
                                                      GLASS_FETCH.format(200).split(" http fetch ")[1].rsplit(" 120ms")[0]]}}],
              {"status": artifact.get("status"), "problems": b_problems(artifact),
               "git_dependencies": ci.get("git_dependencies")})
    ctx.check("each child of the dependency's prepare keeps its package in the step's summary (review r3 B8)",
              any(event == "prepare" and "npm" in name and package == "glass" for name, event, package in programs if name)
              and any(event == "build" and "tsc" in name and package == "glass" for name, event, package in programs if name),
              sorted(programs, key=str))
    peak, run_peak = ci.get("peak_observed"), (cold.get("k16") or {}).get("peak_observed")
    ctx.check("npm ci records its own peak, of the observations made while it ran, apart from the run's (review r3 S1)",
              type(peak) is int and type(run_peak) is int and peak <= run_peak
              and all("peak_observed" in step for step in cold.get("steps", [])),
              {"npm ci": peak, "run": run_peak, "steps": [(s.get("step"), s.get("peak_observed")) for s in cold.get("steps", [])]})
    failed = dict(files, ci=files["ci"] + [["$npm_config_logs_dir/fake-debug-0.log", GLASS_FETCH.format(404)]])
    artifact, _ = host.run(flow="linux", plan={"files": failed, "children": children})
    ci = next((s for s in (artifact.get("runs") or [{}])[0].get("steps", []) if s.get("step") == "npm ci"), {})
    ctx.equal("a tarball npm could not fetch, on which pacote clones the repository, is recorded as fetched with git "
              "(review r3 S1)", [d.get("fetched", {}).get("method") for d in ci.get("git_dependencies") or []], ["git"])
    later = dict(files, **{"run build": B_FILES["run build"] + [["node_modules/glass/package.json", "{}"]]})
    artifact, _ = host.run(flow="linux", plan={"files": later})
    ctx.check("a package.json a later step changes takes nothing from what npm ci installed: the prepare that never "
              "ran with the probe still turns stage B red (review r3 B8)",
              artifact.get("status") == "red" and "glass's prepare" in b_problems(artifact), b_problems(artifact))
    host.clear()
    artifact, _ = host.run(flow="linux", plan={"files": B_FILES})
    ctx.check("a git dependency npm ci installed without a package.json turns stage B red, named (review r3 B8)",
              artifact.get("status") == "red" and "node_modules/glass" in b_problems(artifact)
              and "package.json" in b_problems(artifact), b_problems(artifact))
    host.clear()


@k00
def b_flow(ctx, base):
    """The flow stage B runs and the paths its children use are apart: another platform's flow run on this
    host judges every child by the paths this host's children use. So the checks that simulate Linux pass
    on Windows with D:\\ paths, as these, simulating Windows, pass here (review B9)."""
    host = BHost(base, "b-flow")
    other = "windows" if budget.platform_name() != "windows" else "linux"
    artifact, _ = host.run(flow=other)
    ctx.equal(f"the {other} flow on this host is judged by this host's paths",
              [artifact.get("status"), b_problems(artifact), (artifact.get("packaging") or {}).get("status")],
              ["green", "", desktop.NOT_RUN])


# The runner and the card of b_groups, each its own process: the runner takes the slot and starts the
# card through budget.execute with its token, as hjw's runner does; the card runs stage B in that slot
# and says what is left of the process its build started and of the outputs, as stage B returns and a
# second later.
TWO_PROCESS = """import json, os, sys, time
from pathlib import Path
spec = json.loads(sys.argv[1])
sys.path.insert(0, spec["tools"])
import core_tools
core_tools.load(Path(spec["folder"]))
import budget
cfg = budget.host(spec["roots"], spec["host"], Path(spec["folder"]))
if spec["role"] == "runner":
    lease = budget.Lease(cfg["lock"], "desktop:DESK-001", spec["policy"], cfg)
    lease.acquire(timeout=0)
    try:
        card = [sys.executable, "-I", __file__, json.dumps(dict(spec, role="card"))]
        done = budget.execute(card, env=dict(os.environ, YUKI_V4_LEASE=lease.token), capture_output=True)
    finally:
        lease.release()
    Path(spec["runner_out"]).write_text(json.dumps({"exit": done.returncode, "stderr": done.stderr.decode()[-3000:]}))
    sys.exit(0)
import desktop
repo = Path(spec["repo"])
artifact = desktop.stage_b("DESK-001", cfg, spec["policy"], desktop.places(spec["folder"], home=spec["home"],
                           tmp=spec["tmp"]), {"stage_b": {"ready": True, "blockers": []}}, cwd=repo,
                           token=os.environ["YUKI_V4_LEASE"], env=spec["env"], mounted=lambda: [], flow="linux",
                           timeouts={"npm run build": 1})
pid = int(Path(spec["pid"]).read_text()) if Path(spec["pid"]).exists() else None


def left():
    return {"alive": budget.alive(pid), "outputs": [n for n in desktop.OUTPUTS if os.path.lexists(repo / n)]}
returned = left()
time.sleep(1)
Path(spec["card_out"]).write_text(json.dumps({"artifact": artifact, "returned": returned, "later": left(), "pid": pid}))
"""


@k00
def b_groups(ctx, base):
    """A run that joined its driver's slot, the runner and the card two processes as on hjw: a step over its
    timeout is ended with every process its tree started before anything is measured or removed, so no
    process of it is left writing in the checkout once stage B returns (review B10)."""
    host = BHost(base, "b-groups", registered=False)
    carried = base / "carried"
    for path, data in TOOLS.files.items():
        write(carried / path, data)
    script, pid = base / "two-process.py", base / "lingering.pid"
    script.write_text(TWO_PROCESS, encoding="utf-8")
    spec = {"role": "runner", "tools": str(ROOT / "build-tools/v41"), "roots": fake_roots("b-groups", ()),
            "host": "b-groups", "folder": str(host.folder), "home": str(base / "home" / "ci"), "tmp": str(base / "tmp"),
            "repo": str(host.repo), "policy": FAST, "pid": str(pid), "card_out": str(base / "card.json"),
            "runner_out": str(base / "runner.json"),
            "env": npm_env(host.bin, host.record, B_FILES, children=B_CHILDREN, sleep={"run build": 60},
                           linger={"run build": str(pid)})}
    subprocess.run([sys.executable, "-I", str(script), json.dumps(spec)], capture_output=True, timeout=300,
                   env={k: v for k, v in os.environ.items() if k not in TOOL_VARS} | {"YUKI_CORE_TOOLS_DIR": str(carried)})
    runner = json.loads((base / "runner.json").read_text()) if (base / "runner.json").exists() else {}
    card = json.loads((base / "card.json").read_text()) if (base / "card.json").exists() else {}
    artifact = card.get("artifact") or {}
    step = next((s for run in artifact.get("runs", []) for s in run.get("steps", []) if s.get("step") == "npm run build"), {})
    ctx.check("the card runs stage B in the slot the runner holds, a process of its own, and the build times out",
              runner.get("exit") == 0 and (artifact.get("slot") or {}).get("slot") == "inherited"
              and step.get("timed_out_after") == 1 and isinstance(card.get("pid"), int),
              {"runner": runner, "slot": artifact.get("slot"), "step": step})
    ctx.check("every process the timed-out step started has ended once stage B returns",
              (card.get("returned") or {}).get("alive") is False, card.get("returned"))
    ctx.equal("no process of the build writes in the checkout after stage B returned",
              [(card.get("returned") or {}).get("outputs"), (card.get("later") or {}).get("outputs")], [[], []])


# A step whose direct child starts a process that runs on, notes its pid, then stays argv[2] seconds and
# exits; and a card, its own process, that runs it through run_step in a slot it took, or in its runner's
# slot when YUKI_V4_LEASE names one.
LINGERING_STEP = """import os, subprocess, sys, time
lingering = subprocess.Popen([sys.executable, "-c", "import time\\nwhile True:\\n    time.sleep(0.1)"])
with open(sys.argv[1] + ".tmp", "w", encoding="utf-8") as handle:
    handle.write(str(lingering.pid))
os.replace(sys.argv[1] + ".tmp", sys.argv[1])
time.sleep(float(sys.argv[2]))
"""
CARD_STEP = """import json, os, sys
from pathlib import Path
spec = json.loads(sys.argv[1])
sys.path.insert(0, spec["tools"])
import core_tools
core_tools.load(Path(spec["folder"]))
import budget, desktop
cfg = budget.host(spec["roots"], spec["host"], Path(spec["folder"]))
token = os.environ.get("YUKI_V4_LEASE")
if token:
    lease = desktop.Inherited(cfg["lock"], token, spec["policy"], budget.held_by(cfg["lock"], token, spec["policy"]))
else:
    lease = budget.Lease(cfg["lock"], "desktop:DESK-001", spec["policy"], cfg)
    lease.acquire(timeout=0)
desktop.run_step([sys.executable, "-c", spec["step"], spec["pid"], str(spec["stay"])], cwd=spec["folder"],
                 env=dict(os.environ), timeout=120, lease=lease)
"""


@k00
def b_card_death(ctx, base):
    """A card that dies, in a slot it took or one it joined, takes every process of its running step with it:
    killed while the step's direct child runs, and killed once that child has exited but before the card
    ended the rest of its group, the window a keeper that exits with its child leaves open (review r2 B5)."""
    if os.name == "nt":
        return  # a Windows step runs in a job, which its holder's job or runner ends: b_job_wait
    carried = base / "carried-death"
    for path, data in TOOLS.files.items():
        write(carried / path, data)
    script = base / "card-step.py"
    script.write_text(CARD_STEP, encoding="utf-8")
    env = {k: v for k, v in os.environ.items() if k not in TOOL_VARS} | {"YUKI_CORE_TOOLS_DIR": str(carried)}
    for slot in ("taken", "joined"):
        for when, stay in (("while its child runs", 60), ("once its child has exited", 0.5)):
            name = f"b-death-{slot}-{stay}".replace(".", "-")
            folder, cfg = fake_host(base, name, repos=(), env_root=True)
            pid_file = base / f"{name}.pid"
            spec = {"tools": str(ROOT / "build-tools/v41"), "roots": fake_roots(name, ()), "host": name,
                    "folder": str(folder), "policy": FAST, "step": LINGERING_STEP, "pid": str(pid_file), "stay": stay}
            runner = None
            if slot == "joined":
                runner = budget.Lease(cfg["lock"], "runner", POLICY, cfg)
                runner.acquire(timeout=0)
            card = subprocess.Popen([sys.executable, "-I", str(script), json.dumps(spec)],
                                    env=env | ({"YUKI_V4_LEASE": runner.token} if runner else {}),
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            lingering = group = None
            try:
                deadline = time.monotonic() + 60
                while not pid_file.exists() and card.poll() is None and time.monotonic() < deadline:
                    time.sleep(0.05)
                lingering = int(pid_file.read_text()) if pid_file.exists() else None
                group = os.getpgid(lingering) if lingering else None
                if stay < 1:
                    card.send_signal(signal.SIGSTOP)  # the card cannot end the group once the child exits
                    time.sleep(stay + 1.5)
                card.kill()
                card.wait()
                deadline = time.monotonic() + 10
                while lingering and budget.alive(lingering) and time.monotonic() < deadline:
                    time.sleep(0.1)
                ctx.check(f"a card in a slot it {'took' if slot == 'taken' else 'joined'}, killed {when}, leaves no "
                          "process of the step running", lingering is not None and not budget.alive(lingering),
                          {"lingering": lingering, "alive": budget.alive(lingering) if lingering else None})
            finally:
                if card.poll() is None:
                    card.kill()
                    card.wait()
                if group and group != os.getpgrp() and budget.group_alive(group):  # what a step left: never past this check
                    os.killpg(group, signal.SIGKILL)
                if runner is not None:
                    runner.release()


class FakeJobKernel:
    """kernel32 as run_in_job() calls it on a step's job: each query answers the next active-process count
    of live, then 0, and a termination answers terminated; every call is recorded, a job's limits by the
    information class and the limit flags they set."""

    def __init__(self, live, terminated=True):
        self.live, self.terminated, self.calls = list(live), terminated, []

        def limits(job, kind, info, size):  # a function, so that its signature may be set as on kernel32's
            flags = int.from_bytes(bytes(getattr(info, "_obj", info))[16:20], "little")  # LimitFlags
            self.calls.append(("limits", kind, flags))
            return True
        self.SetInformationJobObject = limits

    def CreateJobObjectW(self, security, name):
        self.calls.append("create")
        return "job"

    def TerminateJobObject(self, job, code):
        self.calls.append("terminate")
        return self.terminated

    def QueryInformationJobObject(self, job, kind, info, size, returned):
        count = self.live.pop(0) if self.live else 0
        self.calls.append(count)
        ctypes.memmove(info, bytes(40) + count.to_bytes(4, "little") + bytes(4), 48)
        return True

    def CloseHandle(self, handle):
        self.calls.append("close")
        return True


class FakeStep:
    """A step's leader as run_in_job() waits on it, each wait recorded with its timeout: the first is
    interrupted when interrupt says so, a bounded one times out, an unbounded one returns."""
    stdin = stdout = stderr = None
    pid, returncode = 4242, 0

    def __init__(self, interrupt=False):
        self.interrupt, self.waits = interrupt, []

    def wait(self, timeout=None):
        self.waits.append(timeout)
        if self.interrupt and len(self.waits) == 1:
            raise KeyboardInterrupt
        if timeout is not None:
            raise subprocess.TimeoutExpired("step", timeout)
        return 0

    def kill(self):
        pass


@k00
def b_job_wait(ctx, base):
    """On Windows a step's job is terminated and then waited on until no process of it is active, not only
    its leader: one still cancelling its I/O may outlive the leader. Every wait after the termination shares
    GROUP_GRACE, a termination that fails included, and an interrupt propagates only once the job is
    confirmed empty, else as Running. The job is set to end what it holds once its last handle closes before
    the step runs, so a card that dies takes its step with it. Simulated here with a kernel that reports the
    job's active processes; a real job only on hjw (review r2 B5, r3 B4)."""
    step = getattr(desktop, "run_in_job", None)

    def run(kernel, process=None):
        """run_in_job on kernel, its step a real Python that exits at once, or process; what it raised or
        returned."""
        def started(command, options, outer=None):
            return process or subprocess.Popen([sys.executable, "-c", "pass"], **options), "job"
        with mock.patch.object(budget, "_win", lambda: (ctypes, None, kernel)), \
                mock.patch.object(budget, "start_in_job", started), \
                mock.patch.object(desktop, "start_in_job", started, create=True), \
                mock.patch.object(budget, "on_path", lambda command, env: command), \
                mock.patch.object(desktop, "GROUP_GRACE", 0.5):
            try:
                return step(["npm", "ci"], cwd=base, env=dict(os.environ), timeout=30, lease=None)
            except BaseException as error:  # Ctrl-C included
                return error
    results = []
    for live in ([3, 1], [1] * 10 ** 6):
        kernel = FakeJobKernel(live)
        done = run(kernel)
        results.append(("returned", done.returncode, kernel.calls) if not isinstance(done, BaseException)
                       else (type(done).__name__, None, kernel.calls[:6]))
    ctx.equal("a step's job is terminated, then waited on until it has no active process, then closed",
              results[0], ("returned", 0, ["terminate", 3, 1, 0, "close"]))
    ctx.check("a job with a process still active GROUP_GRACE seconds after it was terminated raises Running",
              results[1][0] == "Running" and results[1][2][:2] == ["terminate", 1] and "close" in kernel.calls,
              results[1])
    leader, kernel = FakeStep(), FakeJobKernel([1] * 10 ** 6, terminated=False)
    done = run(kernel, leader)
    ctx.check("a termination that fails is no reason to wait without end: the leader is waited on within "
              "GROUP_GRACE, the job closed, and Running raised (review r3 B4)",
              type(done).__name__ == "Running" and None not in leader.waits and "close" in kernel.calls,
              {"raised": type(done).__name__, "waits": leader.waits, "calls": kernel.calls[:6]})
    leader, kernel = FakeStep(interrupt=True), FakeJobKernel([1] * 10 ** 6)
    done = run(kernel, leader)
    ctx.check("Ctrl-C during a step terminates its job first, and a job not confirmed empty raises Running, "
              "which carries the interrupt on (review r3 B4)",
              type(done).__name__ == "Running" and isinstance(getattr(done, "interrupt", None), KeyboardInterrupt)
              and None not in leader.waits and kernel.calls[:1] == ["terminate"] and "close" in kernel.calls,
              {"raised": type(done).__name__, "waits": leader.waits, "calls": kernel.calls[:6]})
    kernel = FakeJobKernel([])

    def popen(command, creationflags=0, **options):
        kernel.calls.append(("start", creationflags & 0x4))  # CREATE_SUSPENDED
        return FakeStep()
    with mock.patch.object(budget, "_win", lambda: (ctypes, None, kernel)), \
            mock.patch.object(subprocess, "Popen", popen), \
            mock.patch.object(budget, "join_jobs", lambda jobs, pid: kernel.calls.append(("resume", jobs))), \
            mock.patch.object(budget, "on_path", lambda command, env: command), \
            mock.patch.object(desktop, "GROUP_GRACE", 0.5):
        with contextlib.suppress(BaseException):
            step(["npm", "ci"], cwd=base, env=dict(os.environ), timeout=30, lease=None)
    ctx.equal("the step's own job ends every process in it once its last handle closes, set before the step is "
              "resumed (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE through JobObjectExtendedLimitInformation; review r3 B4)",
              kernel.calls[:4], ["create", ("limits", 9, 0x2000), ("start", 0x4), ("resume", ["job"])])


FAKE_PYTHON = """import json, os, sys
spec = json.loads(os.environ.get("FAKE_PYTHON") or "{}")
if "-c" in sys.argv:
    print(spec.get("version", "3.12"))
    sys.exit(0)
with open(spec["record"], "a", encoding="utf-8") as handle:
    handle.write(json.dumps({"python": sys.argv[0], "argv": sys.argv[1:], "env": dict(os.environ)}) + "\\n")
out = sys.argv[sys.argv.index("--out") + 1]
if spec.get("echo"):  # as a case that prints and writes where it runs, and the token its runner gave it
    print(json.dumps([sys.argv, os.environ.get("YUKI_V4_LEASE")]))
    print(json.dumps([sys.argv, os.environ.get("YUKI_V4_LEASE")]), file=sys.stderr)
    with open(os.path.join(out, "case-notes.json"), "w", encoding="utf-8") as handle:
        json.dump({"checkout": os.getcwd(), "out": out, "lease": os.environ.get("YUKI_V4_LEASE")}, handle)
if spec.get("build"):  # a build output kept in out, hjw's checkout out/, a plan whose SHA-256 the case prints,
    # and a file named by the token
    import hashlib
    os.makedirs(os.path.join(out, "renderer"))
    with open(os.path.join(out, "renderer", "x.js"), "w", encoding="utf-8") as handle:
        handle.write(os.getcwd() + "/x")
    plan = json.dumps({"path": os.getcwd() + "/x"}).encode()
    with open(os.path.join(out, "desktop-cleanup-plan.json"), "wb") as handle:
        handle.write(plan)
    print(json.dumps({"plan_sha256": hashlib.sha256(plan).hexdigest()}))
    with open(os.path.join(out, os.environ["YUKI_V4_LEASE"] + ".txt"), "w", encoding="utf-8") as handle:
        handle.write("note")
if spec.get("link"):
    os.symlink(spec["link"], os.path.join(out, "linked.txt"))
if spec.get("tree"):
    os.symlink(spec["tree"], os.path.join(out, "linked-dir"), target_is_directory=True)
    os.makedirs(os.path.join(out, "real"))
    for name in (os.path.join("real", "inner.txt"), "a\\\\b.txt"):
        with open(os.path.join(out, name), "w", encoding="utf-8") as handle:
            handle.write(name)
sys.exit(3)
"""


def fake_python(folder, name):
    """An executable named name in folder that answers a version query and records any other run."""
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(f"#!{sys.executable} -I\n" + FAKE_PYTHON, encoding="utf-8")
    path.chmod(0o755)
    return path


# What a wrapper started here never inherits. YUKI_SOURCE_SNAPSHOT_SHA256 is kept: the wrapper runs inside
# the snapshot this run was verified from, so it verifies against the same ZIP's digest.
TOOL_VARS = ("YUKI_CORE_TOOLS_DIR", "YUKI_CORE_ROOT", "YUKI_V4_CORE_TOOLS", "YUKI_V4_LEASE", "PYTHONPATH",
             "PYTHONHOME", *GIT_LOCATORS)


def wrapper(base, *args, script=ROOT / "build-tools/check-v41.mjs", cwd=ROOT, wait=True, **env):
    """The wrapper run with env changed, a value None taking that variable away, where no yuki-core
    checkout is unless env names one, as on a host with only the carried copy."""
    clean = {k: v for k, v in os.environ.items() if k.upper() not in TOOL_VARS}
    clean.update({PROBE: "1", "YUKI_CORE_ROOT": str(base / "no-yuki-core")})
    for name, value in env.items():
        if value is None:
            clean.pop(name, None)
        else:
            clean[name] = str(value)
    command = [os.environ.get("YUKI_V4_NODE") or shutil.which("node"), str(script), *map(str, args)]
    if not wait:
        return subprocess.Popen(command, cwd=cwd, env=clean, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    return subprocess.run(command, cwd=cwd, env=clean, capture_output=True, text=True, timeout=300)


def manifest_of(out):
    try:
        return json.loads((out / "manifest.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


@k00
def wrapper_lock(ctx, base):
    """The wrapper reaches yuki-core's tools only through the lock: a carried copy in YUKI_CORE_TOOLS_DIR is
    verified again, a changed byte is refused before any check runs, and no other variable names a tool
    source. The git source reads the pinned commit's objects, and a lock whose commit is a tree id is
    refused before any blob is read. Every wrapper here runs where no yuki-core checkout is, as on a
    host with only the carried copy; the git source has its own fixture. A new attempt directory is
    claimed once, and only a card the wrapper defines runs. A wrapper started here runs inside the same
    verified snapshot as this run, so it keeps the SHA-256 of the ZIP this run came from; only a check
    of a missing or wrong digest changes it, and says so (review r1 B11, B12, B14, S1; r2 B12; r3 B1;
    yuki-core's review B12; coordinator's hjw directive)."""
    lock = json.loads(LOCK.read_text(encoding="utf-8"))

    def run(*args, **env):
        return wrapper(base, *args, **env)
    manifest = manifest_of

    # What a started wrapper's environment holds of the snapshot digest the runner gave this run.
    probe = base / "snapshot-digest.mjs"
    probe.write_text("import { writeFileSync } from 'node:fs'\n"
                     "writeFileSync(process.argv[2], JSON.stringify(process.env.YUKI_SOURCE_SNAPSHOT_SHA256 ?? null))\n",
                     encoding="utf-8")
    given, outer = os.environ.get("YUKI_SOURCE_SNAPSHOT_SHA256"), "c" * 64
    os.environ["YUKI_SOURCE_SNAPSHOT_SHA256"] = outer  # as the runner starts this run
    try:
        for name, env in (("kept", {}), ("missing", {"YUKI_SOURCE_SNAPSHOT_SHA256": None}),
                          ("wrong", {"YUKI_SOURCE_SNAPSHOT_SHA256": "d" * 64})):
            wrapper(base, base / f"digest-{name}.json", script=probe, **env)
    finally:
        if given is None:
            os.environ.pop("YUKI_SOURCE_SNAPSHOT_SHA256", None)
        else:
            os.environ["YUKI_SOURCE_SNAPSHOT_SHA256"] = given
    seen = [json.loads((base / f"digest-{name}.json").read_text(encoding="utf-8"))
            if (base / f"digest-{name}.json").exists() else "not run" for name in ("kept", "missing", "wrong")]
    ctx.equal("a wrapper started inside this run's snapshot keeps its ZIP's SHA-256; a check changes it only "
              "explicitly", seen, [outer, None, "d" * 64])

    def materialized(folder):
        return all((folder / p).is_file() and sha256((folder / p).read_bytes()) == d for p, d in lock["files"].items())

    # The git source: a yuki-core repository of its own holding the locked files, and copies of the
    # wrapper and its loader whose lock pins that repository's commit, or its tree.
    core = base / "fixture-core"
    core.mkdir()
    git(core, "init", "-q")
    for path, data in TOOLS.files.items():
        write(core / path, data)
    git(core, "add", ".")
    git(core, "commit", "-q", "-m", "the locked files")

    def pinning(folder, commit):
        for name in ("build-tools/check-v41.mjs", "build-tools/v41/core_tools.py"):
            write(folder / name, (ROOT / name).read_bytes())
        write(folder / "ci/v4/core-tools.lock.json", json.dumps(dict(lock, commit=commit)).encode())
        return {"script": folder / "build-tools/check-v41.mjs", "cwd": folder, "YUKI_CORE_ROOT": core}
    from_git = pinning(base / "git-source", git(core, "rev-parse", "HEAD"))
    made = run("--materialize", base / "from-git", **from_git)
    ctx.equal("--materialize writes the locked files from the pinned commit's git objects", made.returncode, 0)
    ctx.check("each materialized file has its locked digest", materialized(base / "from-git"))
    legacy = run("--materialize", base / "legacy", YUKI_V4_CORE_TOOLS=base / "anything", **from_git)
    ctx.check("YUKI_V4_CORE_TOOLS names no tool source: the lock's commit in yuki-core does",
              legacy.returncode == 0 and materialized(base / "legacy"))
    tree_lock = pinning(base / "tree-source", git(core, "rev-parse", "HEAD^{tree}"))
    refused = run("--materialize", base / "from-tree", **tree_lock)
    ctx.check("a lock whose commit is a tree id is refused before any blob is read",
              refused.returncode == 1 and "commit" in refused.stderr and not (base / "from-tree").exists())

    # The carried copy, made from this run's own verified tools, the carried copy itself when this run
    # has one: no yuki-core checkout is needed.
    outer = os.environ.get("YUKI_CORE_TOOLS_DIR")
    if not outer:
        outer = base / "outer-tools"
        for path, data in TOOLS.files.items():
            write(outer / path, data)
    copy = base / "tools"
    made = run("--materialize", copy, YUKI_CORE_TOOLS_DIR=outer)
    ctx.equal("--materialize writes the locked files", made.returncode, 0)
    ctx.check("each materialized file has its locked digest", materialized(copy))
    ctx.equal("a carried copy in YUKI_CORE_TOOLS_DIR is verified again against the lock",
              run("--materialize", base / "again", YUKI_CORE_TOOLS_DIR=copy).returncode, 0)
    tampered = base / "tampered"
    shutil.copytree(copy, tampered)
    with open(tampered / "ci/v4/budget.py", "ab") as handle:
        handle.write(b"\n# changed\n")
    refused = run("--materialize", base / "refused", YUKI_CORE_TOOLS_DIR=tampered)
    ctx.check("a changed byte is refused by name",
              refused.returncode == 1 and "ci/v4/budget.py" in refused.stderr and "SHA-256" in refused.stderr)
    ctx.check("a refused copy is never written", not (base / "refused").exists())
    attempt = base / "attempt"
    run(CARD, "--out", attempt, YUKI_CORE_TOOLS_DIR=tampered)
    ran = manifest(attempt)
    ctx.check("a card run on changed tools fails before any check runs",
              "ci/v4/budget.py" in (ran.get("failure") or "") and ran.get("assertions", {}).get("total") == 0)
    again = run(CARD, "--out", attempt, YUKI_CORE_TOOLS_DIR=copy)
    ctx.check("an existing attempt directory is never reused", again.returncode == 2 and manifest(attempt) == ran)
    inherited = run("toString", "--out", base / "inherited")
    ctx.check("only a card the wrapper defines runs, never an inherited property",
              inherited.returncode == 2 and not (base / "inherited").exists())


@k00
def wrapper_token(ctx, base):
    """On hjw the runner unpacks the snapshot at runs/<token>, the slot's lease token, and the wrapper's
    {workspace} is then runs: every file the wrapper writes itself, its manifest and the case's stdout and
    stderr, and the line it prints name the checkout {checkout} and the token {lease}, never the token
    (review r2 B12). A file the case writes, a build output it kept in out included, the wrapper never
    rewrites: the case masks what it writes as it writes it, so a SHA-256 it printed still matches. A file
    whose name holds the token fails the run, which names it masked and lists it under no name (review r3
    B9, B10)."""
    if os.name == "nt":
        return  # a fake Python as a POSIX executable
    token = uuid.uuid4().hex
    snapshot = base / "runs" / token
    write(snapshot / "build-tools/check-v41.mjs", (ROOT / "build-tools/check-v41.mjs").read_bytes())
    write(snapshot / "ci/v4/core-tools.lock.json", LOCK.read_bytes())
    write(snapshot / "README.md", b"snapshot\n")
    listed = {p.relative_to(snapshot).as_posix(): sha256(p.read_bytes()) for p in snapshot.rglob("*") if p.is_file()}
    write(snapshot / ".yuki-source.json", json.dumps({"commit": "c" * 40, "branch": "main", "dirty": False,
                                                      "tree_sha256": sha256(json.dumps(listed, sort_keys=True).encode()),
                                                      "files": listed}).encode())
    record, out = base / "token-python.jsonl", snapshot / "out"
    chosen = fake_python(base / "token-python", "python-chosen")
    ran = wrapper(base, CARD, "--out", out, script=snapshot / "build-tools/check-v41.mjs", cwd=snapshot,
                  YUKI_V4_PYTHON=chosen, FAKE_PYTHON=json.dumps({"record": str(record), "echo": True, "build": True}),
                  YUKI_V4_LEASE=token, YUKI_SOURCE_SNAPSHOT_SHA256="ab" * 32)
    own = ["manifest.json", "stdout.txt", "stderr.txt"]
    leaked = [name for name in own if not (out / name).exists() or token.encode() in (out / name).read_bytes()]
    manifest = manifest_of(out)
    command = manifest.get("command") or []
    echoed = (out / "stdout.txt").read_text(encoding="utf-8") if (out / "stdout.txt").exists() else ""
    ctx.check("no file the wrapper writes, nor its own line, names the lease token; the manifest names the attempt "
              "in {checkout} and the case's output the token {lease}",
              calls(record) and leaked == [] and token not in ran.stdout + ran.stderr
              and command[-1:] == ["{checkout}/out"] and "{lease}" in echoed,
              {"leaked": leaked, "command": command, "stdout": echoed[:300],
               "printed": (ran.stdout + ran.stderr)[-300:].replace(token, "<token>")})
    printed = next((json.loads(line)["plan_sha256"] for line in echoed.splitlines() if "plan_sha256" in line), None)
    plan = out / "desktop-cleanup-plan.json"
    kept = {"case-notes.json": json.dumps({"checkout": str(snapshot), "out": str(out), "lease": token}),
            "renderer/x.js": f"{snapshot}/x", "desktop-cleanup-plan.json": json.dumps({"path": f"{snapshot}/x"})}
    ctx.check("a file the case wrote, a build output in out included, is as the case wrote it, and the SHA-256 of the "
              "plan the case printed is the plan's and the manifest's (review r3 B9, B10)",
              all((out / name).exists() and (out / name).read_text(encoding="utf-8") == text for name, text in kept.items())
              and plan.exists() and printed == sha256(plan.read_bytes())
              == (manifest.get("artifacts") or {}).get("desktop-cleanup-plan.json"),
              {"files": {name: (out / name).read_text(encoding="utf-8").replace(token, "<token>")[:120]
                         for name in kept if (out / name).exists()},
               "printed": printed, "manifest": (manifest.get("artifacts") or {}).get("desktop-cleanup-plan.json")})
    names = list(manifest.get("artifacts") or {})
    ctx.check("a file named by the lease token fails the run, named {lease}, and the manifest lists it under no name "
              "(review r3 B10)", manifest.get("status") == "failed" and "{lease}.txt" in (manifest.get("failure") or "")
              and not any(token in name or "{lease}" in name for name in names) and (out / f"{token}.txt").exists(),
              {"failure": (manifest.get("failure") or "").replace(token, "<token>"),
               "names": [name.replace(token, "<token>") for name in names]})


@k00
def evidence_masked(ctx, base):
    """The case writes each artifact and case-result.json with every place check-v41.mjs's portable() names
    written as it does, the checkout {checkout}, the workspace {workspace}, the home {home} and the lease
    token {lease}, in each string and key alike, and in the bytes each *_hex field holds, so none decodes
    back to what its text no longer shows; the SHA-256 it prints is of what it wrote (review r3 B10)."""
    token = uuid.uuid4().hex
    writer = globals().get("evidence")
    path = f"{ROOT}/runs/{token}/x"
    value = {"path": path, "path_hex": os.fsencode(path).hex(), "members": [token, "b"],
             # Each place as the platform writes it, then a "/": marks() masks a place written natively or
             # in POSIX form, not one with mixed separators inside it.
             "members_hex": [os.fsencode(token).hex(), None], f"{Path.home()}/k": [f"{base / 'ws'}/y"]}
    with mock.patch.dict(os.environ, {"YUKI_V4_LEASE": token}):
        written = writer(value, base / "ws") if writer else b""
    text = written.decode("utf-8", "replace")
    found = json.loads(text) if written else {}
    ctx.check("no artifact holds the token, the checkout or the workspace, as text or in a *_hex field, and every "
              "*_hex field decodes to what its text shows",
              written and token not in text and token.encode().hex() not in text and str(ROOT) not in text
              and found.get("path") == "{checkout}/runs/{lease}/x"
              and bytes.fromhex(found.get("path_hex") or "").decode() == found.get("path")
              and found.get("members") == ["{lease}", "b"] and found.get("members_hex") == [b"{lease}".hex(), None]
              and found.get("{home}/k") == ["{workspace}/y"],
              text.replace(token, "<token>")[:600])
    source = inspect.getsource(artifacts) + inspect.getsource(main)
    ctx.check("the case writes every artifact, stage B's saved one and case-result.json through it, and prints the "
              "plan's SHA-256 from the file it wrote", writer is not None and "write_bytes(desktop.dump(" not in source
              and source.count("evidence(") >= 3
              and 'sha256((out / "desktop-cleanup-plan.json").read_bytes())' in source, writer is not None)


@k00
def wrapper_runs(ctx, base):
    """The wrapper runs the case on Python 3.12 or later, isolated, and records where its source came
    from: a source record wins over .git and has its files checked, and a snapshot counts only with the
    SHA-256 of the ZIP it came from. It lists no link as an artifact, and of runs racing for one attempt
    directory one claims it (review r1 B12, B14, S2; r2 B13; coordinator's hjw directive)."""
    if os.name == "nt":
        return  # these start fake Pythons and copies of the wrapper as POSIX executables

    def run(*args, **env):
        return wrapper(base, *args, **env)
    manifest = manifest_of

    # A fake Python records how the wrapper starts the case, so nothing below runs the real case.
    record = base / "python-record.jsonl"
    fakes = base / "fake-python"
    chosen = fake_python(fakes, "python-chosen")
    path_python = fake_python(fakes / "on-path", "python3.12")
    old = fake_python(fakes, "python-old")
    spec = json.dumps({"record": str(record)})
    run(CARD, "--out", base / "isolated", YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec,
        PYTHONPATH=base / "pythonpath", PYTHONHOME=base / "nowhere", GIT_DIR=base / "nowhere.git")
    runs = calls(record)
    first = runs[0] if runs else {"argv": [], "env": {}}
    ctx.check("YUKI_V4_PYTHON is the case's Python when set", runs and Path(first["python"]) == chosen)
    ctx.check("the case runs isolated, without PYTHONPATH, PYTHONHOME or a caller's GIT_DIR",
              "-I" in first["argv"] and not {"PYTHONPATH", "PYTHONHOME", "GIT_DIR"} & set(first["env"]))
    record.unlink(missing_ok=True)
    run(CARD, "--out", base / "on-path", FAKE_PYTHON=spec, YUKI_V4_PYTHON=None,
        PATH=str(fakes / "on-path") + os.pathsep + os.environ.get("PATH", ""))
    runs = calls(record)
    ctx.check("without YUKI_V4_PYTHON the wrapper runs python3.12", runs and Path(runs[0]["python"]) == path_python)
    record.unlink(missing_ok=True)
    too_old = run(CARD, "--out", base / "old", YUKI_V4_PYTHON=old,
                  FAKE_PYTHON=json.dumps({"record": str(record), "version": "3.9"}))
    ctx.check("a Python below 3.12 is refused by name before the case runs",
              too_old.returncode != 0 and calls(record) == [] and "3.12" in (manifest(base / "old").get("failure") or too_old.stderr))

    # Copies of the wrapper in fixture checkouts and snapshots, each with the lock it reads.
    def checkout(folder):
        write(folder / "build-tools/check-v41.mjs", (ROOT / "build-tools/check-v41.mjs").read_bytes())
        write(folder / "ci/v4/core-tools.lock.json", LOCK.read_bytes())
        return folder / "build-tools/check-v41.mjs"
    repo = base / "fixture-checkout"
    script = checkout(repo)
    git(repo, "init", "-q")
    git(repo, "add", ".")
    git(repo, "commit", "-q", "-m", "wrapper")
    git(repo, "config", "status.showUntrackedFiles", "no")
    write(repo / "untracked.txt", b"new\n")
    other = base / "other-repo"
    other.mkdir()
    git(other, "init", "-q")
    commit(other, "x.txt", "other\n")
    record.unlink(missing_ok=True)
    run(CARD, "--out", base / "untracked", script=script, cwd=repo, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec,
        GIT_DIR=other / ".git")
    source = manifest(base / "untracked").get("source") or {}
    ctx.equal("an untracked file makes the source dirty even where git hides untracked files, and a caller's "
              "GIT_DIR never names the source", [source.get("dirty"), source.get("commit")],
              [True, git(repo, "rev-parse", "HEAD")])
    bare = base / "bare-copy"
    script = checkout(bare)
    ran = run(CARD, "--out", base / "bare-out", script=script, cwd=bare, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec)
    found = manifest(base / "bare-out")
    ctx.check("without git and without a source record the source is unverified and the run fails",
              ran.returncode != 0 and (found.get("source") or {}).get("kind") == "unverified"
              and found.get("status") == "failed")
    snapshot = base / "snapshot"
    script = checkout(snapshot)
    write(snapshot / "README.md", b"snapshot\n")
    listed = {p.relative_to(snapshot).as_posix(): sha256(p.read_bytes()) for p in snapshot.rglob("*") if p.is_file()}
    tree_digest = sha256(json.dumps(listed, sort_keys=True).encode())
    write(snapshot / ".yuki-source.json", json.dumps({"commit": "c" * 40, "branch": "main", "dirty": False,
                                                      "tree_sha256": tree_digest, "files": listed}).encode())
    record.unlink(missing_ok=True)
    run(CARD, "--out", base / "snap-out", script=script, cwd=snapshot, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec,
        YUKI_SOURCE_SNAPSHOT_SHA256="ab" * 32)
    ctx.equal("a snapshot's source record is verified and recorded",
              {k: (manifest(base / "snap-out").get("source") or {}).get(k)
               for k in ("kind", "commit", "dirty", "tree_sha256", "snapshot_sha256")},
              {"kind": "snapshot", "commit": "c" * 40, "dirty": False, "tree_sha256": tree_digest,
               "snapshot_sha256": "ab" * 32})
    ctx.check("a verified snapshot runs the case", len(calls(record)) == 1)
    given = os.environ.get("YUKI_SOURCE_SNAPSHOT_SHA256")
    os.environ["YUKI_SOURCE_SNAPSHOT_SHA256"] = "ef" * 32  # as the runner starts this run from its snapshot
    try:
        record.unlink(missing_ok=True)
        run(CARD, "--out", base / "snap-nested", script=script, cwd=snapshot, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec)
    finally:
        if given is None:
            os.environ.pop("YUKI_SOURCE_SNAPSHOT_SHA256", None)
        else:
            os.environ["YUKI_SOURCE_SNAPSHOT_SHA256"] = given
    nested = manifest(base / "snap-nested").get("source") or {}
    ctx.equal("a wrapper started inside this run's snapshot verifies it with the ZIP digest this run was given",
              [nested.get("kind"), nested.get("snapshot_sha256"), len(calls(record))], ["snapshot", "ef" * 32, 1])
    record.unlink(missing_ok=True)
    for why, value in (("missing", None), ("malformed", "ab" * 31 + "zz")):
        ran = run(CARD, "--out", base / f"snap-{why}", script=script, cwd=snapshot, YUKI_V4_PYTHON=chosen,
                  FAKE_PYTHON=spec, YUKI_SOURCE_SNAPSHOT_SHA256=value)
        ctx.check(f"a snapshot whose ZIP digest is {why} is unverified and the run fails before the case",
                  ran.returncode != 0 and calls(record) == []
                  and (manifest(base / f"snap-{why}").get("source") or {}).get("kind") == "unverified")
    marked = base / "marked-checkout"
    marked_script = checkout(marked)
    write(marked / "README.md", b"checkout\n")
    git(marked, "init", "-q")
    git(marked, "add", ".")
    git(marked, "commit", "-q", "-m", "checkout")
    stated = {p.relative_to(marked).as_posix(): sha256(p.read_bytes()) for p in marked.rglob("*")
              if p.is_file() and ".git" not in p.relative_to(marked).parts}
    stated["README.md"] = sha256(b"what the snapshot held\n")
    write(marked / ".yuki-source.json", json.dumps({"commit": "d" * 40, "branch": "main", "dirty": False, "files": stated,
                                                    "tree_sha256": sha256(json.dumps(stated, sort_keys=True).encode())}).encode())
    ran = run(CARD, "--out", base / "marked-out", script=marked_script, cwd=marked, YUKI_V4_PYTHON=chosen,
              FAKE_PYTHON=spec, YUKI_SOURCE_SNAPSHOT_SHA256="ab" * 32)
    ctx.check("a source record wins over .git and its files are checked: one that differs refuses the run",
              ran.returncode != 0 and calls(record) == []
              and "README.md" in (manifest(base / "marked-out").get("failure") or ""))
    write(snapshot / "README.md", b"changed\n")
    record.unlink(missing_ok=True)
    changed = run(CARD, "--out", base / "snap-changed", script=script, cwd=snapshot, YUKI_V4_PYTHON=chosen,
                  FAKE_PYTHON=spec, YUKI_SOURCE_SNAPSHOT_SHA256="ab" * 32)
    ctx.check("a snapshot file that does not match its record refuses the run before the case",
              changed.returncode != 0 and calls(record) == []
              and "README.md" in (manifest(base / "snap-changed").get("failure") or ""))
    record.unlink(missing_ok=True)
    racers = [run(CARD, "--out", base / "raced", wait=False, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec)
              for _ in range(6)]
    codes = sorted(p.wait(timeout=300) for p in racers)
    for process in racers:
        process.stdout.close()
        process.stderr.close()
    ctx.check("of six runs racing for one attempt directory exactly one claims it",
              len(calls(record)) == 1 and codes.count(2) == 5)
    record.unlink(missing_ok=True)
    write(base / "link-target.txt", b"a file elsewhere\n")
    run(CARD, "--out", base / "linked-out", YUKI_V4_PYTHON=chosen,
        FAKE_PYTHON=json.dumps({"record": str(record), "link": str(base / "link-target.txt")}))
    ctx.check("a link in the attempt directory is never listed as an artifact",
              (base / "linked-out/linked.txt").is_symlink()
              and "linked.txt" not in (manifest(base / "linked-out").get("artifacts") or {}))
    record.unlink(missing_ok=True)
    write(base / "elsewhere/outside.txt", b"a file behind a linked folder\n")
    run(CARD, "--out", base / "tree-out", YUKI_V4_PYTHON=chosen,
        FAKE_PYTHON=json.dumps({"record": str(record), "tree": str(base / "elsewhere")}))
    packed = set()  # what the runner packs: the regular files below the folder, no link followed or listed
    for folder, folders, names in os.walk(base / "tree-out"):
        folders[:] = [f for f in folders if not (Path(folder) / f).is_symlink()]
        packed |= {(Path(folder) / n).relative_to(base / "tree-out").as_posix() for n in names
                   if not (Path(folder) / n).is_symlink() and n != "manifest.json"}
    listed = manifest(base / "tree-out").get("artifacts") or {}
    ctx.equal("every artifact listed is a file the runner packs: no file behind a linked folder, and a POSIX name "
              "holding a backslash as it is", [sorted(listed), "a\\b.txt" in listed, "real/inner.txt" in listed],
              [sorted(packed), True, True])


@k00
def source_roles_main(ctx, base):
    """The two 4.2.0 snapshots differ. A displayed server version cannot select either."""
    import source_roles
    sources = source_roles.read_sources()
    tools = TOOLS.lock
    paths = source_roles.INPUTS
    current = {path: (ROOT / path).read_bytes() for path in paths}
    original = {name: sha256(body) for name, body in current.items()}
    audit = source_roles.verify(sources, current, tools)
    ctx.equal("the historical references are Desktop #121 and #123",
              [audit["reference"]["client_revision"], audit["base"]["client_revision"]], [19, 20])
    ctx.equal("the #123 SSH installer still refers to rev19", audit["base"]["ssh"]["apiRevision"], 19)
    ctx.equal("the current checkout keeps #124 and its separate contract",
              [audit["checkout"]["client_revision"], audit["checkout"]["server_version"]], [21, "4.2.1"])
    ctx.equal("stage A reads the same #124 revision as the contract check",
              desktop.integration_pin(TOOLS.files)["commit"], audit["checkout"]["commit"])
    ctx.equal("the active API and connector are pinned to upstream main",
              (audit["checkout"]["api_source"], audit["checkout"]["connector"]["version"]),
              ("704dd0bb48d25cd2997aa7cb1deb61aa456221d8", "0.10.14"))
    for role in ("reference", "base"):
        ctx.rejects("reject old checkout " + role, ValueError,
                    lambda: source_roles.verify(dict(sources, checkout=sources[role]), current, tools))
    ctx.rejects("the new checkout cannot replace the rev20 baseline", ValueError,
                lambda: source_roles.verify(dict(sources, base=sources["checkout"]), current, tools))
    ctx.rejects("only the server version cannot identify a role", ValueError,
                lambda: source_roles.verify({"serverVersion": "4.2.0"}, current, tools))
    ctx.rejects("the development main cannot replace the reference", ValueError,
                lambda: source_roles.verify(dict(sources, reference=sources["base"]), current, tools))
    for name in paths:
        changed = {**current, name: current[name] + b" "}
        ctx.rejects(f"any unreviewed byte in {name} is detected", ValueError,
                    lambda: source_roles.verify(sources, changed, tools))
    for path in tools["files"]:
        altered = dict(tools, files={**tools["files"], path: "0" * 64})
        ctx.rejects(f"mixed core tool {path} is refused", ValueError,
                    lambda: source_roles.verify(sources, current, altered))
    ctx.rejects("a different commit with the same core files is refused", ValueError,
                lambda: source_roles.verify(sources, current, dict(tools, commit="0" * 40)))
    ctx.equal("the reference check never rewrites the working files",
              {path: sha256((ROOT / path).read_bytes()) for path in paths}, original)


def run_checks(ctx, base):
    FIXTURE_GIT["hooks"] = str(base / "no-hooks")
    (base / "no-hooks").mkdir()
    for name in ("global", "system"):
        (base / f"empty-{name}.gitconfig").write_bytes(b"")
        FIXTURE_GIT[name] = str(base / f"empty-{name}.gitconfig")
    for test in CHECKS:
        folder = base / test.__name__
        folder.mkdir()
        try:
            test(ctx, folder)
        except Exception as error:
            ctx.check(f"{test.__name__} ran", False, f"{type(error).__name__}: {error}")
            traceback.print_exc()


def marks(workspace):
    """(text, mark) of each place check-v41.mjs's portable() writes as a mark, the longest first: the
    checkout {checkout}, the workspace {workspace} and the home {home}, each as given and resolved, with
    either separator, and the lease token {lease}."""
    found = {}
    for path, mark in ((ROOT, "{checkout}"), (Path(workspace), "{workspace}"), (Path.home(), "{home}")):
        for form in (path, path.resolve()):
            found.setdefault(str(form), mark)
            found.setdefault(form.as_posix(), mark)
    if os.environ.get("YUKI_V4_LEASE"):
        found[os.environ["YUKI_V4_LEASE"]] = "{lease}"
    return sorted(found.items(), key=lambda item: -len(item[0]))


def masked(value, places):
    """value with each place (text, mark) written as its mark, in every string and key, and in the bytes each
    *_hex field holds, so that none decodes back to what its text no longer shows."""
    def text(item):
        for real, mark in places:
            item = item.replace(real, mark)
        return item

    def raw(item):
        try:
            data = bytes.fromhex(item)
        except (TypeError, ValueError):
            return item
        for real, mark in places:
            data = data.replace(os.fsencode(real), mark.encode())
        return data.hex()
    if isinstance(value, str):
        return text(value)
    if isinstance(value, list):
        return [masked(item, places) for item in value]
    if not isinstance(value, dict):
        return value
    return {text(key): masked(item, places) if not key.endswith("_hex")
            else [raw(one) for one in item] if isinstance(item, list) else raw(item) for key, item in value.items()}


def evidence(value, workspace):
    """value as the case writes evidence, an artifact or case-result.json: UTF-8 JSON, a name that is not
    UTF-8 kept as desktop.writable() keeps it, any other object as its text, every place of marks()
    masked() first. The wrapper rewrites none of it, so a SHA-256 of the file is of what stays."""
    plain = json.loads(json.dumps(desktop.writable(value) if desktop else value, default=str))
    return (json.dumps(masked(plain, marks(workspace)), indent=2, ensure_ascii=False) + "\n").encode(
        "utf-8", "backslashreplace")


def main():
    global TOOLS, budget, inventory, clean, desktop, POLICY, FAST
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    for name in GIT_LOCATORS:  # the case names every repository it reads by its path
        os.environ.pop(name, None)
    ctx = Context()
    result = {"assertions": ctx.assertions, "failure": None, "core_tools": None}
    try:
        if sys.version_info < (3, 12):
            raise RuntimeError("Python 3.12 or later required")
        sys.path.insert(0, str(ROOT / "build-tools/v41"))
        import core_tools
        TOOLS = core_tools.load(args.workspace.resolve())
        budget, inventory, clean = TOOLS.budget, TOOLS.inventory, TOOLS.clean
        result["core_tools"] = {"lock": "ci/v4/core-tools.lock.json", "lock_sha256": sha256(LOCK.read_bytes()),
                                "repo": TOOLS.lock["repo"], "commit": TOOLS.lock["commit"], "source": TOOLS.source,
                                "files": TOOLS.lock["files"]}
        if os.environ.get(PROBE):
            raise RuntimeError("started by a K00 check: stopped once the tools loaded")
        POLICY = budget.load_policy()
        FAST = dict(POLICY, lease=dict(POLICY["lease"], wait_seconds=0))
        try:
            import desktop as loaded
            desktop = loaded
        except ImportError as error:
            ctx.check("build-tools/v41/desktop.py loads", False, str(error))
        with tempfile.TemporaryDirectory(prefix="desk-") as base:
            run_checks(ctx, Path(base).resolve())
        if desktop:
            artifacts(ctx, args.out, args.workspace.resolve())
        failed = [a["name"] for a in ctx.assertions if not a["passed"]]
        if failed:
            result["failure"] = f"{len(failed)} of {len(ctx.assertions)} checks failed, first: {failed[0]}"
    except Exception as error:
        result["failure"] = f"{type(error).__name__}: {error}"
        traceback.print_exc()
    # A detail may hold a path object, or a name whose bytes are not UTF-8: both are written as text.
    (args.out / "case-result.json").write_bytes(evidence(result, args.workspace))
    return 1 if result["failure"] else 0


def artifacts(ctx, out, workspace):
    """The named artifacts from this host's own state, then checks of what they say."""
    ctx.group = "artifact"
    lock = TOOLS.lock
    for name, path in (("YUKI_V4_POLICY_PATH", "ci/v4/budget-policy.json"), ("YUKI_V4_ROOTS_PATH", "ci/v4/roots.json")):
        given = Path(os.environ.get(name, ""))
        ctx.check(f"{name} names the loader's verified copy", given.parent == TOOLS.dir
                  and sha256(given.read_bytes()) == lock["files"][path])
    policy, roots = budget.load_policy(), budget.load_roots()
    cfg = budget.host(roots, None, workspace)
    places = desktop.places(workspace)
    pin = desktop.integration_pin(TOOLS.files)
    repo = cfg["repos"].get("desktop")
    token = os.environ.get("YUKI_V4_LEASE")
    gaps = os.environ.get("YUKI_V4_ACCEPTED_GAPS")  # an operator's accepted open-file probe gaps, as clean.py takes
    record = desktop.stage_a(CARD, cfg, policy, places, TOOLS.files, lock, ROOT, token=token,
                             accepted=json.loads(Path(gaps).read_text(encoding="utf-8")) if gaps else None)
    # Stage B builds only on code whose every K00 check passed; the formal run's out may be the
    # checkout's own out/, as hjw's runner gives it, which the build writes beside.
    if all(a["passed"] for a in ctx.assertions):
        built = desktop.stage_b(CARD, cfg, policy, places, record["desktop-slot-receipt.json"], cwd=ROOT, token=token,
                                attempt=out, sites=[s for s in desktop.sites(budget.platform_name(), places)
                                                    if s["rule"] in ("escape", "shared")],
                                save=lambda kept: (out / "desktop-cold-warm-build.json").write_bytes(evidence(kept, workspace)))
        record["desktop-cold-warm-build.json"] = built
        record["desktop-slot-receipt.json"] = desktop.receipt_with_b(record["desktop-slot-receipt.json"], built)
    else:
        ctx.check("stage B builds only once every K00 check passed", False)
    for name in ARTIFACTS:  # masked as written, so the plan_sha256 printed below is of the file that stays
        (out / name).write_bytes(evidence(record[name], workspace))
    import source_roles
    payloads = {name: (out / name).read_bytes() for name in ARTIFACTS}
    for name, item in source_roles.evidence(ROOT, lock, payloads, budget.platform_name()).items():
        (out / name).write_bytes(evidence(item, workspace))
    texts = {name: desktop.dump(record[name]).decode("utf-8") for name in ARTIFACTS}  # what was measured
    hosts = [workspace, Path.home(), tempfile.gettempdir(), ROOT, out]
    ctx.equal("no artifact names a host path or the login name",
              {name: found for name, text in texts.items()
               if (found := personal(json.loads(text), hosts, getpass.getuser()))}, {})
    plan = json.loads(texts["desktop-cleanup-plan.json"])
    ctx.equal("the cleanup plan is a dry run that deleted nothing", [plan["dry_run"], plan["deleted_bytes"]], [True, 0])
    ctx.equal("no protected item is planned for deletion",
              [a["path"] for a in plan["actions"]
               if a["action"] not in ("keep", "review") and set(a["reasons"]) & desktop.PROTECTED], [])
    missing = [a["path"] for a in plan["actions"] if "absent" not in a["reasons"]
               and not all(os.path.lexists(path) for path in desktop.targets(a, places))]
    ctx.equal("every planned path still exists after the run, found by its exact bytes", missing, [])
    ctx.equal("every action the plan would reclaim is one the pinned clean.py accepts",
              executor_refusals(plan, cfg, places), [])
    ctx.rejects("the plan is evidence the pinned clean.py refuses to apply", clean.Refused, lambda: clean.native(plan))
    receipt = json.loads(texts["desktop-slot-receipt.json"])
    ctx.equal("the receipt shows the plan's deleted_bytes beside the slot's own recovery",
              [(receipt.get("cleanup") or {}).get(key) for key in ("deleted_bytes", "slot_recovery")],
              [plan["deleted_bytes"], receipt["slot"].get("recovery")])
    if repo:
        baseline = json.loads(texts["desktop-baseline-lock.json"])
        ctx.equal("the Desktop main checkout is clean and at the pinned main",
                  [baseline["alignment"]["action"], baseline["alignment"]["head"]], ["aligned", pin["commit"]])
        ctx.check("the card branch starts from the pinned main", baseline["card_branch"]["base"] == pin["commit"])
        problems = slot_problems(receipt, cfg["lock"], policy, places, token=token)
        ctx.check("this run inventoried and measured inside the slot generation it recorded, or the one it "
                  "inherited, and released what it took", receipt["k16"]["observed"] and not problems,
                  {"slot": receipt["slot"], "problems": problems})
    else:
        ctx.check("a host without a Desktop checkout is not observed here and takes no slot",
                  not receipt["k16"]["observed"] and receipt["k16"]["host_total_bytes"] is None
                  and receipt["slot"].get("slot") == "not taken")
    built = json.loads(texts["desktop-cold-warm-build.json"])
    ctx.equal("stage B is green", [built.get("status"), built.get("problems"),
                                   [p for run in built.get("runs", []) for p in run.get("problems", [])]],
              ["green", [], []])
    ctx.equal("the judge finds nothing in stage B's record", desktop.stage_b_problems(built, policy), [])
    refused = {c.get("round") for c in built.get("precheck") or [] if c.get("status") == "fail"}
    wanted = ["cold", "warm"]
    if budget.platform_name() == "macos":
        wanted += [] if "package" in refused else ["package"] + ([] if "dmg" in refused else ["dmg"])
    ctx.equal("stage B ran the cold and warm build, and on macOS the --dir package and the hdiutil probe, each "
              "unless K16's precheck found no room for it", [run.get("run") for run in built.get("runs", [])], wanted)
    b_slot = {"slot": built.get("slot") or {}, "cleanup": {"slot_recovery": (built.get("slot") or {}).get("recovery")}}
    problems = slot_problems(b_slot, cfg["lock"], policy, places, token=token)
    ctx.check("stage B built inside the slot generation it recorded, or the one it inherited, and released what "
              "it took", not problems, {"slot": built.get("slot"), "problems": problems})
    ctx.equal("stage B left no node_modules, build or package output in the checkout, as it recorded them in the slot",
              (built.get("cleanup") or {}).get("outputs_left"), [])
    runs = built.get("runs") or [{}]
    first = (runs[0].get("k16") or {}).get("pre_stage")
    last = (((built.get("cleanup") or {}).get("host")) or {}).get("after_bytes")
    ctx.check("the host is back at its level before stage B, give or take the slot's own lock files",
              isinstance(first, int) and isinstance(last, int) and last <= first + desktop.HOST_SLACK,
              {"pre_stage": first, "post_cleanup": last})
    print(json.dumps({"plan_sha256": sha256((out / "desktop-cleanup-plan.json").read_bytes()),
                      "totals": plan.get("totals"), "stage_b": receipt["stage_b"],
                      "built": {"status": built.get("status"),
                                "runs": [{key: (run.get("k16") or {}).get(key) for key in
                                          ("stage", "pre_stage", "peak_observed", "post_stage", "post_cleanup")}
                                         for run in built.get("runs", [])]}}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
