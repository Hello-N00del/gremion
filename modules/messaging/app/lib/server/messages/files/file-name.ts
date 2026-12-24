// The name under which an uploaded file is shown and saved.
import { FILE_KINDS } from './file-type'

const MAX_NAME = 120
// Control characters, halves of a surrogate pair, line separators and the characters that change the writing
// direction: the same as in file-events.ts, which cleans the names that are read.
const UNWANTED = /[\p{Cc}\p{Cs}\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu
const SPACE_OR_DOT = /[\s.]/

/** Without spaces and dots at both ends; a loop, because the name is as long as the sender made it. */
function trimEnds(name: string): string {
  let start = 0
  let end = name.length
  while (start < end && SPACE_OR_DOT.test(name[start]!)) start++
  while (end > start && SPACE_OR_DOT.test(name[end - 1]!)) end--
  return name.slice(start, end)
}

/** A safe name of at most 120 characters that ends as a file of this type does; never empty. */
export function cleanFileName(raw: string, type: string): string {
  const name = trimEnds(raw.normalize('NFC').replace(UNWANTED, '').replace(/[/\\]/g, '_'))
  const endings = FILE_KINDS.get(type)?.endings ?? []
  const dot = name.lastIndexOf('.')
  const fits = dot > 0 && endings.includes(name.slice(dot + 1).toLowerCase())
  // A name whose ending belongs to another type keeps it and gets the right one after it.
  const ending = fits ? name.slice(dot) : endings.length > 0 ? `.${endings[0]}` : ''
  const stem = Array.from(fits ? name.slice(0, dot) : name).slice(0, MAX_NAME - ending.length)
  return (trimEnds(stem.join('')) || 'file') + ending
}
