// A protocol moved to another status between the moment a route read it and the moment a
// write needed it (a submitted protocol withdrawn to a draft while its publish was running).
// Kept apart from protocol-db so the routes can name the refusal without importing the
// persistence module.

export const PROTOCOL_STATUS_CHANGED_MESSAGE =
  'Das Protokoll ist nicht mehr eingereicht, es wurde gerade zurückgezogen. Bitte die Seite neu laden.'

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
