// src/lib/server/files/stale-address.ts
import { currentAddress } from './unit-folders'

/**
 * The current address for an address from before a rename (a bookmark, a mail), or null when there is nothing
 * to redirect to. The lookup is best effort: when it cannot be answered (the unit list, the ledger or Nextcloud's
 * folder list is down) the page loads as it is. The failure is not silent, the log names the address and the cause.
 */
export async function lookupCurrentAddress(urlPath: string): Promise<string | null> {
  try {
    return await currentAddress(urlPath)
  } catch (err) {
    console.error('[files] the current address of a stale path could not be looked up:', { path: urlPath }, err)
    return null
  }
}
