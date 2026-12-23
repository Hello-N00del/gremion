import { describe, expect, it } from 'vitest'
import { clampPosition, draggable, type DragPosition } from './draggable'

describe('clampPosition', () => {
  it('keeps position inside viewport when within bounds', () => {
    const pos = clampPosition({ x: 100, y: 100 }, 300, 200, 1920, 1080)
    expect(pos).toEqual({ x: 100, y: 100 })
  })

  it('clamps x to maximum right distance when element would overflow right edge', () => {
    const pos = clampPosition({ x: 1700, y: 100 }, 300, 200, 1920, 1080)
    expect(pos.x).toBeLessThanOrEqual(1920 - 300 - 8)
  })

  it('clamps y to maximum bottom distance when element would overflow bottom', () => {
    const pos = clampPosition({ x: 100, y: 900 }, 300, 200, 1920, 1080)
    expect(pos.y).toBeLessThanOrEqual(1080 - 200 - 8)
  })

  it('enforces minimum margin of 8px from viewport edges', () => {
    const pos = clampPosition({ x: -50, y: -50 }, 300, 200, 1920, 1080)
    expect(pos.x).toBeGreaterThanOrEqual(8)
    expect(pos.y).toBeGreaterThanOrEqual(8)
  })

  it('respects custom margin', () => {
    const pos = clampPosition({ x: 0, y: 0 }, 300, 200, 1920, 1080, 16)
    expect(pos.x).toBe(16)
    expect(pos.y).toBe(16)
  })
})

// A card with its own margins (the call card keeps the safe-area insets there).
describe('draggable with margins on the element', () => {
  const margins = { top: 47, right: 21, bottom: 34, left: 59 }
  const card = { width: 320, height: 300 }

  /** Drags the card by (dx, dy) and returns where its edges land, margins included. */
  function dragBy(dx: number, dy: number) {
    const node = document.createElement('div')
    node.style.margin = `${margins.top}px ${margins.right}px ${margins.bottom}px ${margins.left}px`
    Object.defineProperty(node, 'offsetWidth', { value: card.width })
    Object.defineProperty(node, 'offsetHeight', { value: card.height })
    node.setPointerCapture = () => {}
    document.body.append(node)

    let moved: DragPosition = { x: 24, y: 24 }
    const action = draggable(node, { position: moved, onMove: (pos) => (moved = pos) })
    node.dispatchEvent(new MouseEvent('pointerdown', { clientX: 0, clientY: 0 }))
    node.dispatchEvent(new MouseEvent('pointermove', { clientX: dx, clientY: dy }))
    action.destroy()
    node.remove()

    const right = window.innerWidth - moved.x - margins.right
    const bottom = window.innerHeight - moved.y - margins.bottom
    return { left: right - card.width, top: bottom - card.height, right, bottom }
  }

  it('dragged fully up and left, stays clear of the top and left margins', () => {
    const edges = dragBy(-10000, -10000)
    expect(edges.left).toBe(8 + margins.left)
    expect(edges.top).toBe(8 + margins.top)
  })

  it('dragged fully down and right, stays clear of the bottom and right margins', () => {
    const edges = dragBy(10000, 10000)
    expect(edges.right).toBe(window.innerWidth - 8 - margins.right)
    expect(edges.bottom).toBe(window.innerHeight - 8 - margins.bottom)
  })
})
