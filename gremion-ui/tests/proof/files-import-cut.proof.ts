// TEMPORARY, never merged: the import of case 7 of files-import.proof.ts, in a process of its own. Two parts of a
// file arrive, and while the third is half sent the process ends itself. It is meant to die: the spec that starts
// it reads the marker file. Run only with PROOF_CUT set (vitest.proof-files-import.config.ts).
import { writeFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { appFetch, fileFrom, runImport, world, type Person } from './files-import-harness'

interface Cut {
  world: typeof world
  who: Person
  /** The file on the runner, its name, and the address of the target folder. */
  path: string
  name: string
  root: string
  marker: string
}

it('sends two parts and ends in the third', async () => {
  const cut = JSON.parse(process.env.PROOF_CUT!) as Cut
  world.people.push(...cut.world.people)
  world.units.push(...cut.world.units)
  const app = appFetch(cut.who)
  let parts = 0

  await runImport(cut.who, cut.root, [{ dirs: [], file: await fileFrom(cut.path, cut.name) }], {
    fetcher: () => async (input, init) => {
      const url = input as string
      if (!url.startsWith('/api/files/upload-chunk')) return app(input, init)
      if (parts < 2) {
        const res = await app(input, init)
        if (res.ok) parts++
        return res
      }
      const part = init!.body as Blob
      const half = new Uint8Array(await part.slice(0, part.size / 2).arrayBuffer())
      const uploadId = new URL(url, 'http://localhost').searchParams.get('uploadId')
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(half),
        // asked for the second half: the first one is on its way
        pull: () =>
          new Promise<void>(() =>
            setTimeout(() => {
              writeFileSync(cut.marker, JSON.stringify({ parts, uploadId }))
              process.kill(process.pid, 'SIGKILL')
            }, 2000)
          )
      })
      return app(input, { ...init, body, headers: { 'Content-Type': 'application/octet-stream', 'content-length': String(part.size) } })
    }
  })
  expect.unreachable('the import came to its end and the process was not ended')
}, 150_000)
