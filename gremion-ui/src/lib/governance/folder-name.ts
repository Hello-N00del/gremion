// Whether the committee's files folder can be renamed to this name. The rule is the files module's (modules/files, lib/server/files/namespace.ts,
// isAddressableMountPoint), repeated here because the page cannot import server code; the module's folder-name-parity.test.ts holds the two together. A name it refuses
// is saved all the same: only the folder keeps the name it had.
export const folderCanCarry = (name: string): boolean => {
  // oxlint-disable-next-line no-control-regex -- the pattern names the characters a folder cannot take
  return !/[%/\\\u0000-\u001f\u007f]/.test(name)
}
