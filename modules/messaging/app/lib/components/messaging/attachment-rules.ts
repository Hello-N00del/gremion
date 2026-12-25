// The limits of files in the chat. The page and the server both hold to them.

/** The largest file, what the screens call 20 MB. */
export const MAX_FILE_BYTES = 20_000_000
/** The most photos and videos in one message. */
export const MAX_FILES = 20
/** The longest text that goes with files. */
export const MAX_TEXT = 2000
/** What the picker for "Photo or video" offers. HEIC is left out, so that a phone hands over JPEG. */
export const MEDIA_ACCEPT = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
].join(',')
