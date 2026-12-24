// What the routes call to remove files from the chat server, because a route imports no chat client.
import { getSynapseAdmin } from '../synapse-admin'

/** Removes those of the named files that `sender` uploaded and answers how many could not be removed. Never
 *  throws: the message that named them is already gone, or was never sent. */
export async function removeFiles(sender: string, mxcs: ReadonlyArray<string | null>, roomId: string): Promise<number> {
  let failed: number
  try {
    failed = await getSynapseAdmin().removeFilesOf(sender, mxcs)
  } catch {
    failed = mxcs.length
  }
  // The room and the number alone: no name, no address, no person.
  if (failed > 0) console.error(`[messages] ${failed} file(s) of room ${roomId} could not be removed`)
  return failed
}
