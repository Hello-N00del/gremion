// A protocol moved to another status between the moment a route read it and the moment a
// write needed it (a submitted protocol withdrawn to a draft, or withdrawn and submitted
// again, while its publish was running).
// Kept apart from protocol-db so the routes can name the refusal without importing the
// persistence module.

export const PROTOCOL_STATUS_CHANGED_MESSAGE =
  'Die Einreichung hat sich geändert: das Protokoll wurde gerade zurückgezogen oder erneut eingereicht. Bitte die Seite neu laden.'

/**
 * Thrown by deleteProtocol when its guarded statement matched no row: the protocol does not
 * exist (any more), is published, or (with the draft-only flag) is no longer a draft. The
 * delete route answers 409; any other failure stays a server error.
 */
export class ProtocolNotDeletableError extends Error {
  constructor(public readonly protocolId: string) {
    super(`Protocol ${protocolId} not found or is published`)
    this.name = 'ProtocolNotDeletableError'
  }
}

/**
 * Thrown by setProtocolStatus when the protocol is no longer in the status the caller
 * expected. The publish route passes 'submitted': the throw rolls the publish transaction
 * back and the route answers 409.
 */
export class ProtocolStatusChangedError extends Error {
  constructor(
    public readonly protocolId: string,
    public readonly expected: string,
    public readonly actual: string,
  ) {
    super(`Protokoll ${protocolId} ist nicht mehr ${expected} (jetzt ${actual})`)
    this.name = 'ProtocolStatusChangedError'
  }
}
