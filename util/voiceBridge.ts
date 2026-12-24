// Bridge that lets backend tools (WhatsApp voice notes, transcription) use the
// local Kokoro TTS / Whisper STT subprocesses owned by server.ts without
// creating a circular import between server.ts and the tool modules.
type TranscribeResult = { text: string; ms?: number } | { error: string }
type TranscribeImpl = (audioBase64: string, id: string, mime: string) => Promise<TranscribeResult>
type TtsImpl = (text: string, id: string) => Promise<ArrayBuffer | null>

let transcribeImpl: TranscribeImpl | null = null
let ttsImpl: TtsImpl | null = null

export function registerVoiceBridge(impl: { transcribe: TranscribeImpl; tts: TtsImpl }): void {
  transcribeImpl = impl.transcribe
  ttsImpl = impl.tts
}

export async function transcribeAudio(audioBase64: string, id: string, mime: string): Promise<TranscribeResult> {
  if (!transcribeImpl) return { error: "Speech recognition is not available right now" }
  return transcribeImpl(audioBase64, id, mime)
}

export async function synthesizeSpeech(text: string, id: string): Promise<ArrayBuffer | null> {
  if (!ttsImpl) return null
  return ttsImpl(text, id)
}

export function voiceBridgeReady(): { tts: boolean; stt: boolean } {
  return { tts: Boolean(ttsImpl), stt: Boolean(transcribeImpl) }
}
