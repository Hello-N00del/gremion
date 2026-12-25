// What a person picked or dropped, as files with the folders above each one. A File is a handle: nothing of its
// content is read here.

export interface PickedFile {
  /** The folders between the target folder and the file, outermost first. */
  dirs: string[]
  file: File
}

export interface Selection {
  files: PickedFile[]
  /** Dropped folders, so that an empty one is made too. A folder picker names no empty folders. */
  folders: string[][]
  /** What the browser could not read from disk, as a path. */
  unreadable: string[]
}

/** The files of a file or folder picker: a folder picker names each file's path in webkitRelativePath. */
export function selectionFromFiles(files: ArrayLike<File>): Selection {
  return {
    files: Array.from(files, (file) => ({ dirs: (file.webkitRelativePath || '').split('/').slice(0, -1), file })),
    folders: [],
    unreadable: [],
  }
}

/** A folder hands out its entries in batches: read until an empty one. */
async function entriesOf(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader()
  const all: FileSystemEntry[] = []
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (batch.length === 0) return all
    all.push(...batch)
  }
}

async function walk(entry: FileSystemEntry, dirs: string[], into: Selection): Promise<void> {
  try {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))
      into.files.push({ dirs, file })
      return
    }
    const path = [...dirs, entry.name]
    into.folders.push(path)
    for (const child of await entriesOf(entry as FileSystemDirectoryEntry)) await walk(child, path, into)
  } catch {
    into.unreadable.push([...dirs, entry.name].join('/'))
  }
}

/**
 * The files and folders of a drop. The entries are taken before the first await: the browser empties the drop
 * data once the event handler has returned.
 */
export async function selectionFromDrop(data: DataTransfer): Promise<Selection> {
  const entries = Array.from(data.items ?? [])
    .filter((item) => item.kind === 'file')
    .map((item) => item.webkitGetAsEntry?.() ?? null)
    .filter((entry): entry is FileSystemEntry => entry !== null)
  if (entries.length === 0) return selectionFromFiles(data.files ?? [])
  const selection: Selection = { files: [], folders: [], unreadable: [] }
  for (const entry of entries) await walk(entry, [], selection)
  return selection
}
