"""Yuki-Desktop's side of the v4.1 K16 capacity rules.

yuki-core's budget and inventory, which build-tools/v41/core_tools.py loads from verified bytes, measure
and classify. This module adds what only Desktop knows: whether the main checkout may fast-forward,
where Desktop, npm and Electron keep data outside the repositories, which build artifacts are originals,
the gate an approved cleanup passes right before it is applied, and the build stage that runs the
existing npm scripts in this host's slot. Planning reads; it never deletes or moves.

Every path a plan names is found again by the bytes it records (path_hex, members_hex) through
located() and targets(), never by its display text."""

import codecs
import contextlib
import csv
import hashlib
import json
import os
import plistlib
import re
import stat
import subprocess
import tempfile
from pathlib import Path

import budget
import inventory

OWNER = "desktop:DESK-001"  # the name this card's runs hold the host's build slot under
INTEGRATION = "docs/taskbook/v4.1/audit/desktop-integration-lock.json"
LEDGER = "docs/taskbook/v4.1/execution-ledger.json"
OWN_PLAN = "build-tools/v41-cleanup-plan.json"  # this card's committed plan, which names every candidate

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
    ("electron", "escape", "electron_config_cache",
     {"macos": "{home}/Library/Caches/electron", "linux": "{home}/.cache/electron",
      "windows": "{localappdata}/electron/Cache"}),
    ("electron-builder", "escape", "ELECTRON_BUILDER_CACHE",
     {"macos": "{home}/Library/Caches/electron-builder", "linux": "{home}/.cache/electron-builder",
      "windows": "{localappdata}/electron-builder/Cache"}),
    ("electron-gyp", "escape", "HOME", {"*": "{home}/.electron-gyp"}),
    ("npm", "shared", "npm_config_cache",
     {"macos": "{home}/.npm", "linux": "{home}/.npm", "windows": "{localappdata}/npm-cache"}),
    ("playwright", "shared", "PLAYWRIGHT_BROWSERS_PATH",
     {"macos": "{home}/Library/Caches/ms-playwright", "linux": "{home}/.cache/ms-playwright",
      "windows": "{localappdata}/ms-playwright"}),
    ("node-gyp", "shared", "HOME",
     {"macos": "{home}/Library/Caches/node-gyp", "linux": "{home}/.cache/node-gyp",
      "windows": "{localappdata}/node-gyp/Cache"}),
)
# What each site rule makes of what it finds: (kind, classification, reason).
SITE_UNITS = {"protect": ("product-data", "keep", "product-data"), "unique": ("trace", "keep", "unique-trace"),
              "escape": ("cache", "reclaimable", "escaped-cache"), "shared": ("cache", "needs_review", "shared-cache")}
SCRATCH_IMAGES = {".sparseimage", ".sparsebundle"}  # hdiutil's working images; a .dmg is a product
IMAGES = SCRATCH_IMAGES | {".dmg"}
PACKAGES = {".zip", ".exe", ".msi", ".appimage", ".deb", ".rpm", ".pkg", ".7z", ".gz", ".asar"}
UNPACKED = re.compile(r"^(mac|win|linux)(-[a-z0-9]+)*$|-unpacked$")
RECEIPTS = {".md", ".json", ".txt", ".tsv", ".csv", ".log", ".yml", ".yaml"}
# Units whose files are build output, downloads, binaries or product data, never a receipt.
NOT_RECEIPTS = {"git-metadata", "source", "desktop-image", "desktop-package", "desktop-other", "release-download",
                "link", "build-output", "target", "appledouble", "product-data"}
# Recognized whole by Desktop's own rules, so the file-by-file check of what a deletion takes skips them.
RECOGNIZED = {"scratch-image", "release-asset"}
# What the card's user report sized in the checkout, each measured again and traced to the round that took it.
REPORTED = ("dist", "docs/驗證證據", "docs/promo-video", ".cache/connector-runtime")
# Reasons that make an item an original this card protects; none of them is ever planned for deletion.
PROTECTED = {"local-original", "product-data", "evidence", "unique-trace", "dead-release-download",
             "named-by-receipt", "mounted", "in_use", "card-worktree", "product-image", "release-unreadable",
             "release-asset-differs", "receipt-source-unread"}
DESKTOP_PROCESS = re.compile(r"(?i)^(electron|electron helper.*|yuki|yuki helper.*|electron-builder|app-builder"
                             r"|hdiutil|diskimages-helper|diskimagesiod)(\.exe)?$")
CHUNK = 1 << 20


def sha256(data):
    return hashlib.sha256(data).hexdigest()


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


def located(entry, places=None):
    """The path entry names, from the exact bytes its path_hex records when it has one, its placeholder
    filled in from places when it is published."""
    raw = bytes.fromhex(entry["path_hex"]) if entry.get("path_hex") else os.fsencode(entry["path"])
    for mark, path in (places or {}).items():
        if raw.startswith(mark.encode()):
            raw = os.fsencode(str(path)) + raw[len(mark):]
            break
    return Path(os.fsdecode(raw))


def targets(entry, places=None):
    """The exact paths an action or unit touches: its members by members_hex when it is a group."""
    base = located(entry, places)
    if not entry.get("members"):
        return [base]
    hexed = entry.get("members_hex") or [None] * len(entry["members"])
    return [base.parent / (os.fsdecode(bytes.fromhex(raw)) if raw else name)
            for name, raw in zip(entry["members"], hexed)]


def plain_dir(path):
    """Whether path is a directory itself, not a link or junction to one."""
    try:
        return stat.S_ISDIR(os.lstat(path).st_mode) and not inventory.is_link(Path(path))
    except OSError:
        return False


def shown(path):
    """A path as UTF-8 text for evidence, with escapes where its bytes are not UTF-8."""
    return os.fsencode(str(path)).decode("utf-8", errors="backslashreplace")


def sites(platform, places):
    found = []
    for name, rule, variable, paths in SITES:
        template = paths.get(platform) or paths.get("*")
        if template:
            found.append({"name": name, "rule": rule, "variable": variable, "path": expand(template, places)})
    return found


def link_unit(path, scope, **extra):
    """A link found where Desktop would look inside a folder: one unit, held for review whole, as the
    shared scanner holds a link. Nothing it points to is measured or planned."""
    return dict(inventory.unit(path, "link", "needs_review", ["link"] if path.exists() else ["broken_link"]),
                scope=scope, **extra)


def artifact(path, scope):
    """A build artifact of a dist/ folder, measured; classify() judges it once every receipt is read."""
    if inventory.is_link(path):
        return link_unit(path, scope)
    suffix = path.suffix.lower()
    kind = "image" if suffix in IMAGES else "package" if suffix in PACKAGES or (
        plain_dir(path) and UNPACKED.search(path.name)) else "other"
    return dict(inventory.unit(path, "desktop-" + kind, "needs_review", []), scope=scope, artifact=kind)


def digest_artifacts(units):
    """The SHA-256 of every package or .dmg that is one regular file, read through a handle that follows
    no link; why it could not be read when it could not."""
    for item in units:
        path = located(item)
        if item.get("artifact") not in ("package", "image") or (item["artifact"] == "image"
                                                                 and path.suffix.lower() in SCRATCH_IMAGES):
            continue
        try:
            if plain_dir(path):
                continue
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0))
            with os.fdopen(fd, "rb") as handle:
                item["sha256"] = hashlib.file_digest(handle, "sha256").hexdigest()
        except OSError as error:
            item["digest_error"] = f"{type(error).__name__}: {error.strerror or error}"


def receipt_sources(units, repo):
    """(every file that may be a receipt, each source that could not be listed whole): the Desktop
    checkout's tracked reports and each receipt-like file in a unit that is not build output, a download,
    a cache outside the repositories or product data. This card's own work is no receipt: neither its
    committed plan nor the worktree the card runs in, so no plan keeps what an earlier plan listed."""
    sources, unread = [], []

    def consider(path):
        try:
            regular = stat.S_ISREG(os.lstat(path).st_mode)
        except OSError:
            unread.append(shown(path))
            return
        if regular and path.suffix.lower() in RECEIPTS and not path.name.startswith("._"):
            sources.append(path)
    if repo:
        listed = subprocess.run(["git", "--no-optional-locks", "-C", str(repo), "ls-files", "-z"], capture_output=True)
        if listed.returncode:
            unread.append(shown(repo) + ": git ls-files failed")
        for name in filter(None, listed.stdout.split(b"\0")):
            if name == OWN_PLAN.encode():
                continue
            path = Path(repo) / os.fsdecode(name)
            if os.path.lexists(path):
                consider(path)
    for item in units:
        if item["kind"] in NOT_RECEIPTS or item["scope"] == "outside" and item["kind"] == "cache" \
                or "card-worktree" in item["reasons"]:
            continue
        for top in targets(item):
            if not os.path.lexists(top) or inventory.is_link(top):
                continue
            if not plain_dir(top):
                consider(top)
                continue
            for folder, dirs, files in os.walk(top, onerror=lambda error: unread.append(shown(error.filename))):
                dirs[:] = [d for d in dirs if d not in ("node_modules", ".git")]  # npm's and git's own trees
                for name in files:
                    consider(Path(folder) / name)
    return list(dict.fromkeys(sources)), unread


def name_pattern(names):
    """Any of names as a whole file name in prose: no name character runs into it, and a dot after it
    ends a sentence unless a name character follows, as in demo.zip.bak. Chinese text and punctuation
    bound it. At most one name can match at a place, so the longest is tried first."""
    names = sorted(names, key=len, reverse=True)
    return re.compile(r"(?<![A-Za-z0-9_.-])(" + "|".join(map(re.escape, names)) + r")(?![A-Za-z0-9_-]|\.[A-Za-z0-9_])")


DIGEST = re.compile(r"(?<![0-9A-Za-z])[0-9a-fA-F]{64}(?![0-9A-Za-z])")


def read_receipts(sources, names, digests):
    """{"names": {name: [source, ...]}, "digests": {sha256: [source, ...]}, "unread": [source, ...]}: which
    candidate file names and digests each source names, every source read whole in chunks as UTF-8."""
    found = {"names": {}, "digests": {}, "unread": []}
    patterns = [(name_pattern(names), found["names"], lambda text: text)] if names else []
    patterns.append((DIGEST, found["digests"], lambda text: text.lower() if text.lower() in digests else None))
    keep = max([64, *map(len, names)]) + 4  # text kept between chunks: a name and the characters around it

    def note(table, key, path):
        table.setdefault(key, [])
        if shown(path) not in table[key]:
            table[key].append(shown(path))
    for path in sources:
        try:
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0))
            with os.fdopen(fd, "rb") as handle:
                decoder, window, start = codecs.getincrementaldecoder("utf-8")("replace"), "", 0
                while True:
                    chunk = handle.read(CHUNK)
                    window += decoder.decode(chunk, final=not chunk)
                    # A match must see the characters after it, and before it unless it starts the file.
                    limit = len(window) if not chunk else len(window) - 2
                    for pattern, table, key in patterns:
                        for m in pattern.finditer(window):
                            if m.end() <= limit and (m.start() or not start) and key(m.group()):
                                note(table, key(m.group()), path)
                    if not chunk:
                        break
                    cut = max(0, len(window) - keep)
                    start, window = start + cut, window[cut:]
        except OSError:
            found["unread"].append(shown(path))
    return found


def classify(item, receipts, mounted, releases):
    """Judge one artifact once every receipt is read. A receipt source read only in part keeps every
    artifact. A mounted image or one a receipt names stays, and so does a package or .dmg a receipt
    names by file name or digest, which is that receipt's only original. An unnamed scratch image goes
    once unmounted. A package or .dmg goes only when a published Release asset states its SHA-256, the
    asset recorded beside it; a commit in its name is no evidence. releases() lists those assets."""
    path = located(item)
    named = receipts["names"].get(path.name, []) + receipts["digests"].get(item.get("sha256"), [])
    item["named_by"] = sorted(set(named))
    kind, scratch = item["artifact"], path.suffix.lower() in SCRATCH_IMAGES
    product = kind == "package" or kind == "image" and not scratch
    if kind == "image" and any(path.resolve() == Path(m).resolve() for m in mounted):
        verdict = ("keep", "mounted")
    elif receipts["unread"]:
        verdict = ("keep", "receipt-source-unread")
    elif named:
        verdict = ("needs_review", "named-by-receipt") if scratch else ("keep", "named-by-receipt")
    elif item.get("digest_error"):
        verdict = ("needs_review", "digest-unreadable")
    elif scratch:
        verdict = ("reclaimable", "scratch-image")
    elif product and item.get("sha256"):
        listed = releases()
        match = next((a for a in listed["assets"] if a.get("state") == "uploaded" and a.get("digest") == item["sha256"]),
                     None)
        if not listed["readable"]:
            verdict = ("keep", "release-unreadable")
        elif match:
            verdict = ("reclaimable", "release-asset")
            item["release"] = {key: match[key] for key in ("id", "name", "digest", "tag")}
        elif any(a.get("name") == path.name for a in listed["assets"]):
            verdict = ("keep", "release-asset-differs")
        elif item.get("site"):
            verdict = ("keep", "dead-release-download")
        else:
            verdict = ("needs_review", "source-unknown") if kind == "package" else ("keep", "product-image")
    else:
        verdict = ("needs_review", "source-unknown" if kind == "package" else "unclassified-artifact")
    if verdict[0] == "keep" or not item["reasons"]:  # what measuring found (unreadable, links) holds it for review
        item["classification"] = verdict[0]
    item["reasons"].insert(0, verdict[1])


def unrecognized(item):
    """Files a deletion of item would take that are neither known build output nor covered by a receipt
    the cleanup extracts first: every file below item, no tree skipped and no link followed. A checkout's
    tracked files come back from git, so only its ignored paths are read."""
    preserved = {inventory.norm(Path(r["source"])) for r in item.get("preserve", [])
                 if r.get("state") in ("verified", "present", "dir") and r.get("source")}
    tops = targets(item)
    found = []
    if item["kind"] in ("worktree", "clone"):
        entries = inventory.status_entries(tops[0], "--ignored=traditional")
        if entries is None:
            return [tops[0]]
        found += [tops[0] / rel.rstrip("/") for code, rel in entries if code == "!?"]
        tops = [tops[0] / rel.rstrip("/") for code, rel in entries if code == "!!"]
    stack = list(tops)
    while stack:
        current = stack.pop()
        try:
            info = os.lstat(current)
        except FileNotFoundError:
            continue
        except OSError:
            found.append(current)
            continue
        if inventory.is_link(current) or inventory.norm(current) in preserved:
            continue  # a link is removed, never followed
        if stat.S_ISDIR(info.st_mode):
            try:
                stack.extend(current / name for name in os.listdir(current))
            except OSError:
                found.append(current)
        elif not inventory.known_output(current, info):
            found.append(current)
    return found


def hold_unrecognized(units):
    """Send to review every reclaimable unit holding a file that is not recognized as build output with a
    known source or extracted into a kept receipt first."""
    for item in units:
        if item["classification"] != "reclaimable" or RECOGNIZED & set(item["reasons"]):
            continue
        found = unrecognized(item)
        if found:
            item["classification"] = "needs_review"
            if "unrecognized_files" not in item["reasons"]:
                item["reasons"].append("unrecognized_files")
            item.update(unrecognized_files=len(found), unrecognized_sample=sorted(shown(p.name) for p in found)[:5])


def count_once(units):
    """Each file with several names counted once across the final units, in a unit that keeps it when one
    does: what a review keeps frees nothing when another name of it goes."""
    for item in units:
        multi = item.pop("_multi", None)
        item.pop("_content", None)
        if multi:
            item["shared"], item["unshared_bytes"] = inventory.shared_files(item["logical_bytes"],
                                                                            item["allocated_bytes"], multi)
    owner = {}
    for item in sorted(units, key=lambda unit: inventory.RANK[unit["classification"]]):
        for dev, ino, *_ in item.get("shared", []):
            owner.setdefault((dev, ino), id(item))
    for item in units:
        if item.get("shared"):
            item["bytes"] = item["unshared_bytes"] + sum(size for dev, ino, size, *_ in item["shared"]
                                                         if owner[(dev, ino)] == id(item))


def checkout_units(repo, own, probe, accepted):
    """The Desktop checkout as yuki-core's inventory scans it, with a real dist/ folder split into its
    artifacts, ignored files nobody can rebuild kept as local originals and the running card's worktree
    kept."""
    units = []
    for item in inventory.scan(inventory.repo_root(repo), probe, accepted):
        path = located(item)
        if path == Path(repo) / "dist" and item["kind"] != "link" and plain_dir(path):
            units += [artifact(child, "k16") for child in sorted(path.iterdir())]
            continue
        if item["kind"] == "worktree" and own and path.resolve() == Path(own).resolve():
            item.update(classification="keep", reasons=["card-worktree"] + item["reasons"])
        elif item["kind"] == "unknown" and "unrecognized" in item["reasons"]:
            item.update(classification="keep", reasons=["local-original"] + item["reasons"])
        units.append(dict(item, scope="checkout" if item["kind"] in ("git-metadata", "source") else "k16"))
    return units


def archive_units(archive):
    """What earlier approved rounds archived from Yuki-Desktop: a real dist/ as artifacts, the rest as
    evidence. A link at any level is one unit for review."""
    units = []
    if not plain_dir(archive):
        return [link_unit(Path(archive), "archive")] if inventory.is_link(Path(archive)) else []
    for round_folder in sorted(Path(archive).iterdir()):
        folder = round_folder / "Yuki-Desktop"
        if inventory.is_link(round_folder) or inventory.is_link(folder):
            units.append(link_unit(round_folder if inventory.is_link(round_folder) else folder, "archive"))
            continue
        if not plain_dir(folder):
            continue
        for child in sorted(folder.iterdir()):
            if child.name.startswith("._"):
                continue
            if inventory.is_link(child):
                units.append(link_unit(child, "archive"))
            elif child.name == "dist" and plain_dir(child):
                units += [artifact(path, "archive") for path in sorted(child.iterdir())]
            else:
                units.append(dict(inventory.unit(child, "evidence", "keep", ["evidence"]), scope="archive"))
    return units


def site_units(site):
    """A site outside the repositories, a link there held whole for review. An update download is an
    artifact classify() judges against the published Releases."""
    path = site["path"]
    if not os.path.lexists(path):
        return []
    if inventory.is_link(path):
        return [link_unit(path, "outside", site=site["name"])]
    if site["rule"] != "refetch":
        kind, classification, reason = SITE_UNITS[site["rule"]]
        return [dict(inventory.unit(path, kind, classification, [reason]), scope="outside", site=site["name"])]
    units = []
    for folder, dirs, files in os.walk(path):
        for name in sorted(dirs + files):
            file = Path(folder) / name
            if inventory.is_link(file):
                units.append(link_unit(file, "outside", site=site["name"]))
            elif name in files and file.suffix.lower() in PACKAGES:
                units.append(dict(inventory.unit(file, "release-download", "needs_review", []), scope="outside",
                                  site=site["name"], artifact="package"))
            elif name in files:
                units.append(dict(inventory.unit(file, "release-download", "needs_review", ["updater-metadata"]),
                                  scope="outside", site=site["name"]))
    return units


def binding(cfg, platform, places, processes):
    """What an apply must find unchanged: the roots and lease the plan scanned under and the Desktop
    processes it saw."""
    scanned = {"repo": str(cfg["repos"].get("desktop")), "archive": str(cfg["archive"]),
               "controlled_root": str(cfg["controlled_root"]), "env_root": str(cfg["env_root"]),
               "lock": str(cfg["lock"]), "protected": sorted(map(str, cfg["protected"])),
               "sites": [[s["name"], str(s["path"])] for s in sites(platform, places)]}
    return {"roots_sha256": sha256(json.dumps(scanned, sort_keys=True).encode()),
            "processes": sorted((list(p) for p in processes), key=lambda p: (p[0], str(p[1]), p[2]))}


def native_plan(cfg, platform, places, facts, own=None, accepted=None):
    """The dry-run cleanup plan of Desktop storage on this host, in yuki-core's plan format with this
    host's paths, plus the binding its apply gate rechecks. facts: mounted, the mounted disk images;
    probe, the open-file probe; releases(), the published Release assets; processes, the Desktop
    processes now. Nothing is deleted, moved or written."""
    repo = cfg["repos"].get("desktop")
    units = checkout_units(repo, own, facts["probe"], accepted) if repo else []
    units += archive_units(cfg["archive"])
    for site in sites(platform, places):
        units += site_units(site)
    candidates = [item for item in units if "artifact" in item]
    digest_artifacts(candidates)
    sources, unread = receipt_sources(units, repo)
    receipts = read_receipts(sources, {located(item).name for item in candidates},
                             {item["sha256"] for item in candidates if item.get("sha256")})
    receipts["unread"] += unread
    cache = {}

    def releases():
        if "list" not in cache:
            cache["list"] = facts["releases"]()
        return cache["list"]
    for item in candidates:
        classify(item, receipts, facts["mounted"], releases)
    hold_unrecognized(units)
    # The checkout's scan probed its own units; what this module added is probed here, the same way.
    inventory.mark_open([item for item in units if "open_probe" not in item], facts["probe"], accepted)
    count_once(units)
    units = [inventory.portable(item) for item in units]
    native = inventory.plan(units)
    for entry, item in zip(native["actions"], units):
        entry["scope"] = item["scope"]
        entry.update({key: item[key] for key in ("site", "sha256", "release", "named_by", "unrecognized_files",
                                                 "unrecognized_sample") if item.get(key)})
    return dict(native, card="DESK-001", receipts={"read": len(sources), "unread": receipts["unread"]},
                binding=binding(cfg, platform, places, facts["processes"]))


def plan(cfg, platform, places, facts, own=None, accepted=None):
    """native_plan() as published evidence: host paths through placeholders and evidence_only set, so
    neither gate() nor yuki-core's clean.py ever applies it."""
    return inventory.evidence_plan(native_plan(cfg, platform, places, facts, own, accepted), ordered(places))


def dump(value):
    return (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode("utf-8")


@contextlib.contextmanager
def build_slot(cfg, policy, token, owner=OWNER):
    """The host's build slot while this card measures or builds, as (record, held, lease), held() telling
    whether it is still this run's. A run its driver started holding the slot gets the holder's token,
    as yuki-core's ci/check.py passes it in YUKI_V4_LEASE, and joins that slot while the token is its
    live generation; lease is then None. Any other run takes the lock yuki-core's cards take, waiting at
    most the policy's lease wait. A slot that cannot be had is a blocker: nothing is measured without it."""
    lease = None
    try:
        if token:
            record = {"slot": "inherited", "holder": budget.held_by(cfg["lock"], token, policy).get("owner")}

            def held():
                with contextlib.suppress(budget.Busy, OSError):
                    return bool(budget.held_by(cfg["lock"], token, policy))
                return False
        else:
            lease = budget.Lease(cfg["lock"], owner, policy, cfg)
            lease.acquire(timeout=policy["lease"].get("wait_seconds", 3600))
            record, held = {"slot": "taken", "owner": owner, "generation": lease.generation,
                            "recovered": bool(lease.recovery)}, lease.still_held
    except (budget.Busy, OSError) as error:
        record = {"slot": "unavailable", "blocker": f"the host's build slot could not be had: {error}"}
        held = lambda: False  # noqa: E731
    try:
        yield record, held, lease
    finally:
        if lease is not None and lease.held:
            lease.release()


def gate(data, approve, cfg, policy, platform, places, reads, token=None):
    """Why an approved plan may not be applied now, [] when it may. Published evidence never may. A
    native plan is judged inside the host's build slot, each action that would reclaim measured again
    right before: its identity (device, inode, size, times, and a folder's members) must be the planned
    one, no image may be mounted on it and no process may hold it open; the roots and lease it was
    planned under and the Desktop processes it saw must be the same, and its bytes the approved ones.
    reads: mounted(), probe(paths), processes() and releases(), as host_reads() gives them."""
    if sha256(data) != approve:
        return ["plan: its SHA-256 is not the approved one"]
    try:
        plan = json.loads(data)
        bound, actions = plan["binding"], plan["actions"]
    except (ValueError, KeyError, TypeError):
        return ["plan: it is not a Desktop plan with a binding"]
    if "evidence_only" in plan:
        return ["plan: it is published evidence, which is never applied; apply the native plan"]
    with build_slot(cfg, policy, token) as (slot, held, _):
        if slot["slot"] == "unavailable":
            return ["slot: " + slot["blocker"]]
        problems = []
        now = binding(cfg, platform, places, reads["processes"]())
        if bound.get("roots_sha256") != now["roots_sha256"]:
            problems.append("roots: the roots or lease it was planned under changed")
        if bound.get("processes") != now["processes"]:
            problems.append(f"processes: Desktop processes were {bound.get('processes')} and are {now['processes']}")
        mounted = [Path(m).resolve() for m in reads["mounted"]()]
        accepted = (plan.get("open_probe") or {}).get("accepted_gaps")
        for action in actions:
            if action["action"] in ("keep", "review"):
                continue
            paths = targets(action)
            if any(inventory.is_link(p) for p in paths):
                problems.append(f"changed: {shown(paths[0])} is a link now")
            elif inventory.fingerprint(inventory.measure(paths)) != action["fingerprint"]:
                problems.append(f"changed: {shown(paths[0])} is not what was planned")
            resolved = [p.resolve() for p in paths]
            if any(m == p or p in m.parents for m in mounted for p in resolved):
                problems.append(f"mounted: an image at {shown(paths[0])} is mounted")
            found = reads["probe"]([str(p) for p in paths])
            if any((found.get("held") or {}).values()):
                problems.append(f"open: {shown(paths[0])} is held open")
            elif found.get("incomplete_paths") or inventory.unaccepted(found, accepted):
                problems.append(f"open: the probe could not check {shown(paths[0])}")
        if not held():
            problems.append("slot: the build slot was lost during the gate")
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


def release_assets(repository):
    """The assets of the repository's published Releases, drafts left out: {"readable", "why", "assets"},
    each asset with its id, name, upload state, release tag and the SHA-256 GitHub states for it, or None
    where it states none. A list that cannot be read whole is unreadable, so nothing is taken for one that
    can be fetched again."""
    query = '.[] | select(.draft | not) | .tag_name as $tag | .assets[] | {id, name, state, digest, tag: $tag}'
    try:
        done = subprocess.run(["gh", "api", "--paginate", f"repos/{repository}/releases", "--jq", query],
                              capture_output=True, text=True)
    except OSError as error:
        return {"readable": False, "why": f"gh could not run: {error.strerror or error}", "assets": []}
    if done.returncode:
        return {"readable": False, "why": "gh api failed: " + done.stderr.strip()[-200:], "assets": []}
    assets = []
    for line in filter(None, done.stdout.splitlines()):
        asset = json.loads(line)
        stated = asset.get("digest") or ""
        asset["digest"] = stated[len("sha256:"):].lower() if stated.startswith("sha256:") else None
        assets.append(asset)
    return {"readable": True, "why": None, "assets": assets}


def host_reads(repository):
    """This host's reads for stage_a() and gate(); the Release list is read once, and only when a package
    needs it."""
    cache = {}

    def releases():
        if "list" not in cache:
            cache["list"] = release_assets(repository)
        return cache["list"]
    return {"mounted": mounted_images, "probe": inventory.default_probe, "processes": processes,
            "releases": releases}


def tool_env(cfg, controlled):
    """The variables the pinned Electron tools read for where they write, each pointing into the env root.
    Electron's install.js reads electron_config_cache. @electron/get, electron-builder's own Electron
    download, @electron/rebuild and node-gyp take os.homedir() or the platform's cache folder, so the
    build gets a home of its own in the env root, and on Windows the folders env-paths reads too."""
    home = Path(cfg["env_root"]) / "desktop-home"
    return {"electron_config_cache": controlled["ELECTRON_CACHE"], "HOME": str(home),
            "XDG_CACHE_HOME": str(home / ".cache"), "USERPROFILE": str(home),
            "LOCALAPPDATA": str(home / "AppData/Local"), "APPDATA": str(home / "AppData/Roaming")}


def tool_paths(env, platform):
    """Where each tool package-lock.json pins writes outside node_modules when npm runs it with env on
    platform, as its source reads it: electron 42.11.15 install.js:46, @electron/get 5.1.0 and 3.1.0
    Cache.js (env-paths 3.0.0 and 2.2.1), app-builder-lib 26.15.6 util/electronGet.js:39,
    @electron/rebuild 4.2.1 constants.js:3 and rebuild.js:48, node-gyp 12.4.0 bin/node-gyp.js:25."""
    def get(name):
        return env.get(name) or env.get(name.upper())  # Windows names ignore case
    home = get("USERPROFILE") if platform == "windows" else get("HOME")
    if not home:
        return {"os.homedir()": None}
    home = Path(home)

    def cache(name):  # env-paths: the platform's cache folder of name
        if platform == "macos":
            return home / "Library/Caches" / name
        if platform == "windows":
            return Path(get("LOCALAPPDATA") or home / "AppData/Local") / name / "Cache"
        return Path(get("XDG_CACHE_HOME") or home / ".cache") / name
    return {"electron install.js electron_config_cache": Path(get("electron_config_cache") or cache("electron")),
            "@electron/get default cache": cache("electron"),
            "electron-builder ELECTRON_BUILDER_CACHE": Path(get("ELECTRON_BUILDER_CACHE") or cache("electron-builder")),
            "@electron/rebuild headers": home / ".electron-gyp",
            "@electron/rebuild module cache": home / ".electron-rebuild-cache",
            "node-gyp devdir": Path(get("npm_config_devdir") or cache("node-gyp"))}


def routing_problems(env, platform, env_root):
    top = Path(env_root).resolve()
    problems = []
    for tool, path in tool_paths(env, platform).items():
        resolved = None if path is None else Path(path).resolve()
        if resolved is None or resolved != top and top not in resolved.parents:
            problems.append(f"{tool} writes outside the controlled environment: {path}")
    return problems


def child_env(policy, cfg, env=None, platform=None):
    """The environment npm runs with in a build stage, and why it may not: every controlled variable of
    yuki-core's policy, the host's toolchain settings and tool_env(), over this process's environment,
    then env. Problems: budget.check_env()'s, and every place a pinned tool would write outside the env
    root. The controlled directories and the build's home are made, nothing else."""
    platform = platform or budget.platform_name()
    controlled = {**budget.controlled_env(policy, cfg["controlled_root"], cfg["env_root"]), **budget.toolchain_env(cfg)}
    controlled.update(tool_env(cfg, controlled))
    budget.make_real_dir(controlled["HOME"])
    names = {name.upper() for name in controlled}
    child = {**{k: v for k, v in os.environ.items() if k.upper() not in names}, **controlled, **(env or {})}
    required = policy["required_env"]
    if os.name == "nt":
        child, required = {k.upper(): v for k, v in child.items()}, sorted({n.upper() for n in required})
    problems = budget.check_env(child, dict(policy, required_env=required), cfg["controlled_root"], cfg["env_root"])
    return child, problems + routing_problems(child, platform, cfg["env_root"])


def fingerprint(path):
    if not os.path.lexists(path):
        return None
    measured = inventory.measure([path])
    return [measured["identity"], measured["logical"], measured["files"]]


def k16_paths(cfg):
    """What budget.observe_host walks from this side: each controlled, environment and transfer root, and
    every ignored, untracked and linked-worktree path of the host's repositories; and why any of them
    could not be listed. A root only WSL reaches holds no macOS disk image and is left out."""
    paths = [Path(top) for top in cfg["measured"] if not str(top).startswith(budget.WSL)]
    problems = []
    for name, repo in cfg["repos"].items():
        entries = inventory.status_entries(repo, "--ignored=traditional", "--untracked-files=normal")
        trees = inventory.worktrees(repo)
        if entries is None or trees is None:
            problems.append(f"git cannot list the {name} checkout's ignored, untracked and worktree paths at {repo}")
            continue
        problems += [f"git cannot open {rel} in the {name} checkout" for code, rel in entries if code == "!?"]
        paths += [Path(repo) / rel.rstrip("/") for code, rel in entries if code in ("!!", "??")]
        paths += [Path(w["worktree"]) for w in trees if Path(repo).resolve() not in Path(w["worktree"]).resolve().parents]
    return paths, problems


def leftover_images(paths):
    """Scratch disk images at or below paths, links not followed, and the folders that could not be read.
    A path that is a file is judged by its own name."""
    found, unreadable = [], []
    for top in map(Path, paths):
        if not os.path.lexists(top) or inventory.is_link(top):
            continue
        if top.suffix.lower() in SCRATCH_IMAGES:
            found.append(top)
            continue
        if not plain_dir(top):
            continue
        for folder, dirs, files in os.walk(top, onerror=lambda error: unreadable.append(error.filename)):
            found += [Path(folder) / name for name in files + dirs if Path(name).suffix.lower() in SCRATCH_IMAGES]
    return found, [f"{shown(path)} could not be read for leftover images" for path in unreadable]


TEMPORARY = ("TMPDIR", "TEMP", "TMP")


def stage(card, cfg, policy, steps, *, cwd, sites=(), env=None, measure=None, mounted=None, timeout=3600,
          token=None):
    """Run steps, npm argument lists such as ["ci"] and ["run", "build"], in order in cwd, in one K16
    stage inside this host's build slot, and judge it. env adds variables for npm. The environment is
    checked before anything is registered: a controlled variable or a pinned tool's write path outside
    the env root refuses the stage, and npm never runs. npm's temporaries go to a folder the stage makes
    in the controlled TMPDIR, unless env names one, and the cleanup removes that folder alone. The
    receipt is red when the stage fails or its record does not validate, a cache site outside the roots
    changed, or a disk image is still mounted or was left in any registered root."""
    mounted, measure = mounted or mounted_images, measure or (lambda: budget.observe_host(cfg))
    steps_run = []
    with build_slot(cfg, policy, token, "desktop:" + card) as (slot, held, lease):
        if slot["slot"] == "unavailable":
            return {"status": "red", "problems": [slot["blocker"]], "record": None, "steps": [], "slot": slot,
                    "environment": {}}
        child, refused = child_env(policy, cfg, env)
        environment = {name: child.get(name.upper() if os.name == "nt" else name)
                       for name in [*policy["controlled_env"], *tool_env(cfg, child)]}
        if refused:
            return {"status": "red", "problems": ["npm did not run: " + p for p in refused], "record": None,
                    "steps": [], "slot": slot, "environment": environment}
        given = {name.upper() for name in env or {}}
        controlled_tmp = budget.controlled_env(policy, cfg["controlled_root"], cfg["env_root"])["TMPDIR"]
        owned = []
        before = {site["name"]: fingerprint(site["path"]) for site in sites}

        def run():
            # Made once the reclaim, which empties the controlled TMPDIR, is done.
            owned.append(Path(tempfile.mkdtemp(prefix="desktop-stage-", dir=controlled_tmp)))
            for name in TEMPORARY:
                if name not in given:
                    child[name] = str(owned[0])
            for step in steps:
                done = budget.execute(["npm", *step], cwd=cwd, env=child, capture_output=True, timeout=timeout)
                steps_run.append({"command": ["npm", *step], "exit_code": done.returncode})
                if done.returncode:
                    raise RuntimeError(f"npm {' '.join(step)} exited {done.returncode}: "
                                       + (done.stdout + done.stderr).decode("utf-8", "replace")[-500:])

        def cleanup():
            for folder in owned:
                budget.inventory_remove(folder)
        record = budget.stage(cfg["name"] + ":" + card, run, measure, policy,
                              reclaim=lease.reclaim if lease else None, lease=lease, cleanup=cleanup)
        problems = list(record["problems"]) + budget.validate(record, policy)
        problems += [f"a cache escaped the controlled roots: {site['name']} at {site['path']} changed during the stage"
                     for site in sites if fingerprint(site["path"]) != before[site["name"]]]
        paths, unlisted = k16_paths(cfg)
        left, unreadable = leftover_images(paths + [Path(cwd)])
        problems += unlisted + unreadable + [f"a sparseimage was left after the stage: {path}" for path in left]
        problems += [f"a disk image is still mounted after the stage: {path}" for path in mounted()]
        if not held():
            problems.append("the build slot was lost during the stage")
    return {"status": "red" if problems or record["status"] != "pass" else "green", "problems": problems,
            "record": record, "steps": steps_run, "slot": slot, "environment": environment}


def moved(folder, checkout, relative=""):
    """(path in the checkout, archived path) of what a round moved: an archived folder the checkout still
    has is descended into, anything else is what the round took."""
    for child in sorted(Path(folder).iterdir()):
        name = f"{relative}/{child.name}" if relative else child.name
        if child.name.startswith("._"):
            continue
        if plain_dir(child) and checkout and plain_dir(Path(checkout) / name):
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
                   for name, path in (moved(folder, repo) if plain_dir(folder) else [])]
        rounds.append({key: witness[key] for key in ("approved_plan_sha256", "k16_before", "k16_after",
                                                    "freed_bytes", "archive")} | {"desktop": desktop})
    return rounds


def package_tuple(action, repo):
    """The digest, the OS a package's name states and the commit its name states, when that is a commit
    of the checkout: where it came from, not evidence that it can be built again."""
    name = Path(action["path"]).name
    system = re.search(r"(?i)(?<![a-z])(mac|win|windows|linux)(?![a-z])", name)
    stated = re.search(r"(?<![0-9a-f])[0-9a-f]{7,40}(?![0-9a-f])", name)
    commit = stated and repo and git(repo, "rev-parse", "--verify", "--quiet", stated.group(0) + "^{commit}")
    return {"sha256": action.get("sha256"), "os": system.group(1).lower() if system else None, "commit": commit or None}


def unobserved(cfg):
    """A host whose roots.json registers no Desktop checkout: nothing here is this card's to measure."""
    why = f"roots.json registers no Desktop checkout on host {cfg['name']}"
    return {"slot": {"slot": "not taken", "why": why}, "observed": False, "why": why, "total": None,
            "failure": None, "blockers": [why + "; the Mac's run judges this card"]}


def stage_a(card, cfg, policy, places, files, lock, own, *, token=None, accepted=None, reads=None, observe=None):
    """Stage A's named artifacts from this host's state, every host path through a placeholder. The
    inventory, the plan and the K16 observation are made inside the host's build slot, joined through
    token or taken; stage B is signed ready only from a complete observation within H made there. files:
    yuki-core's verified locked files. reads and observe stand in for host_reads() and
    budget.observe_host. Nothing is deleted or built, and stage B's cold and warm build stays pending."""
    now, platform = budget.now(), budget.platform_name()
    pin = json.loads(files[INTEGRATION])["repositories"]["desktop"]
    ledger = json.loads(files[LEDGER])
    repo, own = cfg["repos"].get("desktop"), Path(own)
    h, warn = policy["hard_limit_bytes"], policy["warning_bytes"]
    env = {name: str(Path(cfg["env_root"]) / relative) for name, relative in policy["controlled_env"].items()}
    env.update(tool_env(cfg, env))
    host = unobserved(cfg) if repo is None else None
    planned, rounds, reported, left, mounted = None, [], [], [], []
    if host is None:
        with build_slot(cfg, policy, token) as (slot, held, _):
            host = {"slot": slot, "observed": False, "total": None, "failure": None, "blockers": []}
            if slot["slot"] == "unavailable":
                host.update(why=slot["blocker"], blockers=[slot["blocker"]])
            else:
                reads = reads or host_reads(pin["repository"])
                mounted = list(reads["mounted"]())
                facts = {"mounted": mounted, "processes": reads["processes"](), "probe": reads["probe"],
                         "releases": reads["releases"]}
                planned = plan(cfg, platform, places, facts, own=own, accepted=accepted)
                try:
                    host["total"] = int((observe or (lambda: budget.observe_host(cfg)))())
                except Exception as error:  # a failed measurement is a blocker, never read as zero
                    host["failure"] = f"{type(error).__name__}: {error}"
                paths, unlisted = k16_paths(cfg)
                left, unreadable = leftover_images(paths)
                rounds = history(ledger, cfg, repo)
                reported = [{"path": str(Path(repo) / name),
                             "now": measured(Path(repo) / name) if os.path.lexists(Path(repo) / name) else "absent",
                             "archived_in": [r["approved_plan_sha256"] for r in rounds for item in r["desktop"]
                                             if item["was"] == str(Path(repo) / name)]} for name in REPORTED]
                host["observed"] = True
                total = host["total"]
                host["blockers"] = ([f"the host total could not be measured: {host['failure']}"] if total is None else
                                    [f"over H: {total} > {h}"] if total > h else [])
                host["blockers"] += [f"a disk image is mounted: {p}" for p in mounted]
                host["blockers"] += unlisted + unreadable + [f"a sparseimage is left: {p}" for p in left]
                host["blockers"] += budget.check_env(env, policy, cfg["controlled_root"], cfg["env_root"])
                host["blockers"] += routing_problems(env, platform, cfg["env_root"])
                if not held():
                    host["blockers"].append("the build slot was lost during the run")
    total = host["total"]
    ready = host["observed"] and not host["blockers"]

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
                    "package_lock_sha256": sha256((own / "package-lock.json").read_bytes())},
        "core_tools": {"repo": lock["repo"], "commit": lock["commit"], "files": lock["files"]},
        "forked_policy": "none: ci/v4/roots.json and ci/v4/budget-policy.json are read from yuki-core through "
                         "ci/v4/core-tools.lock.json, never copied into this repository",
    }

    actions = planned["actions"] if planned else []
    scopes = {}
    for action in actions:
        scope = scopes.setdefault(action["scope"], {"units": 0, "bytes": 0, "delete": 0, "review": 0, "keep": 0})
        scope["units"] += 1
        scope["bytes"] += action["bytes"]
        scope["delete" if action["action"] not in ("keep", "review") else action["action"]] += action["bytes"]
    before_after = {
        "format": 1, "card": card, "host": cfg["name"], "measured_at": now, "observed": host["observed"],
        **({} if host["observed"] else {"why": host.get("why")}),
        "scopes": {"checkout": "tracked source and .git, which K16 does not count",
                   "k16": "the Desktop checkout's ignored, untracked and linked-worktree paths, which K16 counts",
                   "outside": "Desktop, npm and Electron data outside the repositories, which K16 does not count",
                   "archive": "what earlier approved rounds archived from the Desktop checkout"},
        "k16_host_total": {"bytes": total, "failure": host["failure"], "h_bytes": h, "warning_bytes": warn,
                           "measured_under": host["slot"].get("slot"),
                           "method": "budget.observe_host inside the host's build slot: the controlled and "
                                     "environment roots plus every ignored, untracked and linked-worktree path of "
                                     "the three repositories"},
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
        "rule": "Originals stay where they are. A digest here identifies an original; it never replaces one.",
        "items": [{key: action[key] for key in ("path", "scope", "kind", "action", "reasons", "bytes", "fingerprint")
                   if key in action}
                  | ({"package": package_tuple(action, repo)} if action["kind"] == "desktop-package" else {})
                  | ({"named_by": action["named_by"]} if action.get("named_by") else {})
                  for action in actions if set(action["reasons"]) & PROTECTED],
    }

    hosts = budget.load_roots()["hosts"]
    receipt = {
        "format": 1, "card": card, "stage": "A", "host": cfg["name"], "observed_at": now,
        "slot": dict(host["slot"], lock=str(cfg["lock"]),
                     every_host_lock={name: str(budget.host({"hosts": hosts}, name, places["{workspace}"])["lock"])
                                      for name in hosts}),
        "k16": {"observed": host["observed"], "host_total_bytes": total, "h_bytes": h, "warning_bytes": warn,
                "over_h": total is not None and total > h, "over_warning": total is not None and total > warn},
        "environment": {"variables": env, "tool_paths": {k: None if v is None else str(v)
                                                          for k, v in tool_paths(env, platform).items()}},
        "outside_sites": [{"name": s["name"], "rule": s["rule"], "variable": s["variable"], "path": str(s["path"]),
                           "present": os.path.lexists(s["path"])} for s in sites(platform, places)],
        "mounted_images": [str(p) for p in mounted], "leftover_images": [str(p) for p in left],
        "stage_b": {
            "status": "ready" if ready else "pending", "ready": ready, "blockers": host["blockers"],
            "waits_for": "the operator's word that this host's three repositories are within H",
            "notes": ([f"above the warning line ({total} > {warn}): the stage reclaims the controlled roots first"]
                      if total is not None and total > warn else [])
            + ["npm runs with HOME, XDG_CACHE_HOME, electron_config_cache and, on Windows, USERPROFILE, LOCALAPPDATA "
               "and APPDATA in the env root: the pinned Electron tools take their caches and headers from those"],
        },
        "cold_warm_build": "pending until stage B: desktop-cold-warm-build.json",
    }

    cold_warm = {
        "format": 1, "card": card, "status": "pending", "stage": "B",
        "waits_for": "the operator's word that this host's three repositories are within H",
        "planned": [
            {"run": "cold", "commands": ["npm ci", "npm run build"],
             "caches": "the controlled npm, Electron and electron-builder caches and the build's home emptied first"},
            {"run": "warm", "commands": ["npm ci", "npm run build"], "caches": "the cold run's caches, same lock"},
            {"run": "packaging probe", "commands": ["npm run package:dir"],
             "note": "one OS/arch, with hdiutil's staging image measured; full packages and E2E peaks stay "
                     "pending for DESK-005"},
        ],
        "measure": ["pre_stage", "post_stage", "peak_observed", "post_cleanup"],
    }
    unplanned = {"evidence_only": True, "format": 2, "card": card, "observed": False, "why": host.get("why"),
                 "dry_run": True, "deleted_bytes": 0, "totals": None, "actions": []}
    return {"desktop-baseline-lock.json": published(baseline, places),
            "desktop-inventory-before-after.json": published(before_after, places),
            "desktop-cleanup-plan.json": planned or unplanned,
            "desktop-protected-evidence-index.json": published(index, places),
            "desktop-slot-receipt.json": published(receipt, places),
            "desktop-cold-warm-build.json": cold_warm}
