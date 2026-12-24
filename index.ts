import { Memory } from "./components/memory"


const sanitizer = (msg: string) => msg.trim()
const memory = await Memory.create()


while (true) {
  let msg = prompt("You: ")
  if (!msg) break
  const sanitized = sanitizer(msg)
  const response = await memory.processMessage(sanitized, (event) => {
    if (event.status === "running") console.log(`  [tool] ${event.label}…`)
  })
  console.log("Bot:", response.reply)
  if (response.followUps.length > 0) {
    console.log("   follow-ups:", response.followUps.join(" | "))
  }
}
