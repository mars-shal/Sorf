// Shared reply sanitising. Replies are displayed in the app and read aloud by
// TTS, so pictographs and stray symbols only create noise in both places.
const EMOJI_RE = /[\p{Extended_Pictographic}\p{Emoji_Presentation}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}]/gu

export function sanitizeReplyText(text: string): string {
  if (!text) return ""
  return text
    .replace(EMOJI_RE, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ +([,.;:!?])/g, "$1")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}
