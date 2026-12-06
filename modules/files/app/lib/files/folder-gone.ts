// What the folder page answers a 404 with when the folder of the address is not there. The error page of /files
// recognises it by this value, so the server and the page agree on one value. It is a marker, not text a person
// reads: the page shows its own heading from the message catalogue (files.notFoundTitle), in the person's language.
// Client-safe (no server imports).
export const FOLDER_GONE = 'folder_gone'
