"""Check a prepared EXT-075 runtime and carry an existing pairing through actual installation."""
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from candidate import ROOT, main, save
from source_roles import sha


def run(case):
    folder = ROOT / ".cache/connector-runtime"
    record = json.loads(folder.with_suffix(".source.json").read_bytes())
    manifest = json.loads((folder / "manifest.json").read_bytes())
    pin = case.source["connector"]
    case.check("extension build uses the reviewed connector",
               record["commit"] == pin["commit"] and record["version"] == pin["version"]
               and record["extensions"]["runtime"] == sha((folder / "manifest.json").read_bytes()))
    case.node("--input-type=module", "-e", """
        import { Arch } from 'builder-util'
        import { checkConnectorPin, checkConnectorSource, checkConnectorTarget }
          from './build-tools/connector-signing.mjs'
        const context = { arch: Arch[process.arch], electronPlatformName: process.platform,
                          packager: { projectDir: process.cwd() } }
        checkConnectorPin(process.cwd())
        await checkConnectorTarget(context, checkConnectorSource(context))
    """)
    save(case.out, "connector-source-lock.json", record)
    save(case.out, "connector-runtime-manifest.json", manifest)
    case.node("--test", "tests/release/connector-signing.test.mjs")
    save(case.out, "connector-signature-chain.json",
         dict(source=record["extensions"], platform=manifest["platform"], arch=manifest["arch"],
              packaged_signature="pending", signing_order="fixture", runtime_files=len(manifest["files"])))
    os.environ["YUKI_CONNECTOR_COMPAT_RUNTIME"] = str(folder)
    case.playwright("upgrade", ["managed-updates.spec.ts"], "--grep", "install the bundled Connector")
    receipt, = (case.out / "upgrade").rglob("installation.json")
    data = json.loads(receipt.read_bytes())
    installed = data["installed"]
    case.check("the upgrade preserves the pairing, journal and stopped state",
               installed["version"] == pin["version"] and installed["deviceId"] == "original"
               and installed["paired"] and not installed["running"])
    save(case.out, "connector-01014-preserved-journal.json",
         dict(installation_sha256=sha(receipt.read_bytes()), version=installed["version"],
              build=installed["build"], protocol=manifest["protocol"], pairing="fixture",
              journal="fixture", online_handshake="pending"))


if __name__ == "__main__":
    sys.exit(main(run))
