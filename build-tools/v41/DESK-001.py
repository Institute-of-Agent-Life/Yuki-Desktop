"""DESK-001 stage A: align Yuki-Desktop to the official main, inventory its storage, plan a dry-run
cleanup and govern the build slot through yuki-core's K16 tools.

python build-tools/v41/DESK-001.py --core COPY --workspace DIR --out DIR

build-tools/check-v41.mjs runs this with COPY, yuki-core's locked files it has verified, and
YUKI_V4_POLICY_PATH and YUKI_V4_ROOTS_PATH set to the copies in it. The K00 checks run first, on
fake inputs in a temporary folder. The host's own state then fills the named artifacts. Nothing is
deleted, nothing is built and this host's build slot is never taken."""

import argparse
import getpass
import hashlib
import importlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
CARD = "DESK-001"
LOCK = ROOT / "ci/v4/core-tools.lock.json"
ARTIFACTS = ("desktop-baseline-lock.json", "desktop-inventory-before-after.json", "desktop-cleanup-plan.json",
             "desktop-protected-evidence-index.json", "desktop-slot-receipt.json", "desktop-cold-warm-build.json")
CHECKS = []
budget = inventory = desktop = None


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
    done = subprocess.run(["git", "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
                           "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", "-c", "core.autocrlf=false",
                           *args], cwd=cwd, check=True, capture_output=True, text=True)
    return done.stdout.strip()


def commit(repo, name, text):
    (repo / name).write_text(text, encoding="utf-8")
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


def fake_host(base, name, repos=("desktop",)):
    """A host of its own under base/name: a controlled root, an env root, a lock and git repositories
    that ignore dist/, out/ and docs/local/. Its lock lies outside its controlled root, so a lease's
    files never count in its total."""
    folder = base / name
    (folder / "controlled").mkdir(parents=True)
    for repo in repos:
        (folder / repo).mkdir()
        git(folder / repo, "init", "-q")
        (folder / repo / ".gitignore").write_text("dist/\nout/\ndocs/local/\n", encoding="utf-8")
        git(folder / repo, "add", ".gitignore")
        git(folder / repo, "commit", "-q", "-m", "ignore")
    roots = {"format": 1, "hosts": {name: {
        "platforms": {"any": {"controlled_root": "{workspace}/controlled", "env_root": "{workspace}/env"}},
        "repos": {repo: "{workspace}/" + repo for repo in repos}, "protected": [], "toolchains": [],
        "archive": "{workspace}/archive", "lock": "{workspace}/lock"}}}
    return folder, budget.host(roots, name, folder)


def fake_probe(held=()):
    """An open-file probe that sees every process and finds a fake Electron holding the paths in held."""
    held = {str(Path(p)) for p in held}

    def probe(paths):
        return {"held": {p: ["Electron"] for p in paths if str(Path(p)) in held}, "complete": True, "gaps": [],
                "failures": [], "method": "fake", "scope": "fake"}
    return probe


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
def dry_run_plan(ctx, base):
    """The plan keeps a mounted image, a file Electron holds, a unique trace, a dead Release download,
    product data, local originals and evidence, and deletes nothing while it plans."""
    folder, cfg = fake_host(base, "plan")
    repo, home, tmp = folder / "desktop", folder / "home", folder / "tmp"
    dist, gone = repo / "dist", folder / "archive/0123456789abcdef/Yuki-Desktop"
    source = git(repo, "rev-parse", "--short=7", "HEAD")
    for path, data in {
        dist / "mounted.sparseimage": b"m" * 64,
        dist / f"held-{source}.zip": b"h" * 64,
        dist / "named.sparseimage": b"n" * 64,
        dist / "loose.sparseimage": b"l" * 64,
        dist / "named-def5678.zip": b"z" * 64,
        dist / f"loose-{source}.zip": b"y" * 64,
        dist / "orphan-feedbee.zip": b"o" * 64,
        repo / "docs/local/progress.md": "映像保存在dist/named.sparseimage後，named-def5678.zip的雜湊已核對\n".encode(),
        home / ".electron-gyp/42.11.15/include/node.h": b"h",
        home / ".npm/_cacache/index-v5/00": b"i",
        home / "Library/Application Support/yuki-desktop/desktop.sqlite3": b"s",
        home / "Library/Caches/yuki-desktop-updater/pending/Yuki-live.zip": b"live",
        home / "Library/Caches/yuki-desktop-updater/pending/Yuki-dead.zip": b"dead",
        tmp / "yuki-desktop-e2e/run/trace.zip": b"t",
        gone / "docs/evidence/receipt.json": b'{"package": "kept-9cb1089.zip"}',
        gone / "dist/kept-9cb1089.zip": b"k" * 64,
        gone / "dist/old-hfs.sparseimage": b"o" * 64,
    }.items():
        write(path, data)
    before = tree(folder)
    places = desktop.places(folder, home=home, tmp=tmp)
    facts = {"mounted": [dist / "mounted.sparseimage"], "probe": fake_probe([dist / f"held-{source}.zip"]),
             "releases": lambda: {sha256(b"live"): "Yuki-live.zip"}, "processes": []}
    plan = desktop.plan(cfg, "macos", places, facts)
    actions = {a["path"]: a for a in plan["actions"]}
    expected = {
        "{workspace}/desktop/dist/mounted.sparseimage": ("keep", "mounted"),
        f"{{workspace}}/desktop/dist/held-{source}.zip": ("keep", "in_use"),
        "{workspace}/desktop/dist/named.sparseimage": ("review", "named-by-receipt"),
        "{workspace}/desktop/dist/loose.sparseimage": ("delete", "unmounted-image"),
        "{workspace}/desktop/dist/named-def5678.zip": ("keep", "named-by-receipt"),
        f"{{workspace}}/desktop/dist/loose-{source}.zip": ("delete", "candidate-package"),
        "{workspace}/desktop/dist/orphan-feedbee.zip": ("review", "source-unknown"),
        "{workspace}/desktop/docs": ("keep", "local-original"),  # git reports a folder holding only ignored files whole
        "{home}/.electron-gyp": ("delete", "escaped-cache"),
        "{home}/.npm": ("review", "shared-cache"),
        "{home}/Library/Application Support/yuki-desktop": ("keep", "product-data"),
        "{home}/Library/Caches/yuki-desktop-updater/pending/Yuki-live.zip": ("delete", "release-download"),
        "{home}/Library/Caches/yuki-desktop-updater/pending/Yuki-dead.zip": ("keep", "dead-release-download"),
        "{tmp}/yuki-desktop-e2e": ("keep", "unique-trace"),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/docs": ("keep", "evidence"),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/dist/kept-9cb1089.zip": ("keep", "named-by-receipt"),
        "{workspace}/archive/0123456789abcdef/Yuki-Desktop/dist/old-hfs.sparseimage": ("delete", "unmounted-image"),
    }
    for path, (action, reason) in expected.items():
        entry = actions.get(path) or {}
        ctx.equal(f"the plan's {action} of {path} for {reason}",
                  [entry.get("action"), reason in entry.get("reasons", [])], [action, True])
    ctx.equal("the plan is a dry run that deleted nothing", [plan.get("dry_run"), plan.get("deleted_bytes")], [True, 0])
    ctx.equal("planning changed no file", tree(folder), before)
    text = desktop.dump(plan).decode("utf-8")
    ctx.check("the plan names no host path", str(folder) not in text and str(Path.home()) not in text)


@k00
def apply_gate(ctx, base):
    """Applying refuses once the plan's bytes, the roots it scanned or the processes it saw have changed."""
    folder, cfg = fake_host(base, "gate")
    places = desktop.places(folder, home=folder / "home", tmp=folder / "tmp")
    seen = [[101, "1.000001", "Electron"]]
    plan = desktop.plan(cfg, "macos", places, {"mounted": [], "probe": fake_probe(), "releases": dict,
                                               "processes": seen})
    data, now = desktop.dump(plan), desktop.binding(cfg, "macos", places, seen)
    approve = sha256(data)
    ctx.equal("the approved plan passes while nothing changed", desktop.gate(data, approve, now), [])

    def refused(change, data=data, now=now):
        return [p.split(":")[0] for p in desktop.gate(data, approve, now)] == [change]
    ctx.check("a changed plan is refused", refused("plan", data=data.replace(b'"keep"', b'"delete"', 1)))
    moved = dict(cfg, archive=folder / "elsewhere")
    ctx.check("changed roots are refused", refused("roots", now=desktop.binding(moved, "macos", places, seen)))
    ctx.check("a new Electron process is refused",
              refused("processes", now=desktop.binding(cfg, "macos", places, seen + [[202, "2.0", "Electron"]])))
    ctx.check("a holder that went away is refused", refused("processes", now=desktop.binding(cfg, "macos", places, [])))
    ctx.check("a holder whose pid was reused is refused",
              refused("processes", now=desktop.binding(cfg, "macos", places, [[101, "9.0", "Electron"]])))


@k00
def host_slot(ctx, base):
    """The Desktop slot is this host's lock alone: another host's held lock never blocks it, and a
    second holder on this host waits."""
    _, mine = fake_host(base, "host-a")
    _, theirs = fake_host(base, "host-b")
    ctx.check("each host has a lock of its own", Path(mine["lock"]) != Path(theirs["lock"]))
    other = budget.Lease(theirs["lock"], "extensions", POLICY, theirs)
    other.acquire(timeout=0)
    try:
        slot = desktop.slot(mine, POLICY, "desktop:" + CARD)
        ctx.equal("the Desktop slot is this host's lock", Path(slot.directory), Path(mine["lock"]))
        slot.acquire(timeout=0)
        try:
            ctx.check("another host's held slot does not block this host", slot.held)
            second = desktop.slot(mine, POLICY, "desktop:second")
            ctx.rejects("a second holder on this host waits", budget.Busy, lambda: second.acquire(timeout=0))
        finally:
            slot.release()
    finally:
        other.release()


@k00
def build_stage(ctx, base):
    """A build stage composes npm scripts in the controlled environment; three repositories at H + 1
    byte, a cache that escapes, a mounted or leftover image or an escaping variable turn it red."""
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
        policy = dict(POLICY, hard_limit_bytes=h, warning_bytes=h)
        receipt = desktop.stage(CARD, cfg, policy, steps, cwd=repo, sites=sites, mounted=lambda: [],
                                env=env or npm_env(bin_folder, record, files))
        for path, _ in parts:
            path.unlink(missing_ok=True)
        return receipt

    over = stage(full - 1, [["run", "build"]], grow)
    ctx.equal("three repositories at H + 1 byte turn the stage red", over["status"], "red")
    ctx.equal("the peak is H + 1", over["record"]["peak_observed"], full)
    ctx.equal("exactly H stays green", stage(full, [["run", "build"]], grow)["status"], "green")

    record.unlink(missing_ok=True)
    green = stage(full + 2 ** 20, [["ci"], ["run", "build"]], {"ci": [["$npm_config_cache/_cacache/pkg", 1024]]})
    ctx.equal("npm ci then npm run build pass in one stage", green["status"], "green")
    ran = calls(record)
    ctx.equal("the stage runs the existing npm scripts in order", [c["args"] for c in ran], [["ci"], ["run", "build"]])
    ctx.check("npm runs in the Desktop checkout", all(Path(c["cwd"]).resolve() == repo.resolve() for c in ran))
    envs = [{key.upper(): value for key, value in c["env"].items()} for c in ran]
    for name in ("npm_config_cache", "ELECTRON_CACHE", "ELECTRON_BUILDER_CACHE", "PLAYWRIGHT_BROWSERS_PATH", "TMPDIR"):
        ctx.check(f"npm gets {name} inside the env root",
                  bool(envs) and all(inside(env.get(name.upper(), "/"), cfg["env_root"]) for env in envs))

    record.unlink(missing_ok=True)
    escaped = stage(full + 2 ** 20, [["ci"]], {}, env={**npm_env(bin_folder, record, {}),
                                                     "ELECTRON_CACHE": str(base / "outside")})
    ctx.check("an Electron cache variable outside the env root turns the stage red",
              escaped["status"] == "red" and any("ELECTRON_CACHE" in p for p in escaped["problems"]))
    ctx.equal("a stage with an escaping variable never runs npm", calls(record), [])

    gyp = {"ci": [[str(home / ".electron-gyp/42.11.15/include/node.h"), 16]]}
    written = stage(full + 2 ** 20, [["ci"]], gyp)
    ctx.check("a write to the default Electron headers cache turns the stage red",
              written["status"] == "red" and any("electron-gyp" in p for p in written["problems"]))

    image = {"run build": [[str(repo / "dist/staging-hfs.sparseimage"), 64]]}
    left = stage(full + 2 ** 20, [["run", "build"]], image)
    ctx.check("a sparseimage left in the Desktop checkout turns the stage red",
              left["status"] == "red" and any("sparseimage" in p for p in left["problems"]))
    shutil.rmtree(repo / "dist")
    mounted = desktop.stage(CARD, cfg, dict(POLICY, hard_limit_bytes=full + 2 ** 20), [["ci"]], cwd=repo,
                            sites=sites, mounted=lambda: [Path(cfg["env_root"]) / "tmp/build.sparseimage"],
                            env=npm_env(bin_folder, record, {}))
    ctx.check("an image still mounted after the stage turns it red",
              mounted["status"] == "red" and any("mounted" in p for p in mounted["problems"]))


@k00
def wrapper_lock(ctx, base):
    """The wrapper reads yuki-core's tools only through the lock: a copy for a snapshot is verified again,
    a changed byte is refused before the case runs, and an attempt directory is never reused."""
    node = os.environ.get("YUKI_V4_NODE") or shutil.which("node")
    lock = json.loads(LOCK.read_text(encoding="utf-8"))

    def wrapper(*args, tools=None):
        env = {k: v for k, v in os.environ.items() if k != "YUKI_V4_CORE_TOOLS"}
        if tools:
            env["YUKI_V4_CORE_TOOLS"] = str(tools)
        return subprocess.run([node, "build-tools/check-v41.mjs", *map(str, args)], cwd=ROOT, env=env,
                              capture_output=True, text=True)
    copy = base / "tools"
    made = wrapper("--materialize", copy, tools=os.environ.get("YUKI_V4_CORE_TOOLS"))
    ctx.equal("--materialize writes the locked files", made.returncode, 0)
    ctx.check("each materialized file has its locked digest",
              all((copy / p).is_file() and sha256((copy / p).read_bytes()) == d for p, d in lock["files"].items()))
    ctx.equal("a snapshot's copy is verified again against the lock",
              wrapper("--materialize", base / "again", tools=copy).returncode, 0)
    tampered = base / "tampered"
    shutil.copytree(copy, tampered)
    with open(tampered / "ci/v4/budget.py", "ab") as handle:
        handle.write(b"\n# changed\n")
    refused = wrapper("--materialize", base / "refused", tools=tampered)
    ctx.check("a changed byte is refused by name",
              refused.returncode == 1 and "ci/v4/budget.py" in refused.stderr and "SHA-256" in refused.stderr)
    ctx.check("a refused copy is never written", not (base / "refused").exists())
    attempt = base / "attempt"
    run = wrapper(CARD, "--out", attempt, tools=tampered)
    manifest = json.loads((attempt / "manifest.json").read_text(encoding="utf-8")) if run.returncode == 1 else {}
    ctx.check("a card run on changed tools fails before its case runs",
              "ci/v4/budget.py" in (manifest.get("failure") or "") and not (attempt / "case-result.json").exists())
    again = wrapper(CARD, "--out", attempt, tools=copy)
    ctx.check("an existing attempt directory is never reused",
              again.returncode == 2 and json.loads((attempt / "manifest.json").read_text(encoding="utf-8")) == manifest)


def run_checks(ctx, base):
    for test in CHECKS:
        folder = base / test.__name__
        folder.mkdir()
        try:
            test(ctx, folder)
        except Exception as error:
            ctx.check(f"{test.__name__} ran", False, f"{type(error).__name__}: {error}")
            traceback.print_exc()


POLICY = None


def main():
    global budget, inventory, desktop, POLICY
    parser = argparse.ArgumentParser()
    parser.add_argument("--core", type=Path, required=True)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    ctx = Context()
    result = {"assertions": ctx.assertions, "failure": None}
    try:
        if sys.version_info[:2] != (3, 12):
            raise RuntimeError("Python 3.12 required")
        sys.path[:0] = [str(args.core / "ci/v4"), str(ROOT / "build-tools/v41")]
        budget, inventory = importlib.import_module("budget"), importlib.import_module("inventory")
        POLICY = budget.load_policy()
        try:
            desktop = importlib.import_module("desktop")
        except ImportError as error:
            ctx.check("build-tools/v41/desktop.py loads", False, str(error))
        with tempfile.TemporaryDirectory(prefix="desk-") as base:
            run_checks(ctx, Path(base).resolve())
        if desktop:
            artifacts(ctx, args.out, args.core, args.workspace.resolve())
        failed = [a["name"] for a in ctx.assertions if not a["passed"]]
        if failed:
            result["failure"] = f"{len(failed)} of {len(ctx.assertions)} checks failed, first: {failed[0]}"
    except Exception as error:
        result["failure"] = f"{type(error).__name__}: {error}"
        traceback.print_exc()
    (args.out / "case-result.json").write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n",
                                               encoding="utf-8")
    return 1 if result["failure"] else 0


def artifacts(ctx, out, core, workspace):
    """The named artifacts from this host's own state, then checks of what they say."""
    ctx.group = "artifact"
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    for name, path in (("YUKI_V4_POLICY_PATH", "ci/v4/budget-policy.json"), ("YUKI_V4_ROOTS_PATH", "ci/v4/roots.json")):
        given = Path(os.environ.get(name, ""))
        ctx.check(f"{name} names the verified copy", given.resolve() == (core / path).resolve()
                  and sha256(given.read_bytes()) == lock["files"][path])
    policy, roots = budget.load_policy(), budget.load_roots()
    cfg = budget.host(roots, None, workspace)
    places = desktop.places(workspace)
    pin = json.loads((core / desktop.INTEGRATION).read_text(encoding="utf-8"))["repositories"]["desktop"]
    repo = cfg["repos"].get("desktop")
    generation = budget.Lease(cfg["lock"], "reader", policy).current() if Path(cfg["lock"]).is_dir() else -1
    gaps = os.environ.get("YUKI_V4_ACCEPTED_GAPS")  # an operator's accepted open-file probe gaps, as clean.py takes
    record = desktop.stage_a(CARD, cfg, policy, places, core, lock, ROOT,
                             accepted=json.loads(Path(gaps).read_text(encoding="utf-8")) if gaps else None)
    for name in ARTIFACTS:
        data = record[name] if isinstance(record[name], bytes) else desktop.dump(record[name])
        (out / name).write_bytes(data)
    texts = {name: (out / name).read_text(encoding="utf-8") for name in ARTIFACTS}
    private = [str(workspace), str(Path.home()), getpass.getuser()]
    ctx.equal("no artifact names a host path or the login name",
              [name for name, text in texts.items() if any(p in text for p in private)], [])
    plan = json.loads(texts["desktop-cleanup-plan.json"])
    ctx.equal("the cleanup plan is a dry run that deleted nothing", [plan["dry_run"], plan["deleted_bytes"]], [True, 0])
    ctx.equal("no protected item is planned for deletion",
              [a["path"] for a in plan["actions"]
               if a["action"] not in ("keep", "review") and set(a["reasons"]) & desktop.PROTECTED], [])
    missing = [a["path"] for a in plan["actions"] if "absent" not in a["reasons"] and not all(
        os.path.lexists(path) for path in ([desktop.expand(a["path"], places).parent / m for m in a["members"]]
                                           if a.get("members") else [desktop.expand(a["path"], places)]))]
    ctx.equal("every planned path still exists after the run", missing, [])
    baseline = json.loads(texts["desktop-baseline-lock.json"])
    if repo:
        ctx.equal("the Desktop main checkout is clean and at the pinned main",
                  [baseline["alignment"]["action"], baseline["alignment"]["head"]], ["aligned", pin["commit"]])
        ctx.check("the card branch starts from the pinned main", baseline["card_branch"]["base"] == pin["commit"])
    after = budget.Lease(cfg["lock"], "reader", policy)
    taken = [n for n in range(generation + 1, after.current() + 1)
             if ((after._generation(n)[1] or {}).get("owner") or "").startswith("desktop:")]
    ctx.equal("this run never took the host's build slot", taken, [])
    cold = json.loads(texts["desktop-cold-warm-build.json"])
    ctx.equal("the cold and warm build stays pending for stage B", cold["status"], "pending")
    print(json.dumps({"plan_sha256": sha256((out / "desktop-cleanup-plan.json").read_bytes()),
                      "totals": plan["totals"]}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
