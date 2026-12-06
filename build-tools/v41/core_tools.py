"""yuki-core's K16 tools, policy and roots at the commit ci/v4/core-tools.lock.json pins.

yuki-core is their only source; Yuki-Desktop keeps no copy. load() reads every locked file as that
commit holds it, through git and never from yuki-core's working tree, or from a carried copy named in
YUKI_CORE_TOOLS_DIR. It refuses a lock whose commit git does not hold as a commit, a tree id among
them, and any file whose SHA-256 is not the lock's; it runs inventory, budget and clean from the bytes
it checked, in memory, and writes the policy and roots into a fresh directory it makes
for itself, where YUKI_V4_POLICY_PATH and YUKI_V4_ROOTS_PATH point. No yuki-core module is imported
from a directory.

yuki-core is YUKI_CORE_ROOT when set, else the yuki-core in the folder holding this repository's main
checkout. A snapshot without a yuki-core checkout carries the files instead:

    node build-tools/check-v41.mjs --materialize DIR   # before the snapshot is made

and the far side names DIR in YUKI_CORE_TOOLS_DIR. Its files are read and checked against the lock
again before any of them runs."""

import argparse
import atexit
import hashlib
import json
import linecache
import os
import re
import shutil
import subprocess
import sys
import tempfile
import types
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
LOCK = ROOT / "ci/v4/core-tools.lock.json"
MODULES = ("inventory", "budget", "clean")  # in import order: budget imports inventory, clean both


class Refused(Exception):
    """The locked files cannot be had with the bytes the lock states."""


class Tools:
    """The modules load() ran, the verified bytes of every locked file by its path in yuki-core, and the
    directory holding the policy and roots."""

    def __init__(self, directory, source, lock, files, modules):
        self.dir, self.source, self.lock, self.files = directory, source, lock, files
        self.inventory, self.budget, self.clean = (modules[name] for name in MODULES)


def read_lock(path=LOCK):
    lock = json.loads(Path(path).read_text(encoding="utf-8"))
    if lock.get("repo") != "yuki-core" or not re.fullmatch(r"[0-9a-f]{40}", lock.get("commit") or "") or not (
            isinstance(lock.get("files"), dict) and lock["files"]
            and all(re.fullmatch(r"[0-9a-f]{64}", str(digest)) for digest in lock["files"].values())):
        raise Refused(f"{path} is not a yuki-core lock of a full commit and file SHA-256s")
    return lock


def locked_files(lock, workspace):
    """({path: bytes} of every locked file, where they came from), each file's SHA-256 checked."""
    carried = os.environ.get("YUKI_CORE_TOOLS_DIR")
    if carried:
        source = "carried copy in YUKI_CORE_TOOLS_DIR"

        def read(path):
            try:
                return (Path(carried) / path).read_bytes()
            except OSError as error:
                raise Refused(f"the carried copy has no {path}: {error.strerror}")
    else:
        core = Path(os.environ.get("YUKI_CORE_ROOT") or Path(workspace) / "yuki-core")
        if not (core / ".git").exists():
            raise Refused("no yuki-core checkout: set YUKI_CORE_ROOT, or YUKI_CORE_TOOLS_DIR to a carried copy")
        source = f"git cat-file at yuki-core {lock['commit']}"
        # A tree id reads blobs by path as a commit does: the lock pins a commit, so nothing else is read.
        kind = subprocess.run(["git", "--no-optional-locks", "-C", str(core), "cat-file", "-t", lock["commit"]],
                              capture_output=True, text=True)
        if kind.returncode or kind.stdout.strip() != "commit":
            raise Refused(f"yuki-core holds no commit {lock['commit']}: git cat-file -t says "
                          f"{kind.stdout.strip() or 'nothing'}")

        def read(path):
            blob = subprocess.run(["git", "--no-optional-locks", "-C", str(core), "cat-file", "blob",
                                   f"{lock['commit']}:{path}"], capture_output=True)
            if blob.returncode:
                raise Refused(f"yuki-core has no {path} at {lock['commit']}")
            return blob.stdout
    files = {}
    for path, digest in sorted(lock["files"].items()):
        data = read(path)
        if hashlib.sha256(data).hexdigest() != digest:
            raise Refused(f"{path} has SHA-256 {hashlib.sha256(data).hexdigest()}; the lock states {digest}")
        files[path] = data
    return files, source


def materialize(destination, workspace, lock=None):
    """Write the checked files into destination, a directory this call creates: every file is checked
    before the directory is claimed, so a refused copy is never written. FileExistsError when it exists."""
    files, source = locked_files(lock or read_lock(), workspace)
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    os.mkdir(destination)
    for path, data in files.items():
        target = destination / path
        target.parent.mkdir(parents=True, exist_ok=True)
        with open(target, "xb") as handle:
            handle.write(data)
    return source


def load(workspace, lock=None):
    """Tools for this process: each locked module run from its verified bytes and registered under its
    own name before the modules that import it, so their imports find it and nothing on sys.path."""
    if any(name in sys.modules for name in MODULES):
        raise Refused("a module named " + " or ".join(MODULES) + " is already loaded from elsewhere")
    lock = lock or read_lock()
    files, source = locked_files(lock, workspace)
    needed = [f"ci/v4/{name}.py" for name in MODULES] + ["ci/v4/budget-policy.json", "ci/v4/roots.json"]
    if any(path not in files for path in needed):
        raise Refused("the lock leaves out one of " + ", ".join(needed))
    directory = Path(tempfile.mkdtemp(prefix="yuki-core-tools-")).resolve()
    atexit.register(shutil.rmtree, directory, ignore_errors=True)
    for name in ("budget-policy.json", "roots.json"):
        (directory / name).write_bytes(files["ci/v4/" + name])
    os.environ["YUKI_V4_POLICY_PATH"] = str(directory / "budget-policy.json")
    os.environ["YUKI_V4_ROOTS_PATH"] = str(directory / "roots.json")
    modules = {}
    try:
        for name in MODULES:
            data = files[f"ci/v4/{name}.py"]
            # Never written: the name the module's code and tracebacks go by. budget reads its own
            # source while it loads (inspect.getsource), which linecache serves from the verified bytes.
            filename = str(directory / f"{name}.py")
            text = data.decode("utf-8")
            linecache.cache[filename] = (len(text), None, text.splitlines(True), filename)
            module = types.ModuleType(name)
            module.__file__ = filename
            sys.modules[name] = modules[name] = module
            exec(compile(data, filename, "exec"), module.__dict__)
    except BaseException:
        for name in modules:
            sys.modules.pop(name, None)
        raise
    return Tools(directory, source, lock, files, modules)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["materialize"])
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--workspace", type=Path, required=True)
    args = parser.parse_args()
    try:
        source = materialize(args.out, args.workspace)
    except Refused as error:
        print(error, file=sys.stderr)
        return 1
    except FileExistsError:
        print("output exists; choose a new directory", file=sys.stderr)
        return 2
    print(json.dumps({"source": source, "files": sorted(read_lock()["files"])}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
