import { describe, expect, it } from "bun:test"
import { deterministicRoutes, extractWhatsAppSendRequest, isEverydayConversation, looksLikeWhatsApp } from "./agenticFunction"

describe("communication routing", () => {
  it("routes natural send-message requests to sendText", () => {
    expect(extractWhatsAppSendRequest("can u send a message to Centric one of my contacts")).toEqual({
      recipient: "Centric",
      message: "",
    })
    expect(deterministicRoutes("can u send a message to Centric one of my contacts")).toEqual([
      ["sendText", "Centric|"],
    ])
  })

  it("routes contact, group, history, and number-check commands", () => {
    expect(deterministicRoutes("show my contacts")).toEqual([["getContacts", ""]])
    expect(deterministicRoutes("list groups")).toEqual([["getGroups", ""]])
    expect(deterministicRoutes("get groups Avengers")).toEqual([["getGroups", "Avengers"]])
    expect(deterministicRoutes("find contacts Centric")).toEqual([["getContacts", "Centric"]])
    expect(deterministicRoutes("show message history from Centric")).toEqual([["getChatMessages", "Centric"]])
    expect(deterministicRoutes("check number +2348012345678")).toEqual([["checkNumber", "2348012345678"]])
  })

  it("routes session and settings actions", () => {
    expect(deterministicRoutes("set default whatsapp session to friday")).toEqual([
      ["setSetting", "OPENWA_DEFAULT_SESSION_ID|friday"],
    ])
    expect(deterministicRoutes("enable web search")).toEqual([
      ["setSetting", "ALLOW_WEB_SEARCH|true"],
    ])
    expect(deterministicRoutes("disable tools")).toEqual([
      ["setSetting", "TOOL_MODE|off"],
    ])
    expect(deterministicRoutes("create session friday")).toEqual([
      ["createSession", "friday"],
    ])
    expect(deterministicRoutes("list sessions")).toEqual([
      ["listSessions", ""],
    ])
  })

  it("routes current-location directions with a place target", () => {
    expect(deterministicRoutes("map me to London from here")).toEqual([["Directions", "London"]])
  })

  it("routes sports/current scoring questions to search", () => {
    expect(deterministicRoutes("who scored last in the world cup")).toEqual([["search", "who scored last in the world cup"]])
  })

  it("routes core tool families that do not need the LLM router", () => {
    expect(deterministicRoutes("https://example.com")).toEqual([["getContents", "https://example.com"]])
    expect(deterministicRoutes("what is the meaning of serendipity")).toEqual([["getDictionary", "serendipity"]])
    expect(deterministicRoutes("solve 2 + 2")).toEqual([["math", "solve 2 + 2"]])
    expect(deterministicRoutes("weather in Lagos")).toEqual([["weather", "Lagos"]])
    expect(deterministicRoutes("nearby places around me")).toEqual([["nearbyPlaces", "around me"]])
    expect(deterministicRoutes("find similar files report.pdf")).toEqual([["findSimilarFiles", "find similar files report.pdf"]])
    expect(deterministicRoutes("summarize my study notes")).toEqual([["summarizeDocuments", "summarize my study notes"]])
  })

  it("keeps ordinary conversation out of the WhatsApp router", () => {
    expect(looksLikeWhatsApp("I got your message yesterday")).toBe(false)
  })

  it("recognizes everyday conversation and advice prompts", () => {
    expect(isEverydayConversation("hey")).toBe(true)
    expect(isEverydayConversation("i'm tired today")).toBe(true)
    expect(isEverydayConversation("what do you think i should do")).toBe(true)
    expect(isEverydayConversation("that was stressful")).toBe(true)
    expect(isEverydayConversation("help me think through this")).toBe(true)
    expect(isEverydayConversation("can we talk")).toBe(true)
    expect(isEverydayConversation("i miss her")).toBe(true)
    expect(isEverydayConversation("i need advice")).toBe(true)
  })

  it("does not treat a tool request as everyday talk", () => {
    expect(isEverydayConversation("send centric hello")).toBe(false)
    expect(deterministicRoutes("hey")).toEqual([])
  })
})
