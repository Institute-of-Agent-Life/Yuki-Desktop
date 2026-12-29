"""Common entry for Desktop candidate checks inside the existing win Docker lease."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys

import core_tools
import source_roles

ROOT = Path(__file__).resolve().parents[2]


def save(out, name, data):
    (out / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


class Case:
    def __init__(self, tools, out, assertions):
        self.out = out
        self.assertions = assertions
        self.tools = tools
        self.lease = os.environ["YUKI_V4_LEASE"]
        self.policy = tools.budget.load_policy()
        self.cfg = tools.budget.host(tools.budget.load_roots())
        self.held()
        current = {p: (ROOT / p).read_bytes() for p in source_roles.INPUTS}
        roles = source_roles.verify(source_roles.read_sources(), current, tools.lock)
        self.source = roles["checkout"]
        self.candidate = roles["candidate"]
        self.baseline = source_roles.baseline_inputs(current)

    def held(self):
        self.tools.budget.held_by(self.cfg["lock"], self.lease, self.policy)

    def check(self, name, ok):
        self.assertions.append({"name": name, "passed": bool(ok), "group": "desktop"})
        if not ok:
            raise ValueError(name)

    def node(self, *args, **variables):
        self.held()
        env = dict(os.environ, **variables)
        # Do not pass the slot credential to the browser, test server or any renderer.
        env.pop("YUKI_V4_LEASE", None)
        subprocess.run([os.environ["YUKI_V4_NODE"], *args], check=True, cwd=ROOT, env=env)
        self.held()

    def playwright(self, name, files, *options):
        folder = self.out / name
        self.node("node_modules/@playwright/test/cli.js", "test", *files, *options, "--trace", "off",
                  YUKI_E2E_OUTPUT=str(folder), NODE_OPTIONS="--require=semver")
        report = json.loads((folder / "report.json").read_bytes())
        stats = report["stats"]
        self.check(name + " passed without skips or retries",
                   stats["expected"] and not any(stats[key] for key in ("skipped", "unexpected", "flaky")))
        self.check(name + " ran every requested spec",
                   {Path(s["file"]).name for s in report["suites"]} == set(files))
        return report


def main(run):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    result = {"core_tools": None, "failure": None, "assertions": []}
    try:
        tools = core_tools.load(args.workspace.resolve())
        result["core_tools"] = dict(tools.lock, source=tools.source,
                                    lock_sha256=source_roles.sha(core_tools.LOCK.read_bytes()))
        case = Case(tools, out, result["assertions"])
        run(case)
        case.held()
    except Exception as error:
        result["failure"] = f"{type(error).__name__}: {error}"
        token = os.environ.get("YUKI_V4_LEASE")
        if token:
            result["failure"] = result["failure"].replace(token, "{lease}")
        print(result["failure"], file=sys.stderr)
    save(out, "case-result.json", result)
    return int(bool(result["failure"]))
