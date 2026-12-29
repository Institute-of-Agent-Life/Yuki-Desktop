"""Run local deployment, SSH protocol, and chat hand-off scenarios with isolated fixture targets."""
import json
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
from candidate import main, save
from source_roles import sha


def run(case):
    # Fixture installers, SSH test data and SQLite stores must not travel with the receipts.
    with tempfile.TemporaryDirectory(prefix="deployment-") as scratch:
        selected = ["local-upgrade.spec.ts", "ssh-upgrade.spec.ts", "managed-updates.spec.ts"]
        directory = Path(scratch).resolve()
        case.playwright(str(directory / "upgrades"), selected, "--grep",
                        "upgrade a registered local Compose|SSH upgrade checks|one update executor")

        def evidence(name):
            file, = directory.rglob(name + ".json")
            return json.loads(file.read_bytes()), sha(file.read_bytes())

        local, local_digest = evidence("local-upgrade")
        ssh, ssh_digest = evidence("ssh-upgrade")
        receipts, retry_digest = evidence("receipts")
        case.check("local fixture keeps the original identity", local["success"]["originalIdentity"])
        case.check("SSH fixture rejects changed host keys", ssh["changedKey"]["code"] == "ssh_host_key_changed")
        case.check("lost claims are reported unknown", any(r["status"] == "unknown" for r in receipts["sent"]))
        save(case.out, "local-install-receipt.json",
             dict(fixture=True, sha256=local_digest, scenarios={
                 key: {"originalIdentity": value["originalIdentity"], "after": value["after"]}
                 for key, value in local.items()}))
        save(case.out, "ssh-install-receipt.json",
             dict(fixture=True, sha256=ssh_digest, transport=ssh['transport'], docker=ssh['docker'], scenarios={
                 key: {"code": value.get("code"), "writes": value.get("writes")} for key, value in ssh.items() if isinstance(value, dict)}))
        save(case.out, "install-retry-preserves-state.json",
             dict(fixture=True, sha256=retry_digest, result_statuses=[r["status"] for r in receipts["sent"]]))
        save(case.out, "deployment-consumer-lock.json",
             dict(reference=case.source["ssh"], source=case.source["api_source"],
                  candidate_installation="pending", live_ssh="pending"))


if __name__ == "__main__":
    sys.exit(main(run))
