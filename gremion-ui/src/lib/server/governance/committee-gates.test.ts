// The gates of the committee routes are the ones of the check map (user management, U10b item 9): the right, the scope and the old role of every
// `checkRight(...)` call in these files equal their entry in packages/rights/src/check-map.ts, the mode is `with-roster` for every write and
// `legacy-or-can` for the member reads (an unplaced realm member keeps the read), and no gate of these files is left as a bare role comparison.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHECK_MAP } from '@gremion/rights'

const UI = resolve(import.meta.dirname, '../../../..')
const FILES = [
  'src/routes/api/governance/committees/+server.ts',
  'src/routes/api/governance/committees/[id]/+server.ts',
  'src/routes/api/governance/committees/[id]/history/+server.ts',
  'src/routes/api/governance/committees/[id]/members/+server.ts',
  'src/routes/api/governance/committees/[id]/members/[userId]/+server.ts',
  'src/routes/api/governance/committees/[id]/provision/+server.ts',
  'src/routes/api/governance/committees/[id]/roles/+server.ts',
  'src/routes/api/governance/committees/[id]/roles/[roleId]/assign/+server.ts',
  'src/routes/api/governance/committees/[id]/roles/[roleId]/revoke/+server.ts',
  'src/routes/api/groups/+server.ts',
  'src/routes/members/committees/new/+page.server.ts',
  'src/routes/members/committees/[id]/folder/+server.ts',
]
const ROLE: Record<string, string> = { CouncilAdmin: 'council-admin', Member: 'member', Guest: 'guest' }
const CALL = /checkRight\(event, user, \{ right: '([^']+)', scope: (\{ unit: params\.id \}|'customer'), legacy: Role\.(\w+), site: '([^']+)', module: '([^']+)', mode: '([^']+)' \}\)/g

const calls = FILES.flatMap((f) => [...readFileSync(resolve(UI, f), 'utf8').matchAll(CALL)].map((m) => ({ file: f, right: m[1]!, scope: m[2]!, role: m[3]!, site: m[4]!, module: m[5]!, mode: m[6]! })))

describe('the committee routes ask the right the check map names', () => {
  it('every gate of these files is a checkRight call (none is a bare role comparison)', () => {
    for (const f of FILES) {
      const src = readFileSync(resolve(UI, f), 'utf8')
      expect(src, f).not.toMatch(/hasRole\(/)
    }
    expect(calls.length).toBe(20)
  })

  it.each(calls)('$site', (c) => {
    const entry = CHECK_MAP.find((e) => e.site === c.site)
    expect(entry, 'the site is in the check map').toBeDefined()
    expect(c.site.startsWith('gremion-ui/' + c.file.replace(/^src\//, 'src/'))).toBe(true)
    expect(entry!.right).toBe(c.right)
    expect(entry!.module).toBe(c.module)
    expect(entry!.scope).toBe(c.scope === "'customer'" ? 'customer' : 'unit')
    expect(entry!.legacy).toEqual({ kind: 'role', role: ROLE[c.role] })
    const isMemberRead = c.role === 'Member'
    expect(c.mode).toBe(isMemberRead ? 'legacy-or-can' : 'with-roster')
  })
})
