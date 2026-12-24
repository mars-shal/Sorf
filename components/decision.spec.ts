import { describe, expect, it } from "bun:test"
import { decideTurn, normalizeToolCalls, parseDecisionJson, validateDecision } from "./decision"
import { deterministicRoutes, isEverydayConversation, isPronounTarget } from "./agenticFunction"

describe("decision JSON parsing", () => {
  it("parses plain, fenced and prose-wrapped JSON", () => {
    expect(parseDecisionJson('{"lane":"companion","reply":"hey"}')).toEqual({ lane: "companion", reply: "hey" })
    expect(parseDecisionJson('```json\n{"lane":"tool","tools":[]}\n```')).toEqual({ lane: "tool", tools: [] })
    expect(parseDecisionJson('Here you go:\n{"lane":"clarify","ask":"who?"}\nthanks')).toEqual({ lane: "clarify", ask: "who?" })
    expect(parseDecisionJson("not json")).toBeNull()
  })
})

describe("decision validation", () => {
  it("keeps a clean companion reply", () => {
    const d = validateDecision({ lane: "companion", manner: "Greeting", confidence: 0.9, reply: "Hey! What do you need?", followUps: ["Show my messages", "Weather here"] }, "heyy")
    expect(d.lane).toBe("companion")
    expect(d.reply).toBe("Hey! What do you need?")
    expect(d.manner).toBe("Greeting")
    expect(d.tools).toEqual([])
    expect(d.followUps).toEqual(["Show my messages", "Weather here"])
  })

  it("executes validated tools", () => {
    const d = validateDecision({ lane: "tool", confidence: 0.9, tools: [{ name: "getMessages", args: "Teni|10" }] }, "show teni messages")
    expect(d.lane).toBe("tool")
    expect(d.tools).toEqual([{ name: "getMessages", args: "Teni|10" }])
  })

  it("coerces array args and drops unknown tools", () => {
    const calls = normalizeToolCalls([{ name: "sendText", args: ["Centric", "hello"] }, { name: "bogus", args: "x" }])
    expect(calls).toEqual([{ name: "sendText", args: "Centric|hello" }])
    const d = validateDecision({ lane: "tool", confidence: 0.8, tools: [{ name: "nope", args: "x" }] }, "do something")
    expect(d.lane).toBe("clarify")
  })

  it("turns placeholder args into a clarifying question", () => {
    const d = validateDecision({ lane: "tool", confidence: 0.9, tools: [{ name: "getMessages", args: "<newSessionId>|recent|10" }] }, "get messages")
    expect(d.lane).toBe("clarify")
    expect(d.ask.length).toBeGreaterThan(0)
  })

  it("rejects empty args for required-arg tools", () => {
    const d = validateDecision({ lane: "tool", confidence: 0.9, tools: [{ name: "search", args: "" }] }, "search")
    expect(d.lane).toBe("clarify")
  })

  it("falls back to companion on low-confidence tool calls", () => {
    const d = validateDecision({ lane: "tool", confidence: 0.2, tools: [{ name: "weather", args: "Lagos" }], reply: "not sure" }, "maybe weather")
    expect(d.lane).toBe("companion")
  })

  it("snaps manner to the canonical taxonomy", () => {
    expect(validateDecision({ lane: "companion", manner: "greeting", reply: "hi" }, "hi").manner).toBe("Greeting")
    expect(validateDecision({ lane: "companion", manner: "bogus", reply: "hi" }, "how are you?").manner).toBe("Question")
  })
})

describe("decideTurn orchestration", () => {
  it("skips the model for deterministic commands", async () => {
    let called = 0
    const d = await decideTurn({
      message: "weather in Lagos",
      recent: [],
      memory: [],
      invoke: async () => {
        called++
        return ""
      },
    })
    expect(d.source).toBe("deterministic")
    expect(d.tools[0]).toEqual({ name: "weather", args: "Lagos" })
    expect(called).toBe(0)
  })

  it("uses one model call and returns the companion reply", async () => {
    let calls = 0
    const d = await decideTurn({
      message: "heyy",
      recent: [],
      memory: [],
      invoke: async () => {
        calls++
        return '{"lane":"companion","manner":"Greeting","confidence":0.95,"tools":[],"ask":"","reply":"Hey! What do you need?","followUps":["Show my messages"]}'
      },
    })
    expect(calls).toBe(1)
    expect(d.lane).toBe("companion")
    expect(d.reply).toBe("Hey! What do you need?")
    expect(d.manner).toBe("Greeting")
    expect(d.source).toBe("model")
  })

  it("routes a context-resolved tool call", async () => {
    const d = await decideTurn({
      message: "send it to him",
      recent: [],
      memory: [],
      invoke: async () =>
        JSON.stringify({ lane: "tool", manner: "Request", confidence: 0.9, tools: [{ name: "sendText", args: "Centric|hello" }], ask: "", reply: "", followUps: [] }),
    })
    expect(d.lane).toBe("tool")
    expect(d.tools).toEqual([{ name: "sendText", args: "Centric|hello" }])
  })

  it("retries once on non-JSON text and then falls back gracefully", async () => {
    let calls = 0
    const d = await decideTurn({
      message: "heyy",
      recent: [],
      memory: [],
      invoke: async () => {
        calls++
        return "sorry, not json"
      },
    })
    expect(calls).toBe(2)
    expect(d.source).toBe("fallback")
    expect(d.lane).toBe("companion")
    expect(d.reply).toBe("")
  })
})

describe("router fixes", () => {
  it("treats elongated greetings as greetings (not message lookups)", () => {
    expect(deterministicRoutes("heyy")).toEqual([])
    expect(deterministicRoutes("heyyy")).toEqual([])
    expect(isEverydayConversation("heyy")).toBe(true)
  })

  it("defers pronoun targets to the context-aware decision layer", () => {
    expect(isPronounTarget("him")).toBe(true)
    expect(isPronounTarget("Centric")).toBe(false)
    expect(deterministicRoutes("send it to him")).toEqual([])
    expect(deterministicRoutes("send a message to Centric one of my contacts")).toEqual([["sendText", "Centric|"]])
  })

  it("routes whatsapp message checks locally and guards search misroutes", () => {
    expect(deterministicRoutes("can you conncet to my whats app and check my current messages")).toEqual([["getChats", ""]])
    const d = validateDecision(
      { lane: "tool", confidence: 0.9, tools: [{ name: "search", args: "check my whatsapp messages" }] },
      "can you check my whatsapp messages",
    )
    expect(d.lane).toBe("clarify")
    expect(d.tools).toEqual([])
  })
})
