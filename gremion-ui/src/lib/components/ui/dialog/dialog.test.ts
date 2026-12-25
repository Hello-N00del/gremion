// The backdrop of the shared dialog: one click closes it, the second click of a double click does not.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import Dialog from './dialog.svelte'

vi.mock('$app/environment', () => ({ browser: true, building: false, dev: true, version: 'test' }))

afterEach(cleanup)

function open() {
  const onClose = vi.fn()
  render(Dialog, { props: { open: true, onClose, 'aria-label': 'Ein Dialog' } })
  return { onClose, backdrop: screen.getByRole('button', { name: /^(Dialog schließen|Close dialog)$/ }) }
}

describe('a click on the backdrop', () => {
  // detail 0 is a click that no pointer made.
  it.each([0, 1])('closes the dialog, click count %i', async (detail) => {
    const { onClose, backdrop } = open()

    await fireEvent.click(backdrop, { detail })

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // A double click on what opened the dialog: its second click lands on the backdrop.
  it.each([2, 3])('does nothing as click %i of a row', async (detail) => {
    const { onClose, backdrop } = open()

    await fireEvent.click(backdrop, { detail })

    expect(onClose).not.toHaveBeenCalled()
  })
})
