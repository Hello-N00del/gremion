// The address of the document editor in the person's language (`de` or `en`), for every page that frames it.
// A new address loads the document anew, so the language passed here must not change while the editor is open:
// the pages pass `$lang`, which is fixed for a loaded page (switching the language loads a new document).
import type { Locale } from './locale'

export function editorAddress(editorUrl: string, locale: Locale): string {
  return `${editorUrl}&lang=${locale}`
}
