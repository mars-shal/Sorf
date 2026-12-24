// Google OAuth helper. One-time setup:
//   1) Put the OAuth desktop client JSON at database/client_secret.json
//   2) Run: bun run util/googleAuth.ts   (opens a consent URL, catches the callback on localhost:53682)
// Token is saved to database/google-token.json (gitignored).
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs"
import { createServer } from "node:http"
import { spawn } from "node:child_process"
import { join } from "node:path"
import { google } from "googleapis"
import { loadProfile } from "./assistantProfile"

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
]

const CLIENT_PATH = join(process.cwd(), "database", "client_secret.json")
const TOKEN_PATH = join(process.cwd(), "database", "google-token.json")
const REDIRECT_PORT = 53682
const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/oauth2callback`

export function googleConfigured(): { client: boolean; token: boolean } {
  return { client: existsSync(CLIENT_PATH), token: existsSync(TOKEN_PATH) }
}

function readClientCredentials(): { clientId: string; clientSecret: string } {
  if (!existsSync(CLIENT_PATH)) {
    throw new Error("Google isn't connected yet. Save your OAuth desktop client JSON to database/client_secret.json and run `bun run util/googleAuth.ts` once.")
  }
  const raw = JSON.parse(readFileSync(CLIENT_PATH, "utf8"))
  const entry = raw.installed ?? raw.web ?? raw
  const clientId = String(entry.client_id ?? "")
  const clientSecret = String(entry.client_secret ?? "")
  if (!clientId || !clientSecret) throw new Error("client_secret.json is missing client_id/client_secret")
  return { clientId, clientSecret }
}

function makeOAuthClient() {
  const { clientId, clientSecret } = readClientCredentials()
  return new google.auth.OAuth2(clientId, clientSecret, REDIRECT_URI)
}

function saveToken(tokens: any): void {
  mkdirSync(join(process.cwd(), "database"), { recursive: true })
  writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2))
  try {
    chmodSync(TOKEN_PATH, 0o600)
  } catch {}
}

export async function getGoogleAuthClient() {
  const oauth = makeOAuthClient()
  if (!existsSync(TOKEN_PATH)) {
    throw new Error("Google token missing. Run `bun run util/googleAuth.ts` once to connect your account.")
  }
  let tokens: any
  try {
    tokens = JSON.parse(readFileSync(TOKEN_PATH, "utf8"))
  } catch {
    throw new Error("Google token file is unreadable. Re-run `bun run util/googleAuth.ts`.")
  }
  oauth.setCredentials(tokens)
  oauth.on("tokens", (fresh) => {
    const merged = { ...tokens, ...fresh }
    if (fresh.refresh_token) tokens.refresh_token = fresh.refresh_token
    saveToken(merged)
  })
  return oauth
}

function openInBrowser(url: string): void {
  try {
    const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open"
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url]
    const child = spawn(command, args, { detached: true, stdio: "ignore" })
    child.on("error", () => {})
    child.unref()
  } catch {}
}

async function runAuthFlow(): Promise<void> {
  const oauth = makeOAuthClient()
  const url = oauth.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: GOOGLE_SCOPES })
  console.log("\nOpening Google consent in your browser. If it did not open, paste this URL manually:\n")
  console.log(url)
  if (process.env.GOOGLE_AUTH_NO_BROWSER !== "1") openInBrowser(url)
  console.log("\nWaiting for the callback on", REDIRECT_URI, "...")

  const code: string = await new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url ?? "/", REDIRECT_URI)
        const authCode = reqUrl.searchParams.get("code")
        const error = reqUrl.searchParams.get("error")
        res.writeHead(200, { "Content-Type": "text/plain" })
        if (authCode) {
          res.end(`${loadProfile().name} is connected to Google. You can close this tab.`)
          server.close()
          resolve(authCode)
        } else {
          res.end("Authorization failed: " + (error ?? "no code"))
          server.close()
          reject(new Error(error ?? "no code returned"))
        }
      } catch (err) {
        res.writeHead(400)
        res.end("Bad request")
        reject(err)
      }
    })
    server.listen(REDIRECT_PORT, "127.0.0.1")
    setTimeout(() => {
      server.close()
      reject(new Error("timed out waiting for Google OAuth callback"))
    }, Number(process.env.GOOGLE_AUTH_TIMEOUT_MS ?? 15 * 60 * 1000))
  })

  const { tokens } = await oauth.getToken(code)
  saveToken(tokens)
  console.log("\nSaved Google token to", TOKEN_PATH)
  console.log("Scopes:", GOOGLE_SCOPES.join(", "))
}

if (import.meta.main) {
  runAuthFlow().catch((err) => {
    console.error(String(err instanceof Error ? err.message : err))
    process.exit(1)
  })
}
