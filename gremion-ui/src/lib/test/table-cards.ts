/**
 * Measurements for the card layout of a table below 640 px (issue 221), in real Chromium.
 * Each function returns readable problems, so an empty list is a pass.
 */
import { cdp } from 'vitest/browser'

// without spaces and case: the tree gives a text as it is painted, so a pill comes in capitals
const squash = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, '').toLowerCase()

const headings = (table: HTMLTableElement) =>
  Array.from(table.querySelectorAll(':scope > thead > tr > th'), (th) => (th.textContent ?? '').trim())

/** The body rows that have a cell per column (the "nothing here" sentence spans the table). */
const dataRows = (table: HTMLTableElement) =>
  Array.from(table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')).filter((tr) => !tr.querySelector(':scope > td[colspan]'))

const cellsOf = (tr: HTMLTableRowElement) => Array.from(tr.querySelectorAll<HTMLTableCellElement>(':scope > td'))

/** One card per row: every column shown under its heading, nothing wider than the screen. */
export function cardProblems(table: HTMLTableElement, width: number): string[] {
  const problems: string[] = []
  const names = headings(table)
  const rows = dataRows(table)
  if (names.length === 0 || rows.length === 0) return ['nothing to measure']
  if (document.documentElement.scrollWidth > width) {
    const wide = Array.from(document.body.querySelectorAll<HTMLElement>('*')).filter((el) => el.getBoundingClientRect().right > width + 0.5)
    const names = wide.map((el) => `${el.tagName}.${el.getAttribute('class') ?? ''} "${(el.textContent ?? '').trim().slice(0, 30)}"`)
    problems.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} px, from ${names.slice(-4).join(' | ')}`)
  }
  for (let box = table.parentElement; box; box = box.parentElement) {
    if (getComputedStyle(box).overflowX !== 'visible' && box.scrollWidth > box.clientWidth + 1) {
      problems.push(`a box around the table holds back ${box.scrollWidth - box.clientWidth} px`)
    }
  }
  const head = table.tHead!.getBoundingClientRect()
  if (head.width > 1 || head.height > 1) problems.push(`the heading row still takes room: ${head.width} x ${head.height}`)

  rows.forEach((row, r) => {
    const cells = cellsOf(row)
    if (cells.length !== names.length) problems.push(`row ${r + 1}: ${cells.length} cells under ${names.length} headings`)
    let bottom = -Infinity
    cells.forEach((cell, i) => {
      const where = `row ${r + 1}, ${names[i]}`
      const box = cell.getBoundingClientRect()
      const style = getComputedStyle(cell)
      if (!cell.checkVisibility() || box.width < 1 || box.height < 1) problems.push(`${where}: not shown`)
      if (style.display !== 'block') problems.push(`${where}: display ${style.display}`)
      if (box.top < bottom - 0.5) problems.push(`${where}: not below the cell before it`)
      bottom = box.bottom
      if (box.left < -0.5 || box.right > width + 0.5) problems.push(`${where}: outside the screen (${box.left} to ${box.right})`)
      if (cell.scrollWidth > cell.clientWidth + 1) problems.push(`${where}: cut off by ${cell.scrollWidth - cell.clientWidth} px`)
      for (const child of cell.querySelectorAll('*')) {
        if (child.getBoundingClientRect().right > box.right + 0.5) problems.push(`${where}: content reaches out of its cell`)
      }
      const label = getComputedStyle(cell, '::before').content
      if (label !== JSON.stringify(names[i])) problems.push(`${where}: label ${label}`)
    })
  })
  return problems
}

/** The ordinary table (640 px and up, and on paper): cells are cells, the heading row shows, no cell carries a label. */
export function tableProblems(table: HTMLTableElement): string[] {
  const problems: string[] = []
  const rows = dataRows(table)
  if (rows.length === 0) return ['nothing to measure']
  if (table.tHead!.getBoundingClientRect().height <= 1) problems.push('the heading row is hidden')
  // an actions column stays off paper (app.css `.no-print`)
  const onPaper = matchMedia('print').matches
  for (const cell of rows.flatMap(cellsOf).filter((c) => !(onPaper && c.classList.contains('no-print')))) {
    const display = getComputedStyle(cell).display
    const label = getComputedStyle(cell, '::before').content
    if (display !== 'table-cell') problems.push(`${cell.dataset.label}: display ${display}`)
    if (label !== 'none') problems.push(`${cell.dataset.label}: label ${label}`)
  }
  return problems
}

interface FrameTree {
  frame: { id: string; url: string }
  childFrames?: FrameTree[]
}
interface AxNode {
  nodeId: string
  parentId?: string
  childIds?: string[]
  ignored: boolean
  role?: { value: string }
  name?: { value: string }
}

/** The texts a screen reader is given, in reading order: the accessibility tree of the frame this test runs in. */
async function spokenTexts(): Promise<string[]> {
  const session = cdp() as unknown as { send(method: string, params?: object): Promise<never> }
  const { frameTree } = (await session.send('Page.getFrameTree')) as { frameTree: FrameTree }
  const frames = (tree: FrameTree): FrameTree['frame'][] => [tree.frame, ...(tree.childFrames ?? []).flatMap(frames)]
  const frame = frames(frameTree).find((f) => f.url === location.href.split('#')[0])
  if (!frame) throw new Error('the test frame is not in the frame tree')
  await session.send('Accessibility.enable')
  const { nodes } = (await session.send('Accessibility.getFullAXTree', { frameId: frame.id })) as { nodes: AxNode[] }
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  const texts: string[] = []
  const walk = (node: AxNode | undefined) => {
    if (!node) return
    if (!node.ignored && node.role?.value === 'StaticText' && node.name?.value.trim()) texts.push(node.name.value.trim())
    for (const id of node.childIds ?? []) walk(byId.get(id))
  }
  walk(nodes.find((n) => !n.parentId))
  return texts
}

/** Every value is read right after the name of its column. */
export async function unspokenPairs(table: HTMLTableElement): Promise<string[]> {
  const names = headings(table)
  const cells = dataRows(table).flatMap((row) => cellsOf(row).map((cell, i) => ({ name: names[i], value: squash(cell.textContent) })))
  const withValue = cells.filter((c) => c.value !== '')
  if (withValue.length === 0) return ['nothing to measure']
  const texts = await spokenTexts()
  // control: the tree that was read is the one of this page
  if (!texts.some((t) => withValue[0]!.value.startsWith(squash(t)))) return [`"${withValue[0]!.value}" is not in the tree read`]
  return withValue
    .filter(({ name, value }) => !texts.some((t, i) => t === name && !!texts[i + 1] && value.startsWith(squash(texts[i + 1]))))
    .map(({ name, value }) => `${name}: ${value}`)
}
