// The helper the component tests pin the phone rules with: it must see a missing rule, or the six component
// tests would pass vacuously.
import { describe, expect, it } from 'vitest'
import { cssDeclarations, phoneRuleViolations } from './phone-rules'

const SRC = `<div></div>
<style>
  /* comment { not: a rule } */
  .field { font: inherit; font-size: 16px; padding: 0 8px; }
  .btn-a, .btn-b { min-height: var(--touch-target-min); }
  .small { font-size: 13px; min-height: 20px; }
  @media (max-width: 639px) { .only-phone { font-size: 16px; min-height: var(--touch-target-min); } }
</style>`

const dom = (html: string): Element => {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

describe('phone-rules helper', () => {
  it('reads the declarations of a selector, also from a selector list, ignoring comments', () => {
    expect(cssDeclarations(SRC, '.field').get('font-size')).toBe('16px')
    expect(cssDeclarations(SRC, '.btn-b').get('min-height')).toBe('var(--touch-target-min)')
    expect(cssDeclarations(SRC, '.nothing').size).toBe(0)
  })

  it('accepts elements that meet the rules', () => {
    expect(phoneRuleViolations(dom('<textarea class="field"></textarea><button class="btn-a">x</button><a href="/x" class="btn-b">y</a>'), SRC)).toEqual([])
  })

  it('flags a field with a smaller font, a button without the rule, a rule that exists only in a media query, an unlabelled checkbox', () => {
    const v = phoneRuleViolations(dom('<input class="small"><button class="small">x</button><textarea class="only-phone"></textarea><input type="checkbox">'), SRC)
    expect(v).toHaveLength(4)
    expect(v.join('\n')).toMatch(/input class="small".*font-size/)
    expect(v.join('\n')).toMatch(/button class="small".*min-height/)
    expect(v.join('\n')).toMatch(/textarea class="only-phone".*font-size/)
    expect(v.join('\n')).toMatch(/not inside a label/)
  })

  it('a checkbox inside a label is a target when the label carries the rule', () => {
    expect(phoneRuleViolations(dom('<label class="btn-a"><input type="checkbox"></label>'), SRC)).toEqual([])
    expect(phoneRuleViolations(dom('<label class="small"><input type="checkbox"></label>'), SRC)).toHaveLength(1)
  })
})
