/**
 * The app shell's content column for browser tests, built with the shell's own layout CSS. `.app-main` is a flex
 * column, so a page root with automatic side margins takes its width from its content there. A plain block of the
 * same width does not show that.
 */
import { navShellCss } from '../components/layout/nav-constants'

export function shellMain(): { main: HTMLElement; remove: () => void } {
  const style = document.createElement('style')
  style.textContent = navShellCss()
  const shell = document.createElement('div')
  shell.className = 'app-shell'
  // The empty navigation column takes its width, as in the app, from the breakpoint where it is shown.
  shell.innerHTML = '<div class="nav-col" style="flex-shrink: 0"></div><div class="app-shell-body"><main class="app-main"></main></div>'
  document.head.append(style)
  document.body.append(shell)
  return {
    main: shell.querySelector('main')!,
    remove: () => {
      shell.remove()
      style.remove()
    },
  }
}

/** The right edge of the column's content: inside its padding. */
export function contentRight(main: HTMLElement): number {
  return main.getBoundingClientRect().left + main.clientWidth - parseFloat(getComputedStyle(main).paddingRight)
}
