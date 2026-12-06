"""Yuki-Desktop's side of the v4.1 K16 capacity rules.

yuki-core's budget, inventory and clean, which build-tools/v41/core_tools.py loads from verified bytes,
measure, classify and judge what a cleanup may do. This module adds what only Desktop knows: whether
the main checkout may fast-forward, where Desktop, npm and Electron keep data outside the repositories,
which build artifacts are originals, and the build stage that runs the existing npm scripts in this
host's slot. Planning reads; it never deletes or moves. The plan is evidence: this card writes no
applier, and an action the pinned clean.py would refuse is written as a review with clean.py's reason.

Every path a plan names is found again by the bytes it records (path_hex, members_hex) through
located() and targets(), never by its display text."""

import contextlib
import decimal
import hashlib
import io
import json
import os
import plistlib
import re
import stat
import subprocess
import tempfile
from pathlib import Path

import budget
import clean
import inventory

CARD = "DESK-001"
OWNER = "desktop:" + CARD  # the name this card's runs hold the host's build slot under
INTEGRATION = "docs/taskbook/v4.1/audit/desktop-integration-lock.json"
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


@contextlib.contextmanager
def build_slot(cfg, policy, token, owner=OWNER):
    """The host's build slot while this card measures or builds, as (record, held, lease), held() telling
    whether it is still this run's. A run its driver started holding the slot gets the holder's token,
    as yuki-core's ci/check.py passes it in YUKI_V4_LEASE, and joins that slot while the token is its
    live generation; lease is then None, and the record names that holder and generation. Any other run
    takes the lock yuki-core's cards take, waiting at most the policy's lease wait; the record names the
    generation it took and the recovery the shared K16 slot protocol made taking it, which empties a dead
    holder's temporaries, and what the slot's own generation file says of its holder: pid, process
    start and start time, never its token or machine. Once the slot is released the record adds what
    its release marker says, so the run's own record shows it held and released that generation after
    a later holder has pruned the generation's files. A slot that cannot be had is a blocker: nothing is
    measured without it."""
    lease = None
    try:
        if token:
            holder = budget.held_by(cfg["lock"], token, policy)
            record = {"slot": "inherited", "holder": holder.get("owner"), "generation": holder.get("generation")}

            def held():
                with contextlib.suppress(budget.Busy, OSError):
                    return bool(budget.held_by(cfg["lock"], token, policy))
                return False
        else:
            lease = budget.Lease(cfg["lock"], owner, policy, cfg)
            lease.acquire(timeout=policy["lease"].get("wait_seconds", 3600))
            record, held = {"slot": "taken", "owner": owner, "generation": lease.generation,
                            "recovery": lease.recovery, "holder": lease_holder(lease)}, lease.still_held
    except (budget.Busy, OSError) as error:
        record = {"slot": "unavailable", "blocker": f"the host's build slot could not be had: {error}"}
        held = lambda: False  # noqa: E731
    try:
        yield record, held, lease
    finally:
        if lease is not None and lease.held:
            lease.release()
            record["released"] = lease_release(lease)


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


def tool_env(cfg, controlled):
    """The variables the pinned Electron tools read for where they write, each pointing into the env root.
    Electron's install.js reads electron_config_cache and node-gyp npm_config_devdir. @electron/get,
    electron-builder's own Electron download and @electron/rebuild take os.homedir() or the platform's
    cache folder, so the build gets a home of its own in the env root, and on Windows the folders
    env-paths reads too."""
    home = Path(cfg["env_root"]) / "desktop-home"
    return {"electron_config_cache": controlled["ELECTRON_CACHE"], "npm_config_devdir": str(Path(cfg["env_root"])
                                                                                             / "cache/node-gyp"),
            "HOME": str(home), "XDG_CACHE_HOME": str(home / ".cache"), "USERPROFILE": str(home),
            "LOCALAPPDATA": str(home / "AppData/Local"), "APPDATA": str(home / "AppData/Roaming")}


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
    """Where each tool package-lock.json pins writes outside node_modules when npm runs it with env on
    platform, as its source reads it: electron 42.11.15 install.js:46, @electron/get 5.1.0 and 3.1.0
    Cache.js (env-paths 3.0.0 and 2.2.1), app-builder-lib 26.15.6 util/electronGet.js:39,
    @electron/rebuild 4.2.1 constants.js:3 and rebuild.js:48, node-gyp 12.4.0 lib/node-gyp.js:136-157 and
    bin/node-gyp.js:19-25."""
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
            "node-gyp devdir": node_gyp_devdir(env, home, cache)}


def routing_problems(env, platform, env_root):
    top = Path(env_root).resolve()
    problems = []
    for tool, path in tool_paths(env, platform).items():
        resolved = Path(path).resolve() if path is not None and Path(path).is_absolute() else None
        if resolved is None or resolved != top and top not in resolved.parents:
            problems.append(f"{tool} writes outside the controlled environment: {path}")
    return problems


def child_env(policy, cfg, env=None, platform=None, package=None):
    """The environment npm runs with in a build stage, and why it may not: every controlled variable of
    yuki-core's policy, the host's toolchain settings and tool_env(), over this process's environment
    without any variable node-gyp would take for its devdir over the controlled one, then env. Problems:
    budget.check_env()'s, and every place a pinned tool would write outside the env root, node-gyp's
    devdir as it would take it with package, the variables npm adds for the package.json it runs
    (npm_package_env()), over that environment. The controlled directories and the build's home are
    made, nothing else."""
    platform = platform or budget.platform_name()
    controlled = {**budget.controlled_env(policy, cfg["controlled_root"], cfg["env_root"]), **budget.toolchain_env(cfg)}
    controlled.update(tool_env(cfg, controlled))
    budget.make_real_dir(controlled["HOME"])
    names = {name.upper() for name in controlled}
    inherited = {k: v for k, v in os.environ.items()
                 if k.upper() not in names and not any(pattern.match(k) for pattern in DEVDIR)}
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


TEMPORARY = ("TMPDIR", "TEMP", "TMP")


def stage(card, cfg, policy, steps, *, cwd, sites=(), env=None, measure=None, mounted=None, timeout=3600,
          token=None):
    """Run steps, npm argument lists such as ["ci"] and ["run", "build"], in order in cwd, in one K16
    stage inside this host's build slot, and judge it. env adds variables for npm. The environment is
    checked before anything is registered: a controlled variable or a pinned tool's write path outside
    the env root, node-gyp's devdir as it would take it included, refuses the stage, and npm never runs.
    npm's temporaries go to a folder the stage makes in the controlled TMPDIR, unless env names one,
    and the cleanup removes that folder alone. The
    receipt is red when the stage fails or its record does not validate, a cache site outside the roots
    changed, or a disk image is still mounted or was left in any registered root."""
    mounted, measure = mounted or mounted_images, measure or (lambda: budget.observe_host(cfg))
    steps_run = []
    with build_slot(cfg, policy, token, "desktop:" + card) as (slot, held, lease):
        if slot["slot"] == "unavailable":
            return {"status": "red", "problems": [slot["blocker"]], "record": None, "steps": [], "slot": slot,
                    "environment": {}}
        package, refused = package_json(cwd)
        child, unsafe = child_env(policy, cfg, env, package=npm_package_env(package))
        refused += unsafe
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


def stage_a(card, cfg, policy, places, files, lock, own, *, token=None, accepted=None, reads=None, observe=None):
    """Stage A's named artifacts from this host's state, every host path through a placeholder. The
    inventory, the plan and the K16 observation are made inside the host's build slot, joined through
    token or taken. The host is observed only when its measurement succeeded while that slot was still
    held, and stage B is signed ready only from such an observation within H, of a main checkout
    aligned at its pin, with every root listed. The receipt shows the plan's deleted_bytes
    beside the recovery the slot protocol made taking the slot. files: yuki-core's verified locked files.
    reads and observe stand in for host_reads() and budget.observe_host. Nothing is deleted or built,
    and stage B's cold and warm build stays pending."""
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
            + ["npm runs with HOME, XDG_CACHE_HOME, electron_config_cache, npm_config_devdir and, on Windows, "
               "USERPROFILE, LOCALAPPDATA and APPDATA in the env root, and without any inherited variable node-gyp "
               "would take for its devdir over npm_config_devdir: the pinned Electron tools take their caches "
               "and headers from those"],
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
                 "dry_run": True, "deleted_bytes": 0, "slot_recovery": published(recovery, places), "totals": None,
                 "actions": []}
    return {"desktop-baseline-lock.json": published(baseline, places),
            "desktop-inventory-before-after.json": published(before_after, places),
            "desktop-cleanup-plan.json": planned or unplanned,
            "desktop-protected-evidence-index.json": published(index, places),
            "desktop-slot-receipt.json": published(receipt, places),
            "desktop-cold-warm-build.json": cold_warm}
