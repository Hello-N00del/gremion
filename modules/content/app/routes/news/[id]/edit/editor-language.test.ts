// The news editor's document frame opens in the person's language.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/svelte'

vi.mock('$app/forms', () => ({ enhance: () => ({}) }))
vi.mock('$app/state', () => ({ page: { data: {} } }))

import Page from './+page.svelte'

afterEach(() => {
  cleanup()
  document.documentElement.lang = ''
})

describe('news editor: the editor language', () => {
  it.each(['de', 'en'])('opens the editor in the person\'s language, %s', (locale) => {
    document.documentElement.lang = locale
    const data = {
      post: { id: 'n1', title: 'T', body_html: '', published_at: null },
      editorUrl: 'https://office.example.test/cool.html?WOPISrc=wopi&access_token=tok',
      tokenTtl: 60,
    }
    const { container } = render(Page, { props: { data } as never })
    const src = new URL((container.querySelector('iframe') as HTMLIFrameElement).getAttribute('src') as string)
    expect(src.searchParams.getAll('lang')).toEqual([locale])
    expect(src.searchParams.get('access_token')).toBe('tok')
  })
})
