import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'

// The unscoped "liddie" package (alias/) re-exports @liddie/sdk. The publish
// workflow releases both from the same tag, so their versions must move together.
const readJson = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))

describe('liddie alias package', () => {
  it('should carry the same version as @liddie/sdk', async () => {
    const [sdk, alias] = await Promise.all([readJson('../package.json'), readJson('../alias/package.json')])
    assert.equal(alias.version, sdk.version)
  })

  it('should depend on exactly this release line of @liddie/sdk', async () => {
    const [sdk, alias] = await Promise.all([readJson('../package.json'), readJson('../alias/package.json')])
    assert.equal(alias.name, 'liddie')
    assert.deepEqual(alias.dependencies, { '@liddie/sdk': `^${sdk.version}` })
  })

  it('should only re-export @liddie/sdk, in code and in types', async () => {
    const code = await readFile(new URL('../alias/index.js', import.meta.url), 'utf8')
    const types = await readFile(new URL('../alias/index.d.ts', import.meta.url), 'utf8')
    const statements = (text) => text.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('//'))
    assert.deepEqual(statements(code), ["export * from '@liddie/sdk'"])
    assert.deepEqual(statements(types), ["export * from '@liddie/sdk'"])
  })

  it('should keep the alias folder out of the @liddie/sdk tarball', async () => {
    const sdk = await readJson('../package.json')
    assert.ok(!sdk.files.some((entry) => entry.startsWith('alias')))
  })
})
