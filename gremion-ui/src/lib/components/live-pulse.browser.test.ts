/**
 * The live pill and the pending signer dot fade to 35 % (real Chromium, compiled app.css). The utility framework
 * ships its own keyframes named "pulse" for skeleton placeholders, emitted after the app's rules, so the app's
 * animation needs a name of its own to keep its look.
 */
import '../../app.css'
import { afterAll, afterEach, describe, expect, test } from 'vitest'

let asserted = 0

afterEach(() => document.getElementById('pulse-host')?.remove())
afterAll(() => {
  // A guard that asserted nothing passes vacuously.
  if (asserted === 0) throw new Error('live pulse suite asserted nothing')
})

/** The opacity in the middle of the animation that runs on the element or its pseudo-elements. */
function middleOpacity(html: string): number {
  const host = document.createElement('div')
  host.id = 'pulse-host'
  host.innerHTML = html
  document.body.append(host)
  const animations = host.getAnimations({ subtree: true })
  expect(animations, 'control: one running animation').toHaveLength(1)
  const effect = animations[0].effect as KeyframeEffect
  const middle = effect.getKeyframes().find((frame) => frame.computedOffset === 0.5)
  return Number(middle?.opacity)
}

describe('the app pulse animation', () => {
  test('a live pill fades to 35 %', () => {
    expect(middleOpacity('<span class="pill pill-live">live</span>')).toBe(0.35)
    asserted++
  })

  test('a pending signer dot fades to 35 %', () => {
    expect(middleOpacity('<span class="signer-step pending"><span class="dot"></span></span>')).toBe(0.35)
    asserted++
  })

  test('control: a skeleton placeholder keeps the framework keyframes', () => {
    expect(middleOpacity('<div class="animate-pulse"></div>')).toBe(0.5)
    asserted++
  })
})
