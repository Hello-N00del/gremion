export interface DragPosition {
  /** Distance from right edge of viewport in px */
  x: number
  /** Distance from bottom edge of viewport in px */
  y: number
}

interface DraggableOptions {
  position: DragPosition
  onMove: (pos: DragPosition) => void
  /** Margin from viewport edges in px (default 8) */
  margin?: number
  /** When false, disables drag handling (default true) */
  enabled?: boolean
}

/**
 * Clamps a bottom-right position so the element stays within the viewport.
 * x = distance from right, y = distance from bottom.
 */
export function clampPosition(
  pos: DragPosition,
  elementWidth: number,
  elementHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8,
): DragPosition {
  const maxX = viewportWidth - elementWidth - margin
  const maxY = viewportHeight - elementHeight - margin
  return {
    x: Math.min(Math.max(pos.x, margin), maxX),
    y: Math.min(Math.max(pos.y, margin), maxY),
  }
}

/**
 * Svelte action: use:draggable={{ position, onMove }}
 * Moves element with pointer events. Position is bottom-right anchored.
 * While enabled, the position is also clamped when the element appears or changes size and when the window
 * changes size, so a stored position cannot leave the element outside a smaller window.
 */
export function draggable(node: HTMLElement, options: DraggableOptions) {
  let currentOptions = options
  let isDragging = false
  let startPointerX = 0
  let startPointerY = 0
  let startPosX = currentOptions.position.x
  let startPosY = currentOptions.position.y
  let pendingFrame = 0

  function clampToWindow(pos: DragPosition): DragPosition {
    // The element's own margins shift it away from the dragged position and take up
    // room on screen too (the call card keeps the safe-area insets there).
    const style = getComputedStyle(node)
    const px = (value: string) => parseFloat(value) || 0
    return clampPosition(
      pos,
      node.offsetWidth + px(style.marginLeft) + px(style.marginRight),
      node.offsetHeight + px(style.marginTop) + px(style.marginBottom),
      window.innerWidth,
      window.innerHeight,
      currentOptions.margin ?? 8,
    )
  }

  function reclamp() {
    pendingFrame = 0
    // A disabled element is laid out by something else (docked, full screen): its size says nothing
    // about the stored position.
    if (!(currentOptions.enabled ?? true) || isDragging) return
    const { x, y } = currentOptions.position
    const next = clampToWindow({ x, y })
    // Only report a change: onMove usually leads back into update().
    if (next.x !== x || next.y !== y) currentOptions.onMove(next)
  }

  // Deferred to the next frame, so that classes and styles that change together with the options are applied.
  function scheduleReclamp() {
    if (!pendingFrame) pendingFrame = requestAnimationFrame(reclamp)
  }

  // While dragging, suppress pointer events on any nested iframes so the iframe's
  // document doesn't steal events and the drag stays reliable even over video content.
  function setIframePointerEvents(value: string) {
    node.querySelectorAll('iframe').forEach((f) => {
      ;(f as HTMLElement).style.pointerEvents = value
    })
  }

  function stopDrag() {
    if (!isDragging) return
    isDragging = false
    setIframePointerEvents('')
    // The window or the card may have changed size during the drag, when reclamp() stands aside.
    scheduleReclamp()
  }

  function onPointerDown(e: PointerEvent) {
    if (!(currentOptions.enabled ?? true)) return
    // Let interactive elements (buttons, links) receive their own click events.
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return
    isDragging = true
    startPointerX = e.clientX
    startPointerY = e.clientY
    startPosX = currentOptions.position.x
    startPosY = currentOptions.position.y
    node.setPointerCapture(e.pointerId)
    setIframePointerEvents('none')
    e.preventDefault()
  }

  function onPointerMove(e: PointerEvent) {
    if (!isDragging) return
    const dx = e.clientX - startPointerX
    const dy = e.clientY - startPointerY
    currentOptions.onMove(clampToWindow({ x: startPosX - dx, y: startPosY - dy }))
  }

  node.addEventListener('pointerdown', onPointerDown)
  node.addEventListener('pointermove', onPointerMove)
  node.addEventListener('pointerup', stopDrag)
  // lostpointercapture fires when the browser releases pointer capture (e.g. pointer
  // leaves the window and the button is released outside). Without this the drag state
  // stays active and pointer-events:none persists on the iframe until the next click.
  node.addEventListener('lostpointercapture', stopDrag)

  window.addEventListener('resize', scheduleReclamp)
  // The element can grow after it appears (the call frame loads under the title bar). It is anchored at
  // the bottom, so it grows upwards.
  const sizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(scheduleReclamp)
  sizeObserver?.observe(node, { box: 'border-box' })
  scheduleReclamp()

  return {
    update(newOptions: DraggableOptions) {
      currentOptions = newOptions
      scheduleReclamp()
    },
    destroy() {
      node.removeEventListener('pointerdown', onPointerDown)
      node.removeEventListener('pointermove', onPointerMove)
      node.removeEventListener('pointerup', stopDrag)
      node.removeEventListener('lostpointercapture', stopDrag)
      window.removeEventListener('resize', scheduleReclamp)
      sizeObserver?.disconnect()
      cancelAnimationFrame(pendingFrame)
    },
  }
}
