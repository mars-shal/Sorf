// Canonical contact graph: one person can be linked across WhatsApp,
// Instagram (and later Google). Aliases resolve to the person's linked ids.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export type ContactIdentity = {
  name: string
  whatsappChatId?: string
  instagramUserId?: string
  googleContactId?: string
  aliases?: string[]
  birthday?: string
}

const DATA_DIR = join(process.cwd(), "database")
const GRAPH_PATH = join(DATA_DIR, "contact-graph.json")

function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "")
}

export function readContactGraph(): ContactIdentity[] {
  try {
    if (!existsSync(GRAPH_PATH)) return []
    const parsed = JSON.parse(readFileSync(GRAPH_PATH, "utf8"))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function writeContactGraph(contacts: ContactIdentity[]): void {
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(GRAPH_PATH, JSON.stringify(contacts, null, 2))
}

export function findContactByAlias(alias: string): ContactIdentity | undefined {
  const target = normalize(alias)
  if (!target) return undefined
  return readContactGraph().find((contact) =>
    (contact.aliases ?? []).some((a) => normalize(a) === target)
    || normalize(contact.name) === target,
  )
}

export function setContactAlias(alias: string, target: string, displayName?: string): void {
  const contacts = readContactGraph()
  const isGroup = /@g\.us$/i.test(target)
  const existing = contacts.find((contact) => {
    if (contact.whatsappChatId && contact.whatsappChatId === target) return true
    return (contact.aliases ?? []).some((a) => normalize(a) === normalize(alias))
  })
  if (existing) {
    existing.aliases = Array.from(new Set([...(existing.aliases ?? []), alias]))
    if (!existing.whatsappChatId && !isGroup && /@[a-z]+$/i.test(target)) existing.whatsappChatId = target
    if (displayName && !existing.name) existing.name = displayName
  } else {
    contacts.push({
      name: displayName || alias,
      ...(target.includes("@") && !isGroup ? { whatsappChatId: target } : {}),
      aliases: [alias],
    })
  }
  writeContactGraph(contacts)
}

export function setContactBirthday(contactName: string, monthDay: string): void {
  const contacts = readContactGraph()
  const existing = contacts.find((contact) =>
    normalize(contact.name) === normalize(contactName)
    || (contact.aliases ?? []).some((a) => normalize(a) === normalize(contactName)),
  )
  if (existing) {
    existing.birthday = monthDay
  } else {
    contacts.push({ name: contactName, birthday: monthDay })
  }
  writeContactGraph(contacts)
}

export function linkInstagramUser(contactName: string, instagramUserId: string, username?: string): void {
  const contacts = readContactGraph()
  const existing = contacts.find((contact) =>
    normalize(contact.name) === normalize(contactName)
    || (contact.aliases ?? []).some((a) => normalize(a) === normalize(contactName))
    || contact.instagramUserId === instagramUserId,
  )
  if (existing) {
    existing.instagramUserId = instagramUserId
    if (username) existing.aliases = Array.from(new Set([...(existing.aliases ?? []), username]))
  } else {
    contacts.push({ name: contactName, instagramUserId, aliases: username ? [username] : [] })
  }
  writeContactGraph(contacts)
}

export function linkWhatsAppChat(contactName: string, chatId: string): void {
  const contacts = readContactGraph()
  const existing = contacts.find((contact) =>
    normalize(contact.name) === normalize(contactName)
    || (contact.aliases ?? []).some((a) => normalize(a) === normalize(contactName))
    || contact.whatsappChatId === chatId,
  )
  if (existing) {
    existing.whatsappChatId = chatId
  } else {
    contacts.push({ name: contactName, whatsappChatId: chatId })
  }
  writeContactGraph(contacts)
}
