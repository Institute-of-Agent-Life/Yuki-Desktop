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
import shutil
import subprocess
import sys
import tempfile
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
TOOLS = budget = inventory = desktop = POLICY = FAST = None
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
    and git repositories that ignore dist/, out/, docs/local/ and .cache/. Its lock lies outside its
    controlled root, so a lease's files never count in its total."""
    folder = base / name
    (folder / "controlled").mkdir(parents=True)
    if env_root:
        (folder / "env").mkdir()
    for repo in repos:
        (folder / repo).mkdir()
        git(folder / repo, "init", "-q")
        commit(folder / repo, ".gitignore", "dist/\nout/\ndocs/local/\n.cache/\n")
    roots = {"format": 1, "hosts": {name: {
        "platforms": {"any": {"controlled_root": "{workspace}/controlled", "env_root": "{workspace}/env"}},
        "repos": {repo: "{workspace}/" + repo for repo in repos}, "protected": [], "toolchains": [],
        "archive": "{workspace}/archive", "lock": "{workspace}/lock"}}}
    return folder, budget.host(roots, name, folder)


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
    return {"mounted": [], "probe": fake_probe(), "releases": releases(), "processes": [], **changes}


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


def recording(cfg, seen, held=(), mounted=(), assets=None):
    """Host reads for stage_a() and gate() that note the slot's holder each time they inventory or
    observe, and an observer doing the same."""
    probe = fake_probe(held)

    def noted(paths):
        seen.append(("inventory", slot_owner(cfg["lock"])))
        return probe(paths)

    def observe():
        seen.append(("observe", slot_owner(cfg["lock"])))
        return budget.observe_host(cfg)
    return {"mounted": lambda: list(mounted), "probe": noted, "processes": lambda: [],
            "releases": assets or releases()}, observe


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
    # This card's own plan names every candidate; it is no receipt, committed or in the card's worktree.
    commit(repo, "build-tools/v41-cleanup-plan.json", '{"actions": [{"path": "{workspace}/desktop/dist/loose.sparseimage"}]}\n')
    git(repo, "worktree", "add", "-q", "-b", "card", str(folder / "card"))
    write(folder / "card/notes.md", "dist/loose.sparseimage 是本卡計畫裡的一項\n".encode())
    source = git(repo, "rev-parse", "--short=7", "HEAD")
    files = {
        dist / "mounted.sparseimage": b"m" * 64,
        dist / "held.sparseimage": b"h" * 64,
        dist / "named.sparseimage": b"n" * 64,
        dist / "period.sparseimage": b"p" * 64,
        dist / "comma.sparseimage": b"c" * 64,
        dist / "extended.sparseimage": b"e" * 64,
        dist / "loose.sparseimage": b"l" * 64,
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
        repo / ".cache/target/only.zip": b"only",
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


@k00
def dry_run_plan(ctx, base):
    """The plan keeps a mounted image, a file Electron holds, a unique trace, a dead Release download,
    product data, local originals, evidence and every artifact a receipt names, wherever the receipt is
    and however its sentence ends. Only scratch images and packages a published Release holds by digest
    go, and only caches holding nothing but known build output. Planning deletes nothing (review B4,
    B5, B7)."""
    folder, cfg, places, source, assets = plan_fixture(base)
    dist = folder / "desktop/dist"
    before = tree(folder)
    plan = desktop.plan(cfg, "macos", places, facts(mounted=[dist / "mounted.sparseimage"],
                                                   probe=fake_probe([dist / "held.sparseimage"]), releases=assets),
                        own=folder / "card")
    actions = {a["path"]: a for a in plan["actions"]}
    d = "{workspace}/desktop/dist/"
    expected = {
        d + "mounted.sparseimage": ("keep", "mounted"),
        d + "held.sparseimage": ("keep", "in_use"),
        d + "named.sparseimage": ("review", "named-by-receipt"),
        d + "period.sparseimage": ("review", "named-by-receipt"),
        d + "comma.sparseimage": ("review", "named-by-receipt"),
        d + "extended.sparseimage": ("delete", "scratch-image"),
        d + "loose.sparseimage": ("delete", "scratch-image"),
        "{workspace}/card": ("keep", "card-worktree"),
        d + "named-def5678.zip": ("keep", "named-by-receipt"),
        d + f"loose-{source}.zip": ("review", "source-unknown"),
        d + "live.zip": ("delete", "release-asset"),
        d + "same-name.zip": ("keep", "release-asset-differs"),
        d + "Yuki.dmg": ("keep", "product-image"),
        d + "tracked-named.zip": ("keep", "named-by-receipt"),
        d + "untracked-named.zip": ("keep", "named-by-receipt"),
        d + "big-named.zip": ("keep", "named-by-receipt"),
        d + "digest-named.zip": ("keep", "named-by-receipt"),
        "{workspace}/desktop/docs/local": ("keep", "local-original"),
        "{workspace}/desktop/.cache/target": ("review", "unrecognized_files"),
        "{home}/.electron-gyp": ("review", "unrecognized_files"),
        "{home}/Library/Caches/electron-builder": ("delete", "escaped-cache"),
        "{home}/.npm": ("review", "shared-cache"),
        "{home}/Library/Application Support/yuki-desktop": ("keep", "product-data"),
        "{home}/Library/Caches/yuki-desktop-updater/pending/Yuki-live.zip": ("delete", "release-asset"),
        "{home}/Library/Caches/yuki-desktop-updater/pending/Yuki-dead.zip": ("keep", "dead-release-download"),
        "{tmp}/yuki-desktop-e2e": ("keep", "unique-trace"),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/docs": ("keep", "evidence"),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/dist/kept-9cb1089.zip": ("keep", "named-by-receipt"),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/dist/old-hfs.sparseimage": ("delete", "scratch-image"),
    }
    for path, (action, reason) in expected.items():
        entry = actions.get(path) or {}
        ctx.equal(f"the plan's {action} of {path} for {reason}",
                  [entry.get("action"), reason in entry.get("reasons", [])], [action, True])
    ctx.equal("a package goes only with the published Release asset that holds its digest",
              (actions.get(d + "live.zip") or {}).get("release"),
              {"id": 11, "name": "live.zip", "digest": sha256(b"live-dist"), "tag": "v1.0.0"})
    ctx.check("a commit in a package's name is no evidence it can be rebuilt",
              (actions.get(d + f"loose-{source}.zip") or {}).get("action") in ("review", "keep"))
    deletable = [a for a in plan["actions"] if a["action"] not in ("keep", "review")]
    ctx.equal("no deletable package lacks its digest",
              [a["path"] for a in deletable if a["kind"].endswith("package") and not a.get("sha256")], [])
    unreadable = desktop.plan(cfg, "macos", places, facts(releases=releases(readable=False)))
    ctx.equal("a package stays while the Release list cannot be read",
              [a["action"] for a in unreadable["actions"] if a["path"] == d + "live.zip"], ["keep"])
    ctx.equal("the plan is a dry run that deleted nothing", [plan.get("dry_run"), plan.get("deleted_bytes")], [True, 0])
    ctx.equal("planning changed no file", tree(folder), before)
    text = desktop.dump(plan).decode("utf-8")
    ctx.check("the plan names no host path", str(folder) not in text and str(Path.home()) not in text)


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
    nothing (review B15)."""
    folder, cfg = fake_host(base, "inodes")
    linked = folder / "desktop/dist/linked.sparseimage"
    write(linked, b"x" * 4096)
    write(folder / "desktop/docs/local/keep.md", b"kept\n")
    os.link(linked, folder / "desktop/docs/local/linked-copy.sparseimage")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    plan = desktop.plan(cfg, "macos", places, facts())
    entry = next((a for a in plan["actions"] if a["path"].endswith("dist/linked.sparseimage")), {})
    ctx.equal("a deletion that leaves another name of its file frees nothing",
              [entry.get("action"), entry.get("bytes"), plan["totals"]["reclaimable"]], ["delete", 0, 0])
    ctx.equal("the total counts every action's bytes once", plan["totals"]["all"],
              sum(a["bytes"] for a in plan["actions"]))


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
def apply_gate(ctx, base):
    """Published evidence is never applied. A native plan is judged inside the host's build slot, each
    candidate measured again right before: a changed file or member set, a mounted image, an open
    handle, moved roots or lease, other Desktop processes or other bytes refuse it (review B1)."""
    folder, cfg = fake_host(base, "gate")
    dist = folder / "desktop/dist"
    write(dist / "loose.sparseimage", b"l" * 64)
    write(dist / "bundle.sparsebundle/Info.plist", b"plist")
    write(dist / "bundle.sparsebundle/bands/0", b"band")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    seen = [[101, "1.000001", "Electron"]]
    found = facts(processes=seen)
    native = desktop.native_plan(cfg, "macos", places, found)
    data = desktop.dump(native)
    approve = sha256(data)
    ctx.equal("the native plan has the two scratch images to delete",
              sorted(Path(a["path"]).name for a in native["actions"] if a["action"] == "delete"),
              ["bundle.sparsebundle", "loose.sparseimage"])
    noted = []

    def reads(mounted=(), held=(), processes=seen):
        probe = fake_probe(held)

        def noting(paths):
            noted.append(slot_owner(cfg["lock"]))
            return probe(paths)
        return {"mounted": lambda: list(mounted), "probe": noting, "processes": lambda: list(processes),
                "releases": releases()}

    def problems(data=data, approve=approve, cfg=cfg, policy=None, **kwargs):
        return desktop.gate(data, approve, cfg, policy or FAST, "macos", places, reads(**kwargs))

    def refused(change, **kwargs):
        return [p.split(":")[0] for p in problems(**kwargs)] == [change]
    ctx.equal("the approved plan passes while nothing changed", problems(), [])
    ctx.check("the gate judges inside this run's own build slot",
              noted and all(owner == (desktop.OWNER, "live") for owner in noted))
    evidence = desktop.dump(desktop.plan(cfg, "macos", places, found))
    ctx.check("published evidence is refused, even with its own digest",
              refused("plan", data=evidence, approve=sha256(evidence)))
    ctx.check("a changed plan is refused", refused("plan", data=data.replace(b'"keep"', b'"delete"', 1)))
    ctx.check("changed roots are refused", refused("roots", cfg=dict(cfg, archive=folder / "elsewhere")))
    ctx.check("a moved lease is refused", refused("roots", cfg=dict(cfg, lock=folder / "lock-elsewhere")))
    ctx.check("a new Electron process is refused", refused("processes", processes=seen + [[202, "2.0", "Electron"]]))
    ctx.check("a holder that went away is refused", refused("processes", processes=[]))
    ctx.check("a holder whose pid was reused is refused", refused("processes", processes=[[101, "9.0", "Electron"]]))
    ctx.check("an image mounted since planning is refused", refused("mounted", mounted=[dist / "loose.sparseimage"]))
    ctx.check("a file held open since planning is refused", refused("open", held=[dist / "loose.sparseimage"]))
    other = budget.Lease(cfg["lock"], "core:suite", POLICY)
    other.acquire(timeout=0)
    try:
        ctx.check("while another run holds the slot the gate refuses", refused("slot"))
    finally:
        other.release()
    extra = dist / "bundle.sparsebundle/token"  # a member of the bundle's own folder, whose times never count
    write(extra, b"new")
    ctx.check("a directory whose member set changed is refused", refused("changed"))
    extra.unlink()
    ctx.equal("the same members again pass", problems(), [])
    replacement = dist / "replacement"
    write(replacement, b"l" * 64)
    info = os.stat(dist / "loose.sparseimage")
    os.utime(replacement, ns=(info.st_atime_ns, info.st_mtime_ns))
    os.replace(replacement, dist / "loose.sparseimage")
    ctx.equal("a file replaced by one of the same size and time is refused",
              [p.split(":")[0] for p in problems()], ["changed"])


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
    for leftover images, and signs stage B ready only from a complete observation within H. A busy slot
    or a repository git cannot list is a blocker (review B9)."""
    folder, cfg = fake_host(base, "slot", env_root=True)
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    write(folder / "desktop/notes.md", b"an untracked file\n")
    write(folder / "desktop/out/report.txt", b"an ignored file\n")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")

    def run(cfg=cfg, token=None, policy=None, **kwargs):
        seen = []
        reads, observe = recording(cfg, seen, **kwargs)
        record = desktop.stage_a(CARD, cfg, policy or FAST, places, TOOLS.files, lock, ROOT, token=token, reads=reads,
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
    stray = folder / "desktop/stray.sparseimage"
    write(stray, b"x" * 64)
    receipt = run()[0]["desktop-slot-receipt.json"]
    ctx.equal("a sparseimage left untracked in a checkout is the only blocker",
              [receipt["stage_b"]["ready"], [b for b in receipt["stage_b"]["blockers"] if "stray.sparseimage" not in b]],
              [False, []])
    stray.unlink()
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
    green = stage(full + 2 ** 20, [["ci"], ["run", "build"]], {"ci": [["$npm_config_cache/_cacache/pkg", 1024]]})
    ctx.equal("npm ci then npm run build pass in one stage", green["status"], "green")
    ran = calls(record)
    ctx.equal("the stage runs the existing npm scripts in order", [c["args"] for c in ran], [["ci"], ["run", "build"]])
    ctx.check("npm runs in the Desktop checkout", all(Path(c["cwd"]).resolve() == repo.resolve() for c in ran))
    envs = [{key.upper(): value for key, value in c["env"].items()} for c in ran]
    names = ["npm_config_cache", "ELECTRON_CACHE", "ELECTRON_BUILDER_CACHE", "PLAYWRIGHT_BROWSERS_PATH", "TMPDIR",
             "electron_config_cache", "HOME", "XDG_CACHE_HOME"] + (["USERPROFILE", "LOCALAPPDATA", "APPDATA"]
                                                                  if os.name == "nt" else [])
    for name in names:
        ctx.check(f"npm gets {name} inside the env root",
                  bool(envs) and all(inside(env.get(name.upper(), "/"), cfg["env_root"]) for env in envs))
    # Where the pinned tools write when npm runs them, by their sources at the versions package-lock.json pins.
    for env in envs:
        user = Path(env["USERPROFILE" if os.name == "nt" else "HOME"])
        cache = {"macos": user / "Library/Caches", "linux": Path(env.get("XDG_CACHE_HOME", user / ".cache"))}.get(
            budget.platform_name(), Path(env.get("LOCALAPPDATA", user)))
        routed = {"electron install.js:46 electron_config_cache": env["ELECTRON_CONFIG_CACHE"],
                  "@electron/get Cache.js default (env-paths electron cache)": cache / "electron",
                  "@electron/rebuild constants.js:3 ~/.electron-gyp": user / ".electron-gyp",
                  "@electron/rebuild rebuild.js:48 ~/.electron-rebuild-cache": user / ".electron-rebuild-cache",
                  "node-gyp bin/node-gyp.js:25 devDir (env-paths node-gyp cache)": cache / "node-gyp",
                  "electron-builder electronGet.js:39 ELECTRON_BUILDER_CACHE": env["ELECTRON_BUILDER_CACHE"]}
        ctx.equal("every place the pinned Electron tools write lies in the env root before npm runs",
                  [name for name, path in routed.items() if not inside(path, cfg["env_root"])], [])
        break
    for platform, needed in (("windows", ("USERPROFILE", "LOCALAPPDATA", "APPDATA")), ("linux", ("HOME", "XDG_CACHE_HOME"))):
        child, problems = desktop.child_env(FAST, cfg, platform=platform)
        ctx.check(f"on {platform} the stage gives npm {', '.join(needed)} inside the env root",
                  not problems and all(inside(child.get(n) or child.get(n.upper()) or "/", cfg["env_root"]) for n in needed))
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
sys.exit(3)
"""


def fake_python(folder, name):
    """An executable named name in folder that answers a version query and records any other run."""
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name
    path.write_text(f"#!{sys.executable} -I\n" + FAKE_PYTHON, encoding="utf-8")
    path.chmod(0o755)
    return path


@k00
def wrapper_lock(ctx, base):
    """The wrapper reaches yuki-core's tools only through the lock: a carried copy in YUKI_CORE_TOOLS_DIR is
    verified again, a changed byte is refused before any check runs, and no other variable names a tool
    source. It runs the case on Python 3.12 or later, isolated, records where its source came from, and
    claims a new attempt directory exactly once (review B11, B12, B14, S1, S2; coordinator's hjw
    directive)."""
    node = os.environ.get("YUKI_V4_NODE") or shutil.which("node")
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    tool_vars = ("YUKI_CORE_TOOLS_DIR", "YUKI_V4_CORE_TOOLS", "YUKI_V4_LEASE", "PYTHONPATH", "PYTHONHOME",
                 "YUKI_SOURCE_SNAPSHOT_SHA256", *GIT_LOCATORS)

    def wrapper(*args, script=ROOT / "build-tools/check-v41.mjs", cwd=ROOT, wait=True, **env):
        """The wrapper run with env changed: a value None takes that variable away."""
        clean = {k: v for k, v in os.environ.items() if k.upper() not in tool_vars}
        clean[PROBE] = "1"
        for name, value in env.items():
            if value is None:
                clean.pop(name, None)
            else:
                clean[name] = str(value)
        command = [node, str(script), *map(str, args)]
        if not wait:
            return subprocess.Popen(command, cwd=cwd, env=clean, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        return subprocess.run(command, cwd=cwd, env=clean, capture_output=True, text=True, timeout=300)

    def manifest(out):
        try:
            return json.loads((out / "manifest.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}
    copy = base / "tools"
    made = wrapper("--materialize", copy)
    ctx.equal("--materialize writes the locked files", made.returncode, 0)
    ctx.check("each materialized file has its locked digest",
              all((copy / p).is_file() and sha256((copy / p).read_bytes()) == d for p, d in lock["files"].items()))
    ctx.equal("a carried copy in YUKI_CORE_TOOLS_DIR is verified again against the lock",
              wrapper("--materialize", base / "again", YUKI_CORE_TOOLS_DIR=copy).returncode, 0)
    tampered = base / "tampered"
    shutil.copytree(copy, tampered)
    with open(tampered / "ci/v4/budget.py", "ab") as handle:
        handle.write(b"\n# changed\n")
    refused = wrapper("--materialize", base / "refused", YUKI_CORE_TOOLS_DIR=tampered)
    ctx.check("a changed byte is refused by name",
              refused.returncode == 1 and "ci/v4/budget.py" in refused.stderr and "SHA-256" in refused.stderr)
    ctx.check("a refused copy is never written", not (base / "refused").exists())
    legacy = wrapper("--materialize", base / "legacy", YUKI_V4_CORE_TOOLS=tampered)
    ctx.check("YUKI_V4_CORE_TOOLS names no tool source: the lock's commit in yuki-core does",
              legacy.returncode == 0 and all(sha256((base / "legacy" / p).read_bytes()) == d
                                             for p, d in lock["files"].items() if (base / "legacy" / p).is_file()))
    attempt = base / "attempt"
    wrapper(CARD, "--out", attempt, YUKI_CORE_TOOLS_DIR=tampered)
    ran = manifest(attempt)
    ctx.check("a card run on changed tools fails before any check runs",
              "ci/v4/budget.py" in (ran.get("failure") or "") and ran.get("assertions", {}).get("total") == 0)
    again = wrapper(CARD, "--out", attempt, YUKI_CORE_TOOLS_DIR=copy)
    ctx.check("an existing attempt directory is never reused", again.returncode == 2 and manifest(attempt) == ran)
    inherited = wrapper("toString", "--out", base / "inherited")
    ctx.check("only a card the wrapper defines runs, never an inherited property",
              inherited.returncode == 2 and not (base / "inherited").exists())
    if os.name == "nt":
        return  # the checks below start fake Pythons and copies of the wrapper as POSIX executables

    # A fake Python records how the wrapper starts the case, so nothing below runs the real case.
    record = base / "python-record.jsonl"
    fakes = base / "fake-python"
    chosen = fake_python(fakes, "python-chosen")
    path_python = fake_python(fakes / "on-path", "python3.12")
    old = fake_python(fakes, "python-old")
    spec = json.dumps({"record": str(record)})
    wrapper(CARD, "--out", base / "isolated", YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec,
            PYTHONPATH=base / "pythonpath", PYTHONHOME=base / "nowhere", GIT_DIR=base / "nowhere.git")
    runs = calls(record)
    first = runs[0] if runs else {"argv": [], "env": {}}
    ctx.check("YUKI_V4_PYTHON is the case's Python when set", runs and Path(first["python"]) == chosen)
    ctx.check("the case runs isolated, without PYTHONPATH, PYTHONHOME or a caller's GIT_DIR",
              "-I" in first["argv"] and not {"PYTHONPATH", "PYTHONHOME", "GIT_DIR"} & set(first["env"]))
    record.unlink(missing_ok=True)
    wrapper(CARD, "--out", base / "on-path", FAKE_PYTHON=spec, YUKI_V4_PYTHON=None,
            PATH=str(fakes / "on-path") + os.pathsep + os.environ.get("PATH", ""))
    runs = calls(record)
    ctx.check("without YUKI_V4_PYTHON the wrapper runs python3.12", runs and Path(runs[0]["python"]) == path_python)
    record.unlink(missing_ok=True)
    too_old = wrapper(CARD, "--out", base / "old", YUKI_V4_PYTHON=old, FAKE_PYTHON=json.dumps({"record": str(record),
                                                                                              "version": "3.9"}))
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
    wrapper(CARD, "--out", base / "untracked", script=script, cwd=repo, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec,
            GIT_DIR=other / ".git")
    source = manifest(base / "untracked").get("source") or {}
    ctx.equal("an untracked file makes the source dirty even where git hides untracked files, and a caller's "
              "GIT_DIR never names the source", [source.get("dirty"), source.get("commit")],
              [True, git(repo, "rev-parse", "HEAD")])
    bare = base / "bare-copy"
    script = checkout(bare)
    ran = wrapper(CARD, "--out", base / "bare-out", script=script, cwd=bare, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec)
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
    wrapper(CARD, "--out", base / "snap-out", script=script, cwd=snapshot, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec,
            YUKI_SOURCE_SNAPSHOT_SHA256="ab" * 32)
    ctx.equal("a snapshot's source record is verified and recorded",
              {k: (manifest(base / "snap-out").get("source") or {}).get(k)
               for k in ("kind", "commit", "dirty", "tree_sha256", "snapshot_sha256")},
              {"kind": "snapshot", "commit": "c" * 40, "dirty": False, "tree_sha256": tree_digest,
               "snapshot_sha256": "ab" * 32})
    ctx.check("a verified snapshot runs the case", len(calls(record)) == 1)
    write(snapshot / "README.md", b"changed\n")
    record.unlink(missing_ok=True)
    changed = wrapper(CARD, "--out", base / "snap-changed", script=script, cwd=snapshot, YUKI_V4_PYTHON=chosen,
                      FAKE_PYTHON=spec, YUKI_SOURCE_SNAPSHOT_SHA256="ab" * 32)
    ctx.check("a snapshot file that does not match its record refuses the run before the case",
              changed.returncode != 0 and calls(record) == []
              and "README.md" in (manifest(base / "snap-changed").get("failure") or ""))
    record.unlink(missing_ok=True)
    racers = [wrapper(CARD, "--out", base / "raced", wait=False, YUKI_V4_PYTHON=chosen, FAKE_PYTHON=spec)
              for _ in range(6)]
    codes = sorted(p.wait(timeout=300) for p in racers)
    for process in racers:
        process.stdout.close()
        process.stderr.close()
    ctx.check("of six runs racing for one attempt directory exactly one claims it",
              len(calls(record)) == 1 and codes.count(2) == 5)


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
    global TOOLS, budget, inventory, desktop, POLICY, FAST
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
        budget, inventory = TOOLS.budget, TOOLS.inventory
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
    (args.out / "case-result.json").write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n",
                                               encoding="utf-8")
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
    before = generation(cfg["lock"])
    gaps = os.environ.get("YUKI_V4_ACCEPTED_GAPS")  # an operator's accepted open-file probe gaps, as clean.py takes
    record = desktop.stage_a(CARD, cfg, policy, places, TOOLS.files, lock, ROOT, token=os.environ.get("YUKI_V4_LEASE"),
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
    receipt = json.loads(texts["desktop-slot-receipt.json"])
    after = generation(cfg["lock"])
    reader = budget.Lease(cfg["lock"], "reader", policy)
    mine = [n for n in range(before + 1, after + 1) if (reader._generation(n)[1] or {}).get("owner") == desktop.OWNER]
    if repo:
        baseline = json.loads(texts["desktop-baseline-lock.json"])
        ctx.equal("the Desktop main checkout is clean and at the pinned main",
                  [baseline["alignment"]["action"], baseline["alignment"]["head"]], ["aligned", pin["commit"]])
        ctx.check("the card branch starts from the pinned main", baseline["card_branch"]["base"] == pin["commit"])
        slot = receipt["slot"].get("slot")
        ctx.check("this run inventoried and measured inside the host's build slot and released it",
                  receipt["k16"]["observed"] and (slot == "inherited" and mine == [] or slot == "taken" and len(mine) == 1
                                                  and reader.judge(mine[0])[0] == "ended"),
                  {"slot": receipt["slot"], "generations": mine})
    else:
        ctx.check("a host without a Desktop checkout is not observed here and takes no slot",
                  not receipt["k16"]["observed"] and receipt["k16"]["host_total_bytes"] is None and mine == [])
    cold = json.loads(texts["desktop-cold-warm-build.json"])
    ctx.equal("the cold and warm build stays pending for stage B", cold["status"], "pending")
    print(json.dumps({"plan_sha256": sha256((out / "desktop-cleanup-plan.json").read_bytes()),
                      "totals": plan.get("totals"), "stage_b": receipt["stage_b"]}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
