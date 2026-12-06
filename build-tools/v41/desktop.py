"""Yuki-Desktop's side of the v4.1 K16 capacity rules.

yuki-core's budget and inventory, which build-tools/check-v41.mjs materializes and verifies, measure
and classify. This module adds what only Desktop knows: whether the main checkout may fast-forward,
where Desktop, npm and Electron keep data outside the repositories, which build artifacts are
originals, the gate an approved cleanup passes right before it is applied, and the build stage that
runs the existing npm scripts in this host's slot. Planning reads; it never deletes or moves."""

import csv
import hashlib
import json
import os
import plistlib
import re
import subprocess
import tempfile
from pathlib import Path

import budget
import inventory

INTEGRATION = "docs/taskbook/v4.1/audit/desktop-integration-lock.json"
LEDGER = "docs/taskbook/v4.1/execution-ledger.json"

# Where Desktop, npm and Electron keep data outside the repositories: (name, rule, the controlled
# variable that moves it into the env root or None, path per platform, "*" for every platform).
# Electron names userData after productName when packaged and after package.json's name in development.
SITES = (
    ("product data", "protect", None,
     {"macos": "{home}/Library/Application Support/Yuki", "linux": "{home}/.config/Yuki", "windows": "{appdata}/Yuki"}),
    ("development product data", "protect", None,
     {"macos": "{home}/Library/Application Support/yuki-desktop", "linux": "{home}/.config/yuki-desktop",
      "windows": "{appdata}/yuki-desktop"}),
    ("update downloads", "refetch", None,
     {"macos": "{home}/Library/Caches/yuki-desktop-updater", "linux": "{home}/.cache/yuki-desktop-updater",
      "windows": "{localappdata}/yuki-desktop-updater"}),
    ("end-to-end traces", "unique", "YUKI_E2E_OUTPUT", {"*": "{tmp}/yuki-desktop-e2e"}),
    ("electron", "escape", "ELECTRON_CACHE",
     {"macos": "{home}/Library/Caches/electron", "linux": "{home}/.cache/electron",
      "windows": "{localappdata}/electron/Cache"}),
    ("electron-builder", "escape", "ELECTRON_BUILDER_CACHE",
     {"macos": "{home}/Library/Caches/electron-builder", "linux": "{home}/.cache/electron-builder",
      "windows": "{localappdata}/electron-builder/Cache"}),
    ("electron-gyp", "escape", None, {"*": "{home}/.electron-gyp"}),
    ("npm", "shared", "npm_config_cache",
     {"macos": "{home}/.npm", "linux": "{home}/.npm", "windows": "{localappdata}/npm-cache"}),
    ("playwright", "shared", "PLAYWRIGHT_BROWSERS_PATH",
     {"macos": "{home}/Library/Caches/ms-playwright", "linux": "{home}/.cache/ms-playwright",
      "windows": "{localappdata}/ms-playwright"}),
    ("node-gyp", "shared", None,
     {"macos": "{home}/Library/Caches/node-gyp", "linux": "{home}/.cache/node-gyp",
      "windows": "{localappdata}/node-gyp/Cache"}),
)
# What each site rule makes of what it finds: (kind, classification, reason).
SITE_UNITS = {"protect": ("product-data", "keep", "product-data"), "unique": ("trace", "keep", "unique-trace"),
              "escape": ("cache", "reclaimable", "escaped-cache"), "shared": ("cache", "needs_review", "shared-cache")}
IMAGES = {".sparseimage", ".sparsebundle", ".dmg"}
TEMPORARY_IMAGES = {".sparseimage", ".sparsebundle"}
PACKAGES = {".zip", ".exe", ".msi", ".appimage", ".deb", ".rpm", ".pkg", ".7z", ".gz", ".asar"}
UNPACKED = re.compile(r"^(mac|win|linux)(-[a-z0-9]+)*$|-unpacked$")
RECEIPTS = {".md", ".json", ".txt", ".tsv", ".csv", ".log", ".yml", ".yaml"}
# What the card's user report sized in the checkout, each measured again and traced to the round that took it.
REPORTED = ("dist", "docs/驗證證據", "docs/promo-video", ".cache/connector-runtime")
# Reasons that make an item an original this card protects; none of them is ever planned for deletion.
PROTECTED = {"local-original", "product-data", "evidence", "unique-trace", "dead-release-download",
             "named-by-receipt", "mounted", "in_use", "card-worktree"}
DESKTOP_PROCESS = re.compile(r"(?i)^(electron|electron helper.*|yuki|yuki helper.*|electron-builder|app-builder"
                             r"|hdiutil|diskimages-helper|diskimagesiod)(\.exe)?$")


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def file_sha256(path):
    with open(path, "rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def git(repo, *args):
    done = subprocess.run(["git", "--no-optional-locks", "-C", str(repo), *args], capture_output=True, text=True)
    return done.stdout.strip() if done.returncode == 0 else None


def alignment(repo, pin, branch="main"):
    """Whether repo's checkout may fast-forward to pin, origin/<branch> as last fetched: action is aligned,
    fast-forward or refuse, and each problem names its check. Nothing in repo changes."""
    head = git(repo, "rev-parse", "HEAD")
    origin = git(repo, "rev-parse", "--verify", "--quiet", f"refs/remotes/origin/{branch}")
    current = git(repo, "symbolic-ref", "--quiet", "--short", "HEAD")
    status = git(repo, "status", "--porcelain=v1", "--untracked-files=normal")
    problems = []

    def problem(check, detail):
        problems.append({"check": check, "detail": detail})
    if current != branch:
        problem("not-on-branch", f"HEAD is {current or 'detached'}, not {branch}")
    changes = (status or "").splitlines()
    tracked, untracked = [c for c in changes if not c.startswith("??")], [c for c in changes if c.startswith("??")]
    if status is None:
        problem("dirty", "git status failed")
    if tracked:
        problem("dirty", f"{len(tracked)} tracked changes, first {tracked[0][3:]}")
    if untracked:
        problem("untracked", f"{len(untracked)} untracked paths, first {untracked[0][3:]}")
    if git(repo, "cat-file", "-e", f"{pin}^{{commit}}") is None:
        problem("pin-missing", f"{pin} is not a commit here")
    if origin != pin:
        problem("stale-pin", f"origin/{branch} is {origin}, the lock pins {pin}: record the new commit and its "
                             "difference, then update the lock")
    own = (git(repo, "rev-list", "HEAD", "--not", "--remotes") or "").split()
    if own:
        problem("local-only", f"{len(own)} commits on no remote, first {own[0]}")
    if origin and git(repo, "merge-base", "--is-ancestor", "HEAD", origin) is None:
        problem("not-ancestor", f"HEAD {head} is not an ancestor of origin/{branch} {origin}")
    action = "refuse" if problems else "aligned" if head == pin else "fast-forward"
    return {"branch": current, "head": head, "origin": origin, "pin": pin, "action": action, "problems": problems}


def places(workspace, home=None, tmp=None, appdata=None, localappdata=None):
    """Each placeholder a Desktop path is written with, and the folder it stands for on this host."""
    home = Path(home or Path.home())
    return {"{workspace}": Path(workspace), "{home}": home, "{tmp}": Path(tmp or tempfile.gettempdir()),
            "{appdata}": Path(appdata or os.environ.get("APPDATA") or home / "AppData/Roaming"),
            "{localappdata}": Path(localappdata or os.environ.get("LOCALAPPDATA") or home / "AppData/Local")}


def ordered(places):
    """places as inventory.published() takes them: [(placeholder, path)], the most specific first."""
    return sorted(((mark, str(path)) for mark, path in places.items()), key=lambda item: len(item[1]), reverse=True)


def published(value, places):
    return inventory.published(value, ordered(places))


def expand(text, places):
    for mark, path in places.items():
        text = text.replace(mark, str(path))
    return Path(text)


def sites(platform, places):
    found = []
    for name, rule, variable, paths in SITES:
        template = paths.get(platform) or paths.get("*")
        if template:
            found.append({"name": name, "rule": rule, "variable": variable, "path": expand(template, places)})
    return found


def mentions(name, texts):
    """The receipts whose text names name as a whole file name. Only ASCII name characters bound it:
    receipts run a name straight into Chinese prose, as in 保存dist/x.zip後."""
    pattern = re.compile(r"(?<![A-Za-z0-9_.-])" + re.escape(name) + r"(?![A-Za-z0-9_.-])")
    return [where for where, text in texts if name in text and pattern.search(text)]


def receipt_texts(units):
    """(path, text) of every receipt-like file in the units kept as local originals or evidence."""
    texts = []
    for item in units:
        if not {"local-original", "evidence"} & set(item["reasons"]):
            continue
        top = Path(item["path"])
        for path in [top] if top.is_file() else sorted(top.rglob("*")):
            if path.suffix.lower() in RECEIPTS and path.is_file() and not path.name.startswith("._") \
                    and path.stat().st_size <= 32 * 2 ** 20:
                texts.append((str(path), path.read_text(encoding="utf-8", errors="replace")))
    return texts


def artifact(path, scope):
    """A build artifact of dist/, measured; artifact_rules() classifies it once every receipt is read."""
    suffix = path.suffix.lower()
    kind = "image" if suffix in IMAGES else "package" if suffix in PACKAGES or (
        path.is_dir() and UNPACKED.search(path.name)) else "other"
    return dict(inventory.unit(path, "desktop-" + kind, "needs_review", []), scope=scope, artifact=kind)


def artifact_rules(item, texts, mounted, repo):
    """A mounted image or one a receipt names stays; so does a package a receipt names by file name or
    digest, which is that receipt's only original. A package no receipt names goes only when the commit
    its name states is in repo, so it can be built again; an image no receipt names goes once unmounted."""
    path = Path(item["path"])
    named = mentions(path.name, texts)
    if item["artifact"] == "package" and path.is_file():
        item["sha256"] = file_sha256(path)
        named += [where for where, text in texts if item["sha256"] in text and where not in named]
    item["named_by"] = named
    if item["artifact"] == "image" and any(path.resolve() == Path(m).resolve() for m in mounted):
        verdict = ("keep", "mounted")
    elif item["artifact"] == "image":
        verdict = ("needs_review", "named-by-receipt") if named else ("reclaimable", "unmounted-image")
    elif item["artifact"] == "package":
        source = re.search(r"(?<![0-9a-f])[0-9a-f]{7,40}(?![0-9a-f])", path.name)
        item["source"] = source and repo and git(repo, "rev-parse", "--verify", "--quiet", source.group(0) + "^{commit}")
        verdict = ("keep", "named-by-receipt") if named else \
            ("reclaimable", "candidate-package") if item["source"] else ("needs_review", "source-unknown")
    else:
        verdict = ("needs_review", "unclassified-artifact")
    if verdict[0] == "keep" or not item["reasons"]:  # what measuring found (unreadable, links) holds it for review
        item["classification"] = verdict[0]
    item["reasons"].insert(0, verdict[1])


def checkout_units(repo, own, probe, accepted):
    """The Desktop checkout as yuki-core's inventory scans it, with dist/ split into its artifacts, ignored
    files nobody can rebuild kept as local originals and the running card's worktree kept."""
    units = []
    for item in inventory.scan(inventory.repo_root(repo), probe, accepted):
        path = Path(item["path"])
        if path == Path(repo) / "dist" and path.is_dir():
            units += [artifact(child, "k16") for child in sorted(path.iterdir())]
            continue
        if item["kind"] == "worktree" and own and path.resolve() == Path(own).resolve():
            item.update(classification="keep", reasons=["card-worktree"] + item["reasons"])
        elif item["kind"] == "unknown" and "unrecognized" in item["reasons"]:
            item.update(classification="keep", reasons=["local-original"] + item["reasons"])
        units.append(dict(item, scope="checkout" if item["kind"] in ("git-metadata", "source") else "k16"))
    return units


def archive_units(archive):
    """What earlier approved rounds archived from Yuki-Desktop: dist/ as artifacts, the rest as evidence."""
    units = []
    for folder in sorted(Path(archive).glob("*/Yuki-Desktop")) if Path(archive).is_dir() else []:
        for child in sorted(folder.iterdir()):
            if child.name == "dist" and child.is_dir():
                units += [artifact(path, "archive") for path in sorted(child.iterdir())]
            elif not child.name.startswith("._"):
                units.append(dict(inventory.unit(child, "evidence", "keep", ["evidence"]), scope="archive"))
    return units


def site_units(site, releases):
    """A site outside the repositories. An update download goes only when a live Release asset has its
    digest, so it can be fetched again; any other is a dead download and may be the only copy."""
    path = site["path"]
    if not os.path.lexists(path):
        return []
    if site["rule"] != "refetch":
        kind, classification, reason = SITE_UNITS[site["rule"]]
        return [dict(inventory.unit(path, kind, classification, [reason]), scope="outside", site=site["name"])]
    units = []
    for file in sorted(p for p in path.rglob("*") if p.is_file()):
        if file.suffix.lower() in PACKAGES:
            live = file_sha256(file) in releases()
            verdict = ("reclaimable", "release-download") if live else ("keep", "dead-release-download")
        else:
            verdict = ("needs_review", "updater-metadata")
        units.append(dict(inventory.unit(file, "release-download", verdict[0], [verdict[1]]), scope="outside",
                          site=site["name"]))
    return units


def binding(cfg, platform, places, processes):
    """What an apply must find unchanged: the roots the plan scanned and the Desktop processes it saw."""
    scanned = {"repo": str(cfg["repos"].get("desktop")), "archive": str(cfg["archive"]),
               "controlled_root": str(cfg["controlled_root"]), "env_root": str(cfg["env_root"]),
               "protected": sorted(map(str, cfg["protected"])),
               "sites": [[s["name"], str(s["path"])] for s in sites(platform, places)]}
    return {"roots_sha256": sha256(json.dumps(scanned, sort_keys=True).encode()),
            "processes": sorted((list(p) for p in processes), key=lambda p: (p[0], str(p[1]), p[2]))}


def plan(cfg, platform, places, facts, own=None, accepted=None):
    """The dry-run cleanup plan of Desktop storage on this host, in yuki-core's plan format with host
    paths written through placeholders, plus the binding its apply gate rechecks. facts: mounted, the
    mounted disk images; probe, the open-file probe; releases(), live Release digests; processes, the
    Desktop processes now. Nothing is deleted, moved or written."""
    repo = cfg["repos"].get("desktop")
    units = checkout_units(repo, own, facts["probe"], accepted) if repo else []
    units += archive_units(cfg["archive"])
    for site in sites(platform, places):
        units += site_units(site, facts["releases"])
    texts = receipt_texts(units)
    for item in units:
        if "artifact" in item:
            artifact_rules(item, texts, facts["mounted"], repo)
    # The checkout's scan probed its own units; what this module added is probed here, the same way.
    inventory.mark_open([item for item in units if "open_probe" not in item], facts["probe"], accepted)
    units = [inventory.portable(item) for item in units]
    native = inventory.plan(units)
    for entry, item in zip(native["actions"], units):
        entry["scope"] = item["scope"]
        entry.update({key: item[key] for key in ("site", "sha256", "source", "named_by") if item.get(key)})
    return dict(published(native, places), evidence_only=True, card="DESK-001",
                binding=binding(cfg, platform, places, facts["processes"]))


def dump(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


def gate(data, approve, now):
    """Why an approved plan may not be applied now, [] when it may: its bytes are not the approved ones,
    or the roots it scanned or the Desktop processes it saw have changed since it was made."""
    problems = [] if sha256(data) == approve else ["plan: its SHA-256 is not the approved one"]
    try:
        bound = json.loads(data)["binding"]
    except (ValueError, KeyError, TypeError):
        return problems + ["plan: it carries no binding"]
    if bound.get("roots_sha256") != now["roots_sha256"]:
        problems.append("roots: the roots it scanned changed since planning")
    if bound.get("processes") != now["processes"]:
        problems.append(f"processes: Desktop processes were {bound.get('processes')} and are {now['processes']}")
    return problems


def mounted_images():
    """The backing files of every attached disk image; none off macOS."""
    if budget.platform_name() != "macos":
        return []
    listing = subprocess.run(["hdiutil", "info", "-plist"], capture_output=True, check=True).stdout
    return [Path(image["image-path"]) for image in plistlib.loads(listing).get("images", [])]


def processes():
    """[pid, start, executable name] of each Electron, Yuki, builder or disk-image process now."""
    if os.name == "nt":
        listing = subprocess.run(["tasklist", "/fo", "csv", "/nh"], capture_output=True, text=True, check=True).stdout
        rows = [(int(row[1]), row[0]) for row in csv.reader(listing.splitlines()) if len(row) > 1 and row[1].isdigit()]
    else:
        listing = subprocess.run(["ps", "-axo", "pid=,comm="], capture_output=True, text=True, check=True).stdout
        rows = [(int(pid), name) for pid, _, name in (line.strip().partition(" ") for line in listing.splitlines())
                if pid.isdigit()]
    found = [(pid, os.path.basename(name.strip())) for pid, name in rows]
    return sorted([pid, budget.process_start(pid), name] for pid, name in found if DESKTOP_PROCESS.match(name))


def release_digests(repository):
    """{sha256: asset name} of every asset of the repository's live Releases; {} when they cannot be read,
    so a download is then never taken for one that can be fetched again."""
    try:
        done = subprocess.run(["gh", "api", "--paginate", f"repos/{repository}/releases", "--jq",
                               ".[].assets[] | [.digest, .name] | @tsv"], capture_output=True, text=True)
    except OSError:
        return {}
    found = {}
    for line in done.stdout.splitlines() if done.returncode == 0 else []:
        digest, _, name = line.partition("\t")
        if digest.startswith("sha256:"):
            found[digest[len("sha256:"):]] = name
    return found


def host_facts(repository):
    """facts for plan() from this host; the Release list is read only when an update download is found."""
    cache = {}

    def releases():
        if "digests" not in cache:
            cache["digests"] = release_digests(repository)
        return cache["digests"]
    return {"mounted": mounted_images(), "probe": inventory.default_probe, "releases": releases,
            "processes": processes()}


def slot(cfg, policy, owner):
    """This host's build slot: a lease on the lock roots.json gives this host. Each host's lock is a
    directory of its own, so another host never contends for it."""
    return budget.Lease(cfg["lock"], owner, policy, cfg)


def fingerprint(path):
    if not os.path.lexists(path):
        return None
    measured = inventory.measure([path])
    return [measured["identity"], measured["logical"], measured["files"]]


def leftover_images(paths):
    """Temporary disk images below paths, links not followed."""
    found = []
    for top in map(Path, paths):
        if top.suffix.lower() in TEMPORARY_IMAGES and not inventory.is_link(top):
            found.append(top)
            continue
        for folder, dirs, files in os.walk(top):
            dirs[:] = [d for d in dirs if not inventory.is_link(Path(folder) / d)]
            found += [Path(folder) / name for name in files + dirs
                      if Path(name).suffix.lower() in TEMPORARY_IMAGES]
    return found


def stage(card, cfg, policy, steps, *, cwd, sites=(), env=None, measure=None, mounted=None, timeout=3600):
    """Run steps, npm argument lists such as ["ci"] and ["run", "build"], in order in cwd, in one K16
    stage holding this host's slot, and judge it. env adds variables for npm; every controlled variable
    must still resolve inside the env root, else npm never runs. The receipt is red when the stage fails
    or its record does not validate, a variable escapes, a cache site outside the roots changed, or a
    disk image is still mounted or was left in the checkout or the controlled root."""
    mounted, measure = mounted or mounted_images, measure or (lambda: budget.observe_host(cfg))
    steps_run = []
    with slot(cfg, policy, "desktop:" + card) as lease:
        controlled = {**budget.controlled_env(policy, cfg["controlled_root"], cfg["env_root"]),
                      **budget.toolchain_env(cfg)}
        names = {name.upper() for name in controlled}
        child = {**{k: v for k, v in os.environ.items() if k.upper() not in names}, **controlled, **(env or {})}
        required = policy["required_env"]
        if os.name == "nt":
            child, required = {k.upper(): v for k, v in child.items()}, sorted({n.upper() for n in required})
        escaped = budget.check_env(child, dict(policy, required_env=required), cfg["controlled_root"],
                                   cfg["env_root"])
        before = {site["name"]: fingerprint(site["path"]) for site in sites}

        def run():
            if escaped:
                raise RuntimeError("npm did not run: " + "; ".join(escaped))
            for step in steps:
                done = budget.execute(["npm", *step], cwd=cwd, env=child, capture_output=True, timeout=timeout)
                steps_run.append({"command": ["npm", *step], "exit_code": done.returncode})
                if done.returncode:
                    raise RuntimeError(f"npm {' '.join(step)} exited {done.returncode}: "
                                       + (done.stdout + done.stderr).decode("utf-8", "replace")[-500:])
        temporary = Path(child["TMPDIR"])
        record = budget.stage(cfg["name"] + ":" + card, run, measure, policy, reclaim=lease.reclaim, lease=lease,
                              cleanup=lambda: budget.empty(temporary))
    problems = list(record["problems"]) + budget.validate(record, policy) + escaped
    problems += [f"a cache escaped the controlled roots: {site['name']} at {site['path']} changed during the stage"
                 for site in sites if fingerprint(site["path"]) != before[site["name"]]]
    entries = inventory.status_entries(cwd, "--ignored=traditional", "--untracked-files=normal") or []
    left = leftover_images([Path(cwd) / rel.rstrip("/") for code, rel in entries if code in ("!!", "??")]
                           + [cfg["controlled_root"]])
    problems += [f"a sparseimage was left after the stage: {path}" for path in left]
    problems += [f"a disk image is still mounted after the stage: {path}" for path in mounted()]
    return {"status": "red" if problems or record["status"] != "pass" else "green", "problems": problems,
            "record": record, "steps": steps_run,
            "environment": {name: child.get(name.upper() if os.name == "nt" else name)
                            for name in policy["controlled_env"]}}


def moved(folder, checkout, relative=""):
    """(path in the checkout, archived path) of what a round moved: an archived folder the checkout still
    has is descended into, anything else is what the round took."""
    for child in sorted(Path(folder).iterdir()):
        name = f"{relative}/{child.name}" if relative else child.name
        if child.name.startswith("._"):
            continue
        if child.is_dir() and checkout and (Path(checkout) / name).is_dir():
            yield from moved(child, checkout, name)
        else:
            yield name, child


def measured(path):
    m = inventory.measure([path])
    return {"bytes": max(m["logical"], m["allocated"]), "files": m["files"]}


def history(ledger, cfg, repo):
    """CORE-060's approved cleanup rounds as the ledger records them, with what each moved out of the
    Desktop checkout and what that archive holds now."""
    rounds = []
    for witness in ledger["cards"]["CORE-060"]["witnesses"]:
        if witness.get("kind") != "approved-cleanup":
            continue
        folder = Path(cfg["archive"]) / witness["approved_plan_sha256"][:16] / "Yuki-Desktop"
        desktop = [{"was": str(Path(repo) / name) if repo else name, "archived_at": str(path), **measured(path)}
                   for name, path in (moved(folder, repo) if folder.is_dir() else [])]
        rounds.append({key: witness[key] for key in ("approved_plan_sha256", "k16_before", "k16_after",
                                                    "freed_bytes", "archive")} | {"desktop": desktop})
    return rounds


def package_tuple(action):
    """The source commit (None when it is no commit of the checkout) and OS a package's name states,
    beside its digest."""
    system = re.search(r"(?i)(?<![a-z])(mac|win|windows|linux)(?![a-z])", Path(action["path"]).name)
    return {"commit": action.get("source"), "os": system.group(1).lower() if system else None,
            "sha256": action.get("sha256")}


def stage_a(card, cfg, policy, places, core, lock, own, accepted=None):
    """Stage A's named artifacts from this host's state, every host path through a placeholder. Nothing
    is deleted, built or locked, and stage B's cold and warm build stays pending."""
    now, platform = budget.now(), budget.platform_name()
    pin = json.loads((Path(core) / INTEGRATION).read_text(encoding="utf-8"))["repositories"]["desktop"]
    ledger = json.loads((Path(core) / LEDGER).read_text(encoding="utf-8"))
    repo, own = cfg["repos"].get("desktop"), Path(own)
    facts = host_facts(pin["repository"])
    planned = plan(cfg, platform, places, facts, own=own, accepted=accepted)
    actions = planned["actions"]
    try:
        total, failure = budget.observe_host(cfg), None
    except OSError as error:
        total, failure = None, str(error)
    h, warn = policy["hard_limit_bytes"], policy["warning_bytes"]

    package = json.loads((own / "package.json").read_text(encoding="utf-8"))
    baseline = {
        "format": 1, "card": card, "observed_at": now, "host": cfg["name"], "repository": pin["repository"],
        "branch": pin.get("branch", "main"), "pin": pin["commit"],
        "pin_source": {"repo": lock["repo"], "commit": lock["commit"], "path": INTEGRATION,
                       "sha256": lock["files"][INTEGRATION]},
        "remote": "origin/main as last fetched into the main checkout; a remote that moved is a stale pin "
                  "to record and lock, never one to follow",
        "alignment": dict(alignment(repo, pin["commit"], pin.get("branch", "main")), checkout=str(repo)) if repo
        else {"action": None, "why": f"roots.json registers no Desktop checkout on host {cfg['name']}"},
        "card_branch": {"name": git(own, "symbolic-ref", "--quiet", "--short", "HEAD"),
                        "head": git(own, "rev-parse", "HEAD"), "base": git(own, "merge-base", "HEAD", pin["commit"])},
        "package": {"name": package["name"], "version": package["version"],
                    "package_lock_sha256": file_sha256(own / "package-lock.json")},
        "core_tools": {"repo": lock["repo"], "commit": lock["commit"], "files": lock["files"]},
        "forked_policy": "none: ci/v4/roots.json and ci/v4/budget-policy.json are read from yuki-core through "
                         "ci/v4/core-tools.lock.json, never copied into this repository",
    }

    rounds = history(ledger, cfg, repo)
    reported = [{"path": str(Path(repo) / name),
                 "now": measured(Path(repo) / name) if os.path.lexists(Path(repo) / name) else "absent",
                 "archived_in": [r["approved_plan_sha256"] for r in rounds for moved_item in r["desktop"]
                                 if moved_item["was"] == str(Path(repo) / name)]} for name in REPORTED] if repo else []
    scopes = {}
    for action in actions:
        scope = scopes.setdefault(action["scope"], {"units": 0, "bytes": 0, "delete": 0, "review": 0, "keep": 0})
        scope["units"] += 1
        scope["bytes"] += action["bytes"]
        scope["delete" if action["action"] not in ("keep", "review") else action["action"]] += action["bytes"]
    before_after = {
        "format": 1, "card": card, "host": cfg["name"], "measured_at": now,
        "scopes": {"checkout": "tracked source and .git, which K16 does not count",
                   "k16": "the Desktop checkout's ignored, untracked and linked-worktree paths, which K16 counts",
                   "outside": "Desktop, npm and Electron data outside the repositories, which K16 does not count",
                   "archive": "what earlier approved rounds archived from the Desktop checkout"},
        "k16_host_total": {"bytes": total, "failure": failure, "h_bytes": h, "warning_bytes": warn,
                           "method": "budget.observe_host: the controlled roots plus every ignored, untracked and "
                                     "linked-worktree path of the three repositories"},
        "before": scopes,
        "after": {"measured": None,
                  "why": "DESK-001 deletes nothing; until the operator applies an approved plan, after is the "
                         "dry-run plan's projection",
                  "projected_bytes": {name: s["bytes"] - s["delete"] for name, s in scopes.items()}},
        "units": [{key: action.get(key) for key in ("path", "scope", "kind", "action", "bytes", "reasons")}
                  for action in actions],
        "reported": {"report": "the card's user report: dist about 25 GB, docs evidence about 2.1 GB, "
                               ".cache/connector-runtime unsized",
                     "paths": reported},
        "history": {"source": {"repo": lock["repo"], "commit": lock["commit"], "path": LEDGER, "card": "CORE-060"},
                    "claim": "DESK-001 deleted none of this; the approved CORE-060 rounds archived and removed it",
                    "rounds": rounds},
    }

    index = {
        "format": 1, "card": card, "host": cfg["name"], "indexed_at": now,
        "rule": "Originals stay where they are. A digest here identifies an original; it never replaces one, "
                "and none of these can be fetched again by digest.",
        "items": [{key: action[key] for key in ("path", "scope", "kind", "action", "reasons", "bytes", "fingerprint")
                   if key in action}
                  | ({"package": package_tuple(action)} if action["kind"] == "desktop-package" else {})
                  | ({"named_by": action["named_by"]} if action.get("named_by") else {})
                  for action in actions if set(action["reasons"]) & PROTECTED],
    }

    hosts = budget.load_roots()["hosts"]
    env = {name: str(Path(cfg["env_root"]) / relative) for name, relative in policy["controlled_env"].items()}
    left = leftover_images([Path(repo) / rel.rstrip("/") for code, rel in
                            inventory.status_entries(repo, "--ignored=traditional", "--untracked-files=normal") or []
                            if code in ("!!", "??")] + [cfg["controlled_root"]]) if repo else []
    blockers = ([f"the host total could not be measured: {failure}"] if total is None else
                [f"over H: {total} > {h}"] if total > h else [])
    blockers += [f"a disk image is mounted: {p}" for p in facts["mounted"]]
    blockers += [f"a sparseimage is left: {p}" for p in left]
    blockers += budget.check_env(env, policy, cfg["controlled_root"], cfg["env_root"])
    receipt = {
        "format": 1, "card": card, "stage": "A", "host": cfg["name"], "observed_at": now,
        "slot": {"taken": False, "why": "stage A is a governance case and builds nothing", "lock": str(cfg["lock"]),
                 "every_host_lock": {name: str(budget.host({"hosts": hosts}, name, places["{workspace}"])["lock"])
                                     for name in hosts}},
        "k16": {"host_total_bytes": total, "h_bytes": h, "warning_bytes": warn,
                "over_h": total is not None and total > h, "over_warning": total is not None and total > warn},
        "environment": {"variables": env, "problems": budget.check_env(env, policy, cfg["controlled_root"],
                                                                       cfg["env_root"])},
        "outside_sites": [{"name": s["name"], "rule": s["rule"], "variable": s["variable"], "path": str(s["path"]),
                           "present": os.path.lexists(s["path"])} for s in sites(platform, places)],
        "mounted_images": [str(p) for p in facts["mounted"]], "leftover_images": [str(p) for p in left],
        "stage_b": {
            "ready": not blockers, "blockers": blockers,
            "waits_for": "the operator's word that this host's three repositories are within H",
            "notes": ([f"above the warning line ({total} > {warn}): the stage reclaims the controlled roots first"]
                      if total is not None and total > warn else [])
            + [f"{s['name']} ({s['path']}) has no controlled variable, so a build that writes there escapes; "
               "stage B watches it and turns red if it changes" for s in sites(platform, places)
               if s["rule"] in ("escape", "shared") and not s["variable"]],
        },
        "cold_warm_build": "pending until stage B: desktop-cold-warm-build.json",
    }

    cold_warm = {
        "format": 1, "card": card, "status": "pending", "stage": "B",
        "waits_for": "the operator's word that this host's three repositories are within H",
        "planned": [
            {"run": "cold", "commands": ["npm ci", "npm run build"],
             "caches": "the controlled npm, Electron and electron-builder caches emptied first"},
            {"run": "warm", "commands": ["npm ci", "npm run build"], "caches": "the cold run's caches, same lock"},
            {"run": "packaging probe", "commands": ["npm run package:dir"],
             "note": "one OS/arch, with hdiutil's staging image measured; full packages and E2E peaks stay "
                     "pending for DESK-005"},
        ],
        "measure": ["pre_stage", "post_stage", "peak_observed", "post_cleanup"],
    }
    return {"desktop-baseline-lock.json": published(baseline, places),
            "desktop-inventory-before-after.json": published(before_after, places),
            "desktop-cleanup-plan.json": planned,
            "desktop-protected-evidence-index.json": index,
            "desktop-slot-receipt.json": published(receipt, places),
            "desktop-cold-warm-build.json": cold_warm}
