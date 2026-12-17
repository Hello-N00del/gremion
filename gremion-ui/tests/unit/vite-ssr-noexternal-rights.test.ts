// @gremion/rights ships TypeScript sources (exports -> ./src/*.ts). The runtime image never loads a .ts file from
// node_modules (Node refuses type stripping there), so gremion-ui must bundle the package into build/ (user management, U5).
// Both vite configs name it in `ssr.noExternal`: the application build and the integration run (which imports hooks.server).
// The post-condition of the production build (no bare '@gremion/rights' specifier left in build/) is proved in the PR; this is
// the cheap guard that the setting stays.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(__dirname, '../..')
const noExternalOf = (file: string): string[] => {
  const text = readFileSync(resolve(root, file), 'utf8')
  const m = /noExternal:\s*\[([^\]]*)\]/.exec(text)
  expect(m, `${file} has no ssr.noExternal list`).not.toBeNull()
  return [...m![1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!)
}

describe('@gremion/rights is bundled into the server build', () => {
  it('vite.config.ts lists it in ssr.noExternal', () => {
    expect(noExternalOf('vite.config.ts')).toContain('@gremion/rights')
  })
  it('vitest.integration.config.ts lists it too', () => {
    expect(noExternalOf('vitest.integration.config.ts')).toContain('@gremion/rights')
  })
  it('gremion-ui imports it, so the setting is not dead', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }
    expect({ ...pkg.dependencies, ...pkg.devDependencies }['@gremion/rights']).toBe('workspace:*')
  })
})
