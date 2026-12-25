// What the routes call to remove files from the chat server, because a route imports no chat client.
import { getSynapseAdmin } from '../synapse-admin'
import { statusOf } from './file-response'

// The pauses before the next try, in milliseconds: a chat server that was away for a moment is reached again
// within the request.
const PAUSES = [250, 1000]
// No new try after this long: a chat server that is slow to answer is not waited for again.
const TRY_WITHIN_MS = 5000

/** Removes those of the named files that `sender` uploaded, tries what stayed again and answers how many could
 *  not be removed. Never throws: the message that named them is already gone, or was never sent. With `again`
 *  false it tries once, for a removal that rests on a check made just before. */
export async function removeFiles(
  sender: string,
  mxcs: ReadonlyArray<string | null>,
  roomId: string,
  { again = true } = {},
): Promise<number> {
  const started = Date.now()
  let left = mxcs.filter((mxc) => mxc !== null)
  let cause: unknown
  for (let tried = 0; ; tried++) {
    try {
      const stayed: string[] = []
      await getSynapseAdmin().removeFilesOf(sender, left, (error, mxc) => {
        cause = error
        stayed.push(mxc)
      })
      left = stayed
    } catch (error) {
      cause = error
    }
    const pause = again ? PAUSES[tried] : undefined
    if (left.length === 0 || pause === undefined || Date.now() - started >= TRY_WITHIN_MS) break
    await new Promise((done) => setTimeout(done, pause))
  }
  if (left.length > 0) {
    // What an operator needs to remove them by hand: the media ids, the last part of each address. No name and
    // no person.
    const ids = left.map((mxc) => mxc.slice(mxc.lastIndexOf('/') + 1)).join(' ')
    console.error(`[messages] ${left.length} file(s) of room ${roomId} could not be removed (${statusOf(cause)}), media ids: ${ids}`)
  }
  return left.length
}
