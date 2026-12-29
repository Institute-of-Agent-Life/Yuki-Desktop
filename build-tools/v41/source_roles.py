"""Verify the #124 acceptance baseline and the separate #129 contract increment without editing the checkout."""
import hashlib
import json
from pathlib import Path
import subprocess

REVIEWED = "995db1a762fc61ede8ef2ebe504f0afac05ee7240a9c0d3fb55c1f92d37903c2"
BUILD_PACKAGE = "0d784a834ba8cf12c704f9432c773a0bf3ab273d274fe79caaf859f28bf1936b"
ROOT = Path(__file__).resolve().parents[2]
LOCK = Path(__file__).with_name("sources-main.json")
INPUTS = ("contracts/source.json", "contracts/client-api.openapi.json", "contracts/admin-api.openapi.json",
          "contracts/connector.json", "contracts/ssh-server.json", "package.json", "package-lock.json",
          "src/shared/contract.gen.ts", "src/shared/admin-contract.gen.ts")
REFERENCE = "ddf318b85a46d6caf36fae669eafbc30b3fe4514"
BASE = "6970f5dd2dc2558173b252a1e4b7a74a22cebf8f"
UPSTREAM = "9abc77ad5269ed2bb5a2bb41790bd749acef9252"
CHECKOUT = "4157b0bb6064b39faffda2aa4323ae7b02a28c27"
HISTORY = ("d335475803579362f05d8f7503e1ae3ad833fe5b", "e61ba2f2e22fefaf9d05488e2a358321689fb0e4",
           "d185eac988e315be29fd712e9bdd546d6907a4dc", "452b48a41adc34bb117bd7e3fb675bb2fa2446c0",
           "5e07f0850b0ae61b7816e14f51831fcf483618e1", "eee2dacbba8f876366a6c6e5858a91a915a7fd7a")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def committed(repo, revision, path):
    return subprocess.run(["git", "-C", str(repo), "cat-file", "blob", revision + ":" + path],
                          capture_output=True, check=True).stdout


def describe(revision, files):
    source = json.loads(files["contracts/source.json"])
    for item in (source, source["admin"]):
        if item["commit"] != source["commit"] or sha(files["contracts/" + item["file"]]) != item["sha256"]:
            raise ValueError("OpenAPI source differs from committed contract bytes")
    package = json.loads(files["package.json"])
    versions = {**package["dependencies"], **package["devDependencies"]}
    locked = json.loads(files["package-lock.json"])["packages"]
    build = {name: versions[name] for name in ("electron", "react", "typescript", "better-sqlite3")}
    if any(locked["node_modules/" + key]["version"] != value for key, value in build.items()):
        raise ValueError("Desktop package lock does not match toolchain")
    return dict(commit=revision, version=package["version"], api_source=source["commit"],
                client_revision=source["apiRevision"], server_version=source["serverVersion"],
                connector=json.loads(files["contracts/connector.json"]), ssh=json.loads(files["contracts/ssh-server.json"]),
                dependencies=build, files={path: sha(data) for path, data in files.items()})


def from_git(core):
    """Regenerate the review input using committed objects only, also in a linked worktree."""
    def role(commit):
        return describe(commit, {name: committed(ROOT, commit, name) for name in INPUTS})
    paths = json.loads(committed(ROOT, BASE, "ci/v4/core-tools.lock.json"))["files"]
    tools = [{"commit": revision, "files": {p: sha(committed(core, revision, p)) for p in paths}}
             for revision in HISTORY]
    for path in ("ci/win_budget.py", "ci/win_docker.py", "docs/taskbook/main/audit/execution-cards.json",
                 "docs/taskbook/main/audit/desktop-integration-lock.json"):
        tools[-1]["files"][path] = sha(committed(core, HISTORY[-1], path))
    return {"reference": role(REFERENCE), "base": role(BASE), "tools": tools, "checkout": role(CHECKOUT)}


def read_sources():
    return json.loads(LOCK.read_bytes())


PR129 = "51599b251178ab931931628d134930e98c7b73f1"
MANIFEST = "contracts/source.json"
CLIENT = "contracts/client-api.openapi.json"
DTO = "src/shared/contract.gen.ts"
PR129_HASHES = {
    MANIFEST: "39aca48421d060e52846a37dcc11d1b1704714c03fffde8afa72de84f3fc61c3",
    CLIENT: "212503d4e9e1cf93b95dabb19800992cede466406d0c17bdaae196391478fda1",
    DTO: "b00072c1012ea6febf7eeee1516028bd6ce4f06e9f61316c2f64f8111c737f9b",
}


def baseline_inputs(current):
    """Reverse exactly the three 61132ee..51599b2 contract edits in memory, never a general schema filter."""
    for name, digest in PR129_HASHES.items():
        if sha(current[name]) != digest:
            raise ValueError("contract differs from Desktop #129: " + name)
    files = current.copy()
    files[CLIENT] = current[CLIENT].replace(b"""          "work_card_revisions": {
            "additionalProperties": {
              "type": "integer"
            },
            "title": "Work Card Revisions",
            "type": "object"
          },
""", b"", 1)
    files[DTO] = current[DTO].replace(b"""            /** Work Card Revisions */
            work_card_revisions?: {
                [key: string]: number;
            };
""", b"", 1)
    files[MANIFEST] = current[MANIFEST].replace(
        b"ccf270fd9d3332fd0c651fdba9f37261dfc63356", b"704dd0bb48d25cd2997aa7cb1deb61aa456221d8"
    ).replace(PR129_HASHES[CLIENT].encode(), sha(files[CLIENT]).encode())
    return files


def verify(sources, current, tools):
    """The snapshot carries only the reviewed reference metadata. Rehash the active bytes separately."""
    if sha(json.dumps(sources, sort_keys=True).encode()) != REVIEWED:
        raise ValueError("unreviewed Desktop source roles or core tool history")
    reference, base = sources["reference"], sources["base"]
    if (reference["api_source"], reference["client_revision"], reference["connector"]["version"],
            reference["ssh"]["revision"], reference["ssh"]["schema"], reference["ssh"]["connectorProtocol"]) != (
                UPSTREAM, 19, "0.10.11", UPSTREAM, "0181", 5):
        raise ValueError("wrong #121 API, Connector or SSH schema")
    baseline = describe(CHECKOUT, baseline_inputs(current))
    candidate = describe(PR129, current)
    pin = "704dd0bb48d25cd2997aa7cb1deb61aa456221d8"
    if (baseline["api_source"], baseline["client_revision"], baseline["connector"]["commit"],
            baseline["connector"]["version"]) != (pin, 21, pin, "0.10.14"):
        raise ValueError("wrong main API or connector")
    # #124 supplies the dependencies and contracts. This branch adds prebuild checks.
    reviewed = {**sources["checkout"], "files": {**sources["checkout"]["files"], "package.json": BUILD_PACKAGE}}
    if reviewed != baseline:
        raise ValueError("working contracts or build inputs have changed since #124")
    if tools != dict(sources["tools"][-1], repo="yuki-core"):
        raise ValueError("different core tools, policy or roots")
    return dict(reference=reference, base=base, checkout=baseline, candidate=candidate)


def evidence(root, tools, record, platform):
    sources = read_sources()
    roles = verify(sources, {name: (root / name).read_bytes() for name in INPUTS}, tools)
    history = sources["tools"]
    changes = [{"from": a["commit"], "to": b["commit"],
                "changed": sorted(p for p, value in b["files"].items() if a["files"].get(p) != value)}
               for a, b in zip(history, history[1:])]
    selected = ("desktop-inventory-before-after.json", "desktop-protected-evidence-index.json",
                "desktop-cleanup-plan.json", "desktop-slot-receipt.json", "desktop-cold-warm-build.json")
    footprint = {"platform": platform, "dependencies": roles["checkout"]["dependencies"],
                 "package_lock": roles["checkout"]["files"]["package-lock.json"],
                 "measurements": {k: sha(record[k]) for k in selected}}
    return {"desktop-source-roles.json": roles, "desktop-tool-lock-diff.json": dict(history=history, changes=changes),
            "desktop-build-footprint.json": footprint}
