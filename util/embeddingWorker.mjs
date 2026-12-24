// Node subprocess that runs Transformers.js feature extraction so the Bun
// backend gets real MiniLM embeddings without the Bun ONNX worker crash.
import { pipeline } from "@xenova/transformers"

let extractor = null
try {
  extractor = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2")
  process.stderr.write("[embedding-worker] model ready\n")
} catch (err) {
  process.stderr.write(`[embedding-worker] model load failed: ${err?.message ?? err}\n`)
}

let buffer = ""
let chain = Promise.resolve()

async function handle(line) {
  let msg = null
  try {
    msg = JSON.parse(line)
    if (!extractor) throw new Error("embedding model not loaded")
    const output = await extractor(String(msg.text ?? ""), { pooling: "mean", normalize: true })
    process.stdout.write(JSON.stringify({ id: msg.id, vector: Array.from(output.data) }) + "\n")
  } catch (err) {
    process.stdout.write(JSON.stringify({ id: msg?.id ?? null, error: String(err?.message ?? err) }) + "\n")
  }
}

process.stdin.setEncoding("utf8")
process.stdin.on("data", (chunk) => {
  buffer += chunk
  let index = buffer.indexOf("\n")
  while (index >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    index = buffer.indexOf("\n")
    if (line) chain = chain.then(() => handle(line))
  }
})
