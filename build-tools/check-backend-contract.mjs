import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

const backend = process.env.YUKI_BACKEND_TEST_ROOT
const python = process.env.YUKI_BACKEND_TEST_PYTHON
if (!backend || !python) throw Error('Select the checked-out backend and its Python explicitly')
// The backend exports its personal contract itself. Its management exporter is gone (Yuki #813),
// so that document is built here as the exporter built it: the implemented routes on a bare app,
// without starting the Bot or reading credentials.
const exporters = {
  client:
    'import sys; from pathlib import Path; from yuki.client_api.openapi import export_openapi; export_openapi(Path(sys.argv[1]))',
  admin: [
    'import json, sys',
    'from pathlib import Path',
    'from fastapi import FastAPI',
    'from yuki import __version__',
    'from yuki.admin_api.http import attach_admin_api',
    'def unavailable():',
    '    raise RuntimeError("schema export does not execute handlers")',
    'app = FastAPI(title="Yuki management API", version=__version__)',
    'attach_admin_api(app, unavailable)',
    'document = json.dumps(app.openapi(), ensure_ascii=False, sort_keys=True, indent=2)',
    'Path(sys.argv[1]).write_text(document + "\\n", encoding="utf-8", newline="\\n")',
  ].join('\n'),
}
const temporary = await mkdtemp(join(tmpdir(), 'yuki-backend-contract-'))
try {
  for (const [api, exporter] of Object.entries(exporters)) {
    const output = join(temporary, `${api}-openapi.json`)
    const exported = spawnSync(python, ['-c', exporter, output], {
      cwd: resolve(backend),
      env: { ...process.env, PYTHONPATH: [join(backend, 'src'), backend].join(delimiter) },
      stdio: 'inherit',
      shell: false,
      windowsHide: true,
    })
    if (exported.error) throw exported.error
    if (exported.status !== 0)
      throw Error(`The selected backend could not export its ${api} contract`)
    const [actual, expected] = await Promise.all([
      readFile(output),
      readFile(`contracts/${api}-api.openapi.json`),
    ])
    if (!actual.equals(expected))
      throw Error(`The pinned backend and Desktop ${api} contract differ`)
    console.log(`The pinned backend reproduces the Desktop ${api} contract`)
  }
} finally {
  await rm(temporary, { recursive: true, force: true })
}
