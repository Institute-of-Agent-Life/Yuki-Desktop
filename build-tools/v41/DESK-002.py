"""Compare an EXT-078 export with the local DTOs and exercise the actual renderer on fixture responses."""
import json
import os
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from candidate import main, save
from source_roles import sha

SPECS = ["agent-shares.spec.ts", "computer-access.spec.ts", "delegations.spec.ts",
         "native-request.spec.ts", "work-late-receipt.spec.ts", "managed-updates.spec.ts"]


def operations(api, doc):
    for path, item in doc["paths"].items():
        for method, spec in item.items():
            if method in {"get", "put", "post", "delete", "options", "head", "patch", "trace"}:
                yield dict(api=api, method=method.upper(), path=path, operation_id=spec["operationId"])


def run(case):
    folder = Path(os.environ["YUKI_EXT_078"])
    manifest = json.loads((folder / "manifest.json").read_bytes())
    case.check("EXT-078 passed acceptance on win",
               (manifest["task"], manifest["phase"], manifest["status"], manifest["host"])
               == ("EXT-078", "acceptance", "PASS", "win"))

    def verified(name):
        data = (folder / name).read_bytes()
        case.check("match EXT-078 receipt for " + name, sha(data) == manifest["files"][name])
        return data

    raw = verified("contract-bundle.json")
    bundle = json.loads(raw)
    case.check("bundle digest matches",
               verified("contract-bundle.sha256").decode().strip() == sha(raw) + "  contract-bundle.json")
    case.check("same upstream and desktop commits",
               (bundle["commit"], bundle["desktop"]) == (case.source["api_source"], case.source["commit"]))
    baseline = case.baseline
    lock = json.loads(verified("desktop-consumer-lock.json"))
    case.check("same consumer lock", lock == json.loads(baseline["contracts/source.json"]))
    routes = []
    for api in ("admin", "client"):
        filename = api + "-api.openapi.json"
        exported = verified(filename)
        current = baseline["contracts/" + filename]
        witness = bundle["files"][api]
        case.check(api + " raw SHA pair matches export and pin",
                   sha(exported) == witness["export_sha256"] and sha(current) == witness["desktop_sha256"])
        generated = json.loads(exported)
        for item in witness["enum_order"]:
            # Only a recorded string enum permutation can differ from the original.
            node = generated
            for part in item["path"].split("/")[1:]:
                node = node[int(part)] if isinstance(node, list) else node[part]
            case.check("text enum order only at " + item["path"],
                       item["path"].endswith("/enum") and item["exported"] == node
                       and all(isinstance(x, str) for x in node + item["desktop"])
                       and sorted(node) == sorted(item["desktop"]))
            node[:] = item["desktop"]
        document = json.loads(current)
        case.check(api + " schema parity", generated == document)
        routes.extend(operations(api, document))
    inventory = json.loads(verified("client-rev21-route-inventory.json"))
    routes.sort(key=lambda r: (r["api"], r["path"], r["method"]))
    case.check("rev21 routes match by method, path and operation ID", routes == inventory and len(routes) == 131)
    dto = json.loads(verified("generated-dto-diff.json"))
    types = {name: sha(baseline["src/shared/" + name])
             for name in ("contract.gen.ts", "admin-contract.gen.ts")}
    case.check("both generated type hashes match", dto["matched"] == types)
    case.check("upstream rejected drift", dto["rejected"] == ["source", "revision", "route", "reference", "array"])
    # Regenerate the locked client independently. The admin schema and DTO are byte-identical
    # across both pins, and the regular contract check regenerates both files from the live tree.
    with tempfile.TemporaryDirectory(prefix="desktop-rev21-") as temporary:
        schema = Path(temporary) / "client-api.openapi.json"
        target = Path(temporary) / "contract.gen.ts"
        schema.write_bytes(baseline["contracts/client-api.openapi.json"])
        case.node("node_modules/openapi-typescript/bin/cli.js", str(schema), "-o", str(target))
        case.check("704dd0b client types regenerate exactly",
                   target.read_bytes() == baseline["src/shared/contract.gen.ts"])
    case.node("build-tools/check-contract.mjs")
    save(case.out, "desktop-contract-increment.json", {
        "baseline": case.source, "candidate": case.candidate,
        "added_optional_property": "Event.work_card_revisions",
    })
    save(case.out, "contract-bundle-consumer-lock.json",
         dict(bundle_sha256=sha(raw), source_snapshot=manifest["source_snapshot_sha256"], consumer=lock))
    save(case.out, "contract-source-parity.json", bundle)
    save(case.out, "desktop-consumer-route-diff.json", dict(operations=routes, differences=[]))
    save(case.out, "generated-types-parity.json", types)
    save(case.out, "contract-negative-cases.json", dict(producer="EXT-078", rejected=dto["rejected"]))
    # The installed Connector upgrade consumes the EXT-075 bundle in DESK-003.
    report = case.playwright("renderer", SPECS, "--grep-invert", "install the bundled Connector")
    for tag in ("T0787", "T4530"):
        case.check(tag + " rendered", any(spec["title"].startswith(tag) and spec["ok"]
                                        for suite in report["suites"] for spec in suite["specs"]))


if __name__ == "__main__":
    sys.exit(main(run))
