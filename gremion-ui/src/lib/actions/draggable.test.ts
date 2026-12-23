import { afterEach, describe, expect, it, vi } from 'vitest'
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

// The window can shrink under a placed card (a phone turned sideways, a position stored upright).
describe('draggable when the card or the window no longer match the stored position', () => {
  const margins = { top: 47, right: 21, bottom: 34, left: 59 }
  const card = { width: 320, height: 200 }
  const original = { width: window.innerWidth, height: window.innerHeight }
  let cleanups: (() => void)[] = []

  function resizeWindow(width: number, height: number) {
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
    window.dispatchEvent(new Event('resize'))
  }

  /** Places a card with the action; returns the position it reports and where that puts the card's edges. */
  function place(position: DragPosition) {
    const node = document.createElement('div')
    node.style.margin = `${margins.top}px ${margins.right}px ${margins.bottom}px ${margins.left}px`
    Object.defineProperty(node, 'offsetWidth', { value: card.width })
    Object.defineProperty(node, 'offsetHeight', { value: card.height })
    document.body.append(node)

    const state = { position, moves: 0 }
    const action = draggable(node, {
      position,
      onMove: (pos) => {
        state.position = pos
        state.moves++
      },
    })
    cleanups.push(() => {
      action.destroy()
      node.remove()
    })

    const edges = () => {
      const right = window.innerWidth - state.position.x - margins.right
      const bottom = window.innerHeight - state.position.y - margins.bottom
      return { left: right - card.width, top: bottom - card.height, right, bottom }
    }
    return { state, action, node, edges }
  }

  afterEach(() => {
    cleanups.forEach((done) => done())
    cleanups = []
    resizeWindow(original.width, original.height)
  })

  it('brings a position outside the window back inside when the card appears', async () => {
    const { edges } = place({ x: 5000, y: 5000 })
    await vi.waitFor(() => {
      expect(edges().left).toBe(8 + margins.left)
      expect(edges().top).toBe(8 + margins.top)
    })
  })

  it('clamps again when the window shrinks, margins included', async () => {
    const { state, edges } = place({ x: 600, y: 400 })
    expect(edges().top, 'control: inside before the resize').toBeGreaterThanOrEqual(8 + margins.top)

    resizeWindow(568, 400)

    await vi.waitFor(() => {
      expect(edges().left).toBe(8 + margins.left)
      expect(edges().top).toBe(8 + margins.top)
    })
    expect(state.moves).toBeGreaterThan(0)
  })

  it('keeps the upper edge inside when the window is too low for the card', async () => {
    const { edges } = place({ x: 24, y: 24 })

    resizeWindow(900, 200)

    await vi.waitFor(() => expect(edges().top).toBe(8 + margins.top))
  })

  it('leaves a position that still fits as it is', async () => {
    const { state } = place({ x: 24, y: 24 })

    resizeWindow(900, 600)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(state.position).toEqual({ x: 24, y: 24 })
  })

  it.each(['pointerup', 'lostpointercapture'])(
    'clamps after the drag ends (%s) when the window changed size during the drag',
    async (release) => {
      const { state, action, node, edges } = place({ x: 24, y: 24 })
      node.setPointerCapture = () => {}
      // Hand the dragged position back to the action, as the component does.
      const onMove = (pos: DragPosition) => {
        state.position = pos
        action.update({ position: pos, onMove })
      }
      action.update({ position: state.position, onMove })

      node.dispatchEvent(new MouseEvent('pointerdown', { clientX: 0, clientY: 0 }))
      node.dispatchEvent(new MouseEvent('pointermove', { clientX: 0, clientY: -10000 }))
      resizeWindow(900, 294)
      // Let the frame the resize asked for run while the drag is still on.
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(edges().top, 'control: outside while the drag is still on').toBeLessThan(0)

      node.dispatchEvent(new MouseEvent(release))

      await vi.waitFor(() => expect(edges().top).toBe(8 + margins.top))
    },
  )

  it('no longer listens for resizes after destroy', async () => {
    const { state, action } = place({ x: 600, y: 400 })
    // While mounted it does react, or the silence after destroy would prove nothing.
    resizeWindow(800, 500)
    await vi.waitFor(() => expect(state.moves).toBeGreaterThan(0))
    const moves = state.moves
    action.destroy()

    resizeWindow(400, 300)
    await new Promise((resolve) => setTimeout(resolve, 50))

    expect(state.moves).toBe(moves)
  })
})
