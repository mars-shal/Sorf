// Async command runner + allowlisted shell tool.
// Commands run via argv (no shell for the allowlisted user-facing tool) with a
// timeout, output cap and a scrubbed environment so secrets never leak.

export type Command = {
  script: string
  cwd?: string
  timeoutMs?: number
  maxBytes?: number
}

function scrubbedEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of ["PATH", "HOME", "LANG", "LC_ALL", "TERM", "TMPDIR", "USER"]) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

export const runCommand = async (command: Command): Promise<string> => {
  const timeoutMs = command.timeoutMs ?? 30_000
  const maxBytes = command.maxBytes ?? 2 * 1024 * 1024
  console.log(`Running ${command.script.slice(0, 160)}`)
  const proc = Bun.spawn(["bash", "-c", command.script], {
    cwd: command.cwd ?? process.cwd(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: scrubbedEnv(),
  })

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      proc.kill()
    } catch {}
  }, timeoutMs)

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    const clip = (text: string) =>
      text.length > maxBytes ? `${text.slice(0, maxBytes)}\n...[output truncated]` : text
    if (timedOut) {
      return `ERROR: command timed out after ${Math.round(timeoutMs / 1000)}s${stderr.trim() ? `: ${clip(stderr).trim().slice(0, 300)}` : ""}`
    }
    if (exitCode !== 0 && !stdout.trim()) {
      return `ERROR: ${clip(stderr).trim().slice(0, 400) || `command exited with ${exitCode}`}`
    }
    const out = clip(stdout.trim())
    const err = stderr.trim()
    return err && exitCode !== 0 ? `${out}\n[stderr] ${clip(err).slice(0, 600)}`.trim() : out
  } finally {
    clearTimeout(timer)
  }
}

export const DEFAULT_SHELL_ALLOWLIST = [
  "git status",
  "git log",
  "git diff",
  "git branch",
  "ls",
  "pwd",
  "wc",
  "head",
  "tail",
  "ffprobe",
]

export function parseAllowlist(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).map((v) => v.trim()).filter(Boolean)
  if (typeof value === "string") {
    return value.split(/[\n,]+/).map((v) => v.trim()).filter(Boolean)
  }
  return []
}

// User-facing shell tool: allowlist prefixes only, no shell operators, argv-safe
// execution (commands are split with a small quote-aware parser and spawned directly).
export async function runAllowlistedShell(
  commandLine: string,
  allowlist: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<string> {
  const cmd = commandLine.trim()
  if (!cmd) return "ERROR: No command provided"
  if (/[;&|><`$(){}]/.test(cmd)) {
    return "ERROR: Shell operators (; | & > < ` $ ( ) { }) are not allowed. Run a single allowlisted command."
  }
  const allowed = allowlist.some((prefix) => {
    const clean = prefix.trim()
    return clean && (cmd === clean || cmd.startsWith(`${clean} `))
  })
  if (!allowed) {
    const list = allowlist.length ? allowlist.join(", ") : "(empty)"
    return `ERROR: Command blocked by the shell allowlist. Allowed prefixes: ${list}. Add more via the SHELL_ALLOWLIST setting.`
  }
  const argv = splitArgv(cmd)
  if (argv.length === 0) return "ERROR: No command provided"
  const proc = Bun.spawn(argv, {
    cwd: options.cwd ?? process.cwd(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: scrubbedEnv(),
  })
  const timeoutMs = options.timeoutMs ?? 25_000
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    try {
      proc.kill()
    } catch {}
  }, timeoutMs)
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (timedOut) return `ERROR: command timed out after ${Math.round(timeoutMs / 1000)}s`
    const out = stdout.trim()
    const err = stderr.trim()
    if (exitCode !== 0 && !out) return `ERROR: ${err.slice(0, 400) || `command exited with ${exitCode}`}`
    return (out + (err ? `\n[stderr] ${err.slice(0, 500)}` : "")).trim()
  } finally {
    clearTimeout(timer)
  }
}

function splitArgv(input: string): string[] {
  const args: string[] = []
  let current = ""
  let quote: '"' | "'" | null = null
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (quote) {
      if (ch === quote) quote = null
      else current += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current) {
        args.push(current)
        current = ""
      }
      continue
    }
    current += ch
  }
  if (current) args.push(current)
  return args
}
