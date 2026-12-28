// What svelte-dnd-action says to screen readers, in the person's language. The library's own texts are English.
// The cards and columns have no accessible names of their own, so these sentences name neither.
import type { setAriaStrings } from 'svelte-dnd-action'

type Translate = (key: string, params?: Record<string, number>) => string

export function dragAnnouncements(t: Translate): NonNullable<Parameters<typeof setAriaStrings>[0]> {
  return {
    zoneActiveInstruction: t('board.dnd.instruction'),
    zoneDragDisabledInstruction: t('board.dnd.instructionOff'),
    dragStarted: ({ canMoveBetweenZones }) => t(canMoveBetweenZones ? 'board.dnd.startedAcross' : 'board.dnd.started'),
    movedToPosition: ({ position }) => t('board.dnd.movedToPosition', { position }),
    movedToZoneStart: () => t('board.dnd.movedToStart'),
    movedToZoneEnd: () => t('board.dnd.movedToEnd'),
    dropped: () => t('board.dnd.dropped'),
  }
}
