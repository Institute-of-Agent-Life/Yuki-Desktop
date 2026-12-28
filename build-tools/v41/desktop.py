"""Yuki-Desktop's side of the v4.1 K16 capacity rules.

yuki-core's budget, inventory and clean, which build-tools/v41/core_tools.py loads from verified bytes,
measure, classify and judge what a cleanup may do. This module adds what only Desktop knows: whether
the main checkout may fast-forward, where Desktop, npm and Electron keep data outside the repositories,
which build artifacts are originals, and stage B: the cold and warm build of the existing npm scripts
and the packaging probe in this host's slot, each run a K16 stage that proves where every Node child
keeps its caches and temporaries and removes what it made. Planning reads; it never deletes or moves.
The plan is evidence: this card writes no applier, and an action the pinned clean.py would refuse is
written as a review with clean.py's reason. Stage B deletes only what it made.

Every path a plan names is found again by the bytes it records (path_hex, members_hex) through
located() and targets(), never by its display text."""

import contextlib
import ctypes
import decimal
import errno
import hashlib
import io
import json
import ntpath
import os
import platform as pyplatform
import plistlib
import posixpath
import re
import shlex
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path

import budget
import clean
import inventory

CARD = "DESK-001"
OWNER = "desktop:" + CARD  # the name this card's runs hold the host's build slot under
INTEGRATION = "docs/taskbook/main/audit/desktop-integration-lock.json"
LEDGER = "docs/taskbook/v4.1/execution-ledger.json"
OWN_PLAN = "build-tools/v41-cleanup-plan.json"  # this card's committed plan, which names every candidate
# What this card commits that names candidates, by its path in any checkout of Desktop: no receipt.
OWN_ARTIFACTS = (OWN_PLAN,)
# The named artifacts of stage A, and what else check-v41.mjs writes into an attempt directory beside
# its manifest.json. In a folder whose manifest.json is a DESK-001 manifest, these and every file the
# manifest lists are an earlier attempt's output, never a receipt: that attempt's plan names every
# candidate it judged.
ARTIFACTS = ("desktop-baseline-lock.json", "desktop-inventory-before-after.json", "desktop-cleanup-plan.json",
             "desktop-protected-evidence-index.json", "desktop-slot-receipt.json", "desktop-cold-warm-build.json")
ATTEMPT_FILES = {*ARTIFACTS, "manifest.json", "case-result.json", "assertions.json", "v4-delta-assertions.json",
                 "stdout.txt", "stderr.txt"}
# How every git status of the supplementary scans lists a checkout, as k16_paths() and yuki-core's
# inventory do: ignored and untracked paths both, whatever status.showUntrackedFiles says.
STATUS = ("--ignored=traditional", "--untracked-files=normal")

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
    ("node-gyp", "shared", "npm_config_devdir",
     {"macos": "{home}/Library/Caches/node-gyp", "linux": "{home}/.cache/node-gyp",
      "windows": "{localappdata}/node-gyp/Cache"}),
)
# What each site rule makes of what it finds: (kind, classification, reason).
SITE_UNITS = {"protect": ("product-data", "keep", "product-data"), "unique": ("trace", "keep", "unique-trace"),
              "escape": ("cache", "reclaimable", "escaped-cache"), "shared": ("cache", "needs_review", "shared-cache")}
SCRATCH_IMAGES = {".sparseimage", ".sparsebundle"}  # hdiutil's working images; a .dmg is a product
# The form each image is on disk: a .sparseimage and a .dmg are one regular file, a .sparsebundle a
# folder as hdiutil lays it out. Anything else by those names is no image.
IMAGE_FORMS = {".sparseimage": "file", ".dmg": "file", ".sparsebundle": "bundle"}
# What hdiutil writes in a sparse bundle: these files, and these folders holding regular files alone.
BUNDLE_FILES = {"Info.plist", "Info.bckup", "token", "lock"}
BUNDLE_DIRS = {"bands", "mapped"}
PACKAGES = {".zip", ".exe", ".msi", ".appimage", ".deb", ".rpm", ".pkg", ".7z", ".gz", ".asar"}
UNPACKED = re.compile(r"^(mac|win|linux)(-[a-z0-9]+)*$|-unpacked$")
RECEIPTS = {".md", ".json", ".jsonl", ".txt", ".tsv", ".csv", ".log", ".yml", ".yaml"}
# Units whose files are build output, downloads, binaries, special files or product data, never a receipt.
NOT_RECEIPTS = {"git-metadata", "source", "desktop-image", "desktop-package", "desktop-expanded", "desktop-other",
                "desktop-special", "release-download", "link", "build-output", "target", "appledouble",
                "product-data"}
# Recognized whole by Desktop's own rules, so the file-by-file check of what a deletion takes skips them.
RECOGNIZED = {"scratch-image", "release-asset"}
# What the card's user report sized in the checkout, each measured again and traced to the round that took it.
REPORTED = ("dist", "docs/驗證證據", "docs/promo-video", ".cache/connector-runtime")
# Reasons that make an item an original this card protects; none of them is ever planned for deletion.
PROTECTED = {"local-original", "product-data", "evidence", "unique-trace", "dead-release-download",
             "named-by-receipt", "mounted", "in_use", "card-worktree", "product-image", "release-unreadable",
             "release-asset-differs", "receipt-source-unread"}
# Stage B's outputs in the checkout: what npm ci, npm run build (its icons and electron-vite's three
# bundles) and electron-builder write there, all ignored by git and regenerable from package-lock.json
# and the source. out/ itself is none: hjw's runner makes it the card's attempt folder.
OUTPUTS = ("node_modules", "out/main", "out/preload", "out/renderer", "resources/icons", "dist")
# Each step's limit in seconds, explicit because hjw runs the card under a time limit and npm ci there
# downloads at whatever speed its network gives.
STEP_TIMEOUTS = {"npm ci": 1800, "npm run build": 900, "electron-builder --dir": 900, "hdiutil create": 300,
                 "hdiutil staging": 900, "hdiutil resize": 300, "hdiutil convert": 900}
# What the --dir package adds above its own pre_stage, for K16's precheck before the package round: the
# Mac measured 601,649,152 bytes (green-b-04: dist 464,404,480, the Electron zip electron-builder fetches
# into the run's home 134,283,264, and its temporaries), and observations every 5 s may miss a short
# peak, so at least 10% more, rounded up to whole 64 MiB: 640 MiB, a margin of 69,439,488 bytes (11.5%).
PACKAGE_BYTES = 640 << 20
# The hdiutil staging probe sizes its read-write image as dmg-builder 26.15.6's dmgbuild (dmg-builder@1.2.5,
# bundle 75c8a6c, core.py build_dmg) does: 128 MiB, plus each file below the app rounded up to 4 KiB, plus 4 KiB
# for each link of the image's contents (dmg-builder's default contents hold one, to /Applications), times
# 1.2, in whole KiB; HFS+ with dmgbuild's catalog, allocation and extent clump sizes. hdiutil allocates the
# image whole when it makes it.
DMG_FLOOR = 128 << 20
DMG_LINKS = 1
DMG_FSARGS = "-c c=64,a=16,e=16"
GROUP_GRACE = 30  # seconds the processes of an ended step may take to exit before cleanup is refused
PENDING, NOT_RUN = "pending", "not run"
HOST_SLACK = 4 << 20  # what the slot's own lock files and log may add while stage B runs, on exFAT clusters
CHUNK = 1 << 20
JSON_WHOLE = 256 << 20  # a receipt larger than this is decoded line by line only
BOM = b"\xef\xbb\xbf"  # a UTF-8 byte order mark, which JSON decoders read past
JSON_LEADS = (b"{", b"[", b'"')  # the first byte of a JSON document or line this module decodes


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


def form(path):
    """What path is on disk, told apart before anything judges it by name: a link, a regular file, a
    sparse bundle as hdiutil lays it out, another folder, a special file (a FIFO, socket or device),
    absent when lstat finds nothing there, or unreadable when lstat fails otherwise, as when a folder
    above it is closed to this user."""
    try:
        info = os.lstat(path)
    except (FileNotFoundError, NotADirectoryError):
        return "absent"
    except OSError:
        return "unreadable"
    if inventory.is_link(Path(path)):
        return "link"
    if stat.S_ISREG(info.st_mode):
        return "file"
    if stat.S_ISDIR(info.st_mode):
        return "bundle" if Path(path).suffix.lower() == ".sparsebundle" and sparse_bundle(path) else "directory"
    return "special"


def sparse_bundle(path):
    """Whether the folder at path holds what hdiutil writes in a sparse bundle and nothing else: the
    files of BUNDLE_FILES, the folders of BUNDLE_DIRS holding regular files alone, and an Info.plist,
    read as a regular file, that names the sparse bundle type."""
    try:
        with os.scandir(path) as listed:
            entries = list(listed)
        for entry in entries:
            if entry.name in BUNDLE_FILES:
                if not entry.is_file(follow_symlinks=False):
                    return False
            elif entry.name in BUNDLE_DIRS and entry.is_dir(follow_symlinks=False) \
                    and not inventory.is_link(Path(entry.path)):
                with os.scandir(entry.path) as inner:
                    if not all(band.is_file(follow_symlinks=False) for band in inner):
                        return False
            else:
                return False
    except OSError:
        return False
    handle = inventory.open_regular(Path(path) / "Info.plist")
    if handle is None:
        return False
    with handle:
        try:
            info = plistlib.load(handle)
        except Exception:  # plistlib raises several kinds on a file that is no property list
            return False
    return isinstance(info, dict) and info.get("diskimage-bundle-type") == "com.apple.diskimage.sparsebundle"


def scratch_image(path):
    """Whether path is a scratch disk image in its own form: a .sparseimage regular file, or a
    .sparsebundle folder as hdiutil lays it out. A folder, FIFO or link named like one is no image."""
    suffix = Path(path).suffix.lower()
    return suffix in SCRATCH_IMAGES and IMAGE_FORMS[suffix] == form(path)


def unreadable_unit(path, scope, errors, **extra):
    """A path lstat cannot look at, as under a folder closed to this user: kept whole, as a folder that
    cannot be listed is, and noted in errors. What it holds is unknown."""
    try:
        os.lstat(path)
        why = "it could not be read"
    except OSError as error:
        why = error.strerror or str(error)
    errors.append(f"{shown(path)} could not be read: {why}")
    return dict(inventory.unit(Path(path), "unlisted", "keep", ["unreadable"]), scope=scope, **extra)


def artifact(path, scope):
    """A build artifact of a dist/ folder, measured; classify() judges it once every receipt is read. An
    image is one only in its own form, a package is one regular file, and an expanded package is a
    folder named as electron-builder names its unpacked output. A special file is held for review and
    never opened."""
    shape = form(path)
    if shape == "link":
        return link_unit(path, scope)
    if shape == "special":
        return dict(inventory.unit(path, "desktop-special", "needs_review", ["special-file"]), scope=scope)
    suffix = path.suffix.lower()
    kind = "image" if IMAGE_FORMS.get(suffix) == shape else "package" if shape == "file" and suffix in PACKAGES \
        else "expanded" if shape in ("directory", "bundle") and UNPACKED.search(path.name) else "other"
    return dict(inventory.unit(path, "desktop-" + kind, "needs_review", []), scope=scope, artifact=kind)


def digest_artifacts(units):
    """The SHA-256 of every package or .dmg, each one regular file read through inventory.open_regular(),
    which opens no link, FIFO or device; why it could not be read when it could not."""
    for item in units:
        path = located(item)
        if item.get("artifact") not in ("package", "image") or (item["artifact"] == "image"
                                                                 and path.suffix.lower() in SCRATCH_IMAGES):
            continue
        handle = inventory.open_regular(path)
        if handle is None:
            item["digest_error"] = "not a regular file, or it could not be opened"
            continue
        try:
            with handle:
                item["sha256"] = hashlib.file_digest(handle, "sha256").hexdigest()
        except OSError as error:
            item["digest_error"] = f"{type(error).__name__}: {error.strerror or error}"


def attempt_listing(data):
    """The files a DESK-001 attempt's manifest.json lists, by their paths below its folder; None when data
    is no such manifest."""
    try:
        manifest = json.loads(data)
    except (ValueError, RecursionError):
        return None
    if not isinstance(manifest, dict) or manifest.get("card") != CARD:
        return None
    listed = manifest.get("artifacts")
    return set(listed) if isinstance(listed, dict) else set()


def git_blob(checkout, spec):
    """The bytes of the git object spec names in checkout, None when git cannot read it."""
    done = subprocess.run(["git", "--no-optional-locks", "-C", str(checkout), "cat-file", "blob", spec],
                          capture_output=True)
    return None if done.returncode else done.stdout


def receipt_sources(units, repo):
    """(every receipt to read, each source that could not be read): each receipt-like file git tracks in
    the Desktop checkout and in each of its worktrees and clones, the card's own worktree among them,
    and each one in a unit that is not build output, a download, a special file, a cache outside the
    repositories or product data. A source is a path, or (label, bytes) for a tracked receipt missing
    from its working tree, read as git's index holds it and, where HEAD holds another version, as HEAD
    holds it too: what either names is kept. This card's own artifacts are no receipt: its committed
    plan, by its path in each checkout, which names every candidate, and what an earlier DESK-001
    attempt wrote, found by the DESK-001 manifest in its folder, which names every candidate that
    attempt judged. So no plan keeps what an earlier plan listed. Anything else in those folders and the
    card's worktree is read like any receipt."""
    sources, unread = [], []
    checkouts = [Path(repo)] if repo else []
    checkouts += [located(item) for item in units if item["kind"] in ("worktree", "clone")]
    own = {inventory.norm(checkout / name) for checkout in checkouts for name in OWN_ARTIFACTS}
    missing, manifests = {}, {}  # a tracked file missing from its working tree: (checkout, name, index blobs)

    def receipt_name(path):
        return path.suffix.lower() in RECEIPTS and not path.name.startswith("._")

    def attempt(folder):
        """What the DESK-001 attempt manifest in folder lists, None when folder holds none."""
        if folder not in manifests:
            path, data = folder / "manifest.json", None
            handle = inventory.open_regular(path)
            if handle is not None:
                with handle, contextlib.suppress(OSError):
                    data = handle.read(JSON_WHOLE)
            elif inventory.norm(path) in missing:
                checkout, _, blobs = missing[inventory.norm(path)]
                data = git_blob(checkout, blobs[0])
            manifests[folder] = None if data is None else attempt_listing(data)
        return manifests[folder]

    def generated(path):
        listed = attempt(path.parent)
        return listed is not None and (path.name in listed or path.name in ATTEMPT_FILES)

    def consider(path):
        if inventory.norm(path) in own or generated(path):
            return
        try:
            regular = stat.S_ISREG(os.lstat(path).st_mode)
        except OSError:
            unread.append(shown(path))
            return
        if regular and receipt_name(path):
            sources.append(path)
    tracked = []
    for checkout in checkouts:
        if not plain_dir(checkout):
            continue  # a worktree gone from disk, or a link to one: no working tree to read
        listed = subprocess.run(["git", "--no-optional-locks", "-C", str(checkout), "ls-files", "-s", "-z"],
                                capture_output=True)
        if listed.returncode:
            unread.append(shown(checkout) + ": git ls-files failed")
            continue
        blobs = {}  # each path's index entries: one, or a conflict's stages
        for entry in filter(None, listed.stdout.split(b"\0")):
            info, _, name = entry.partition(b"\t")
            mode, blob, _ = info.split(b" ")
            if mode in (b"100644", b"100755"):  # a regular file; a link or submodule holds no receipt
                blobs.setdefault(name, []).append(blob.decode("ascii"))
        for name, found in blobs.items():
            path = checkout / os.fsdecode(name)
            tracked.append((checkout, name, path))
            if not os.path.lexists(path):
                missing[inventory.norm(path)] = (checkout, name, found)
    for checkout, name, path in tracked:
        if not receipt_name(path) or inventory.norm(path) in own:
            continue
        if os.path.lexists(path):
            consider(path)
            continue
        if generated(path):
            continue
        _, _, blobs = missing[inventory.norm(path)]
        for blob in blobs:
            data = git_blob(checkout, blob)
            if data is None:
                unread.append(shown(path) + ": tracked, missing from the working tree, and its index blob "
                                            f"{blob} could not be read")
            else:
                sources.append((shown(path) + " in the index", data))
        head = subprocess.run(["git", "--no-optional-locks", "-C", str(checkout), "rev-parse", "--verify", "--quiet",
                               "HEAD:" + os.fsdecode(name)], capture_output=True, text=True)
        if head.returncode == 0 and head.stdout.strip() not in blobs:
            data = git_blob(checkout, head.stdout.strip())
            if data is None:
                unread.append(shown(path) + ": tracked, missing from the working tree, and HEAD's version "
                                            "could not be read")
            else:
                sources.append((shown(path) + " at HEAD", data))
    for item in units:
        if item["kind"] in NOT_RECEIPTS or item["scope"] == "outside" and item["kind"] == "cache":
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
    bound it. At most one name can match at a place, so the longest is tried first. names are all
    text or all bytes; bytes match the raw bytes of a file."""
    names = sorted(names, key=len, reverse=True)
    if names and isinstance(names[0], bytes):
        return re.compile(rb"(?<![A-Za-z0-9_.-])(" + b"|".join(map(re.escape, names))
                          + rb")(?![A-Za-z0-9_-]|\.[A-Za-z0-9_])")
    return re.compile(r"(?<![A-Za-z0-9_.-])(" + "|".join(map(re.escape, names)) + r")(?![A-Za-z0-9_-]|\.[A-Za-z0-9_])")


DIGEST = re.compile(rb"(?<![0-9A-Za-z])[0-9a-fA-F]{64}(?![0-9A-Za-z])")


def utf8(name):
    try:
        name.encode("utf-8")
        return True
    except UnicodeEncodeError:  # a lone surrogate: a POSIX name whose bytes are not UTF-8
        return False


def json_strings(value):
    """Every string a decoded JSON value holds, keys included, however deep it nests."""
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, str):
            yield item
        elif isinstance(item, list):
            stack.extend(reversed(item))
        elif isinstance(item, dict):
            for key, inner in reversed(item.items()):
                stack += [inner, key]


def read_receipts(sources, names, digests):
    """{"names": {name: [source, ...]}, "digests": {sha256: [source, ...]}, "unread": [source, ...]}: which
    candidate file names and digests each source names. Every source is read whole, in chunks, as raw
    bytes, each name matched by its exact bytes (os.fsencode), so a name that is not UTF-8 is compared by
    those bytes alone. Where a receipt parses as JSON, whole or line by line, each name that is UTF-8 is
    matched on the strings it decodes to as well, escapes and all: a document or line that starts, past
    a UTF-8 byte order mark and white space, as an object, array or string does is decoded, whatever the
    file is called. A document nested deeper than the decoder reads is a source left unread. A path is
    opened through inventory.open_regular(), so no FIFO or device is read; (label, bytes) is read as
    given."""
    found = {"names": {}, "digests": {}, "unread": []}
    by_bytes = {os.fsencode(name): name for name in names}
    raw = name_pattern(list(by_bytes)) if by_bytes else None
    text = [name for name in names if utf8(name)]
    decoded = name_pattern(text) if text else None
    keep = max([64, *map(len, by_bytes)]) + 4  # bytes kept between chunks: a name and the bytes around it

    def note(table, key, label):
        table.setdefault(key, [])
        if label not in table[key]:
            table[key].append(label)

    def strings(value, label):
        for string in json_strings(value):
            for m in decoded.finditer(string):
                note(found["names"], m.group(1), label)
    for source in sources:
        label = source[0] if isinstance(source, tuple) else shown(source)
        handle = io.BytesIO(source[1]) if isinstance(source, tuple) else inventory.open_regular(source)
        if handle is None:
            found["unread"].append(label)
            continue
        try:
            with handle:
                window, start, lead, size = b"", 0, b"", 0
                while True:
                    chunk = handle.read(CHUNK)
                    lead = lead or (chunk.removeprefix(BOM) if not size else chunk).lstrip()[:1]
                    size += len(chunk)
                    window += chunk
                    # A match must see the bytes after it, and before it unless it starts the file.
                    limit = len(window) if not chunk else len(window) - 2
                    for m in raw.finditer(window) if raw else ():
                        if m.end() <= limit and (m.start() or not start):
                            note(found["names"], by_bytes[m.group(1)], label)
                    for m in DIGEST.finditer(window):
                        key = m.group().decode("ascii").lower()
                        if m.end() <= limit and (m.start() or not start) and key in digests:
                            note(found["digests"], key, label)
                    if not chunk:
                        break
                    cut = max(0, len(window) - keep)
                    start, window = start + cut, window[cut:]
                if not decoded:
                    continue
                whole = lead in JSON_LEADS
                if whole and size > JSON_WHOLE:
                    found["unread"].append(label + ": a JSON document too large to decode")
                    continue
                handle.seek(0)
                if whole:
                    try:
                        strings(json.loads(handle.read()), label)  # bytes: a byte order mark is read past
                        continue
                    except ValueError:  # not one JSON document: maybe JSON Lines
                        handle.seek(0)
                for number, line in enumerate(handle):
                    line = (line.removeprefix(BOM) if not number else line).strip()
                    if line[:1] in JSON_LEADS:
                        try:
                            strings(json.loads(line), label)
                        except ValueError:
                            pass
        except OSError:
            found["unread"].append(label)
        except RecursionError:
            found["unread"].append(label + ": JSON nested deeper than the decoder reads")
    return found


def classify(item, receipts, mounted, releases):
    """Judge one artifact once every receipt is read. A receipt source read only in part keeps every
    artifact. A mounted image stays. A package or .dmg a receipt names by file name or digest stays,
    as that receipt's only original; a scratch image or an expanded package a receipt names, which
    has no digest to keep it by, goes to review. An unnamed scratch image may go once unmounted. A
    package or .dmg may go only when a published Release asset states its SHA-256, the asset recorded
    beside it; a commit in its name is no evidence. releases() lists those assets. Whether clean.py
    would carry a deletion out is judged after, in plan()."""
    path = located(item)
    named = receipts["names"].get(path.name, []) + receipts["digests"].get(item.get("sha256"), [])
    item["named_by"] = sorted(set(named))
    kind = item["artifact"]
    scratch = kind == "image" and path.suffix.lower() in SCRATCH_IMAGES
    product = kind == "package" or kind == "image" and not scratch
    if kind == "image" and any(path.resolve() == Path(m).resolve() for m in mounted):
        verdict = ("keep", "mounted")
    elif receipts["unread"]:
        verdict = ("keep", "receipt-source-unread")
    elif named:
        verdict = ("needs_review" if scratch or kind == "expanded" else "keep", "named-by-receipt")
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
        verdict = ("needs_review", "source-unknown" if kind in ("package", "expanded") else "unclassified-artifact")
    if verdict[0] == "keep" or not item["reasons"]:  # what measuring found (unreadable, links) holds it for review
        item["classification"] = verdict[0]
    item["reasons"].insert(0, verdict[1])


def unrecognized(item):
    """Files a deletion of item would take that are neither known build output nor covered by a receipt
    the cleanup extracts first: every file below item, no tree skipped and no link followed. A checkout's
    tracked files come back from git, so only its ignored paths are read, listed as k16_paths() lists
    them."""
    preserved = {inventory.norm(Path(r["source"])) for r in item.get("preserve", [])
                 if r.get("state") in ("verified", "present", "dir") and r.get("source")}
    tops = targets(item)
    found = []
    if item["kind"] in ("worktree", "clone"):
        entries = inventory.status_entries(tops[0], *STATUS)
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


def listing(folder, scope, units, errors):
    """The entries of folder, sorted. A folder that exists but cannot be listed is kept whole as a unit
    and its error noted in errors, and nothing in it is listed: what it holds is unknown."""
    try:
        return sorted(Path(folder).iterdir())
    except OSError as error:
        errors.append(f"{shown(folder)} could not be listed: {error.strerror or error}")
        units.append(dict(inventory.unit(Path(folder), "unlisted", "keep", ["unreadable"]), scope=scope))
        return []


def checkout_units(repo, own, probe, accepted, errors):
    """The Desktop checkout as yuki-core's inventory scans it, with a real dist/ folder split into its
    artifacts, ignored files nobody can rebuild kept as local originals and the running card's worktree
    kept."""
    units = []
    for item in inventory.scan(inventory.repo_root(repo), probe, accepted):
        path = located(item)
        if path == Path(repo) / "dist" and item["kind"] != "link" and plain_dir(path):
            units += [artifact(child, "k16") for child in listing(path, "k16", units, errors)]
            continue
        if item["kind"] == "worktree" and own and path.resolve() == Path(own).resolve():
            item.update(classification="keep", reasons=["card-worktree"] + item["reasons"])
        elif item["kind"] == "unknown" and "unrecognized" in item["reasons"]:
            item.update(classification="keep", reasons=["local-original"] + item["reasons"])
        units.append(dict(item, scope="checkout" if item["kind"] in ("git-metadata", "source") else "k16"))
    return units


def archive_units(archive, errors):
    """What earlier approved rounds archived from Yuki-Desktop: a real dist/ as artifacts, the rest as
    evidence. A link at any level is one unit for review. A path at any level that lstat cannot look at,
    the archive itself among them, or a folder that cannot be listed, is kept whole and noted in errors;
    only an archive that is not there holds nothing."""
    units = []

    def folder(path):
        """Whether path is a folder to look into; a link or a path that cannot be read is its own unit."""
        shape = form(path)
        if shape == "link":
            units.append(link_unit(Path(path), "archive"))
        elif shape == "unreadable":
            units.append(unreadable_unit(path, "archive", errors))
        return shape in ("directory", "bundle")
    if not folder(archive):
        return units
    for round_folder in listing(archive, "archive", units, errors):
        if not folder(round_folder) or "Yuki-Desktop" not in {
                path.name for path in listing(round_folder, "archive", units, errors)}:
            continue
        archived = round_folder / "Yuki-Desktop"
        if not folder(archived):
            continue
        for child in listing(archived, "archive", units, errors):
            if child.name.startswith("._"):
                continue
            shape = form(child)
            if shape in ("link", "unreadable"):
                folder(child)
            elif child.name == "dist" and shape == "directory":
                units += [artifact(path, "archive") for path in listing(child, "archive", units, errors)]
            elif shape != "absent":
                units.append(dict(inventory.unit(child, "evidence", "keep", ["evidence"]), scope="archive"))
    return units


def site_units(site, errors):
    """A site outside the repositories, a link there held whole for review, and a site lstat cannot look
    at kept whole and noted in errors. An update download is an artifact classify() judges against the
    published Releases; a folder there that cannot be listed is noted in errors."""
    path = site["path"]
    shape = form(path)
    if shape == "absent":
        return []
    if shape == "link":
        return [link_unit(path, "outside", site=site["name"])]
    if shape == "unreadable":
        return [unreadable_unit(path, "outside", errors, site=site["name"])]
    if site["rule"] != "refetch":
        kind, classification, reason = SITE_UNITS[site["rule"]]
        return [dict(inventory.unit(path, kind, classification, [reason]), scope="outside", site=site["name"])]
    units = []

    def unlisted(error):
        errors.append(f"{shown(error.filename)} could not be listed: {error.strerror or error}")
        units.append(dict(inventory.unit(Path(error.filename), "unlisted", "keep", ["unreadable"]), scope="outside",
                          site=site["name"]))
    for folder, dirs, files in os.walk(path, onerror=unlisted):
        for name in sorted(dirs + files):
            file = Path(folder) / name
            if inventory.is_link(file):
                units.append(link_unit(file, "outside", site=site["name"]))
            elif name in files and form(file) == "file" and file.suffix.lower() in PACKAGES:
                units.append(dict(inventory.unit(file, "release-download", "needs_review", []), scope="outside",
                                  site=site["name"], artifact="package"))
            elif name in files:
                units.append(dict(inventory.unit(file, "release-download", "needs_review", ["updater-metadata"]),
                                  scope="outside", site=site["name"]))
    return units


def held_for_executor(units, cfg):
    """Hold for review, with clean.py's own reason, every unit whose planned action the pinned clean.py
    would refuse: a decision that does not fit the unit's kind (clean.unfit) or targets where it may
    not act (clean.refusal against the host's standing roots, as clean.py reads them). The plan names
    nothing for deletion that clean.py would not delete."""
    planned, standing = inventory.plan(units)["actions"], None
    for item, action in zip(units, planned):
        if action["action"] in ("keep", "review"):
            continue
        why = clean.unfit(action)
        if why is None:
            standing = clean.standing_roots(cfg) if standing is None else standing
            why = clean.refusal(action, cfg, clean.targets_of(action), standing)
        if why:
            item["classification"] = "needs_review"
            item["reasons"].append(why)


def plan(cfg, platform, places, facts, own=None, accepted=None):
    """The dry-run cleanup plan of Desktop storage on this host, in yuki-core's plan format, published as
    evidence: every host path through a placeholder and evidence_only set, so clean.py never applies
    it. facts: mounted, the mounted disk images; probe, the open-file probe; releases(), the published
    Release assets. An action clean.py would refuse is a review with clean.py's reason. The reclaimable
    total is what clean.freed() frees: a file counts only once the plan's deletions take its every name,
    and what they leave counts as kept. A folder that cannot be listed is an inventory error, and every
    candidate stays while one is. Nothing is deleted, moved or written."""
    repo, errors = cfg["repos"].get("desktop"), []
    units = checkout_units(repo, own, facts["probe"], accepted, errors) if repo else []
    units += archive_units(cfg["archive"], errors)
    for site in sites(platform, places):
        units += site_units(site, errors)
    candidates = [item for item in units if "artifact" in item]
    digest_artifacts(candidates)
    sources, unread = receipt_sources(units, repo)
    receipts = read_receipts(sources, {located(item).name for item in candidates},
                             {item["sha256"] for item in candidates if item.get("sha256")})
    receipts["unread"] += unread + errors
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
    held_for_executor(units, cfg)
    native = inventory.plan(units)
    for entry, item in zip(native["actions"], units):
        entry["scope"] = item["scope"]
        entry.update({key: item[key] for key in ("site", "sha256", "release", "named_by", "unrecognized_files",
                                                 "unrecognized_sample") if item.get(key)})
    going = [entry for entry in native["actions"] if entry["action"] not in ("keep", "review")]
    for entry, freed in zip(going, clean.freed(going)):
        entry["freed_bytes"] = freed
    left = sum(entry["bytes"] - entry["freed_bytes"] for entry in going)  # files another name keeps
    totals = native["totals"]
    totals.update(reclaimable=totals["reclaimable"] - left, keep=totals["keep"] + left, kept_by_other_names=left)
    native["projected_after_bytes"] += left
    native = dict(native, card="DESK-001", receipts={"read": len(sources), "unread": receipts["unread"]},
                  inventory_errors=errors)
    return inventory.evidence_plan(native, ordered(places))


def writable(value):
    """value with every string that is not UTF-8, a POSIX name's bytes os.fsdecode() kept as lone
    surrogates, written with escapes; a dict keeps such a value's exact bytes beside it as <key>_hex, as
    yuki-core's inventory.portable() keeps path_hex, unless the dict has that key already."""
    if isinstance(value, str):
        return value if utf8(value) else shown(value)
    if isinstance(value, (list, tuple)):
        return [writable(item) for item in value]
    if not isinstance(value, dict):
        return value
    written = {}
    for key, item in value.items():
        written[writable(key)] = writable(item)
        if isinstance(item, str) and not utf8(item) and f"{key}_hex" not in value:
            written[f"{key}_hex"] = os.fsencode(item).hex()
    return written


def dump(value):
    """value as every artifact is written: UTF-8 JSON, whatever names it holds."""
    return (json.dumps(writable(value), indent=2, ensure_ascii=False) + "\n").encode("utf-8")


class Inherited:
    """A slot this run joined through its driver's token, as budget.stage() takes a lease: still_held()
    asks budget.held_by() each time whether the token is still the slot's live generation, and once it
    is not keeps saying so, with lost naming why. It opens no stage of its own, starts no child in the
    holder's group and reclaims nothing: only the holder does."""

    def __init__(self, directory, token, policy, holder):
        self.directory, self.token, self.policy = directory, token, policy
        self.generation, self.owner = holder.get("generation"), holder.get("owner")
        self.lost = None

    def still_held(self):
        if self.lost:
            return False
        try:
            budget.held_by(self.directory, self.token, self.policy)
            return True
        except (budget.Busy, OSError, ValueError) as error:
            self.lost = f"generation {self.generation} is no longer the slot's live one: {error}"
            return False

    def open_stage(self, name):
        pass

    def close_stage(self, name):
        pass


@contextlib.contextmanager
def build_slot(cfg, policy, token, owner=OWNER):
    """The host's build slot while this card measures or builds, as (record, held, lease), held() telling
    whether it is still this run's. A run its driver started holding the slot gets the holder's token,
    as yuki-core's ci/check.py passes it in YUKI_V4_LEASE, and joins that slot while the token is its
    live generation: lease is then an Inherited, and the record names that holder and generation. Any
    other run takes the lock yuki-core's cards take, waiting at most the policy's lease wait: lease is
    the budget.Lease, and the record names the generation it took and the recovery the shared K16 slot
    protocol made taking it, which empties a dead holder's temporaries, and what the slot's own
    generation file says of its holder: pid, process start and start time, never its token or machine.
    Once the slot is released the record adds what its release marker says, so the run's own record
    shows it held and released that generation after a later holder has pruned the generation's files.
    A slot that cannot be had is a blocker, and lease is None: nothing is measured without it. A slot
    taken whose setup then fails, an interrupt included, is still released, and the record names the
    release."""
    lease = taken = None
    record = {}
    try:
        try:
            if token:
                holder = budget.held_by(cfg["lock"], token, policy)
                lease = Inherited(cfg["lock"], token, policy, holder)
                record = {"slot": "inherited", "holder": holder.get("owner"), "generation": holder.get("generation")}
            else:
                taken = budget.Lease(cfg["lock"], owner, policy, cfg)
                taken.acquire(timeout=policy["lease"].get("wait_seconds", 3600))
                lease = taken
                record = {"slot": "taken", "owner": owner, "generation": lease.generation,
                          "recovery": lease.recovery, "holder": lease_holder(lease)}
        except (budget.Busy, OSError) as error:
            lease = None
            record = {"slot": "unavailable", "blocker": f"the host's build slot could not be had: {error}"}
            if taken is not None and taken.held:  # acquire() holds the slot before it beats, recovers and logs
                record["blocker"] += f" (generation {taken.generation} was taken, and is released)"
        yield record, (lease.still_held if lease is not None else lambda: False), lease
    finally:  # Ctrl-C included, inside acquire() once it holds the slot as much as after
        if taken is not None and taken.held:
            try:
                taken.release()
                record["released"] = lease_release(taken)
            except OSError as error:
                record["release_failed"] = f"{type(error).__name__}: {error}"
        elif isinstance(lease, Inherited) and lease.lost:
            record["lost"] = lease.lost


def lease_holder(lease):
    """What lease's own generation file records of its holder, None when it is not lease's or cannot be
    read."""
    try:
        holder = budget.parse(budget.read(lease.path(lease.generation)))
    except OSError:
        return None
    if not holder or holder.get("token") != lease.token:
        return None
    return {key: holder.get(key) for key in ("generation", "owner", "pid", "start", "started")}


def lease_release(lease):
    """What lease's release marker records, read right after the release wrote it, and whether the slot
    was lost first."""
    marker = f"lease.{lease.generation}.released"
    try:
        written = budget.parse(budget.read(lease.directory / marker)) or {}
    except OSError:
        written = {}
    return {"generation": lease.generation, "marker": marker, "at": written.get("at"), "lost": lease.lost}


def mounted_images():
    """The backing files of every attached disk image; none off macOS."""
    if budget.platform_name() != "macos":
        return []
    listing = subprocess.run(["hdiutil", "info", "-plist"], capture_output=True, check=True).stdout
    return [Path(image["image-path"]) for image in plistlib.loads(listing).get("images", [])]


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
    """This host's reads for stage_a(); the Release list is read once, and only when a package needs it."""
    cache = {}

    def releases():
        if "list" not in cache:
            cache["list"] = release_assets(repository)
        return cache["list"]
    return {"mounted": mounted_images, "probe": inventory.default_probe, "releases": releases}


# The variables node-gyp 12.4.0 reads for its devdir, in its order of precedence: lib/node-gyp.js:136-157
# sets an option from every npm_config_<name> and npm_package_config_node_gyp_<name> variable, any case,
# the package config ones last so they win, and both win against --devdir on the command line. npm hands
# a script the package config flattened (npm_package_env()), so a nested config reaches the first too.
DEVDIR = (re.compile(r"(?i)^npm_package_config_node_gyp_devdir$"), re.compile(r"(?i)^npm_config_devdir$"))


def routed(folder):
    """Where a build run keeps every cache, log and temporary: folder, the run's own folder in the
    controlled TMPDIR, made as the run starts and removed once it is measured. Every variable this
    process inherits that names where a build child writes is set here or dropped (DROPPED), so none of
    them reaches a child with a place of its own. npm's cache and logs, Electron's download cache
    (electron install.js reads electron_config_cache), electron-builder's, Playwright's and node-gyp's
    devdir (npm_config_devdir) each get a folder there, and so does the build's home: @electron/get,
    electron-builder's own Electron download and @electron/rebuild take os.homedir() or the platform's
    cache folder, which env-paths reads from HOME, the XDG folders and, on Windows, USERPROFILE,
    LOCALAPPDATA and APPDATA."""
    folder = Path(folder)
    home, tmp = folder / "home", folder / "tmp"
    return {"TMPDIR": str(tmp), "TEMP": str(tmp), "TMP": str(tmp), "npm_config_cache": str(folder / "npm-cache"),
            "npm_config_logs_dir": str(folder / "npm-logs"), "npm_config_devdir": str(folder / "node-gyp"),
            "electron_config_cache": str(folder / "electron"), "ELECTRON_CACHE": str(folder / "electron"),
            "ELECTRON_BUILDER_CACHE": str(folder / "electron-builder"),
            "PLAYWRIGHT_BROWSERS_PATH": str(folder / "playwright"), "HOME": str(home), "USERPROFILE": str(home),
            "XDG_CACHE_HOME": str(home / ".cache"), "XDG_CONFIG_HOME": str(home / ".config"),
            "XDG_DATA_HOME": str(home / ".local/share"), "XDG_STATE_HOME": str(home / ".local/state"),
            "LOCALAPPDATA": str(home / "AppData/Local"), "APPDATA": str(home / "AppData/Roaming")}


# Inherited variables no build child gets: Node's compile cache and coverage folder, which name where
# every Node process writes, and NODE_OPTIONS, which may name more (--diagnostic-dir, --report-directory,
# --cpu-prof-dir and the like) and which stage B sets to its probe alone, as it sets npm's node-options,
# which npm hands its scripts as NODE_OPTIONS in its place; the runner's lease token, which a package's
# script has no use for. No inherited GIT_ variable reaches one either (git_env()).
DROPPED = ("NODE_COMPILE_CACHE", "NODE_V8_COVERAGE", "NODE_OPTIONS", "npm_config_node_options", "YUKI_V4_LEASE")


def git_env(folder):
    """What git, and the ssh git runs, get in a build run with folder (routed()): npm 10.9.2's pacote runs
    git for a git dependency, such as Desktop's meniscus-glass, when its tarball cannot be had, and git
    falls back to ssh; both are native children the probe never sees, and @npmcli/git hands them npm's
    own environment. No inherited GIT_ variable reaches them, so no trace target, configuration or
    command of the parent's does; git reads the run home's configuration alone, never the system's, and
    prompts for nothing; ssh reads no user configuration (OpenSSH finds ~/.ssh through the login account,
    whatever HOME says), keeps a host key it accepts in the run home, never the login account's
    known_hosts, and shares no connection, all set in the run's own ssh configuration (make_home()). A
    dependency's commit is pinned in package-lock.json, so the content does not rest on the key."""
    config = (Path(folder) / "home/.ssh/config").as_posix()
    return {"GIT_CONFIG_GLOBAL": str(Path(folder) / "home/.gitconfig"), "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_TERMINAL_PROMPT": "0",
            "GIT_SSH_COMMAND": "ssh -F " + shlex.quote(config)}  # git runs it through a shell, on Windows too


def make_home(folder):
    """The run home's folders and the ssh configuration git_env() names, the only one ssh reads: the run's
    known_hosts as OpenSSH reads an argument (in double quotes, \\ and " escaped, % doubled, as its
    tokens take it), a new host key accepted there alone, no shared connection."""
    ssh = Path(folder) / "home/.ssh"
    budget.make_real_dir(ssh)
    known = (ssh / "known_hosts").as_posix().replace("\\", "\\\\").replace('"', '\\"').replace("%", "%%")
    (ssh / "config").write_text("# DESK-001 stage B: ssh reads no user configuration in a build run\n"
                                f'UserKnownHostsFile "{known}"\nStrictHostKeyChecking accept-new\nUpdateHostKeys no\n'
                                "ControlMaster no\nControlPath none\n", encoding="utf-8")


def git_problems(env, env_root, platform=None):
    """Why git or the ssh it runs would, with env, read configuration or write outside env_root: a GIT_
    variable git_env() does not set, the system's configuration, a global one outside, a prompt, or an
    ssh command that is not git_env()'s: ssh -F with a configuration in env_root, the one make_home()
    writes, and nothing else."""
    platform = platform or budget.platform_name()
    ours = {norm(name) for name in git_env(".")}
    problems = [f"{name} reaches git, which reads or writes where it says: {value}"
                for name, value in env.items() if norm(name).startswith("git_") and norm(name) not in ours]
    if lookup(env, "GIT_CONFIG_NOSYSTEM") != "1":
        problems.append("git would read the system's configuration: GIT_CONFIG_NOSYSTEM is not 1")
    if lookup(env, "GIT_TERMINAL_PROMPT") != "0":
        problems.append("git could prompt: GIT_TERMINAL_PROMPT is not 0")
    config = lookup(env, "GIT_CONFIG_GLOBAL")
    if not within(config, env_root, platform):
        problems.append(f"git's global configuration lies outside the controlled environment: {config}")
    command = lookup(env, "GIT_SSH_COMMAND")
    try:
        words = shlex.split(command or "")  # as the shell git runs it through reads it
    except ValueError:
        words = []
    if not (len(words) == 3 and words[:2] == ["ssh", "-F"] and within(words[2], env_root, platform)):
        problems.append(f"the ssh git runs would read or write outside the controlled environment: {command}")
    return problems


def norm(name):
    """A variable's name as npm and Windows read it: case ignored, and a dash in an npm config name the
    same as an underscore."""
    return name.lower().replace("-", "_")


# No build child gets a credential to sign, notarize or publish with, electron-builder looks for no
# signing identity of its own, and npm makes no audit, funding or update-notifier request.
SECRETS = re.compile(r"(?i)^(CSC_|WIN_CSC_|APPLE_|GH_TOKEN$|GITHUB_TOKEN$|GITHUB_RELEASE_TOKEN$)")
FIXED = {"CSC_IDENTITY_AUTO_DISCOVERY": "false", "npm_config_audit": "false", "npm_config_fund": "false",
         "npm_config_update_notifier": "false"}


def node_gyp_devdir(env, home, cache):
    """The devdir node-gyp 12.4.0 takes with env: the value of the first kind of DEVDIR variable env
    holds, as bin/node-gyp.js:19-25 reads it, a leading ~ the home folder and an empty one its env-paths
    cache. None when env holds two different values of one kind, as which wins then depends on the
    order of the environment."""
    for pattern in DEVDIR:
        values = {value for name, value in env.items() if pattern.match(name)}
        if len(values) > 1:
            return None
        if values:
            value = values.pop()
            break
    else:
        value = ""
    if not value:
        return cache("node-gyp")
    return Path(str(home) + value[1:]) if value.startswith("~") else Path(value)


def js_keys(value):
    """value's keys in JavaScript's order for an object JSON.parse made: array index keys first, in
    numeric order, then the others in the order they came."""
    def index(key):
        return re.fullmatch(r"0|[1-9][0-9]*", key) is not None and int(key) < 2 ** 32 - 1
    return sorted(filter(index, value), key=int) + [key for key in value if not index(key)]


def js_string(value):
    """String(value) in JavaScript for a JSON number or true."""
    if value is True:
        return "true"
    if isinstance(value, int):
        return str(value) if abs(value) <= 2 ** 53 else js_string(float(value))
    if value.is_integer() and abs(value) < 1e21:
        return str(int(value))
    digits = repr(value)  # the shortest digits that read back as value, as JavaScript picks them
    if "e" not in digits:
        return digits
    if 1e-7 <= abs(value) < 1e21:
        return format(decimal.Decimal(digits), "f")
    mantissa, exponent = digits.split("e")
    return f"{mantissa}e{int(exponent):+d}"


def npm_package_env(package):
    """The variables npm 10.9.2 hands a package's scripts from its package.json, as @npmcli/run-script
    9.0.2 lib/package-envs.js makes them: name, version, config, engines and bin under npm_package_, a
    nested object's keys and an array's indexes joined to their parent's by "_", null and false as "",
    other values as JavaScript's String() writes them. Keys go in JavaScript's order, so of two keys that
    flatten alike the later one's value is what a script sees. npm turns a bin string into an object
    first, which this leaves as it is: it moves no node-gyp setting."""
    env = {}

    def flatten(values, prefix):
        for key in js_keys(values):
            value = values[key]
            if value is None or value is False:
                env[prefix + key] = ""
            elif isinstance(value, list):
                for index, item in enumerate(value):
                    flatten({f"{key}_{index}": item}, prefix)
            elif isinstance(value, dict):
                flatten(value, f"{prefix}{key}_")
            else:
                env[prefix + key] = value if isinstance(value, str) else js_string(value)
    flatten({key: package[key] for key in ("name", "version", "config", "engines", "bin") if key in package},
            "npm_package_")
    return env


def package_json(folder):
    """(the package.json npm runs scripts of in folder, why it cannot be read): {} when there is none."""
    path = Path(folder) / "package.json"
    if form(path) == "absent":
        return {}, []
    handle = inventory.open_regular(path)
    if handle is None:
        return {}, [f"package.json at {shown(path)} is no regular file npm could read"]
    with handle:
        try:
            value = json.load(handle)
        except (OSError, ValueError, RecursionError) as error:
            return {}, [f"package.json at {shown(path)} could not be read: {error}"]
    if not isinstance(value, dict):
        return {}, [f"package.json at {shown(path)} is not a JSON object"]
    return value, []


def tool_paths(env, platform):
    """Where npm 10.9.2 keeps its cache, and each tool package-lock.json pins writes outside node_modules
    when npm runs it with env on platform, as its source reads it: electron 42.11.15 install.js:46,
    @electron/get 5.1.0 and 3.1.0 Cache.js (env-paths 3.0.0 and 2.2.1), app-builder-lib 26.15.6
    util/electronGet.js:39, @electron/rebuild 4.2.1 constants.js:3 and rebuild.js:48, node-gyp 12.4.0
    lib/node-gyp.js:136-157 and bin/node-gyp.js:19-25. npm reads npm_config_cache in any case, else
    ~/.npm, on Windows %LocalAppData%/npm-cache, and keeps its logs in npm_config_logs_dir, else the
    cache's _logs."""
    def get(name):
        return lookup(env, name)  # Windows names ignore case, and npm's both case and dashes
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
    npm = get("npm_config_cache")
    npm = Path(npm) if npm else Path(get("LOCALAPPDATA") or home / "AppData/Local") / "npm-cache" \
        if platform == "windows" else home / ".npm"
    logs = get("npm_config_logs_dir")
    return {"npm cache": npm, "npm logs": Path(logs) if logs else npm / "_logs",
            "electron install.js electron_config_cache": Path(get("electron_config_cache") or cache("electron")),
            "@electron/get default cache": cache("electron"),
            "electron-builder ELECTRON_BUILDER_CACHE": Path(get("ELECTRON_BUILDER_CACHE") or cache("electron-builder")),
            "@electron/rebuild headers": home / ".electron-gyp",
            "@electron/rebuild module cache": home / ".electron-rebuild-cache",
            "node-gyp devdir": node_gyp_devdir(env, home, cache)}


def routing_problems(env, platform, env_root):
    """Every place env would have a build child write outside env_root: each pinned tool's path as it
    reads env on platform (tool_paths()), and each variable of PLACES env sets, a path of this host."""
    top = Path(env_root).resolve()
    problems = []
    for tool, path in tool_paths(env, platform).items():
        resolved = Path(path).resolve() if path is not None and Path(path).is_absolute() else None
        if resolved is None or resolved != top and top not in resolved.parents:
            problems.append(f"{tool} writes outside the controlled environment: {path}")
    for name in PLACES:
        value = lookup(env, name)
        if value is not None and not within(value, env_root, budget.platform_name()):
            problems.append(f"{name} names a place outside the controlled environment: {value}")
    return problems + git_problems(env, env_root)


def child_env(policy, cfg, env=None, platform=None, package=None, folder=None):
    """The environment npm runs with in a build run, and why it may not: every controlled variable of
    yuki-core's policy, the host's toolchain settings, routed(folder), FIXED and git_env(folder), over this
    process's environment without any variable node-gyp would take for its devdir over the controlled one,
    without DROPPED, any GIT_ variable and SECRETS, then env. folder defaults to one in the controlled TMPDIR. Problems:
    budget.check_env()'s, and every place a pinned tool would write outside the env root, node-gyp's
    devdir as it would take it with package, the variables npm adds for the package.json it runs
    (npm_package_env()), over that environment. The controlled directories are made, nothing else."""
    platform = platform or budget.platform_name()
    controlled = {**budget.controlled_env(policy, cfg["controlled_root"], cfg["env_root"]), **budget.toolchain_env(cfg)}
    folder = folder or Path(controlled["TMPDIR"]) / "desktop-stage"
    controlled.update(routed(folder), **FIXED, **git_env(folder))
    names = {norm(name) for name in [*controlled, *DROPPED]}
    inherited = {k: v for k, v in os.environ.items() if norm(k) not in names and not norm(k).startswith("git_")
                 and not any(pattern.match(norm(k)) for pattern in DEVDIR) and not SECRETS.match(k)}
    child = {**inherited, **controlled, **(env or {})}
    required = policy["required_env"]
    if os.name == "nt":
        child, required = {k.upper(): v for k, v in child.items()}, sorted({n.upper() for n in required})
    problems = budget.check_env(child, dict(policy, required_env=required), cfg["controlled_root"], cfg["env_root"])
    scripts = {**child, **{name.upper() if os.name == "nt" else name: value for name, value in (package or {}).items()}}
    return child, problems + routing_problems(scripts, platform, cfg["env_root"])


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
        entries = inventory.status_entries(repo, *STATUS)
        trees = inventory.worktrees(repo)
        if entries is None or trees is None:
            problems.append(f"git cannot list the {name} checkout's ignored, untracked and worktree paths at {repo}")
            continue
        problems += [f"git cannot open {rel} in the {name} checkout" for code, rel in entries if code == "!?"]
        paths += [Path(repo) / rel.rstrip("/") for code, rel in entries if code in ("!!", "??")]
        paths += [Path(w["worktree"]) for w in trees if Path(repo).resolve() not in Path(w["worktree"]).resolve().parents]
    return paths, problems


def leftover_images(paths):
    """Scratch disk images at or below paths, each judged in its own form as the plan judges one
    (scratch_image()), links not followed, and the paths and folders that could not be read."""
    found, unreadable = [], []
    for top in map(Path, paths):
        shape = form(top)
        if shape == "unreadable":
            unreadable.append(top)
            continue
        if shape in ("absent", "link"):
            continue
        if scratch_image(top):
            found.append(top)
            continue
        if shape != "directory":
            continue
        for folder, dirs, files in os.walk(top, onerror=lambda error: unreadable.append(error.filename)):
            found += [Path(folder) / name for name in files + dirs if scratch_image(Path(folder) / name)]
    return found, [f"{shown(path)} could not be read for leftover images" for path in unreadable]


CHILD_RECORDS = "DESK001_CHILD_RECORDS"  # where the probe writes a Node child's record
# The variables that name a place a build child writes, each judged as it saw it: every one routed()
# sets, Node's own that DROPPED keeps from it, and K16's shared roots in the env root (yuki-core's
# controlled_env), which a script could still point elsewhere.
PLACES = (*routed(".").keys(), "NODE_COMPILE_CACHE", "NODE_V8_COVERAGE", "CARGO_TARGET_DIR", "CARGO_HOME",
          "UV_CACHE_DIR", "PIP_CACHE_DIR", "YUKI_E2E_OUTPUT", "GIT_CONFIG_GLOBAL")
# The variables a Node child of a build reports: those, node-gyp's devdir as npm hands a package's config,
# the script and package npm runs it for, and every GIT_ one, which the git it may run inherits.
CHILD_NAMES = (*PLACES, "npm_package_config_node_gyp_devdir", "npm_lifecycle_event", "npm_package_name")
# Loaded into every Node process of a build run through NODE_OPTIONS, npm's own and every script's,
# postinstall included. A record is padded to whole 4 KiB blocks, so its size never depends on a
# process id and a stage's footprint is the same on every run.
PROBE = ("'use strict'\n"
         "// DESK-001 stage B: where this Node process keeps caches and temporaries, as it sees them.\n"
         f"const dir = process.env.{CHILD_RECORDS}\n"
         "if (dir) {\n"
         "  try {\n"
         "    const fs = require('fs'), os = require('os'), path = require('path')\n"
         f"    const wanted = new Set({json.dumps([norm(name) for name in CHILD_NAMES])})\n"
         "    const env = {}\n"
         "    for (const [name, value] of Object.entries(process.env))\n"
         "      if (wanted.has(name.toLowerCase().replace(/-/g, '_')) || /^git_/i.test(name)) env[name] = value\n"
         "    let text = JSON.stringify({pid: process.pid, ppid: process.ppid, argv: process.argv.slice(1, 3), env,\n"
         "                               tmpdir: os.tmpdir(), homedir: os.homedir()})\n"
         "    text += ' '.repeat((4096 - (Buffer.byteLength(text) % 4096)) % 4096)\n"
         "    fs.mkdirSync(dir, {recursive: true})\n"
         "    const name = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.json`\n"
         "    fs.writeFileSync(path.join(dir, name), text)\n"
         "  } catch {}\n"
         "}\n")


def within(path, top, platform):
    """Whether path names top or a place below it, as platform reads paths: on Windows with either
    separator and case ignored, a drive or share required. A path of this machine's own form is resolved
    first, links and all. A relative path or None is never within."""
    if path is None or not str(path):
        return False
    path, top, windows = str(path), str(top), platform == "windows"
    if windows and not (ntpath.splitdrive(path)[0] and ntpath.isabs(path)) or not windows and not posixpath.isabs(path):
        return False
    if windows == (os.name == "nt"):
        path, top = os.path.realpath(path), os.path.realpath(top)
    paths = ntpath if windows else posixpath
    path, top = paths.normpath(path), paths.normpath(top)
    if windows:
        path, top = ntpath.normcase(path), ntpath.normcase(top)
    separator = "\\" if windows else "/"
    return path == top or path.startswith(top.rstrip(separator) + separator)


def lookup(env, name):
    """env's value of name as npm reads its config and Windows any variable, case ignored and a dash the
    same as an underscore; None when unset."""
    return next((value for key, value in env.items() if norm(key) == norm(name)), None)


def child_places(record, platform):
    """Every place a Node child the probe recorded keeps caches, logs or temporaries, by what it
    reported: where each pinned tool would write with its variables (tool_paths()), each variable of
    PLACES it has, and the folders Node itself gave it for os.tmpdir() and os.homedir()."""
    env = record.get("env") or {}
    found = dict(tool_paths(env, platform))
    found.update({name: value for name in PLACES if (value := lookup(env, name))})
    found.update({"os.tmpdir()": record.get("tmpdir"), "os.homedir()": record.get("homedir")})
    return found


def program(record, cwd=None):
    """What a child ran, as the evidence names it: its script relative to the checkout cwd, else the
    script's last three components, then its first argument."""
    argv = [str(arg) for arg in record.get("argv") or [] if arg is not None]
    if not argv:
        return "node"
    try:
        script = Path(argv[0]).relative_to(cwd).as_posix() if cwd else None
    except ValueError:
        script = None
    script = script or "/".join([part for part in re.split(r"[\\/]", argv[0]) if part][-3:])
    return " ".join([script, *argv[1:2]])


def runs_program(record, name):
    """Whether the child's script is the program name: a folder of its path, or its file without the
    extension."""
    argv = record.get("argv") or []
    parts = [part for part in re.split(r"[\\/]", str(argv[0])) if part] if argv and argv[0] else []
    return bool(parts) and (name in parts or parts[-1].rsplit(".", 1)[0] == name)


def script_programs(script):
    """The program each command of a package.json script starts: the first word of each, past variable
    assignments; a node command names its script's file without the extension."""
    found = []
    for command in re.split(r"&&|\|\||[;|]", script or ""):
        words = [word for word in command.split() if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", word)]
        if words:
            word = words[0]
            if word == "node" and len(words) > 1:
                word = re.split(r"[\\/]", words[1])[-1].rsplit(".", 1)[0]
            found.append(word)
    return list(dict.fromkeys(found))


def expected_children(command, package, dependencies=()):
    """(script, program) of every child npm must start for command, by package's scripts: npm ci runs the
    root package's install scripts, npm run X runs preX, X and postX. Each program the script starts runs
    as a Node child with npm_lifecycle_event set to that script. npm exec ... -- X runs X itself, as
    npm 10's libnpmexec does, with npm_lifecycle_event npx. npm ci also prepares each git dependency in
    dependencies, as git_dependencies() recorded them once it passed: (script, program, its package) of
    each child its prepare must start."""
    scripts = package.get("scripts") if isinstance(package.get("scripts"), dict) else {}
    args = list(command[1:])
    if args[:1] == ["exec"] and "--" in args[:-1]:
        return [("npx", re.split(r"[\\/]", str(args[args.index("--") + 1]))[-1])]
    if args[:1] == ["ci"]:
        events = [event for event in ("preinstall", "install", "postinstall", "prepare") if event in scripts]
    elif args[:1] == ["run"] and len(args) > 1:
        events = [event for event in ("pre" + args[1], args[1], "post" + args[1]) if event in scripts]
    else:
        events = []
    found = [(event, name) for event in events for name in script_programs(scripts[event])]
    if args[:1] == ["ci"]:
        found += [(event, name, dependency["package"]) for dependency in dependencies
                  for event, name in dependency.get("expects") or []]
    return found


def git_dependencies(cwd, logs=None):
    """(each git dependency package-lock.json in cwd locks, which pacote fetches and prepares from its
    source; why one cannot be told): its package, its path under node_modules, its resolved spec, the
    prepare script of the package.json npm installed there, [script, program] of each child that script
    and each npm run it makes must start, and how npm fetched it by its debug logs in logs (fetched()).
    Read once npm ci has passed, so that no later step changes it. A lock or an installed package.json
    that cannot be read, or is not there, is a problem."""
    lock = Path(cwd) / "package-lock.json"
    if form(lock) == "absent":
        return [], []
    try:
        packages = json.loads(lock.read_text(encoding="utf-8")).get("packages") or {}
    except (OSError, ValueError, AttributeError) as error:
        return [], [f"package-lock.json could not be read for its git dependencies: {error}"]
    found, problems = [], []
    for path, entry in packages.items():
        resolved = str((entry or {}).get("resolved") or "") if isinstance(entry, dict) else ""
        if path.startswith("node_modules/") and resolved.startswith(("git+", "git:", "github:")):
            installed, unread = package_json(Path(cwd) / path)
            if form(Path(cwd) / path / "package.json") == "absent":
                unread = [f"the git dependency {path} has no package.json where npm ci installed it: what its "
                          "prepare starts is unknown"]
            problems += unread
            scripts = installed.get("scripts") if isinstance(installed.get("scripts"), dict) else {}
            prepare = scripts.get("prepare")
            runs = ["prepare"] + [event for target in re.findall(r"\bnpm run ([\w:.-]+)", prepare)
                                  for event in ("pre" + target, target, "post" + target) if event in scripts] \
                if prepare else []
            found.append({"package": installed.get("name") or path.rsplit("node_modules/", 1)[-1], "path": path,
                          "resolved": resolved, "prepare": prepare,
                          "expects": [[event, name] for event in runs for name in script_programs(scripts[event])],
                          "fetched": fetched(resolved, logs)})
    return found, problems


def fetched(resolved, logs):
    """How npm fetched the git dependency resolved, by the requests npm-registry-fetch logged ("http fetch
    GET <status> <url>", "http cache <url>") in npm's debug logs in logs: pacote 19 first fetches a GitHub
    repository's codeload tarball, and clones it with git, over https and then ssh, once that fails with
    an HTTP status (lib/git.js). "tarball" when the tarball came, "git" when it failed so, "unknown" when
    no request for it is logged; with the requests."""
    hosted = re.search(r"(?:github\.com[:/]|^github:)([^/#]+)/([^/#]+?)(?:\.git)?(?:#|$)", resolved)
    requests = []
    if hosted and logs is not None and plain_dir(logs):
        url = re.escape(f"https://codeload.github.com/{hosted[1]}/{hosted[2]}/") + r"\S*"
        for path in sorted(Path(logs).glob("*.log")):
            with contextlib.suppress(OSError):
                text = path.read_text(encoding="utf-8", errors="replace")
                requests += re.findall(r"\bhttp (?:fetch )?((?:[A-Z]+ \d{3}|cache) " + url + ")", text)
    codes = [int(found[1]) for found in (re.match(r"[A-Z]+ (\d{3})", request) for request in requests) if found]
    method = "tarball" if any(code < 400 for code in codes) or any(r.startswith("cache ") for r in requests) \
        else "git" if codes else "unknown"
    return {"method": method, "requests": requests}


def child_problems(records, env_root, platform, expected=()):
    """Why the Node children of one build step did not keep every cache and temporary in the env root:
    a place one reported outside it, git variables one would hand the git it runs (git_problems()), no
    child reported at all, or a program the step's scripts start that never ran with the probe, whose
    caches would then be unproven. expected: (script, program) or (script, program, package)."""
    problems = [] if records else ["no child process reported where it keeps caches and temporaries"]
    for record in records:
        event = lookup(record.get("env") or {}, "npm_lifecycle_event")
        for place, path in child_places(record, platform).items():
            if not within(path, env_root, platform):
                problems.append(f"a child escapes the controlled roots: {program(record)} ({event or 'npm'}) "
                                f"keeps {place} at {path}")
        problems += [f"a child would hand git what escapes the controlled roots: {program(record)} "
                     f"({event or 'npm'}): {problem}"
                     for problem in git_problems(record.get("env") or {}, env_root, platform)]
    for event, name, *package in expected:
        if not any(lookup(r.get("env") or {}, "npm_lifecycle_event") == event and runs_program(r, name)
                   and (not package or lookup(r.get("env") or {}, "npm_package_name") == package[0]) for r in records):
            whose = f"{package[0]}'s " if package else ""
            problems.append(f"no child of {whose}{event} script ran {name} with the probe: where it writes is unproven")
    return list(dict.fromkeys(problems))


def child_records(folder):
    """The records the probe wrote in folder, and how many could not be read."""
    records, unread = [], 0
    if plain_dir(folder):
        for path in sorted(Path(folder).iterdir()):
            try:
                records.append(json.loads(path.read_text(encoding="utf-8")))
            except (OSError, ValueError):
                unread += 1
    return records, unread


def children_summary(records, unread, cwd, platform):
    """What a step's Node children ran, by script and package, how many processes each, and every place
    they keep caches and temporaries."""
    programs, places = {}, {}
    for record in records:
        env = record.get("env") or {}
        key = (program(record, cwd), lookup(env, "npm_lifecycle_event"), lookup(env, "npm_package_name"))
        programs[key] = programs.get(key, 0) + 1
        for place, path in child_places(record, platform).items():
            places.setdefault(place, set()).add(None if path is None else str(path))
    return {"recorded": len(records), "unreadable": unread,
            "programs": [{"program": name, "event": event, "package": package, "processes": count}
                         for (name, event, package), count in sorted(programs.items(), key=str)],
            "places": {place: sorted(paths, key=str) for place, paths in sorted(places.items())}}


def sizes(cwd, folder):
    """What a run leaves before its cleanup: each output in the checkout, each cache folder of its own,
    and any DMG in dist."""
    dist = Path(cwd) / "dist"
    return {"outputs": {name: measured(Path(cwd) / name) for name in OUTPUTS if os.path.lexists(Path(cwd) / name)},
            "caches": {sub.name: measured(sub) for sub in sorted(Path(folder).iterdir())} if plain_dir(folder) else {},
            "dmg": {path.name: os.lstat(path).st_size for path in sorted(dist.glob("*.dmg"))}
            if plain_dir(dist) else {}}


# Starts every POSIX step, in a process group of its own: it runs the step as its child, writes the
# child's exit code to its stdin, a socket whose other end the card holds, and stays. Once that end
# closes, when the card ends the step or dies at any moment, before or after the child exits, it ends
# its whole group, itself included, so no process of the step outlives the card.
KEEPER = ("import os, signal, socket, sys, threading\n"
          "link = socket.socket(fileno=os.dup(0))\n"
          "null = os.open(os.devnull, os.O_RDONLY)\n"
          "os.dup2(null, 0)\n"
          "os.close(null)\n"
          "child = os.fork()\n"
          "if child == 0:\n"
          "    link.close()\n"
          "    for name in ('SIGPIPE', 'SIGXFSZ'):\n"
          "        signal.signal(getattr(signal, name), signal.SIG_DFL)\n"
          "    try:\n"
          "        os.execv(sys.argv[1], sys.argv[2:])\n"
          "    except OSError as error:\n"
          "        os.write(2, f'{sys.argv[1]}: {error}\\n'.encode())\n"
          "    os._exit(127)\n"
          "def watching():\n"
          "    try:\n"
          "        while link.recv(1):\n"
          "            pass\n"
          "    finally:\n"
          "        os.killpg(0, signal.SIGKILL)\n"
          "threading.Thread(target=watching, daemon=True).start()\n"
          "code = os.waitstatus_to_exitcode(os.waitpid(child, 0)[1])\n"
          "try:\n"
          "    link.sendall(f'{code}\\n'.encode())\n"
          "except OSError:\n"
          "    pass\n"
          "threading.Event().wait()\n")


class Running(Exception):
    """A step's processes still ran GROUP_GRACE seconds after the step was ended; interrupt, the interrupt
    that ended the step, if one did, which propagates once this is recorded."""

    def __init__(self, message, interrupt=None):
        super().__init__(message)
        self.interrupt = interrupt


class StepFailed(Exception):
    """A command of a step that runs several exited non-zero."""

    def __init__(self, command, done):
        self.done = done
        tail = (done.stdout + done.stderr).decode("utf-8", "replace")[-400:]
        super().__init__(f"{' '.join(map(str, command))} exited {done.returncode}: {tail}")


def gone(group, grace=None):
    """Wait up to grace seconds (GROUP_GRACE) for POSIX process group `group` to have no process left."""
    deadline = time.monotonic() + (GROUP_GRACE if grace is None else grace)
    while budget.group_alive(group):
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.1)
    return True


def run_step(command, *, cwd, env, timeout, lease):
    """subprocess.run for one command of a build run, ended with every process it started when it exits
    or runs over timeout (subprocess.TimeoutExpired), and returning only once none of them runs. On
    Windows it runs in a job of its own (run_in_job()). On POSIX it runs through KEEPER in a process
    group of its own: through the lease's spawn() when this process took the slot, so the slot stays live
    while any of it runs; otherwise, in a run that joined its driver's slot, in a session of its own.
    KEEPER ends the group if this process dies. The group is signalled while its leader, KEEPER, is
    unreaped, so its number is still the group's; Running is raised when a process of it is still alive
    GROUP_GRACE seconds later. An interrupt, Ctrl-C included, ends the group the same way and propagates
    only once the group is gone, else in Running. Nothing starts once the slot is no longer this run's."""
    if not lease.still_held():
        raise RuntimeError(f"the build slot was lost ({lease.lost}): {' '.join(map(str, command[:2]))} never started")
    if os.name == "nt":
        return run_in_job(command, cwd=cwd, env=env, timeout=timeout, lease=lease)
    mine, theirs = socket.socketpair()
    options = {"cwd": cwd, "env": env, "stdout": subprocess.PIPE, "stderr": subprocess.PIPE, "stdin": theirs.fileno()}
    try:
        keeper = [sys.executable, "-I", "-S", "-c", KEEPER, budget.executable(command, options), *map(str, command)]
        if isinstance(lease, budget.Lease) and lease.held:
            process = lease.spawn(keeper, **options)
            end = lease.end
        else:
            process = subprocess.Popen(keeper, start_new_session=True, **options)

            def end(process):
                for _ in range(2):  # the second time, anything it started as it died
                    with contextlib.suppress(ProcessLookupError, PermissionError):
                        os.killpg(process.pid, signal.SIGKILL)
                    budget.exited(process.pid)
                process.wait()
    except BaseException:
        mine.close()
        raise
    finally:
        theirs.close()
    streams = budget.Streams(process, None)
    code = interrupt = None
    try:
        code = exit_code(mine, timeout)
    except BaseException as error:  # Ctrl-C included: the group is ended and confirmed gone before it propagates
        interrupt = error
    end(process)
    mine.close()
    output, errors = streams.collect()
    if not gone(process.pid):
        raise Running(f"{' '.join(map(str, command[:2]))}: a process of its group {process.pid} still runs "
                      f"{GROUP_GRACE} s after it was ended", interrupt)
    if interrupt is not None:
        raise interrupt
    if code is None:
        raise subprocess.TimeoutExpired(command, timeout, output, errors)
    return subprocess.CompletedProcess(command, process.returncode if code == "gone" else code, output, errors)


def exit_code(link, timeout):
    """The exit code KEEPER writes on link once the step's child exits, within timeout seconds; None when
    it is not written in time, "gone" when KEEPER ended without writing it."""
    deadline, data = time.monotonic() + timeout, b""
    while not data.endswith(b"\n"):
        left = deadline - time.monotonic()
        if left <= 0:
            return None
        link.settimeout(left)
        try:
            chunk = link.recv(64)
        except TimeoutError:
            return None
        if not chunk:
            return "gone"
        data += chunk
    return int(data)


def run_in_job(command, *, cwd, env, timeout, lease):
    """Windows: one command of a build run in a job of its own (start_in_job()), nested in the slot's job
    when this process took the slot. The job is terminated when the command exits, runs over timeout or is
    interrupted, and then waited on until no process of it is active, not only its leader: one still
    cancelling its I/O may outlive the leader. Every wait after the termination shares one deadline,
    GROUP_GRACE seconds on; Running is raised when the job could not be terminated or still has an active
    process then. An interrupt, Ctrl-C included, propagates only once the job is empty, else in Running."""
    kernel = budget._win()[2]
    options = {"cwd": cwd, "env": env, "stdout": subprocess.PIPE, "stderr": subprocess.PIPE,
               "stdin": subprocess.DEVNULL}
    outer = lease.job() if isinstance(lease, budget.Lease) and lease.held else None
    process, job = start_in_job(budget.on_path(command, env), options, outer)
    streams = budget.Streams(process, None)
    done, interrupt = False, None
    try:
        process.wait(timeout)
        done = True
    except subprocess.TimeoutExpired:
        pass
    except BaseException as error:  # Ctrl-C included: the job is ended and confirmed empty before it propagates
        interrupt = error
    deadline = time.monotonic() + GROUP_GRACE
    try:
        empty = bool(kernel.TerminateJobObject(job, 1)) and job_empty(job, deadline)
        with contextlib.suppress(subprocess.TimeoutExpired):
            process.wait(max(0.0, deadline - time.monotonic()))
    finally:
        kernel.CloseHandle(job)  # its last handle: whatever the job still holds is ended with it
        output, errors = streams.collect()
    if not empty:
        raise Running(f"{' '.join(map(str, command[:2]))}: its job could not be terminated, or a process of it "
                      f"still runs {GROUP_GRACE} s after", interrupt)
    if interrupt is not None:
        raise interrupt
    if not done:
        raise subprocess.TimeoutExpired(command, timeout, output, errors)
    return subprocess.CompletedProcess(command, process.returncode, output, errors)


class _BasicLimits(ctypes.Structure):  # JOBOBJECT_BASIC_LIMIT_INFORMATION
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", ctypes.c_uint32), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", ctypes.c_uint32),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", ctypes.c_uint32), ("SchedulingClass", ctypes.c_uint32)]


class _Limits(ctypes.Structure):  # JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    _fields_ = [("BasicLimitInformation", _BasicLimits), ("IoInfo", ctypes.c_uint64 * 6),
                ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]


def start_in_job(command, options, outer=None):
    """budget.start_in_job, the step's own job first set to end every process in it once its last handle
    closes (JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE): only this process holds it, so a card that dies takes its
    step with it, whatever its runner does. The child starts suspended and runs only once it is in that
    job, nested in outer when given."""
    kernel = budget._win()[2]
    job = kernel.CreateJobObjectW(None, None)
    if not job:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        limits = _Limits()
        limits.BasicLimitInformation.LimitFlags = 0x2000
        setting = kernel.SetInformationJobObject
        setting.argtypes = (ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32)
        setting.restype = ctypes.c_int
        if not setting(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):  # JobObjectExtendedLimitInformation
            raise ctypes.WinError(ctypes.get_last_error())
        process = subprocess.Popen(command, creationflags=options.pop("creationflags", 0) | 0x4, **options)
    except BaseException:
        kernel.CloseHandle(job)
        raise
    try:
        budget.join_jobs([j for j in (outer, job) if j], process.pid)
    except BaseException:
        process.kill()
        process.wait()
        kernel.CloseHandle(job)
        raise
    return process, job


def job_empty(job, deadline):
    """Wait until deadline, a time.monotonic() value, for Windows job `job` to have no active process. A
    job that cannot be queried is not known to be empty."""
    ctypes, kernel = budget._win()[0], budget._win()[2]
    info = ctypes.create_string_buffer(48)  # JOBOBJECT_BASIC_ACCOUNTING_INFORMATION
    while kernel.QueryInformationJobObject(job, 1, info, 48, None):
        if int.from_bytes(info.raw[40:44], "little") == 0:  # ActiveProcesses
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(0.1)
    return False


def run_once(name, cfg, policy, steps, *, cwd, folder, lease, env=None, sites=(), measure, mounted,
             reclaim=False, prepare=None, finish=None, node=True, save=None):
    """One build run as one K16 stage in a slot this process took (a budget.Lease) or joined (an
    Inherited), judged. steps: (label, command, timeout in seconds), run in order in cwd, command an
    argument list or a callable given execute(argv), which runs one command of the step within what
    is left of its timeout and raises on a non-zero exit; a step that exits non-zero or runs over its
    timeout ends the run, every process it started with it (run_step()). The environment is checked
    before anything is registered: a controlled variable or a pinned tool's write path outside the env
    root, node-gyp's devdir as it would take it included, refuses the run, and nothing runs. Every cache
    and temporary goes to folder (routed()), made once the slot protocol's reclaim, which only the first
    run of a stage may make and only a holder makes, is done; prepare(folder) then writes what the steps
    read there. With node, every Node child loads the probe, and each step's children must keep every
    place in the env root, the programs its scripts start included. Paths are this host's, whichever
    platform's flow runs. The cleanup reads and judges the children's records, sizes the outputs and
    caches, removes folder alone, then calls finish(whether the run is still clean: every step passed,
    every child stayed in the env root and no observation so far was over H; why nothing may be deleted
    now, or None), whose answer is kept and whose problems are the run's. Nothing is deleted once the
    slot is lost or while a process of a step still runs. The run is red when the stage fails or its
    record does not validate, an observation is over H, a cache site outside the roots changed, a child
    escaped, a disk image is still mounted or was left in any registered root or the checkout, or the
    mount state or a root cannot be read. An interrupt, Ctrl-C included, is judged as a failure is, with the
    K16 record its stage saved; save, when given, receives the result either way, before the run returns
    or the interrupt propagates."""
    here = budget.platform_name()
    cwd, folder = Path(cwd), Path(folder)
    package, refused = package_json(cwd)
    child, unsafe = child_env(policy, cfg, env, platform=here, package=npm_package_env(package), folder=folder)
    refused += unsafe
    key = str.upper if os.name == "nt" else str
    environment = {variable: child.get(key(variable))
                   for variable in [*policy["controlled_env"], *routed(folder), *FIXED, *git_env(folder)]}
    result = {"status": "red", "problems": [], "record": None, "steps": [], "environment": environment, "sizes": {},
              "finished": None, "running": None}
    if refused:
        result["problems"] = ["npm did not run: " + problem for problem in refused]
        if save:
            save(result)
        return result
    before = {site["name"]: fingerprint(site["path"]) for site in sites}
    passed, records, judged, seen, spans = [], [], [], [], []

    def observed():
        value = measure()
        seen.append(int(value))
        return value

    def blocked():
        """Why nothing may be deleted now, or None."""
        if result["running"]:
            return f"a process of the run still runs ({result['running']}): left until it ends"
        if not lease.still_held():
            return f"the build slot was lost ({lease.lost}): left for the slot's reclaim"
        return None

    def call(label, command, timeout):
        """One step: its entry, and why it ended the run, raised."""
        entry = {"step": label, "command": " ".join(map(str, command)) if not callable(command) else label,
                 "timeout_seconds": timeout}
        result["steps"].append(entry)
        started = time.monotonic()
        deadline = started + timeout

        def execute(argv):
            left = deadline - time.monotonic()
            if left <= 0:
                raise subprocess.TimeoutExpired(argv, timeout)
            entry.setdefault("commands", []).append(" ".join(map(str, argv)))
            done = run_step(argv, cwd=cwd, env=child, timeout=left, lease=lease)
            if done.returncode:
                raise StepFailed(argv, done)
            return done
        try:
            if callable(command):
                entry["result"] = command(execute)
                code = 0
            else:
                done = run_step(command, cwd=cwd, env=child, timeout=timeout, lease=lease)
                code = done.returncode
                if code:
                    entry["output_tail"] = (done.stdout + done.stderr).decode("utf-8", "replace")[-2000:]
        except subprocess.TimeoutExpired:
            entry.update(seconds=round(time.monotonic() - started, 3), exit_code=None, timed_out_after=timeout)
            raise RuntimeError(f"{label} timed out after {timeout} s; every process it started was ended") from None
        except Running as error:
            result["running"] = str(error)
            entry.update(seconds=round(time.monotonic() - started, 3), exit_code=None, still_running=str(error))
            if error.interrupt is not None:  # recorded, so the cleanup keeps what the group may still write
                raise error.interrupt
            raise RuntimeError(f"{label}: {error}") from None
        except StepFailed as error:
            entry.update(seconds=round(time.monotonic() - started, 3), exit_code=error.done.returncode,
                         output_tail=(error.done.stdout + error.done.stderr).decode("utf-8", "replace")[-2000:])
            raise RuntimeError(f"{label}: {error}") from None
        entry.update(seconds=round(time.monotonic() - started, 3), exit_code=code)
        if not code and not callable(command) and list(command[1:2]) == ["ci"]:
            entry["git_dependencies"], unread = git_dependencies(cwd, folder / "npm-logs")
            judged.extend(f"{label}: {problem}" for problem in unread)
        if code:
            raise RuntimeError(f"{label} exited {code}: " + entry["output_tail"][-400:])

    def work():
        for sub in ("tmp", "home", "children"):
            budget.make_real_dir(folder / sub)
        make_home(folder)
        if node:
            probe = folder / "child-probe.cjs"
            probe.write_text(PROBE, encoding="utf-8")
            given = child.get(key("NODE_OPTIONS"))
            child[key("NODE_OPTIONS")] = " ".join(filter(None, [given, f'--require "{probe.as_posix()}"']))
            # npm hands its scripts its node-options as NODE_OPTIONS when one is set, a project's .npmrc included
            child[key("npm_config_node_options")] = child[key("NODE_OPTIONS")]
        if prepare:
            prepare(folder)
        for index, (label, command, timeout) in enumerate(steps):
            child[CHILD_RECORDS] = str(folder / "children" / str(index))
            span = {"start": time.perf_counter()}
            try:
                call(label, command, timeout)
            finally:  # the step's own peak is read from the observations this overlaps
                span["end"] = time.perf_counter()
                spans.append((result["steps"][-1], span))
        passed.append(True)

    def cleanup():
        done = []
        try:
            if node:
                records.extend(child_records(folder / "children" / str(index)) for index in range(len(result["steps"])))
                for (label, command, _), entry, (found, unread) in zip(steps, result["steps"], records):
                    expected = expected_children(command, package, entry.get("git_dependencies") or ()) \
                        if entry.get("exit_code") == 0 else ()
                    entry["children"] = children_summary(found, unread, cwd, here)
                    judged.extend(f"{label}: {problem}"
                                  for problem in child_problems(found, cfg["env_root"], here, expected))
                    judged.extend([f"{label}: {unread} child records could not be read"] if unread else [])
            done.append(True)
            result["sizes"] = sizes(cwd, folder)
            why = blocked()
            if why is None and os.path.lexists(folder):
                try:
                    remove_tree(folder.parent, folder.name, blocked)
                except Stopped as stopped:
                    why = str(stopped)
            if why:
                result["left"] = {"path": str(folder), "why": why}
        finally:
            if finish:
                clean = bool(passed and done) and not judged and all(v <= policy["hard_limit_bytes"] for v in seen)
                result["finished"] = finish(clean, blocked)
    interrupted = None
    try:
        record = budget.stage(name, work, observed, policy,
                              reclaim=lease.reclaim if isinstance(lease, budget.Lease) and reclaim else None,
                              lease=lease, cleanup=cleanup, save=lambda value: result.update(record=value))
    except BaseException as error:  # Ctrl-C included: the stage saved its record first
        if result["record"] is None:
            raise
        interrupted, record = error, result["record"]
    for entry, span in spans:  # each step's own peak, npm ci's apart from the run's
        during = [o["bytes"] for o in record.get("observations") or [] if budget.overlapping([o], span)]
        entry["peak_observed"] = max(during) if during else None
    problems = list(record["problems"]) + budget.validate(record, policy) + judged
    if record.get("over_h"):
        problems.append(f"an observation was over H: peak {record.get('peak_observed')} > {policy['hard_limit_bytes']}")
    problems += list((result["finished"] or {}).get("problems") or []) if isinstance(result["finished"], dict) else []
    if result.get("left"):
        problems.append(f"the run's own folder was left: {result['left']['why']}")
    try:
        problems += [f"a cache escaped the controlled roots: {site['name']} at {site['path']} changed during the stage"
                     for site in sites if fingerprint(site["path"]) != before[site["name"]]]
        paths, unlisted = k16_paths(cfg)
        left, unreadable = leftover_images(paths + [cwd])
        problems += unlisted + unreadable + [f"a sparseimage was left after the stage: {path}" for path in left]
    except Exception as error:  # a root that cannot be read is a finding, never a crash
        problems.append(f"the roots could not be read after the stage: {type(error).__name__}: {error}")
    try:
        problems += [f"a disk image is still mounted after the stage: {path}" for path in mounted()]
    except Exception as error:
        problems.append(f"the mount state could not be read: {type(error).__name__}: {error}")
    if not lease.still_held():
        problems.append("the build slot was lost during the stage")
    result.update(status="red" if problems or record["status"] != "pass" or interrupted else "green",
                  problems=list(dict.fromkeys(problems)), record=record)
    if save:
        save(result)
    if interrupted:
        raise interrupted
    return result


def stage(card, cfg, policy, steps, *, cwd, sites=(), env=None, measure=None, mounted=None, timeout=3600,
          token=None):
    """Run steps, npm argument lists such as ["ci"] and ["run", "build"], in order in cwd as one run
    (run_once()) inside this host's build slot, joined through token or taken, each step under timeout.
    The run's caches and temporaries go to a folder of its own in the controlled TMPDIR, unless env names
    them, and its cleanup removes that folder alone."""
    mounted, measure = mounted or mounted_images, measure or (lambda: budget.observe_host(cfg))
    with build_slot(cfg, policy, token, "desktop:" + card) as (slot, held, lease):
        if slot["slot"] == "unavailable":
            return {"status": "red", "problems": [slot["blocker"]], "record": None, "steps": [], "slot": slot,
                    "environment": {}}
        tmp = budget.controlled_env(policy, cfg["controlled_root"], cfg["env_root"])["TMPDIR"]
        result = run_once(cfg["name"] + ":" + card, cfg, policy,
                          [(" ".join(["npm", *step]), ["npm", *step], timeout) for step in steps], cwd=cwd,
                          folder=Path(tmp) / f"desktop-stage-{uuid.uuid4().hex[:12]}", lease=lease, env=env,
                          sites=sites, measure=measure, mounted=mounted, reclaim=True)
    return dict(result, slot=slot)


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
        round_ = {key: witness[key] for key in ("approved_plan_sha256", "k16_before", "k16_after", "freed_bytes",
                                                "archive")}
        try:
            round_["desktop"] = [{"was": str(Path(repo) / name) if repo else name, "archived_at": str(path),
                                  **measured(path)}
                                 for name, path in (moved(folder, repo) if plain_dir(folder) else [])]
        except OSError as error:
            round_.update(desktop=[], unreadable=f"{shown(folder)} could not be read: {error.strerror or error}")
        rounds.append(round_)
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


def integration_pin(files):
    lock = json.loads(files[INTEGRATION])
    return dict(repository="Institute-of-Agent-Life/Yuki-Desktop", branch="main", commit=lock["desktop_main"])


def stage_a(card, cfg, policy, places, files, lock, own, *, token=None, accepted=None, reads=None, observe=None):
    """Stage A's named artifacts from this host's state, every host path through a placeholder. The
    inventory, the plan and the K16 observation are made inside the host's build slot, joined through
    token or taken. The host is observed only when its measurement succeeded while that slot was still
    held, and stage B is signed ready only from such an observation within H, of a main checkout
    aligned at its pin, with every root listed. The receipt shows the plan's deleted_bytes
    beside the recovery the slot protocol made taking the slot. files: yuki-core's verified locked files.
    reads and observe stand in for host_reads() and budget.observe_host. Nothing is deleted or built:
    stage_b() builds, and the cold and warm build artifact here is its pending placeholder."""
    now, platform = budget.now(), budget.platform_name()
    pin = integration_pin(files)
    ledger = json.loads(files[LEDGER])
    repo, own = cfg["repos"].get("desktop"), Path(own)
    h, warn = policy["hard_limit_bytes"], policy["warning_bytes"]
    env = {name: str(Path(cfg["env_root"]) / relative) for name, relative in policy["controlled_env"].items()}
    run_folder = Path(env["TMPDIR"]) / "desktop-stage-b-<id>" / "<run>"
    env.update(routed(run_folder), **git_env(run_folder))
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
                facts = {"mounted": mounted, "probe": reads["probe"], "releases": reads["releases"]}
                planned = plan(cfg, platform, places, facts, own=own, accepted=accepted)
                try:
                    host["total"] = int((observe or (lambda: budget.observe_host(cfg)))())
                except Exception as error:  # a failed measurement is a blocker, never read as zero
                    host["failure"] = f"{type(error).__name__}: {error}"
                still = held()
                host["observed"] = host["total"] is not None and still
                paths, unlisted = k16_paths(cfg)
                left, unreadable = leftover_images(paths)
                rounds = history(ledger, cfg, repo)
                reported = [{"path": str(Path(repo) / name),
                             "now": measured(Path(repo) / name) if os.path.lexists(Path(repo) / name) else "absent",
                             "archived_in": [r["approved_plan_sha256"] for r in rounds for item in r["desktop"]
                                             if item["was"] == str(Path(repo) / name)]} for name in REPORTED]
                total = host["total"]
                host["blockers"] = ([f"the host total could not be measured: {host['failure']}"] if total is None else
                                    [f"over H: {total} > {h}"] if total > h else [])
                host["blockers"] += [f"the inventory could not read a root: {e}" for e in planned["inventory_errors"]]
                host["blockers"] += [f"a disk image is mounted: {p}" for p in mounted]
                host["blockers"] += unlisted + unreadable + [f"a sparseimage is left: {p}" for p in left]
                host["blockers"] += budget.check_env(env, policy, cfg["controlled_root"], cfg["env_root"])
                package, unreadable = package_json(repo)  # the package.json stage B runs npm for
                host["blockers"] += unreadable + routing_problems({**env, **npm_package_env(package)}, platform,
                                                                  cfg["env_root"])
                if not still or not held():
                    host["blockers"].append("the build slot was lost during the run")
    total = host["total"]
    aligned = dict(alignment(repo, pin["commit"], pin.get("branch", "main")), checkout=str(repo)) if repo \
        else {"action": None, "why": f"roots.json registers no Desktop checkout on host {cfg['name']}"}
    if aligned["action"] == "refuse":
        host["blockers"].append(f"the Desktop main checkout may not fast-forward to its pin {pin['commit']}: "
                                + "; ".join(f"{p['check']}: {p['detail']}" for p in aligned["problems"]))
    elif repo and (aligned["action"] != "aligned" or aligned["head"] != pin["commit"]):
        host["blockers"].append(f"the Desktop main checkout is at {aligned['head']}, not at its pin {pin['commit']} "
                                f"(alignment: {aligned['action']}): stage B builds only a checkout aligned at its pin")
    ready = host["observed"] and not host["blockers"]
    recovery = host["slot"].get("recovery")

    package = json.loads((own / "package.json").read_text(encoding="utf-8"))
    baseline = {
        "format": 1, "card": card, "observed_at": now, "host": cfg["name"], "repository": pin["repository"],
        "branch": pin.get("branch", "main"), "pin": pin["commit"],
        "pin_source": {"repo": lock["repo"], "commit": lock["commit"], "path": INTEGRATION,
                       "sha256": lock["files"][INTEGRATION]},
        "remote": "origin/main as last fetched into the main checkout; a remote that moved is a stale pin "
                  "to record and lock, never one to follow",
        "alignment": aligned,
        "card_branch": {"name": git(own, "symbolic-ref", "--quiet", "--short", "HEAD"),
                        "head": git(own, "rev-parse", "HEAD"), "base": git(own, "merge-base", "HEAD", pin["commit"])},
        "package": {"name": package["name"], "version": package["version"],
                    "package_lock_sha256": sha256((own / "package-lock.json").read_bytes())},
        "core_tools": {"repo": lock["repo"], "commit": lock["commit"], "files": lock["files"]},
        "forked_policy": "none: ci/v4/roots.json and ci/v4/budget-policy.json are read from yuki-core through "
                         "ci/v4/core-tools.lock.json, never copied into this repository",
    }

    if planned:  # the slot's recovery beside the plan's deleted_bytes, which counts the plan's deletions alone
        planned = {key: value for key, value in planned.items() if key != "slot_recovery"}
        at = list(planned).index("deleted_bytes") + 1
        planned = dict([*list(planned.items())[:at], ("slot_recovery", published(recovery, places)),
                        *list(planned.items())[at:]])
    actions = planned["actions"] if planned else []
    scopes = {}
    for action in actions:
        scope = scopes.setdefault(action["scope"], {"units": 0, "bytes": 0, "delete": 0, "review": 0, "keep": 0})
        scope["units"] += 1
        scope["bytes"] += action["bytes"]
        if action["action"] in ("keep", "review"):
            scope[action["action"]] += action["bytes"]
        else:  # what the deletion frees; a file another name keeps stays
            scope["delete"] += action["freed_bytes"]
            scope["keep"] += action["bytes"] - action["freed_bytes"]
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
                  "why": "DESK-001 deletes nothing, and its plan is evidence no executor applies: after is the "
                         "dry-run plan's projection, what the plan's deletions would free taken away",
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
        "cleanup": {
            "deleted_bytes": planned["deleted_bytes"] if planned else 0, "slot_recovery": recovery,
            "why": "deleted_bytes is what this card's dry-run plan deleted: nothing. slot_recovery is what the "
                   "shared K16 slot protocol removed as this run took the build slot, the slot record's own "
                   "recovery: a dead holder's temporaries, null when it recovered nothing or the slot was "
                   "inherited or not taken"},
        "mounted_images": [{"path": str(p)} for p in mounted], "leftover_images": [{"path": str(p)} for p in left],
        "stage_b": {
            "status": "ready" if ready else "pending", "ready": ready, "blockers": host["blockers"],
            "waits_for": "the operator's word that this host's three repositories are within H",
            "notes": ([f"above the warning line ({total} > {warn}): the stage reclaims the controlled roots first"]
                      if total is not None and total > warn else [])
            + ["each stage-B run keeps every cache, its home and its temporaries in a folder of its own in the "
               "controlled TMPDIR, removed once the run is measured: npm runs with npm_config_cache, "
               "electron_config_cache, ELECTRON_BUILDER_CACHE, npm_config_devdir, HOME, XDG_CACHE_HOME and, on "
               "Windows, USERPROFILE, LOCALAPPDATA and APPDATA there, and without any inherited variable node-gyp "
               "would take for its devdir over npm_config_devdir: the pinned Electron tools take their caches "
               "and headers from those"],
        },
        "cold_warm_build": "pending until stage B: desktop-cold-warm-build.json",
    }

    cold_warm = {
        "format": 1, "card": card, "status": "pending", "stage": "B",
        "waits_for": "the operator's word that this host's three repositories are within H",
        "planned": [
            {"run": "cold", "commands": ["npm ci", "npm run build"], "caches": "empty, in a folder of the run's own"},
            {"run": "warm", "commands": ["npm run build"], "caches": "the cold run's node_modules, same lock"},
            {"run": "package", "commands": ["electron-builder --dir"],
             "note": "macOS only: the shell for this Mac's arch, then its DMG when the host has room for it; full "
                     "packages and E2E peaks stay pending for DESK-005"},
        ],
        "measure": ["pre_stage", "post_stage", "peak_observed", "post_cleanup"],
    }
    unplanned = {"evidence_only": True, "format": 2, "card": card, "observed": False, "why": host.get("why"),
                 "dry_run": True, "deleted_bytes": 0, "slot_recovery": published(recovery, places), "totals": None,
                 "actions": []}
    return {"desktop-baseline-lock.json": published(baseline, places),
            "desktop-inventory-before-after.json": published(before_after, places),
            "desktop-cleanup-plan.json": planned or unplanned,
            "desktop-protected-evidence-index.json": published(index, places),
            "desktop-slot-receipt.json": published(receipt, places),
            "desktop-cold-warm-build.json": cold_warm}


FOUR = ("pre_stage", "post_stage", "peak_observed", "post_cleanup")
COLD = ("cold: the checkout holds no node_modules, no build output (out/main, out/preload, out/renderer, "
        "resources/icons) and no package output (dist), and every cache is empty. Each run keeps npm's cache and "
        "logs, Electron's, electron-builder's, Playwright's and node-gyp's caches, its home and its temporaries in "
        "a folder of its own in the controlled TMPDIR and removes that folder once the run is measured, so the cold "
        "run downloads every package npm ci installs and stage B leaves no cache behind. Electron's own zip is "
        "fetched on demand: electron-builder downloads it into the package round's folder. warm: npm run build "
        "again on the node_modules and build output the cold run left, with the same package-lock.json; it needs "
        "no cache, and gets empty ones again.")


def blocks(top):
    """The bytes of the files below top, each rounded up to 4 KiB, as dmgbuild sums an app: os.walk's file
    names, a link to a file among them and a link to a folder not, no link followed."""
    total = 0
    for folder, dirs, files in os.walk(top):
        for name in files:
            total += -(-os.lstat(os.path.join(folder, name)).st_size // 4096) * 4096
    return total


def staging_kib(app_bytes):
    """The KiB of the read-write image dmgbuild makes for an app whose files sum to app_bytes (blocks()), in
    its own arithmetic."""
    return int(max((DMG_FLOOR + app_bytes + 4096 * DMG_LINKS) * 1.2 / 1024, 1024))


def shell_config(root):
    """electron-builder's configuration for the packaging probe: Desktop's own, for the shell alone. root
    is the checkout as a file URI, or the placeholder the artifact names it by."""
    return ("// DESK-001 stage B's packaging probe: Desktop's own electron-builder configuration for the shell\n"
            "// alone. The Connector runtime and the local bot are DESK-005's, so no extra resource is bundled and\n"
            "// the hooks that check and finish them do not run; the native prebuild is still checked. Nothing is\n"
            "// signed, notarized or published.\n"
            f"import config from '{root}/build-tools/builder-config.mjs'\n"
            f"import {{ checkNativePrebuild }} from '{root}/build-tools/native-prebuild.mjs'\n"
            "export default {\n"
            "  ...config,\n"
            "  extraResources: [],\n"
            "  beforePack: checkNativePrebuild,\n"
            "  afterPack: null,\n"
            "  mac: { ...config.mac, identity: null, notarize: false },\n"
            "}\n")


def checkout_names(top, skip=None):
    """Every name below top as a relative POSIX path, links not followed, the top's .git and skip, the
    attempt folder when it lies in the checkout, left out."""
    top = Path(top)
    skip = Path(skip).resolve() if skip is not None else None
    names = set()
    for folder, dirs, files in os.walk(top):
        here = Path(folder)
        kept = []
        for name in dirs:
            path = here / name
            if here == top and name == ".git" or skip is not None and name == skip.name and path.resolve() == skip:
                continue
            names.add(path.relative_to(top).as_posix())
            if plain_dir(path):  # never into a link or junction: what lies beyond is not the checkout's
                kept.append(name)
        dirs[:] = kept
        names.update((here / name).relative_to(top).as_posix() for name in files
                     if not (here == top and name == ".git"))
    return names


def outermost(names):
    """names without any whose folder is among them."""
    return sorted(name for name in names if not any("/".join(name.split("/")[:i]) in names
                                                    for i in range(1, name.count("/") + 1)))


def linked_parent(cwd, name):
    """The first folder between the checkout cwd and its relative path name, name itself left out, that
    exists and is no real directory: a link, a junction or a file. None when there is none."""
    parts = name.split("/")
    for index in range(1, len(parts)):
        part = "/".join(parts[:index])
        if os.path.lexists(Path(cwd) / part) and not plain_dir(Path(cwd) / part):
            return part
    return None


def cold_blockers(cwd):
    """Why stage B may not build in the checkout cwd: one of OUTPUTS is already there, which a cold build
    starts without and stage B would take for its own, or a folder between cwd and one of them is a link
    or junction, through which a build would write and a cleanup delete elsewhere."""
    blockers = []
    for name in OUTPUTS:
        part = linked_parent(cwd, name)
        if part is not None:
            blockers.append(f"{part} is a link, a junction or no folder: stage B never builds or deletes through one")
        elif os.path.lexists(Path(cwd) / name):
            blockers.append(f"{name} is already in the checkout: a cold build starts without it, and stage B removes "
                            "only what it made")
    return list(dict.fromkeys(blockers))


def unmeasured(cfg, cwd):
    """Why budget.observe_host would not count what stage B makes in the checkout cwd, None when it would:
    cwd lies in a root it walks, or in a registered repository or one of its linked worktrees, whose
    ignored and untracked paths it walks; never in a repository's .git, which git status never lists."""
    here = budget.platform_name()
    if any(within(cwd, top, here) for top in cfg["measured"] if not str(top).startswith(budget.WSL)):
        return None
    for repo in cfg["repos"].values():
        try:
            trees = inventory.worktrees(repo) or []
        except Exception:  # a checkout git cannot list vouches for nothing
            trees = []
        git = Path(repo) / ".git"
        if any(within(cwd, place, here) and not within(cwd, git, here) and not within(place, git, here)
               for place in [repo, *[tree["worktree"] for tree in trees]]):
            return None
    return (f"stage B would build in {shown(cwd)}, which lies in no root observe_host measures and is no "
            "registered checkout or worktree of one: its outputs would never count for H")


def remove_paths(cwd, names, attempt=None, blocked=lambda: None, held=None):
    """Remove each of names, relative paths in the checkout cwd, that is there, each measured first. None
    is removed while blocked() names a reason, through a link or junction between cwd and it, when it
    holds the card's attempt folder, or below a folder of held, {folder: why}. Returns (what went, with
    its size; what stayed, with why)."""
    removed, left = [], []
    hold = Path(attempt).resolve() if attempt is not None else None
    held = held or {}
    for name in names:
        path = Path(cwd) / name
        if not os.path.lexists(path):
            continue
        top = next((folder for folder in held if name == folder or name.startswith(folder + "/")), None)
        part = linked_parent(cwd, name)
        why = blocked() or (held[top] if top else None) or (
            f"{part} is a link, a junction or no folder: stage B never deletes through one" if part else None)
        if why is None and hold is not None and (hold == path.resolve() or path.resolve() in hold.parents):
            why = "it holds the card's attempt folder"
        if why:
            left.append({"path": top or name, "why": why})
            continue
        size = measured(path)
        try:
            remove_tree(cwd, name, blocked)
            removed.append({"path": name, **size})
        except Stopped as stopped:
            left.append({"path": name, "why": str(stopped)})
        except OSError as error:
            left.append({"path": name, "why": f"{type(error).__name__}: {error}"})
    return removed, left


def remove_made(cwd, made, blocked=lambda: None):
    """Remove each folder of made, those holding OUTPUTS that the build made, by rmdir alone, so one that
    is not empty, whatever arrived in it, stays: never one that is a link or junction, nor while blocked()
    names a reason."""
    removed, left = [], []
    for name in made:
        folder = Path(cwd) / name
        if not os.path.lexists(folder):
            continue
        why = blocked() or (None if plain_dir(folder) else
                            f"{name} is a link, a junction or no folder: stage B never deletes through one")
        if why:
            left.append({"path": name, "why": why})
            continue
        try:
            if remove_empty(cwd, name):
                removed.append({"path": name, "bytes": 0, "files": 0})
        except OSError as error:
            left.append({"path": name, "why": f"{type(error).__name__}: {error}"})
    return removed, left


def remove_empty(top, name):
    """rmdir name, a relative POSIX path below the folder top, which is reached without links: False, and
    the folder kept, when it is not empty."""
    top = budget.real_dir(top)
    try:
        if os.name == "nt":
            if linked_parent(top, name) is not None:
                raise OSError(f"a folder above {name} is a link or junction")
            os.rmdir(top / name)
            return True
        *parents, last = name.split("/")
        fd = _descend(top, parents)
        try:
            os.rmdir(last, dir_fd=fd)
        finally:
            os.close(fd)
    except OSError as error:
        if error.errno in (errno.ENOTEMPTY, errno.EEXIST):
            return False
        raise
    return True


class Stopped(Exception):
    """A removal ended because blocked() named a reason to remove nothing more."""


def remove_tree(top, name, blocked):
    """Remove name, a relative POSIX path below the folder top, which is reached without links, and all below
    it; a link or junction is removed, never followed. blocked() is asked before each entry goes, at every
    depth, and once it names a reason nothing more is removed: Stopped carries it. Each folder is removed
    through what it was when it was checked, so one swapped for a link meanwhile leads nowhere else: on POSIX
    through descriptors opened without following links from top down; on Windows, which removes by path, by
    checking again before each entry that no folder between top and it is a link or junction and that the
    entry is still the one listed."""
    top = budget.real_dir(top)
    if os.name == "nt":
        _remove_by_path(top, top / name, blocked)
        return
    *parents, last = name.split("/")
    fd = _descend(top, parents)
    try:
        _remove_at(fd, last, blocked)
    finally:
        os.close(fd)


def _descend(top, parents):
    """POSIX: a descriptor of the folder parents names below top, each opened without following a link."""
    fd = os.open(top, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in parents:
            inner = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = inner
    except BaseException:
        os.close(fd)
        raise
    return fd


def _go_on(blocked):
    why = blocked()
    if why:
        raise Stopped(why)


def _remove_at(parent, name, blocked):
    """POSIX: remove name in the folder the descriptor parent holds, a folder's entries first through a
    descriptor of its own."""
    info = os.lstat(name, dir_fd=parent)
    folder = stat.S_ISDIR(info.st_mode)
    if folder:
        fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
        try:
            if not os.path.samestat(os.fstat(fd), info):
                raise OSError(f"{name} changed while it was removed")
            if info.st_mode & stat.S_IRWXU != stat.S_IRWXU:  # POSIX removes by the folder's permission
                _go_on(blocked)  # which only a run still in the slot changes
                os.fchmod(fd, stat.S_IMODE(info.st_mode) | stat.S_IRWXU)
            for entry in os.listdir(fd):
                _remove_at(fd, entry, blocked)
        finally:
            os.close(fd)
    _go_on(blocked)
    if not os.path.samestat(os.lstat(name, dir_fd=parent), info):
        raise OSError(f"{name} changed while it was removed")
    (os.rmdir if folder else os.unlink)(name, dir_fd=parent)


def _remove_by_path(top, path, blocked):
    """Windows: remove path below top, a folder's entries first, each checked again just before it goes."""
    info = os.lstat(path)

    def same():
        part = linked_parent(top, path.relative_to(top).as_posix())
        if part is not None or not os.path.samestat(os.lstat(path), info):
            raise OSError(f"{shown(path)} changed, or a folder above it became a link, while it was removed")
    folder = stat.S_ISDIR(info.st_mode) and not inventory.is_link(path)
    if folder:
        for entry in os.listdir(path):
            same()
            _remove_by_path(top, path / entry, blocked)
    _go_on(blocked)
    same()
    if folder:
        os.rmdir(path)
    else:
        budget.inventory_remove(path)  # a link or junction itself, or a file, read-only ones included


def holds(run, image, device, mount_point=None):
    """Whether hdiutil info, read through run(argv), lists the disk image whose backing file is image,
    resolved, on the whole disk device, and mounted at mount_point when one is given. A disk image detached
    elsewhere may have left its disk number to another."""
    info = plistlib.loads(run(["hdiutil", "info", "-plist"]).stdout).get("images", [])
    entities = [entity for listed in info if os.path.realpath(listed.get("image-path", "")) == image
                for entity in listed.get("system-entities", [])]
    return device in {entity.get("dev-entry") for entity in entities} and (
        mount_point is None or mount_point in {entity.get("mount-point") for entity in entities})


def attached_in(mounted, tops, own=(), run=None):
    """{label: why} for each folder of tops, {label: folder}, that backs an attached disk image, read from
    mounted(). An image this run attached and has not detached, an entry of own ({"image": its backing file
    resolved, "device": the whole disk its attach named, "detached"}), is first detached by force through
    run(argv), and only while hdiutil info still lists that backing file on that disk; any other image is
    never touched, and keeps its folder. When the mount state cannot be read every one of tops is named:
    an image there cannot be ruled out."""
    here = budget.platform_name()

    def read():
        images = [Path(image) for image in mounted()]
        return {label: [image for image in images if within(image, top, here)] for label, top in tops.items()}
    try:
        found = read()
        listed = {os.path.realpath(image) for images in found.values() for image in images}
        ours = [entry for entry in own if not entry.get("detached") and entry["image"] in listed]
        for entry in ours:
            if holds(run, entry["image"], entry["device"]):
                run(["hdiutil", "detach", "-force", entry["device"]])
                entry["detached"] = "forced"
        if ours:
            found = read()
    except Exception as error:
        why = (f"the mount state could not be read ({type(error).__name__}: {error}): it stays until no image "
               "backed in it can be attached")
        return {label: why for label in tops}
    mine = {entry["image"] for entry in own}
    return {label: (f"a disk image backed in it is attached: {shown(images[0])}"
                    + ("" if os.path.realpath(images[0]) in mine else "; this run did not attach it, so it is left"))
            for label, images in found.items() if images}


def gate_b(receipt, cfg, cwd):
    """Whether stage B may start, by stage A's receipt and the checkout. Stage A must have signed it
    ready with no blocker; on a host whose roots.json registers no Desktop checkout, stage A observes
    nothing, so its one blocker saying so lets stage B start, which measures the host's registered roots
    itself. The checkout must lie where K16 measures it (unmeasured()) and be cold, with no link or
    junction where stage B builds (cold_blockers()). stage_b() asks again once it holds the slot."""
    stage_b = (receipt or {}).get("stage_b") or {}
    blockers = list(stage_b.get("blockers") or [])
    if cfg["repos"].get("desktop") is None and blockers == unobserved(cfg)["blockers"]:
        gate = {"stage_a": "unobserved", "blockers": [],
                "why": "roots.json registers no Desktop checkout on this host, so stage A observed nothing; stage B "
                       "builds the checkout it runs from and measures the host's registered roots in each run"}
    elif stage_b.get("ready") is True and not blockers:
        gate = {"stage_a": "ready", "blockers": []}
    else:
        gate = {"stage_a": "not ready", "blockers": [f"stage A is not ready: {b}" for b in blockers]
                or ["stage A signed no receipt that lets stage B start"]}
    gate["blockers"] += [why for why in [unmeasured(cfg, cwd)] if why] + cold_blockers(cwd)
    return gate


def run_entry(run, result, seconds):
    record = result["record"] or {}
    return {"run": run, "status": result["status"], "problems": result["problems"], "seconds": round(seconds, 3),
            "measurements": {key: record.get(key) for key in FOUR}, "steps": result["steps"],
            "sizes": result["sizes"], "cleanup": result["finished"], "environment": result["environment"],
            "k16": result["record"]}


def scrubbed(value, tokens):
    """value with every one of tokens, a slot's lease tokens, written {lease}."""
    tokens = [token for token in tokens if token]
    if isinstance(value, str):
        for token in tokens:
            value = value.replace(token, "{lease}")
        return value
    if isinstance(value, list):
        return [scrubbed(item, tokens) for item in value]
    if isinstance(value, dict):
        return {scrubbed(key, tokens): scrubbed(item, tokens) for key, item in value.items()}
    return value


def stage_b(card, cfg, policy, places, receipt, *, cwd, token=None, attempt=None, env=None, measure=None,
            mounted=None, flow=None, sites=(), timeouts=None, save=None):
    """Stage B in this host's build slot, joined through token or taken once for every run. A cold run,
    npm ci then npm run build, and a warm run, npm run build on what the cold run left, in cwd; in the
    macOS flow then electron-builder's --dir package of the shell for this machine's arch, unsigned and
    unpublished, keeping only its .app, and the hdiutil staging probe of that app. flow names the
    platform whose flow runs, this host's by default; the paths every child is judged by are always this
    host's.

    Before the cold run K16's precheck (budget.precheck) asks whether the host has room under H for
    desktop_build's allowance in the policy, the size a Desktop build may make: a K16 stage reclaims
    only above the warning line, and H less W is smaller than a cold build. Without room stage B does
    not start, unless the host is above the warning line and this process took the slot: then the cold
    run's K16 stage reclaims, and the cold run asks again before npm runs. Before the package round it
    asks with PACKAGE_BYTES, and before the hdiutil probe with its image and a compressed copy no larger
    than the app; without room that round is pending with the precheck's numbers and the stage keeps
    what ran before it. A precheck that cannot measure the host turns stage B red.

    Each run is one K16 stage (run_once()); the first that is red ends the stage. The last run's cleanup
    removes the outputs, so its post_cleanup is the host's level after stage B; outputs a run kept and
    was judged red for only after its cleanup go in a K16 cleanup stage of their own. Nothing is deleted
    once the slot is lost or while a process of a step still runs, never through a link or junction, and
    nothing in dist while a disk image backed there may be attached: what stays is recorded with why.
    attempt: the card's out folder, which stays even when it is the checkout's own out/.

    The gate (gate_b()) is asked before the slot, so a refused stage B takes none, and again with the
    slot held, when the checkout is listed; the checkout is listed again, and package-lock.json read,
    before the slot is released. The artifact, every host path through a placeholder, the checkout as
    {checkout} and every lease token as {lease}, is green only when every run that had room is, nothing
    is left in the checkout that it did not list before, and package-lock.json did not change. An
    interrupt, Ctrl-C included, is handled as a failure is, the outputs removed in the slot; then the
    artifact goes to save(artifact), when given, and the interrupt propagates."""
    here = budget.platform_name()
    flow = flow or here
    mac = flow == "macos"
    timeouts = {**STEP_TIMEOUTS, **(timeouts or {})}
    mounted, measure = mounted or mounted_images, measure or (lambda: budget.observe_host(cfg))
    cwd, attempt = Path(cwd), Path(attempt) if attempt is not None else None
    machine = pyplatform.machine().lower()
    arch = {"x86_64": "x64", "amd64": "x64", "aarch64": "arm64"}.get(machine, machine)
    lock_file = cwd / "package-lock.json"
    h, warn = policy["hard_limit_bytes"], policy["warning_bytes"]
    dropped = {norm(name) for name in DROPPED}
    artifact = {
        "format": 1, "card": card, "stage": "B", "host": cfg["name"], "platform": here, "flow": flow, "arch": arch,
        "status": PENDING, "problems": [], "gate": gate_b(receipt, cfg, cwd),
        "checkout": {"path": str(cwd), "package_lock_sha256": None}, "cold_means": COLD,
        "timeouts_seconds": {**timeouts, "build slot wait": policy["lease"].get("wait_seconds", 3600)},
        "environment": {"routed": sorted(routed(cwd)), "dropped": sorted(DROPPED),
                        "dropped_here": sorted(name for name in os.environ if norm(name) in dropped)},
        "slot": None, "precheck": [], "runs": [],
        "packaging": {"status": NOT_RUN, "why": "the --dir package and the hdiutil probe are the macOS flow's: this "
                                                "flow runs the cold and warm build alone"} if not mac else
                     {"status": PENDING, "why": "the cold and warm build did not both pass"},
        "cleanup": {"removed": [], "left": [], "final": False, "in_k16_stage": False},
        "pending": {"DESK-005": ["the Connector runtime and the deploy packages of every OS and arch, signed and "
                                 "notarized, with their real resources", "the E2E peaks"]},
    }
    tokens = [token]

    def publish():
        return scrubbed(published(artifact, {**places, "{checkout}": cwd}), tokens)
    if artifact["gate"]["blockers"]:
        artifact["packaging"] = {"status": NOT_RUN, "why": "stage B did not start"}
        return publish()
    with contextlib.ExitStack() as taken:
        slot, held, lease = taken.enter_context(build_slot(cfg, policy, token, "desktop:" + card))
        artifact["slot"] = slot
        tokens.append(getattr(lease, "token", None))
        if lease is None:
            artifact["gate"]["blockers"].append(slot["blocker"])
            artifact["packaging"] = {"status": NOT_RUN, "why": "stage B did not start"}
            taken.close()  # a slot taken whose setup failed is released here, so that its record names the release
            return publish()
        # Judged again now that the slot is this run's: what an earlier holder left while this run waited.
        try:
            again = [why for why in [unmeasured(cfg, cwd)] if why] + cold_blockers(cwd)
            try:
                again += [f"a disk image is attached: {shown(image)}" for image in mounted()]
            except Exception as error:
                again.append(f"the mount state could not be read: {type(error).__name__}: {error}")
        except Exception as error:
            again = [f"the checkout could not be judged: {type(error).__name__}: {error}"]
        if not held():
            again.append(f"the build slot was lost before stage B began: {lease.lost}")
        if again:
            artifact["gate"]["blockers"] += [f"with the slot held: {why}" for why in again]
            artifact["packaging"] = {"status": NOT_RUN, "why": "stage B did not start"}
            taken.close()  # release the slot, so that its record names the release
            return publish()
        before = checkout_names(cwd, attempt)
        made = [name for name in dict.fromkeys(str(Path(o).parent.as_posix()) for o in OUTPUTS)
                if name != "." and not os.path.lexists(cwd / name)]
        lock_before = sha256(lock_file.read_bytes()) if lock_file.is_file() else None
        artifact["checkout"]["package_lock_sha256"] = lock_before
        base = Path(budget.controlled_env(policy, cfg["controlled_root"], cfg["env_root"])["TMPDIR"]) \
            / f"desktop-stage-b-{uuid.uuid4().hex[:12]}"
        allowance = int(policy["categories"]["desktop_build"]["soft_guidance_bytes"])
        cleanup, still, interrupted = artifact["cleanup"], [], []
        own = []  # the images this run attached, for attached_in()

        def hdiutil(argv):
            """One hdiutil call of the cleanup, run as a step's command is (run_step())."""
            done = run_step(argv, cwd=cwd, env={**os.environ, **(env or {})}, timeout=120, lease=lease)
            if done.returncode:
                raise StepFailed(argv, done)
            return done

        def guard():
            """Why nothing may be deleted now, or None."""
            if still:
                return f"a process of a run still runs ({still[0]}): left until it ends"
            if not held():
                return f"the build slot was lost ({lease.lost}): left for the slot's reclaim"
            return None

        def note(removed, left):
            cleanup["removed"] += removed
            cleanup["left"] += [entry for entry in left if entry not in cleanup["left"]]

        def last(clean=None, blocked=None):
            """The final cleanup, in a K16 stage: every output, the folders the build made once empty, and
            the stage's own folder."""
            def stop():
                return (blocked() if blocked else None) or guard()
            attached = attached_in(mounted, {"dist": cwd / "dist"}, own, hdiutil) \
                if os.path.lexists(cwd / "dist") and not stop() else {}
            removed, left = remove_paths(cwd, OUTPUTS, attempt, stop, attached)
            more, kept = remove_made(cwd, made, stop)
            removed, left = removed + more, left + kept
            if os.path.lexists(base):
                why = stop()
                try:
                    if why is None:
                        remove_tree(base.parent, base.name, stop)
                except Stopped as stopped:
                    why = str(stopped)
                except OSError as error:
                    why = f"{type(error).__name__}: {error}"
                if why:
                    left.append({"path": str(base), "why": why})
            note(removed, left)
            cleanup.update(final=True, in_k16_stage=True)
            return {"removed": removed, "left": left}

        def precheck(round_, planned):
            """K16's precheck of planned bytes before a round, its record kept: whether the host has room."""
            try:
                record = budget.precheck(cfg, planned, policy, measure=measure)
            except budget.Refused as refused:
                record = refused.record
            artifact["precheck"].append(dict(record, round=round_))
            return record["status"] == "pass"

        def one(run, steps, finish, prepare=None, node=True):
            """A run; finish(clean, blocked) keeps or removes the outputs as run_once() calls it. The run is
            recorded even when an interrupt ends it."""
            started = time.monotonic()

            def recorded(result):
                if result.get("running"):
                    still.append(result["running"])
                artifact["runs"].append(run_entry(run, result, time.monotonic() - started))
            result = run_once(f"{cfg['name']}:{card}:{run}", cfg, policy,
                              [(label, command, timeouts[label]) for label, command in steps], cwd=cwd,
                              folder=base / run, lease=lease, env=env, sites=sites, measure=measure,
                              mounted=mounted, reclaim=run == "cold", prepare=prepare, finish=finish, node=node,
                              save=recorded)
            return result["status"] == "green"

        def kept(clean, blocked):
            """The outputs stay for the next run while this one is clean; otherwise they go."""
            if clean and not blocked():
                return {"kept_for_the_next_run": [name for name in OUTPUTS if os.path.lexists(cwd / name)]}
            return last(clean, blocked)

        def config(folder):
            (folder / "shell-builder.mjs").write_text(shell_config(cwd.as_uri()), encoding="utf-8")

        def refused_by(round_, what):
            """Why a round had no room, by its refused precheck, and whether that precheck measured."""
            checked = artifact["precheck"][-1]
            if not isinstance(checked.get("pre_stage"), int):
                artifact["problems"] += [f"the K16 precheck before {what} failed: {p}" for p in checked["problems"]]
            return {"status": PENDING, "planned_bytes": checked.get("planned_bytes"),
                    "pre_stage": checked.get("pre_stage"), "h_bytes": h,
                    "why": f"K16's precheck found no room under H for {what}: " + "; ".join(checked["problems"])}

        def package():
            """The macOS flow's packaging rounds, after a green warm run: electron-builder's --dir package of the
            shell once K16's precheck finds room for PACKAGE_BYTES, its cleanup keeping only the .app; then,
            once the package round is green to its last check, the hdiutil staging probe of that app once the
            precheck finds room for its estimate. The probe makes a read-write HFS+ image of the size dmgbuild
            gives it (staging_kib()), attaches it, copies the app in with ditto once its mount point lies outside
            every root K16 measures, detaches it, shrinks it and compresses it as UDZO, all in dist, and its
            cleanup removes dist once no image backed there is attached."""
            builder = ["npm", "exec", "--no", "--", "electron-builder"]
            if not precheck("package", PACKAGE_BYTES):
                artifact["packaging"] = dict(refused_by("package", "the --dir package"),
                                             shell_config=shell_config("{checkout}"),
                                             dmg={"status": PENDING, "why": "the --dir package did not run"})
                return
            decision = {}

            def trimmed(clean, blocked):
                """Keep only the .app the --dir package made, while the run is clean; otherwise remove all."""
                dist = cwd / "dist"
                apps = [app for app in sorted(dist.glob("mac*/*.app")) if plain_dir(app) and plain_dir(app.parent)] \
                    if plain_dir(dist) else []
                if apps:
                    decision.update(app=apps[0].relative_to(cwd).as_posix(), app_bytes_4k=blocks(apps[0]),
                                    app_measured=measured(apps[0]))
                if not clean or blocked() or guard():
                    return last(clean, blocked)
                if not apps:
                    return dict(last(clean, blocked),
                                problems=["electron-builder --dir exited 0 and made no .app under dist/mac*/"])
                app, folder = decision["app"], decision["app"].rsplit("/", 1)[0]

                def stop():
                    return blocked() or guard()
                names = [name for name in OUTPUTS if name != "dist"]
                names += [f"dist/{entry.name}" for entry in sorted(dist.iterdir())]
                names += [f"{folder}/{entry.name}" for entry in sorted((cwd / folder).iterdir())]
                names = [name for name in names if name not in (folder, app)]
                held = attached_in(mounted, {"dist": dist}, own, hdiutil)
                removed, left = remove_paths(cwd, names, attempt, stop, held)
                more, kept = remove_made(cwd, [name for name in made if name != "dist"], stop)
                removed, left = removed + more, left + kept
                note(removed, left)
                return {"kept": [app], "removed": removed, "left": left,
                        "problems": [f"{entry['path']} was left: {entry['why']}" for entry in left]}
            packaged = one("package", [("electron-builder --dir",
                                        [*builder, "--config", str(base / "package/shell-builder.mjs"), "--mac",
                                         f"--{arch}", "--dir", "--publish", "never"])], trimmed, prepare=config)
            run = artifact["runs"][-1]
            measured_app = bool(decision.get("app")) and isinstance(decision.get("app_bytes_4k"), int) \
                and decision["app_bytes_4k"] > 0
            artifact["packaging"] = {
                "status": "measured" if packaged and measured_app else "red",
                "shell_config": shell_config("{checkout}"),
                "dir": {"output": run["sizes"].get("outputs", {}).get("dist"),
                        **{key: decision.get(key) for key in ("app", "app_bytes_4k", "app_measured")},
                        "k16": run["measurements"]},
                "dmg": {"status": PENDING, "why": "the --dir package did not pass to its last check"}}
            if not (packaged and measured_app):
                return
            app, files = cwd / decision["app"], decision["app_bytes_4k"]
            kib = staging_kib(files)
            dmg = {"app": decision["app"], "app_bytes_4k": files, "size_kib": kib,
                   "staging_estimate_bytes": kib * 1024, "estimate_bytes": kib * 1024 + files, "h_bytes": h,
                   "rule": "run the hdiutil probe only when K16's precheck finds the host's total with only the .app "
                           "kept, plus the estimate, at or under H: the read-write image dmgbuild would make, 1.2 x "
                           "(128 MiB + the app's files rounded up to 4 KiB + 4 KiB for the /Applications link) in "
                           "whole KiB, which hdiutil allocates whole, and a compressed copy no larger than the app"}
            artifact["packaging"]["dmg"] = dmg
            if not precheck("dmg", dmg["estimate_bytes"]):
                dmg.update(refused_by("dmg", "the hdiutil probe"))
                return
            image, probe = cwd / "dist/desk001-staging.dmg", cwd / "dist/desk001-probe.dmg"
            volume, staged = f"DESK001-{uuid.uuid4().hex[:8]}", {}

            def detach(execute, device):
                """Detach the staging image's whole disk: again after a pause when it is busy, then by force,
                each time only while hdiutil info still lists the image on that disk. A disk that no longer
                holds it may be another image's by now, and is never touched."""
                for argv in (["hdiutil", "detach", device], ["hdiutil", "detach", device],
                             ["hdiutil", "detach", "-force", device]):
                    if not holds(execute, os.path.realpath(image), device):
                        raise RuntimeError(f"hdiutil info no longer lists the staging image on {device}: nothing "
                                           "there is detached")
                    try:
                        execute(argv)
                        return "forced" if "-force" in argv else "detached"
                    except StepFailed:
                        time.sleep(2)
                raise RuntimeError(f"hdiutil could not detach {device}")

            def staging(execute):
                """Attach the image outside every measured root, copy the app in, measure the image, detach it."""
                done = execute(["hdiutil", "attach", "-nobrowse", "-noautoopen", "-noverify", "-owners", "off",
                                "-plist", str(image)])
                entities = plistlib.loads(done.stdout).get("system-entities", [])
                staged.update(mount_point=next((e["mount-point"] for e in entities if e.get("mount-point")), None),
                              device=next((e["dev-entry"] for e in entities
                                           if re.fullmatch(r"/dev/disk\d+", e.get("dev-entry", ""))), None))
                if not staged["device"]:
                    raise RuntimeError("hdiutil attach named no whole disk for the staging image")
                own.append({"image": os.path.realpath(image), "device": staged["device"], "detached": None})
                try:
                    if not staged["mount_point"]:
                        raise RuntimeError("hdiutil attach named no mount point for the staging image")
                    roots, unlisted = k16_paths(cfg)
                    inside = [top for top in [*roots, cwd, *cfg["repos"].values()]
                              if within(staged["mount_point"], top, here)]
                    if unlisted or inside:  # ditto would write where K16 counts, or into the checkout
                        raise RuntimeError(f"the staging image's mount point {shown(staged['mount_point'])} lies in "
                                           f"{shown(inside[0]) if inside else 'a root K16 cannot list'}, which K16 "
                                           "measures: the app was not copied in")
                    if not holds(execute, os.path.realpath(image), staged["device"], staged["mount_point"]):
                        raise RuntimeError(f"hdiutil info no longer lists the staging image at "
                                           f"{shown(staged['mount_point'])}: the app was not copied in")
                    execute(["ditto", str(app), str(Path(staged["mount_point"]) / app.name)])
                    staged["staging_bytes"] = measured(image)["bytes"]
                finally:
                    staged["detach"] = own[-1]["detached"] = detach(execute, staged["device"])
                return dict(staged)

            def finished(clean, blocked):
                try:
                    staged["detached"] = not any(within(path, image, budget.platform_name()) for path in mounted())
                except Exception as error:
                    staged["detached"] = None
                    staged["detached_why"] = f"the mount state could not be read: {type(error).__name__}: {error}"
                return last(clean, blocked)
            made_it = one("dmg", [
                ("hdiutil create", ["hdiutil", "create", "-ov", "-size", f"{kib}K", "-fs", "HFS+", "-fsargs",
                                    DMG_FSARGS, "-volname", volume, str(image)]),
                ("hdiutil staging", staging),
                ("hdiutil resize", ["hdiutil", "resize", "-sectors", "min", str(image)]),
                ("hdiutil convert", ["hdiutil", "convert", str(image), "-format", "UDZO", "-imagekey", "zlib-level=9",
                                     "-ov", "-o", str(probe)])], finished, node=False)
            run = artifact["runs"][-1]
            peak, pre = run["measurements"]["peak_observed"], run["measurements"]["pre_stage"]
            dmg.update(status="run" if made_it and staged.get("detached") is True else "red",
                       **{key: staged.get(key)
                          for key in ("mount_point", "device", "staging_bytes", "detach", "detached")},
                       files=run["sizes"].get("dmg"), pre_stage=pre, host_peak_bytes=peak,
                       host_increase_bytes=peak - pre if isinstance(peak, int) and isinstance(pre, int) else None,
                       post_cleanup=run["measurements"]["post_cleanup"])

        try:
            cold_prepare = None
            if not precheck("cold", allowance):
                checked = artifact["precheck"][-1]
                level = checked.get("pre_stage")
                if not isinstance(level, int):  # K16 fails a missing measurement
                    artifact["status"] = "red"
                    artifact["problems"] = [f"the K16 precheck failed: {problem}" for problem in checked["problems"]]
                elif not isinstance(lease, budget.Lease) or level <= warn:
                    why = ("this process joined the slot, and only its holder reclaims" if not isinstance(
                        lease, budget.Lease) else "below the warning line no K16 stage reclaims")
                    artifact["gate"]["blockers"].append(
                        f"the K16 precheck refused stage B ({'; '.join(checked['problems'])}); {why}. "
                        "The inactive regenerable targets must be reclaimed first (K16), then stage B run again")
                else:
                    def recheck(folder):  # the cold run's K16 stage reclaimed first: ask again before npm
                        if not precheck("cold", allowance):
                            raise RuntimeError("the K16 precheck refused the cold run after the reclaim: "
                                               + "; ".join(artifact["precheck"][-1]["problems"]))
                    cold_prepare = recheck
                if cold_prepare is None:
                    artifact["packaging"] = {"status": NOT_RUN, "why": "stage B did not start"}
                    taken.close()  # release the slot, so that its record names the release
                    return publish()
            green = one("cold", [("npm ci", ["npm", "ci"]), ("npm run build", ["npm", "run", "build"])], kept,
                        prepare=cold_prepare) \
                and one("warm", [("npm run build", ["npm", "run", "build"])], kept if mac else last)
            if green and mac:
                package()
        except Exception as error:  # the outputs are still handled and the artifact written, in the slot
            artifact["problems"].append(f"stage B stopped: {type(error).__name__}: {error}")
        except BaseException as error:  # Ctrl-C included: the same, and it propagates once the artifact is saved
            interrupted.append(error)
            artifact["problems"].append(f"stage B was interrupted: {type(error).__name__}")
        if not cleanup["final"] and held():
            # The outputs a run kept for the next one and was judged red only after its cleanup, or that a
            # round refused before its stage began left, go in a K16 stage of their own: its post_cleanup is
            # the host's level after stage B.
            # The removal is the stage's work, so its observations measure it; the stage's cleanup removes
            # only when the work did not run, a host over H before the stage included.
            calls, seen = [], threading.Event()

            def observed():
                calls.append(None)
                if len(calls) >= 2:  # the stage measures once before its work: the second is in flight
                    seen.set()
                return measure()

            def removal():
                try:
                    last()
                finally:  # K16 needs an observation that overlaps the work, and removing little takes no time
                    seen.wait(60)
            try:
                budget.stage(f"{cfg['name']}:{card}:cleanup", removal, observed, policy, lease=lease,
                             cleanup=lambda: None if cleanup["final"] else last(),
                             save=lambda record: cleanup.update(k16=record))
            except BaseException as error:  # interrupted again: the stage saved its record first
                interrupted.append(error)
                artifact["problems"].append(f"stage B's cleanup was interrupted: {type(error).__name__}")
            record = cleanup.get("k16") or {}
            cleanup["in_k16_stage"] = cleanup["final"] and isinstance(record.get("post_cleanup"), int) \
                and not any(p.startswith(("stage failed", "cleanup failed")) for p in record.get("problems") or [])
        if not cleanup["final"]:
            why = guard() or "stage B's final cleanup did not run"
            note([], [{"path": name, "why": why} for name in OUTPUTS if os.path.lexists(cwd / name)]
                 + ([{"path": str(base), "why": why}] if os.path.lexists(base) else []))
        # The checkout, its outputs and package-lock.json as stage B leaves them, read before the slot is
        # released: once it is, what a later holder makes there is not stage B's.
        after = checkout_names(cwd, attempt)
        cleanup["outputs_left"] = [name for name in OUTPUTS if os.path.lexists(cwd / name)]
        lock_after = sha256(lock_file.read_bytes()) if lock_file.is_file() else None
        if not held():  # the listing may hold what a later holder wrote once the slot was lost
            after = cleanup["outputs_left"] = None
            cleanup["listing"] = (f"not stage B's: the build slot was lost ({lease.lost}), so the checkout may hold "
                                  "what a later holder wrote")
        cleanup["slot_lost"] = lease.lost
    problems = [f"{name} was left in the checkout after stage B" for name in cleanup["outputs_left"] or []]
    if after is None:
        problems.append(f"the checkout's last listing is {cleanup['listing']}")
    else:
        problems += [f"{name} was left in the checkout after stage B" for name in outermost(after - before)[:20]]
        problems += [f"{name} was in the checkout before stage B and is gone"
                     for name in outermost(before - after)[:20]]
    problems += [f"{entry['path']} was left: {entry['why']}" for entry in cleanup["left"]]
    if cleanup["final"] and not cleanup["in_k16_stage"]:
        problems.append("the outputs were removed outside a K16 stage, so no post_cleanup measured it")
    if os.path.lexists(base):
        problems.append(f"the stage's own folder was left: {base}")
    if lock_after != lock_before:
        problems.append("package-lock.json changed during stage B")
    artifact["checkout"].update(package_lock_unchanged=lock_after == lock_before)
    cleanup.update(listing_unchanged=None if after is None else after == before,
                   kept="nothing: every output and cache stage B made is regenerable from package-lock.json and the "
                        "source, and all of it is removed" if after == before else None)
    runs = artifact["runs"]
    start = runs[0]["measurements"]["pre_stage"] if runs else None
    end = (cleanup.get("k16") or (runs[-1]["k16"] if runs else None) or {}).get("post_cleanup")
    measured_both = isinstance(start, int) and isinstance(end, int)
    cleanup["host"] = {"before_bytes": start, "after_bytes": end, "delta_bytes": end - start if measured_both else None}
    guidance = ((policy.get("categories") or {}).get("desktop_build") or {}).get("soft_guidance_bytes")
    artifact["budget"] = {
        "category": "desktop_build", "soft_guidance_bytes": guidance, "h_bytes": h, "warning_bytes": warn,
        "package_bytes": PACKAGE_BYTES,
        "rule": "desktop_build is soft guidance: a run whose peak lies more than it above stage B's starting level "
                "is a finding, never a failure; only an observation over H fails",
        "start_bytes": start,
        "runs": [{"run": run["run"], "peak_observed": run["measurements"]["peak_observed"],
                  "above_start_bytes": run["measurements"]["peak_observed"] - start,
                  "over_guidance": guidance is not None and run["measurements"]["peak_observed"] - start > guidance}
                 for run in runs if isinstance(start, int) and isinstance(run["measurements"]["peak_observed"], int)]}
    artifact["problems"] = list(dict.fromkeys(artifact["problems"] + problems))
    artifact["status"] = "green" if runs and all(run["status"] == "green" for run in runs) \
        and not artifact["problems"] else "red"
    if artifact["status"] == "green":  # the judge's reading decides too, so the slot receipt follows it
        judged = stage_b_problems(artifact, policy)
        if judged:
            artifact.update(status="red", problems=artifact["problems"] + judged)
    if interrupted:
        if save:
            save(publish())
        raise interrupted[0]
    return publish()


def stage_b_problems(artifact, policy):
    """Why a stage-B artifact is no evidence of a green stage B, [] when it is: it ran green after a
    passing K16 precheck of the cold run, with the cold and warm run and, in the macOS flow, the --dir
    package and the hdiutil probe, in order, each unless its refused precheck shows there was no room;
    every observation it records, its prechecks', the probe's and its cleanup's included, is at or under
    H; each run's K16 record holds the four measurements as numbers and validates (budget.validate); a
    measured package names its .app and size, a probe that ran its staging and its detach, and neither
    is recorded as run without its round; outputs the last run kept went in a K16 cleanup stage that
    passed; and its cleanup left nothing."""
    h = policy["hard_limit_bytes"]
    problems = [] if artifact.get("status") == "green" else [f"stage B is {artifact.get('status')}"]
    problems += list(artifact.get("problems") or [])
    checks = [c for c in artifact.get("precheck") or [] if isinstance(c, dict)]
    if not any(c.get("status") == "pass" and c.get("round", "cold") == "cold" for c in checks):
        problems.append("stage B ran without a passing K16 precheck of desktop_build's allowance")
    problems += [f"the K16 precheck before the {c.get('round')} round observed the host over H: {c['pre_stage']} > {h}"
                 for c in checks if type(c.get("pre_stage")) is int and c["pre_stage"] > h]
    flow = artifact.get("flow") or artifact.get("platform")
    runs = artifact.get("runs") or []
    names = [run.get("run") for run in runs]
    packaging = artifact.get("packaging") or {}
    problems += precheck_problems(checks, flow, names, packaging, policy)
    last = {c.get("round", "cold"): c.get("status") for c in checks}  # a cold run rechecks after its reclaim
    refused = {name for name, status in last.items() if status == "fail"}
    wanted = ["cold", "warm"]
    if flow == "macos" and "package" not in refused:
        wanted += ["package"] + ([] if "dmg" in refused else ["dmg"])
    if names != wanted:
        problems.append(f"stage B ran {names}, not {wanted}")
    if flow == "macos":
        folder, dmg = packaging.get("dir") or {}, packaging.get("dmg") or {}
        if packaging.get("status") == "measured" and not (
                folder.get("app") and type(folder.get("app_bytes_4k")) is int and folder["app_bytes_4k"] > 0):
            problems.append("the --dir package is recorded as measured without its .app and its size")
        if "package" in names and packaging.get("status") != "measured":
            problems.append(f"the --dir package is {packaging.get('status')}")
        if "dmg" in names and not (dmg.get("status") == "run" and type(dmg.get("staging_bytes")) is int
                                   and dmg.get("detached") is True):
            problems.append("the hdiutil probe records no staging image it measured and detached")
        problems += [f"the hdiutil probe's {key} is over H: {dmg[key]} > {h}"
                     for key in ("pre_stage", "host_peak_bytes") if type(dmg.get(key)) is int and dmg[key] > h]
        if "package" not in names and packaging.get("status") not in (PENDING, NOT_RUN):
            problems.append(f"no package round ran, but the --dir package is {packaging.get('status')}")
        if "dmg" not in names and dmg.get("status") not in (None, PENDING):
            problems.append(f"no hdiutil round ran, but the hdiutil probe is {dmg.get('status')}")
    for run in runs:
        name, k16 = run.get("run"), run.get("k16")
        if not isinstance(k16, dict):
            problems.append(f"the {name} run has no K16 record")
            continue
        problems += [f"the {name} run records no {key}" for key in FOUR if type(k16.get(key)) is not int]
        problems += [f"the {name} run's record: {problem}" for problem in budget.validate(k16, policy)]
        values = [o.get("bytes") for o in k16.get("observations") or [] if isinstance(o, dict)]
        if k16.get("over_h") or any(type(v) is int and v > h for v in values):
            problems.append(f"the {name} run was over H")
        if run.get("status") != "green" or k16.get("status") != "pass":
            problems.append(f"the {name} run is {run.get('status')}: " + "; ".join(run.get("problems") or []))
    final = (artifact.get("cleanup") or {}).get("k16")
    kept = (runs[-1].get("cleanup") if runs else None) or {}
    if isinstance(kept, dict) and ("kept_for_the_next_run" in kept or "kept" in kept) and not isinstance(final, dict):
        problems.append(f"the {runs[-1].get('run')} run kept its outputs for a round that did not run, and no K16 "
                        "cleanup stage records their removal")
    if isinstance(final, dict):
        values = [o.get("bytes") for o in final.get("observations") or [] if isinstance(o, dict)]
        if final.get("over_h") or any(type(v) is int and v > h for v in values):
            problems.append("the cleanup stage was over H")
        problems += [f"the cleanup stage's record: {problem}" for problem in budget.validate(final, policy)]
        if final.get("status") != "pass":
            problems.append(f"the cleanup stage is {final.get('status')}: " + "; ".join(final.get("problems") or []))
    problems += [f"{entry.get('path')} was left: {entry.get('why')}"
                 for entry in (artifact.get("cleanup") or {}).get("left", [])]
    return list(dict.fromkeys(problems))


PRECHECKED = ("cold", "package", "dmg")  # the rounds K16's precheck asks for, in the order they run


def precheck_problems(checks, flow, names, packaging, policy):
    """Why stage B's K16 prechecks, checks, do not hold for the rounds it ran, names: each a round of the
    flow, in order, against the H of policy, with the bytes its round plans (desktop_build's allowance,
    PACKAGE_BYTES, the hdiutil estimate of the measured app) and the status those give; every precheck
    round that ran had a passing precheck of its own last, and none follows a refused one."""
    h = policy["hard_limit_bytes"]
    order = list(PRECHECKED) if flow == "macos" else ["cold"]
    app = (packaging.get("dir") or {}).get("app_bytes_4k")
    planned = {"cold": ((policy.get("categories") or {}).get("desktop_build") or {}).get("soft_guidance_bytes"),
               "package": PACKAGE_BYTES,
               "dmg": staging_kib(app) * 1024 + app if type(app) is int and app > 0 else None}
    problems, seen, refused = [], [], None
    for c in checks:
        name = c.get("round", "cold")
        if name not in order:
            problems.append(f"a K16 precheck of a {name} round, which the {flow} flow does not have")
            continue
        if seen and order.index(name) < order.index(seen[-1]):
            problems.append(f"the K16 precheck of the {name} round comes after the {seen[-1]} round's")
        if refused and order.index(name) > order.index(refused):
            problems.append(f"the K16 precheck of the {name} round comes after the {refused} round was refused")
        seen.append(name)
        if c.get("h_bytes") != h:
            problems.append(f"the K16 precheck of the {name} round asked against {c.get('h_bytes')}, not H {h}")
        if c.get("planned_bytes") != planned[name]:
            problems.append(f"the K16 precheck of the {name} round planned {c.get('planned_bytes')} bytes, "
                            f"not the round's {planned[name]}")
        level, plan = c.get("pre_stage"), c.get("planned_bytes")
        due = "pass" if type(level) is int and type(plan) is int and level + plan <= h else "fail"
        if c.get("status") != due:
            problems.append(f"the K16 precheck of the {name} round says {c.get('status')}, but {level} + {plan} "
                            f"against H {h} is a {due}")
        refused = name if due == "fail" and name != "cold" else refused
    last = {c.get("round", "cold"): c.get("status") for c in checks}
    problems += [f"the {name} round ran without a passing K16 precheck of its own"
                 for name in PRECHECKED if name in names and last.get(name) != "pass"]
    dmg = packaging.get("dmg") or {}
    if "estimate_bytes" in dmg and dmg["estimate_bytes"] != planned["dmg"]:
        problems.append(f"the hdiutil probe's estimate {dmg['estimate_bytes']} is not the measured app's "
                        f"{planned['dmg']}")
    return problems


def receipt_with_b(receipt, built):
    """The slot receipt with stage B's outcome beside stage A's: its result and the slot it ran in, each
    precheck, and each run's four measurements."""
    receipt = json.loads(json.dumps(receipt))
    receipt["stage_b"] = dict(receipt.get("stage_b") or {}, result=built.get("status"),
                              result_problems=built.get("problems", []) + [p for run in built.get("runs", [])
                                                                           for p in run.get("problems", [])])
    receipt["cold_warm_build"] = {
        "status": built.get("status"), "file": "desktop-cold-warm-build.json", "slot": built.get("slot"),
        "flow": built.get("flow"),
        "precheck": [{key: c.get(key) for key in ("round", "status", "pre_stage", "planned_bytes", "problems")}
                     for c in built.get("precheck") or []],
        "runs": [{"run": run.get("run"), "status": run.get("status"), "seconds": run.get("seconds"),
                  **(run.get("measurements") or {})} for run in built.get("runs", [])],
        "packaging": (built.get("packaging") or {}).get("status"),
        "dmg": {key: ((built.get("packaging") or {}).get("dmg") or {}).get(key)
                for key in ("status", "estimate_bytes", "staging_bytes", "pre_stage", "host_peak_bytes",
                            "host_increase_bytes", "post_cleanup", "detached")},
        "cleanup": {key: (built.get("cleanup") or {}).get(key)
                    for key in ("removed", "left", "listing_unchanged", "host")}}
    return receipt
