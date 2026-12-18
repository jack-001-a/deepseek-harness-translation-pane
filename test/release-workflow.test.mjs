import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('npm publishing is gated by explicit version tags', () => {
  const workflow = read('../.github/workflows/publish.yml')

  assert.match(workflow, /^on:\r?\n  push:\r?\n    tags:\r?\n      - 'v\*'/m)
  assert.doesNotMatch(workflow, /^\s+branches:\s*\[main\]/m)
  assert.match(workflow, /node-version:\s*\[24\.22\.3,\s*26\.13\.1\]/)
  assert.match(workflow, /node-version:\s+24\.22\.3/)
})

test('runtime integration targets only the pinned latest DSH baseline', () => {
  const manifest = JSON.parse(read('../package.json'))
  const ci = read('../.github/workflows/ci.yml')
  const compatibility = read('../docs/harness-runtime-compatibility.md')
  const script = read('../scripts/run-harness-compatibility.mjs')

  assert.equal(manifest.engines.dsh, '>=0.3.0-rc.4 <0.4.0-0')
  assert.match(ci, /name: DeepSeek Harness 0\.3\.0-rc\.4/)
  assert.match(ci, /DSH_HARNESS_VERSION: "0\.3\.0-rc\.4"/)
  assert.match(ci, /DSH_HARNESS_COMMIT: "22a53e17f6b4c38096bfa655da76c46f2f9887b3"/)
  assert.doesNotMatch(ci, /0\.2\.2-rc\.|0\.3\.0-rc\.3/)
  assert.match(compatibility, /\| `dsh-v0\.3\.0-rc\.4` \|/)
  assert.match(script, /SUPPORTED_HARNESS_VERSION = '0\.3\.0-rc\.4'/)
  assert.match(script, /SUPPORTED_HARNESS_COMMIT = '22a53e17f6b4c38096bfa655da76c46f2f9887b3'/)
})

test('published package includes the documentation linked from both READMEs', () => {
  const manifest = JSON.parse(read('../package.json'))
  const packaged = new Set(manifest.files)

  for (const path of [
    'README.md',
    'README.zh-CN.md',
    'CONTRIBUTING.md',
    'CHANGELOG.md',
    'SECURITY.md',
    'docs',
  ]) {
    assert.ok(packaged.has(path), `${path} must be included in the npm package`)
  }
})
