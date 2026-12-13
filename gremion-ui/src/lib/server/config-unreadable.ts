/**
 * The config file is there but cannot be read (not valid JSON, or it fails the schema). What readConfig
 * returns for it is only a fallback, so writeConfig refuses to build the next file from it: the write
 * would replace every setting of the customer with the defaults. The file stays as it is until it is repaired.
 */
export class ConfigUnreadableError extends Error {
  readonly code = 'CONFIG_UNREADABLE'
  constructor(path: string) {
    super(`config file ${path} cannot be read; it is left as it is until it is repaired`)
    this.name = 'ConfigUnreadableError'
  }
}

export function isConfigUnreadable(err: unknown): err is ConfigUnreadableError {
  return err instanceof ConfigUnreadableError || (err instanceof Error && err.name === 'ConfigUnreadableError')
}

/**
 * What a council request stores in its `configError` while it waits for a config file that cannot be read. A marker
 * and not the text: the text is chosen when the reason is shown (module-switch/service.ts), in the locale of the
 * reader, and a thrown error's own message (it names the file path) never reaches the record.
 */
export const CONFIG_UNREADABLE_DEFERRAL = 'config-unreadable'
