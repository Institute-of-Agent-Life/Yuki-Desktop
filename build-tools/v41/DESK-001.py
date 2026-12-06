"""DESK-001 stage A: align Yuki-Desktop to the official main, inventory its storage inside the host's
build slot, plan a dry-run cleanup and govern the build slot through yuki-core's K16 tools.

node build-tools/check-v41.mjs DESK-001 --out DIR                      # the formal run, with its manifest
python3.12 -I build-tools/v41/DESK-001.py --workspace DIR --out DIR    # the same case without the manifest

Either way build-tools/v41/core_tools.py loads yuki-core's locked files from verified bytes before any
check runs. The K00 checks run first, on fake inputs in a temporary folder. The host's own state then
fills the named artifacts, inventoried and measured inside the host's build slot: the one a driver
holds and names in YUKI_V4_LEASE, else one this run takes. A host whose roots.json registers no Desktop
checkout is not observed here. Nothing is deleted and nothing is built.

A K00 check starts the wrapper itself with DESK001_K00_PROBE set: a case started that way stops
once the tools are loaded, so no check ever runs the whole case again."""

import argparse
import getpass
import hashlib
import json
import os
import plistlib
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import traceback
import uuid
from pathlib import Path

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
    roots = {"format": 1, "hosts": {name: {
        "platforms": {"any": {"controlled_root": "{workspace}/controlled", "env_root": "{workspace}/env"}},
        "repos": {repo: "{workspace}/" + repo for repo in repos}, "protected": [], "toolchains": [],
        "archive": "{workspace}/archive", "lock": "{workspace}/lock"}}}
    return folder, budget.host(roots, name, folder)


def pinned(repo):
    """yuki-core's verified files with the Desktop pin moved to repo's HEAD, and origin/main moved there
    too: a main checkout aligned with its pin."""
    head = git(repo, "rev-parse", "HEAD")
    git(repo, "update-ref", "refs/remotes/origin/main", head)
    lock = json.loads(TOOLS.files[desktop.INTEGRATION])
    lock["repositories"]["desktop"] = dict(lock["repositories"]["desktop"], commit=head, branch="main")
    return dict(TOOLS.files, **{desktop.INTEGRATION: json.dumps(lock).encode()})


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


def slot_problems(receipt, lock, policy, places, token=None):
    """Why the slot a receipt records is not this run's own, [] when it is. A slot this run took is the
    generation the receipt names: held by this process and released, and the recovery the receipt shows
    beside the plan's deleted_bytes is the one the slot's log records for that generation. An inherited
    slot is the live generation of the token this run was given, held by the holder the receipt names.
    No generation is found by its owner's name."""
    slot, cleanup = receipt["slot"], receipt.get("cleanup") or {}
    problems = []
    if cleanup.get("slot_recovery") != slot.get("recovery"):
        problems.append("the recovery beside deleted_bytes is not the slot record's")
    if slot.get("slot") == "taken":
        n = slot.get("generation")
        reader = budget.Lease(lock, "reader", policy)
        holder = (reader._generation(n)[1] or {}) if isinstance(n, int) and Path(lock).is_dir() else {}
        if [holder.get("pid"), holder.get("start")] != [os.getpid(), budget.process_start(os.getpid())]:
            problems.append(f"generation {n} is not held by this run")
        if not (Path(lock) / f"lease.{n}.released").exists():
            problems.append(f"generation {n} was not released")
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


FAKE_NPM = """import json, os, sys, time
plan = json.loads(os.environ["FAKE_NPM"])
key = " ".join(sys.argv[1:])
with open(plan["record"], "a", encoding="utf-8") as handle:
    handle.write(json.dumps({"args": sys.argv[1:], "cwd": os.getcwd(), "env": dict(os.environ)}) + "\\n")
time.sleep(0.5)  # long enough for the stage to observe it working
for target, size in plan.get("files", {}).get(key, []):
    path = os.path.expandvars(target)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(b"x" * size)
"""


def fake_npm(base):
    """A folder holding an npm that records its arguments, working directory and environment, then
    writes the files FAKE_NPM names for its arguments."""
    folder = base / "fake-bin"
    folder.mkdir()
    (folder / "npm.py").write_text(FAKE_NPM, encoding="utf-8")
    if os.name == "nt":
        (folder / "npm.cmd").write_text(f'@"{sys.executable}" "%~dp0npm.py" %*\r\n', encoding="utf-8")
    else:
        (folder / "npm").write_text(f"#!{sys.executable}\n" + FAKE_NPM, encoding="utf-8")
        (folder / "npm").chmod(0o755)
    return folder


def npm_env(folder, record, files):
    return {"PATH": str(folder) + os.pathsep + os.environ.get("PATH", ""),
            "FAKE_NPM": json.dumps({"record": str(record), "files": files})}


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
    however its sentence ends and however JSON escapes the name. A receipt in any checkout counts, a
    tracked one deleted from its working tree as HEAD holds it, but never this card's own plan. A folder
    named like an image is no image, a sparse bundle is one only as hdiutil lays it out, and an expanded
    package a receipt names has no digest to keep it by. What clean.py would refuse to delete is a
    review with clean.py's reason, so scratch images, Release assets and caches outside the repositories
    only reach review; the plan is evidence clean.py never applies. Planning deletes nothing (review r1
    B4, B5, B7; r2 B2, B3, B4, B5, B7)."""
    folder, cfg, places, source, assets = plan_fixture(base)
    dist = folder / "desktop/dist"
    before = tree(folder)
    plan = desktop.plan(cfg, "macos", places, facts(mounted=[dist / "mounted.sparseimage"],
                                                   probe=fake_probe([dist / "held.sparseimage"]), releases=assets),
                        own=folder / "card")
    actions = {a["path"]: a for a in plan["actions"]}
    d = "{workspace}/desktop/dist/"
    image, package = "delete does not apply to a unit of kind desktop-image", \
        "delete does not apply to a unit of kind desktop-package"
    outside = "outside the host's repositories and controlled root"
    expected = {
        d + "mounted.sparseimage": ("keep", ["mounted"]),
        d + "held.sparseimage": ("keep", ["in_use"]),
        d + "named.sparseimage": ("review", ["named-by-receipt"]),
        d + "period.sparseimage": ("review", ["named-by-receipt"]),
        d + "comma.sparseimage": ("review", ["named-by-receipt"]),
        d + "extended.sparseimage": ("review", ["scratch-image", image]),
        d + "loose.sparseimage": ("review", ["scratch-image", image]),
        d + "card-named.sparseimage": ("review", ["named-by-receipt"]),
        d + "git-named.sparseimage": ("review", ["named-by-receipt"]),
        d + "原件.sparseimage": ("review", ["named-by-receipt"]),
        d + "folder.sparseimage": ("review", ["unclassified-artifact"]),
        d + "real.sparsebundle": ("review", ["scratch-image", image]),
        d + "stuffed.sparsebundle": ("review", ["unclassified-artifact"]),
        d + "mac-arm64": ("review", ["named-by-receipt"]),
        "{workspace}/card": ("keep", ["card-worktree"]),
        d + "named-def5678.zip": ("keep", ["named-by-receipt"]),
        d + f"loose-{source}.zip": ("review", ["source-unknown"]),
        d + "live.zip": ("review", ["release-asset", package]),
        d + "same-name.zip": ("keep", ["release-asset-differs"]),
        d + "Yuki.dmg": ("keep", ["product-image"]),
        d + "tracked-named.zip": ("keep", ["named-by-receipt"]),
        d + "untracked-named.zip": ("keep", ["named-by-receipt"]),
        d + "big-named.zip": ("keep", ["named-by-receipt"]),
        d + "digest-named.zip": ("keep", ["named-by-receipt"]),
        "{workspace}/desktop/docs/local": ("keep", ["local-original"]),
        "{workspace}/desktop/.cache/target": ("review", ["unrecognized_files"]),
        "{workspace}/desktop/.cache/*": ("delete", []),
        "{home}/.electron-gyp": ("review", ["unrecognized_files"]),
        "{home}/Library/Caches/electron-builder": ("review", ["escaped-cache", outside]),
        "{home}/.npm": ("review", ["shared-cache"]),
        "{home}/Library/Application Support/yuki-desktop": ("keep", ["product-data"]),
        "{home}/Library/Caches/yuki-desktop-updater/pending/Yuki-live.zip":
            ("review", ["release-asset", "delete does not apply to a unit of kind release-download"]),
        "{home}/Library/Caches/yuki-desktop-updater/pending/Yuki-dead.zip": ("keep", ["dead-release-download"]),
        "{tmp}/yuki-desktop-e2e": ("keep", ["unique-trace"]),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/docs": ("keep", ["evidence"]),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/dist/kept-9cb1089.zip": ("keep", ["named-by-receipt"]),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/dist/old-hfs.sparseimage": ("review", ["scratch-image", image]),
    }
    for path, (action, reasons) in expected.items():
        entry = actions.get(path) or {}
        ctx.equal(f"the plan's {action} of {path}" + (f" for {', '.join(reasons)}" if reasons else ""),
                  [entry.get("action"), [r for r in reasons if r not in entry.get("reasons", [])]], [action, []])
    ctx.equal("a Release asset is recorded beside the package that matches it by digest",
              (actions.get(d + "live.zip") or {}).get("release"),
              {"id": 11, "name": "live.zip", "digest": sha256(b"live-dist"), "tag": "v1.0.0"})
    ctx.check("a commit in a package's name is no evidence it can be rebuilt",
              (actions.get(d + f"loose-{source}.zip") or {}).get("action") in ("review", "keep"))
    ctx.check("a folder named like an image is never judged a scratch image",
              "scratch-image" not in (actions.get(d + "folder.sparseimage") or {}).get("reasons", ["scratch-image"]))
    ctx.equal("every action the plan would reclaim is one the pinned clean.py accepts",
              executor_refusals(plan, cfg, places), [])
    ctx.rejects("the plan is evidence the pinned clean.py refuses to apply", clean.Refused, lambda: clean.native(plan))
    unreadable = desktop.plan(cfg, "macos", places, facts(releases=releases(readable=False)))
    ctx.equal("a package stays while the Release list cannot be read",
              [a["action"] for a in unreadable["actions"] if a["path"] == d + "live.zip"], ["keep"])
    ctx.equal("the plan is a dry run that deleted nothing", [plan.get("dry_run"), plan.get("deleted_bytes")], [True, 0])
    ctx.equal("planning changed no file", tree(folder), before)
    text = desktop.dump(plan).decode("utf-8")
    ctx.check("the plan names no host path", str(folder) not in text and str(Path.home()) not in text)


@k00
def missing_receipt(ctx, base):
    """A tracked receipt missing from the working tree that HEAD does not hold either cannot be read, so
    it keeps every candidate it could name (review r2 B4)."""
    folder, cfg = fake_host(base, "missing")
    repo = folder / "desktop"
    write(repo / "dist/loose.sparseimage", b"l" * 64)
    write(repo / "docs/staged.md", "dist/loose.sparseimage\n".encode())
    git(repo, "add", "docs/staged.md")
    (repo / "docs/staged.md").unlink()
    plan = desktop.plan(cfg, "macos", desktop.places(folder, home=folder / "home", tmp=folder / "tmp"), facts())
    entry = next((a for a in plan["actions"] if a["path"].endswith("dist/loose.sparseimage")), {})
    ctx.equal("a tracked receipt neither the working tree nor HEAD holds keeps every candidate",
              [entry.get("action"), "receipt-source-unread" in entry.get("reasons", []),
               any("staged.md" in u for u in plan.get("receipts", {}).get("unread", []))], ["keep", True, True])


@k00
def receipt_encodings(ctx, base):
    """A receipt that parses as JSON, whole or line by line, names a file by the decoded string, escapes
    and all, besides its raw text. A name whose bytes are not UTF-8 is matched by those bytes, never
    through a replacement character (review r2 B5)."""
    escaped, lined = "原件.sparseimage", "副本.sparseimage"
    raw = "\udcff-raw.sparseimage" if os.name == "nt" else os.fsdecode(b"\xff-raw.sparseimage")
    decoy = "�-raw.sparseimage"  # what decoding raw's bytes with "replace" would make of it
    files = {"escaped.json": json.dumps({"image": "dist/" + escaped}).encode(),
             "lines.log": (json.dumps({"event": "start"}) + "\n" + json.dumps({"kept": "dist/" + lined}) + "\n").encode(),
             "raw.md": b"kept dist/" + os.fsencode(raw) + b"\n"}
    for name, data in files.items():
        write(base / name, data)
    found = desktop.read_receipts([base / name for name in files], {escaped, lined, raw, decoy}, set())
    labels = {"escaped": escaped, "lined": lined, "raw": raw, "decoy": decoy}  # raw is no text the result can hold
    ctx.equal("a JSON receipt names a file through its escapes, a JSON Lines receipt through each line, and a "
              "name that is not UTF-8 through its bytes alone",
              {label: [Path(p).name for p in found["names"].get(name, [])] for label, name in labels.items()},
              {"escaped": ["escaped.json"], "lined": ["lines.log"], "raw": ["raw.md"], "decoy": []})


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
    ctx.equal("a receipt source that cannot be read keeps every candidate",
              [[a["action"], "receipt-source-unread" in a["reasons"]] for a in plan["actions"]
               if a["path"] == "{workspace}/desktop/dist/loose.sparseimage"], [["keep", True]])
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
    entry = next((a for a in plan["actions"] if a["path"].endswith("/dist/locked.zip")), {})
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
    actions = {a["path"]: a for a in plan["actions"]}
    for path in ("{workspace}/desktop/dist", "{workspace}/archive/0123456789abcdef/Yuki-Desktop/dist"):
        ctx.equal(f"{path}, a link, stays one unit for review", (actions.get(path) or {}).get("action"), "review")
    ctx.equal("nothing behind a link is planned",
              [p for p in actions if "stray" in p or str(outside) in p or str(archived) in p], [])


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
    entry = next((a for a in plan["actions"] if a["path"].endswith("/.cache/*")), {})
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
    entry = next((a for a in plan["actions"] if a["path"].endswith("/.cache/*")), {})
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
    entry = next((a for a in plan["actions"] if a["path"] == "{workspace}/controlled/worktrees/merged"), {})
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
    entry = next((a for a in (result.get("plan") or {}).get("actions", []) if a["path"].endswith("dist/a.zip")), {})
    ctx.equal("planning never waits on a FIFO named like a package, and holds it for review as a special file",
              [waited, entry.get("action"), "special-file" in entry.get("reasons", [])], [False, "review", True])


@k00
def unlisted_root(ctx, base):
    """A registered archive that exists but cannot be listed is a unit kept unread and a receipt error:
    every candidate a receipt there could name is kept, and stage A still writes its six artifacts, with
    a blocker (review r2 B8)."""
    if not sealable(base):
        return
    folder, cfg = fake_host(base, "unlisted", env_root=True)
    files = pinned(folder / "desktop")
    write(folder / "desktop/dist/loose.sparseimage", b"l" * 64)
    archive = Path(cfg["archive"])
    write(archive / "0123456789abcdef/Yuki-Desktop/docs/receipt.md", b"dist/loose.sparseimage\n")
    reads, observe = recording(cfg, [])
    archive.chmod(0)
    try:
        record = desktop.stage_a(CARD, cfg, FAST, desktop.places(folder, home=folder / "home", tmp=folder / "tmp"),
                                 files, json.loads(LOCK.read_text(encoding="utf-8")), ROOT, reads=reads, observe=observe)
    except Exception as error:
        record = {}
        ctx.check("stage A runs with a registered root it cannot list", False, f"{type(error).__name__}: {error}")
    finally:
        archive.chmod(0o755)
    ctx.equal("stage A writes its six artifacts with a registered root it cannot list", sorted(record), sorted(ARTIFACTS))
    if not record:
        return
    plan, receipt = record["desktop-cleanup-plan.json"], record["desktop-slot-receipt.json"]
    actions = {a["path"]: a for a in plan["actions"]}
    ctx.equal("the root it cannot list is a unit kept unread and a receipt error",
              [(actions.get("{workspace}/archive") or {}).get("action"),
               "unreadable" in (actions.get("{workspace}/archive") or {}).get("reasons", []),
               any("{workspace}/archive" in u for u in plan["receipts"]["unread"])], ["keep", True, True])
    ctx.equal("every candidate a receipt there could name is kept",
              [(actions.get("{workspace}/desktop/dist/loose.sparseimage") or {}).get("action")], ["keep"])
    ctx.check("the root it cannot list blocks stage B",
              not receipt["stage_b"]["ready"] and any("{workspace}/archive" in b for b in receipt["stage_b"]["blockers"]))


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
    a run queued after it on the same lock never fails it (review r2 B10)."""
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
    plan = desktop.plan(cfg, "linux", desktop.places(folder, home=folder / "home", tmp=folder / "tmp"), facts())
    entry = next((a for a in plan["actions"] if a["path"].endswith("dist/raw-named.zip")), {})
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
    for path, size in parts:
        write(path, b"x" * size)
    full = budget.observe_host(cfg)
    for path, _ in parts:
        path.unlink()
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
    ctx.check("a package.json config that would move node-gyp's devdir is found before npm runs",
              desktop.package_devdir(base / "configured") and desktop.package_devdir(ROOT) == [])
    own = [Path(env["TMPDIR"]) for env in envs]
    ctx.check("npm's temporary folder is one this run made in the controlled TMPDIR, and it is gone after",
              own and all(path.parent.resolve() == tmp.resolve() and not path.exists() for path in own))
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


FAKE_PYTHON = """import json, os, sys
spec = json.loads(os.environ.get("FAKE_PYTHON") or "{}")
if "-c" in sys.argv:
    print(spec.get("version", "3.12"))
    sys.exit(0)
with open(spec["record"], "a", encoding="utf-8") as handle:
    handle.write(json.dumps({"python": sys.argv[0], "argv": sys.argv[1:], "env": dict(os.environ)}) + "\\n")
if spec.get("link"):
    os.symlink(spec["link"], os.path.join(sys.argv[sys.argv.index("--out") + 1], "linked.txt"))
sys.exit(3)
"""


def fake_python(folder, name):
    """An executable named name in folder that answers a version query and records any other run."""
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(f"#!{sys.executable} -I\n" + FAKE_PYTHON, encoding="utf-8")
    path.chmod(0o755)
    return path


TOOL_VARS = ("YUKI_CORE_TOOLS_DIR", "YUKI_CORE_ROOT", "YUKI_V4_CORE_TOOLS", "YUKI_V4_LEASE", "PYTHONPATH",
             "PYTHONHOME", "YUKI_SOURCE_SNAPSHOT_SHA256", *GIT_LOCATORS)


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
    claimed once, and only a card the wrapper defines runs (review r1 B11, B12, B14, S1; r2 B12;
    yuki-core's review B12; coordinator's hjw directive)."""
    lock = json.loads(LOCK.read_text(encoding="utf-8"))

    def run(*args, **env):
        return wrapper(base, *args, **env)
    manifest = manifest_of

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
    (args.out / "case-result.json").write_bytes(
        (json.dumps(result, indent=2, ensure_ascii=False, default=str) + "\n").encode("utf-8", "backslashreplace"))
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
    pin = json.loads(TOOLS.files[desktop.INTEGRATION])["repositories"]["desktop"]
    repo = cfg["repos"].get("desktop")
    token = os.environ.get("YUKI_V4_LEASE")
    gaps = os.environ.get("YUKI_V4_ACCEPTED_GAPS")  # an operator's accepted open-file probe gaps, as clean.py takes
    record = desktop.stage_a(CARD, cfg, policy, places, TOOLS.files, lock, ROOT, token=token,
                             accepted=json.loads(Path(gaps).read_text(encoding="utf-8")) if gaps else None)
    for name in ARTIFACTS:
        (out / name).write_bytes(desktop.dump(record[name]))
    texts = {name: (out / name).read_text(encoding="utf-8") for name in ARTIFACTS}
    private = [str(workspace), str(Path.home()), getpass.getuser()]
    ctx.equal("no artifact names a host path or the login name",
              [name for name, text in texts.items() if any(p in text for p in private)], [])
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
    cold = json.loads(texts["desktop-cold-warm-build.json"])
    ctx.equal("the cold and warm build stays pending for stage B", cold["status"], "pending")
    print(json.dumps({"plan_sha256": sha256((out / "desktop-cleanup-plan.json").read_bytes()),
                      "totals": plan.get("totals"), "stage_b": receipt["stage_b"]}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
