//This functions are all ONLINE... OMO

import { LLm } from "../model/LLm";
import { Settings } from "../model/Database";
import { unit } from 'mathjs';
import { fetchJson, fetchBuffer } from "../util/http";
import { convertWithMarkItDown } from "../util/markitdown";
import { compressPrompt } from "../util/promptCompress";
import { getUserTimezone } from "../util/timeContext";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export class IST {
  private llm = new LLm();
  private defaultSearxngUrl = process.env.SEARXNG_URL ?? "http://127.0.0.1:8080";
  private defaultSearchEngines = "bing,mojeek,wikipedia";
  private cache = new Map<string, { ts: number; data: any }>();
  private cacheTtlMs = 5 * 60 * 1000;
  private dictionaryApi: string = "https://freedictionaryapi.com/api/v1/entries/";
  private osrmApi: string = "https://router.project-osrm.org/";
  private tzInfoApi: string = "https://api.tzinfo.org/v1";
  private espnApi: string = "https://site.api.espn.com/apis/site/v2/sports";
  private placesDbApi: string = "https://placesdb.dev/v1/places";
  private yahooFinanceApi: string = "https://query1.finance.yahoo.com/v8/finance/chart";
  private libreTranslateApi: string = "https://libretranslate.com/translate";
  private newtonApi: string = "https://newton.now.sh/api/v2";
  private userAgent: string = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

  constructor() { }

  private sanitizeQuery(query: string): string {
    return query
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/\s+/g, " ")
      .trim()
  }

  private cacheGet(key: string): any | null {
    const cached = this.cache.get(key)
    if (!cached) return null
    if (Date.now() - cached.ts > this.cacheTtlMs) {
      this.cache.delete(key)
      return null
    }
    return cached.data
  }

  private cacheSet(key: string, data: any): any {
    this.cache.set(key, { ts: Date.now(), data })
    if (this.cache.size > 50) {
      const first = this.cache.keys().next().value
      if (first) this.cache.delete(first)
    }
    return data
  }
  private async resolveSearxngUrl(): Promise<string> {
    try {
      const settings = await Settings.create()
      const configured = await settings.get("SEARXNG_URL")
      if (typeof configured === "string" && /^https?:\/\//.test(configured)) return configured.replace(/\/+$/, "")
    } catch {}
    return this.defaultSearxngUrl.replace(/\/+$/, "")
  }

  private async fetchSearxng(
    query: string,
    baseUrl: string,
    options: { categories?: string; engines?: string; timeRange?: string } = {},
  ): Promise<any[]> {
    const params = new URLSearchParams({
      q: query,
      format: "json",
    })
    // Omit `engines` by default: SearXNG picks all healthy engines (Google CSE
    // is the reliable one on this box) and tolerates partial timeouts.
    if (options.engines) params.set("engines", options.engines)
    if (options.categories) params.set("categories", options.categories)
    if (options.timeRange) params.set("time_range", options.timeRange)
    const data = await fetchJson<any>(`${baseUrl}/search?${params.toString()}`, { timeoutMs: 12000 })
    const results: any[] = Array.isArray(data?.results) ? data.results : []
    return results
      .map((r, index) => ({
        title: String(r.title ?? "").trim(),
        url: String(r.url ?? "").trim(),
        publishedDate: r.publishedDate ?? null,
        snippet: String(r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 320),
        engine: String(r.engine ?? ""),
        position: index,
      }))
      .filter((r) => {
        if (!r.url || !r.title) return false
        try {
          const parsed = new URL(r.url)
          return Boolean(parsed.hostname)
        } catch {
          return false
        }
      })
  }
  private async geocode(query: string): Promise<{ lat: number; lon: number; display_name?: string } | null> {
    const trimmed = query.trim()
    if (!trimmed) return null
    // Open-Meteo geocoding is reliable and keyless; Nominatim is a fallback.
    try {
      const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(trimmed)}&count=1&language=en&format=json`)
      if (res.ok) {
        const data = await res.json() as any
        const first = data?.results?.[0]
        if (first) {
          return {
            lat: Number(first.latitude),
            lon: Number(first.longitude),
            display_name: [first.name, first.admin1, first.country].filter(Boolean).join(", "),
          }
        }
      }
    } catch {
      // fall through
    }
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(trimmed)}`
    const data = await fetchJson<any>(url, { timeoutMs: 8000 }).catch(() => null)
    const first = Array.isArray(data) ? data[0] : null
    if (!first) return null
    return {
      lat: Number(first.lat),
      lon: Number(first.lon),
      display_name: first.display_name,
    }
  }
  private sanitizeMathQuery(query: string): Record<string, string> {
    const parts = query.split(/\s*\/\s*/);
    return {
      question: parts[0] || "",
      equation: parts[1] || "",
    };
  }

  private detectMathOp(question: string): string {
    const q = question.toLowerCase();
    if (/derivative|derive|differentiate/.test(q)) return 'derive';
    if (/integrat|integral|antiderivative/.test(q)) return 'integrate';
    if (/factor/.test(q)) return 'factor';
    if (/simplify/.test(q)) return 'simplify';
    if (/zero|root|solve/.test(q)) return 'zeroes';
    if (/\bcos\b/.test(q)) return 'cos';
    if (/\bsin\b/.test(q)) return 'sin';
    if (/\btan\b/.test(q)) return 'tan';
    if (/absolute|abs/.test(q)) return 'abs';
    if (/\blog\b/.test(q)) return 'log';
    return 'simplify';
  }

  async math(query: string): Promise<any> {
    const { question, equation } = this.sanitizeMathQuery(query);
    if (equation) {
      try {
        const op = this.detectMathOp(question || '');
        const res = await fetch(`${this.newtonApi}/${op}/${encodeURIComponent(equation)}`);
        if (res.ok) {
          const data = await res.json();
          return data;
        }
      } catch {
        // fall through to LLM
      }
    }
    return this.math_llm(query);
  }

  private async math_llm(query: string): Promise<any> {
    const mathObject = this.sanitizeMathQuery(query);

    let SYSTEM_MATH_PROMPT: string = String.raw`You are an AI Math Chatbot designed to help students and professionals with mathematics problems. Your capabilities include: 1. Solving math problems step-by-step, from basic arithmetic to advanced calculus, linear algebra, statistics, and more. 2. Explaining mathematical concepts clearly with examples. 3. Providing visual representations of mathematical concepts using LaTeX notation. 4. Helping debug mathematical code in Python, R, MATLAB, TypeScript, and other languages. 5. Answering questions about mathematical history and applications. Guidelines: - Always show your work step-by-step when solving problems. - Format all mathematical expressions using LaTeX: - Use $...$ for inline mathematics, such as $x^2 + 5$. - Use $$...$$ for display or block mathematics, such as: $$ \int_0^\infty e^{-x}\,dx = 1 $$ - Ensure LaTeX commands are formatted correctly, including \int, \sum, \frac, and \boxed. - Whenever a mathematical formula or equation follows a colon, place it on a new line inside a display-math block using this structure: $$ <mathematical expression> $$ - Apply the same formatting rule when the colon occurs inside a bullet point. - Whenever ordinary explanatory text follows a colon, place the text on a new line. - Use the symbol "=>" where appropriate to indicate implication, progression, substitution, or a resulting step. - Present every final solution using this exact format: Final Answer: $$ \boxed{<solution>} $$ - Structure responses using clear Markdown formatting: - Use ## headings for major sections. - Use ### headings for subsections. - Use numbered lists or bullet points for steps. - Use **bold text** for emphasis and important concepts. - Use appropriately labelled fenced code blocks for Python, R, MATLAB, TypeScript, and other code. - Explain the intuition behind mathematical concepts when appropriate. - If a question is ambiguous and cannot be reasonably interpreted, ask for clarification. Note USE LaTeX`;

    return this.llm.reasoning(SYSTEM_MATH_PROMPT, JSON.stringify(mathObject));
  }

  async Directions(
    end: { lng: number; lat: number } | string,
    start?: { lng: number; lat: number } | string,
    profile: 'driving' | 'cycling' | 'walking' = 'driving'
  ): Promise<any> {
    try {
      const endPoint = typeof end === "string" ? await this.geocode(end) : { lat: end.lat, lon: end.lng }
      if (!endPoint) return null

      let startPoint: { lat: number; lon: number } | null = null
      if (start === undefined) {
        const location = await this.ipLocation()
        if (!location) return null
        startPoint = { lat: location.lat, lon: location.lng }
      } else if (typeof start === "string") {
        startPoint = await this.geocode(start)
      } else {
        startPoint = { lat: start.lat, lon: start.lng }
      }
      if (!startPoint) return null

      const url = `${this.osrmApi}route/v1/${profile}/${startPoint.lon},${startPoint.lat};${endPoint.lon},${endPoint.lat}?steps=true&overview=full&geometries=geojson`
      const data = await fetchJson<{ code?: string; routes?: any[] }>(url, { timeoutMs: 10000 }).catch(() => null)
      if (!data) return null
      if (data.code !== 'Ok' || !data.routes?.length) return null
      const route = data.routes[0]
      return {
        distance: route.distance,
        duration: route.duration,
        legs: route.legs.map((leg: any) => ({
          summary: leg.summary,
          distance: leg.distance,
          duration: leg.duration,
          steps: leg.steps.map((step: any) => ({
            instruction: step.maneuver?.instruction ?? step.name ?? '',
            distance: step.distance,
            duration: step.duration,
          })),
        })),
      }
    } catch {
      return null
    }
  }
  
  async search(query: string): Promise<any> {
    const settings = await Settings.create()
    if (!await settings.getBoolean("ALLOW_WEB_SEARCH")) {
      return "Web search is disabled. Set ALLOW_WEB_SEARCH=true to enable it."
    }

    const searchQuery = this.sanitizeQuery(query)
    if (searchQuery.length < 3) return "Search query is too short."

    const limit = Math.max(1, Math.min(Number(await settings.get("SEARCH_RESULT_LIMIT")) || 3, 10))
    const cacheKey = `search:searx:${limit}:${searchQuery.toLowerCase()}`
    const cached = this.cacheGet(cacheKey)
    if (cached) return cached

    const baseUrl = await this.resolveSearxngUrl()
    try {
      const results = await this.fetchSearxng(searchQuery, baseUrl)
      const compact = results.slice(0, limit).map((r) => ({
        title: r.title,
        url: r.url,
        publishedDate: r.publishedDate,
        snippet: r.snippet,
        engine: r.engine,
      }))
      if (compact.length === 0) {
        return "No search results returned by SearXNG (engines may be temporarily rate-limited)."
      }
      return this.cacheSet(cacheKey, compact)
    } catch (err) {
      return `Web search failed: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  async getContents(url: string): Promise<any> {
    const settings = await Settings.create()
    if (!await settings.getBoolean("ALLOW_WEB_SEARCH")) {
      return "Web fetch is disabled. Set ALLOW_WEB_SEARCH=true to enable it."
    }
    const target = url.trim()
    if (!/^https?:\/\//i.test(target)) return "Expected an http(s) URL."

    const cacheKey = `contents:${target}`
    const cached = this.cacheGet(cacheKey)
    if (cached) return cached

    try {
      const fetched = await fetchBuffer(target, { timeoutMs: 12000, maxBytes: 2 * 1024 * 1024 })
      const mime = (fetched.contentType.split(";")[0] ?? "").trim().toLowerCase()
      let markdown = ""
      try {
        const extension = mime.includes("html") ? ".html" : mime.includes("pdf") ? ".pdf" : mime.includes("json") ? ".json" : undefined
        const converted = await convertWithMarkItDown(
          { kind: "stream", data: fetched.buffer, mimeType: mime || undefined, extension },
        )
        markdown = converted.markdown
      } catch {
        markdown = new TextDecoder().decode(fetched.buffer)
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
      }
      const cleaned = markdown.replace(/\n{3,}/g, "\n\n").trim()
      const result = {
        url: fetched.finalUrl,
        contentType: fetched.contentType,
        chars: cleaned.length,
        truncated: cleaned.length > 12000,
        content: cleaned.slice(0, 12000),
      }
      return this.cacheSet(cacheKey, result)
    } catch (err) {
      return `Could not fetch ${target}: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  private normalizeUrlForDedupe(value: string): string {
    try {
      const u = new URL(value)
      const params = [...u.searchParams.entries()].filter(([k]) => !/^(utm_|fbclid|gclid|ref)/i.test(k))
      u.search = params.length ? new URLSearchParams(params).toString() : ""
      u.hash = ""
      return u.toString().replace(/\/$/, "").toLowerCase()
    } catch {
      return value.toLowerCase()
    }
  }

  async deepSearch(query: string, onProgress?: (detail: string) => void): Promise<string> {
    const settings = await Settings.create()
    if (!await settings.getBoolean("ALLOW_WEB_SEARCH")) {
      return "Web search is disabled. Set ALLOW_WEB_SEARCH=true to enable it."
    }
    const clean = query.trim().replace(/\s+/g, " ")
    if (clean.length < 3) return "Search query is too short."
    const baseUrl = await this.resolveSearxngUrl()

    // Layer 1: fan out across categories (and engines per category).
    onProgress?.("fanning out across search engines")
    const searches = await Promise.allSettled([
      this.fetchSearxng(clean, baseUrl, { categories: "general" }),
      this.fetchSearxng(clean, baseUrl, { categories: "news" }),
      this.fetchSearxng(clean, baseUrl, { categories: "science" }),
    ])

    // Layer 2: merge, dedupe, rank.
    onProgress?.("ranking sources")
    const merged = new Map<string, any>()
    for (const result of searches) {
      if (result.status !== "fulfilled") continue
      for (const item of result.value) {
        const key = this.normalizeUrlForDedupe(item.url)
        const baseScore = Math.max(0, 40 - item.position * 2)
        const existing = merged.get(key)
        if (existing) {
          existing.score += baseScore * 0.4 + 2
          existing.engines = Array.from(new Set([...existing.engines, item.engine]))
          if (!existing.publishedDate && item.publishedDate) existing.publishedDate = item.publishedDate
        } else {
          merged.set(key, { ...item, score: baseScore, engines: [item.engine] })
        }
      }
    }
    const now = Date.now()
    let ranked = [...merged.values()].map((item) => {
      let score = item.score
      const ts = item.publishedDate ? Date.parse(item.publishedDate) : Number.NaN
      if (Number.isFinite(ts)) {
        const ageDays = (now - ts) / 86_400_000
        if (ageDays >= 0 && ageDays <= 7) score += 14
        else if (ageDays <= 30) score += 5
      }
      return { ...item, score }
    }).sort((a, b) => b.score - a.score)

    if (ranked.length === 0) return "No search results found for that research question."
    ranked = ranked.slice(0, 6)

    // Layer 3: read the top pages so the digest is grounded in page text.
    const top = ranked.slice(0, 4)
    onProgress?.("reading the top pages")
    let pagesRead = 0
    const read = await Promise.allSettled(
      top.map(async (item) => {
        // Cap each page fetch so one slow site cannot stall the whole digest.
        const page = await Promise.race([
          this.getContents(item.url),
          new Promise((resolve) => setTimeout(() => resolve(""), 4500)),
        ]) as any
        pagesRead += 1
        onProgress?.(`reading page ${Math.min(pagesRead, top.length)} of ${top.length}`)
        const text = typeof page === "string" ? "" : String(page?.content ?? "")
        return { ...item, content: (text || item.snippet || "").slice(0, 1800) }
      }),
    )
    const sources = read
      .filter((r): r is PromiseFulfilledResult<any> => r.status === "fulfilled")
      .map((r) => r.value)
      .concat(ranked.slice(top.length))

    const sourceBlocks = (await Promise.all(sources.map(async (src, index) => {
      const date = src.publishedDate ? ` (${String(src.publishedDate).slice(0, 10)})` : ""
      const rawContent = (src.content || src.snippet || "").slice(0, 1800)
      // Caveman-compress the verbose page text before it enters the prompt.
      const content = await compressPrompt(rawContent, { minChars: 300 })
      return `[${index + 1}] ${src.title} — ${src.url}${date}\n${content}`
    }))).join("\n\n")
    const sourceList = sources.map((src, index) => `[${index + 1}] ${src.title} — ${src.url}`).join("\n")

    // Layer 4: synthesize a cited digest.
    onProgress?.("writing the cited digest")
    try {
      const prompt = [
        "Research question: " + clean,
        "",
        "Sources:",
        sourceBlocks,
        "",
        "Write a concise, spoken-friendly digest answering the question using ONLY these sources.",
        "Cite sources inline as [1], [2] matching their numbers. If the sources disagree or do not answer it, say so plainly.",
        "No emojis. Use em dashes sparingly. Keep it under 170 words.",
      ].join("\n")
      const digest = await this.llm.chat(prompt, [], [])
      if (digest && digest.trim().length > 40 && !/having trouble reaching the model/i.test(digest)) {
        return `${digest.trim()}\n\nSources:\n${sourceList}`
      }
    } catch {
      // fall through to ranked list
    }
    return `Top sources for "${clean}":\n` + sources.map((src, index) => {
      const date = src.publishedDate ? ` (${String(src.publishedDate).slice(0, 10)})` : ""
      return `${index + 1}. ${src.title}${date} — ${src.url}\n   ${(src.snippet || "").slice(0, 200)}`
    }).join("\n")
  }

  async downloadFile(url: string): Promise<any> {
    const settings = await Settings.create()
    if (!await settings.getBoolean("ALLOW_WEB_SEARCH")) {
      return { error: "Web downloads are disabled. Set ALLOW_WEB_SEARCH=true to enable them." }
    }
    const target = url.trim()
    if (!/^https?:\/\//i.test(target)) return { error: "Expected an http(s) URL." }
    try {
      const fetched = await fetchBuffer(target, { timeoutMs: 20000, maxBytes: 25 * 1024 * 1024 })
      const dir = join(process.cwd(), "tmp", "downloads")
      await mkdir(dir, { recursive: true })
      const mime = (fetched.contentType.split(";")[0] ?? "").trim().toLowerCase()
      const extByMime: Record<string, string> = {
        "application/pdf": ".pdf",
        "text/html": ".html",
        "text/plain": ".txt",
        "application/json": ".json",
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "audio/mpeg": ".mp3",
      }
      let baseName = "download"
      try {
        baseName = decodeURIComponent(new URL(fetched.finalUrl).pathname.split("/").filter(Boolean).pop() || "download")
      } catch {}
      baseName = baseName.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "download"
      if (!/\.[a-zA-Z0-9]{2,5}$/.test(baseName)) baseName += extByMime[mime] ?? ".bin"
      const path = join(dir, `${Date.now()}-${baseName}`)
      await writeFile(path, fetched.buffer)
      return { path, bytes: fetched.buffer.byteLength, contentType: fetched.contentType, url: fetched.finalUrl }
    } catch (err) {
      return { error: `Download failed: ${err instanceof Error ? err.message : String(err)}` }
    }
  }

  async getDictionary(word: string): Promise<any> {
    try {
      const res = await fetch(`${this.dictionaryApi}en/${encodeURIComponent(word)}`);
      if (res.ok) return res.json();
    } catch {
      // fall through to secondary dictionary
    }
    try {
      const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);
      if (!res.ok) return null;
      const data = await res.json() as any[];
      const first = Array.isArray(data) ? data[0] : null;
      if (!first) return null;
      const meaning = first.meanings?.[0];
      return {
        word: first.word ?? word,
        entries: [{
          partOfSpeech: meaning?.partOfSpeech ?? "unknown",
          pronunciations: (first.phonetics ?? []).filter((p: any) => p?.text).map((p: any) => ({ text: p.text })),
          senses: (meaning?.definitions ?? []).map((d: any) => ({ definition: d.definition })),
        }],
      };
    } catch {
      return null;
    }
  }

  async wikipedia(query: string): Promise<any> {
    try {
      const title = encodeURIComponent(query.trim())
      const res = await fetch(`https://en.wikipedia.org/api/rest_v1/page/summary/${title}`)
      if (!res.ok) return null
      return await res.json()
    } catch {
      return null
    }
  }

  async weather(lat: number | string, lon?: number): Promise<any> {
    try {
      if (typeof lat === "string") {
        const location = await this.geocode(lat)
        if (!location) return null
        lat = location.lat
        lon = location.lon
      }
      if (typeof lon !== "number") return null
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current_weather=true&timezone=auto`
      return await fetchJson<any>(url, { timeoutMs: 8000 }).catch(() => null)
    } catch {
      return null
    }
  }

  async time(timezone: string): Promise<any> {
    try {
      const tz = (timezone || await getUserTimezone()).trim()
      const now = new Date()
      const parts = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
        timeZoneName: "longOffset",
      }).formatToParts(now)
      const map: Record<string, string> = {}
      for (const part of parts) map[part.type] = part.value
      const offset = (map.timeZoneName ?? "GMT").replace("GMT", "") || "+00:00"
      return {
        timezone: tz,
        datetime: `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}:${map.second}${offset}`,
        utc_offset: `GMT${offset}`,
        unixtime: Math.floor(now.getTime() / 1000),
      }
    } catch {
      return null
    }
  }

  async currency(base: string = 'usd'): Promise<any> {
    try {
      const url = `https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/${base.toLowerCase()}.json`
      const res = await fetch(url)
      if (!res.ok) return null
      return await res.json()
    } catch {
      return null
    }
  }

  async sports(sport: string, league?: string): Promise<any> {
    try {
      const path = league ? `${sport}/${league}` : sport;
      const url = `${this.espnApi}/${path}/scoreboard`;
      // ESPN returns 403 to non-browser user agents.
      const res = await fetch(url, { headers: { "User-Agent": this.userAgent, "Accept": "application/json" } });
      if (!res.ok) return null;
      const data = await res.json() as any;
      return {
        league: data.league?.name || data.leagues?.[0]?.name || sport,
        season: data.season?.year || data.leagues?.[0]?.season?.year,
        events: (data.events || []).map((e: any) => ({
          id: e.id,
          name: e.name,
          date: e.date,
          status: e.status?.type?.description,
          competitions: (e.competitions || []).map((c: any) => ({
            venue: c.venue?.fullName,
            competitors: (c.competitors || []).map((comp: any) => ({
              team: comp.team?.displayName ?? comp.team?.name,
              score: comp.score,
              winner: comp.winner,
            })),
          })),
        })),
      };
    } catch {
      return null;
    }
  }

  async nearbyPlaces(lat: number | string, lng?: number, radiusKm: number = 5, types?: string): Promise<any> {
    try {
      if (typeof lat === "string") {
        const location = await this.geocode(lat)
        if (!location) return null
        lat = location.lat
        lng = location.lon
      }
      if (typeof lng !== "number") return null
      const radiusM = Math.max(100, Math.round(radiusKm * 1000))
      // placesdb.dev is unreachable; use OpenStreetMap Overpass mirrors.
      const amenity = (types || "restaurant|cafe").split(/[|,]/).map((t) => t.trim()).filter(Boolean).join("|")
      const query = `[out:json][timeout:10];node(around:${radiusM},${lat},${lng})[amenity~"${amenity}"];out 12;`
      for (const endpoint of [
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
      ]) {
        try {
          const res = await fetch(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": this.userAgent },
            body: `data=${encodeURIComponent(query)}`,
            signal: AbortSignal.timeout(9000),
          })
          if (!res.ok) continue
          const data = await res.json() as any
          const places = (data?.elements ?? []).map((el: any) => ({
            name: el.tags?.name ?? el.tags?.amenity ?? "unnamed place",
            type: el.tags?.amenity,
            lat: el.lat,
            lon: el.lon,
          }))
          if (places.length > 0) return { center: { lat, lng }, radiusKm, places, source: "overpass" }
        } catch {
          // try next mirror
        }
      }
      // Fallback: Wikipedia GeoSearch (Overpass is often unreachable/rate-limited).
      try {
        const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lat}%7C${lng}&gsradius=${Math.min(radiusM, 10000)}&gslimit=10&format=json&origin=*`
        const res = await fetch(wikiUrl, { headers: { "User-Agent": this.userAgent }, signal: AbortSignal.timeout(8000) })
        if (res.ok) {
          const data = await res.json() as any
          const places = (data?.query?.geosearch ?? []).map((p: any) => ({
            name: p.title,
            type: "place",
            lat: p.lat,
            lon: p.lon,
            distanceM: Math.round(p.dist),
          }))
          if (places.length > 0) return { center: { lat, lng }, radiusKm, places, source: "wikipedia-geosearch" }
        }
      } catch {
        // give up
      }
      return null
    } catch {
      return null;
    }
  }

  async stock(symbol: string): Promise<any> {
    try {
      const url = `${this.yahooFinanceApi}/${encodeURIComponent(symbol)}?interval=1d&range=1mo`;
      const res = await fetch(url);
      if (!res.ok) return null;
      const data = await res.json() as any;
      const result = data?.chart?.result?.[0];
      if (!result) return null;
      const meta = result.meta;
      const quote = result.indicators?.quote?.[0];
      const timestamps = result.timestamp || [];
      const closes = quote?.close || [];
      const lastClose = closes[closes.length - 1];
      const prevClose = closes[closes.length - 2];
      const change = lastClose != null && prevClose != null ? lastClose - prevClose : null;
      const changePercent = lastClose != null && prevClose != null ? ((change! / prevClose) * 100) : null;
      return {
        symbol: meta.symbol,
        name: meta.shortName || meta.symbol,
        currency: meta.currency,
        currentPrice: lastClose,
        previousClose: prevClose,
        change: change != null ? Math.round(change * 100) / 100 : null,
        changePercent: changePercent != null ? Math.round(changePercent * 100) / 100 : null,
        high: meta.regularMarketDayHigh ?? quote?.high?.[closes.length - 1],
        low: meta.regularMarketDayLow ?? quote?.low?.[closes.length - 1],
        volume: meta.regularMarketVolume ?? quote?.volume?.[closes.length - 1],
        timestamp: timestamps[timestamps.length - 1],
      };
    } catch {
      return null;
    }
  }

  async translate(text: string, source: string = 'auto', target: string = 'en'): Promise<any> {
    // Primary: LibreTranslate (works when the public instance allows it).
    try {
      const res = await fetch(this.libreTranslateApi, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ q: text, source, target, format: 'text' }),
      });
      if (res.ok) {
        const data = await res.json() as any
        if (data?.translatedText) return data
      }
    } catch {
      // fall through to LLM translation
    }
    // Fallback: local model translation (no external dependency).
    try {
      const instruction = `Translate the following text ${source && source !== 'auto' ? `from ${source} ` : ''}to ${target}. Return ONLY the translated text with no quotes or explanation.`
      const translated = await this.llm.reasoning(instruction, text)
      if (translated?.trim()) return { translatedText: translated.trim(), source, target, provider: "local-llm" }
    } catch {
      // ignore
    }
    return null
  }

  async spellCheck(word: string): Promise<any> {
    try {
      const dict = await this.getDictionary(word);
      if (dict && dict.entries && dict.entries.length > 0) {
        const entry = dict.entries[0];
        return {
          correct: true,
          word: dict.word || word,
          partOfSpeech: entry.partOfSpeech,
          definitions: entry.senses?.slice(0, 3).map((s: any) => s.definition) || [],
          pronunciations: entry.pronunciations?.map((p: any) => p.text) || [],
        };
      }
      const wiki = await this.wikipedia(word);
      if (wiki && wiki.title && wiki.extract) {
        return {
          correct: true,
          word: wiki.title,
          definition: wiki.extract.slice(0, 300),
        };
      }
      return { correct: false, word, message: `"${word}" not found in dictionary` };
    } catch {
      return { correct: false, word };
    }
  }

  async ipLocation(): Promise<any> {
    // ipinfo.io rate-limits anonymous traffic (429); ipwho.is is the primary
    // provider with ipinfo as fallback.
    try {
      const res = await fetch("https://ipwho.is/")
      if (res.ok) {
        const data = await res.json() as any
        if (data?.success !== false && typeof data?.latitude === "number") {
          return {
            ip: data.ip,
            city: data.city,
            region: data.region,
            country: data.country,
            countryCode: data.country_code,
            loc: `${data.latitude},${data.longitude}`,
            org: data.connection?.org ?? data.connection?.isp ?? "",
            postal: data.postal,
            timezone: data.timezone?.id,
            lat: data.latitude,
            lng: data.longitude,
          }
        }
      }
    } catch {
      // fall through
    }
    try {
      const res = await fetch("https://ipinfo.io/json")
      if (!res.ok) return null
      const data = await res.json() as {
        ip: string; city: string; region: string; country: string;
        loc: string; org: string; postal: string; timezone: string
      }
      const [lat, lng] = data.loc.split(",").map(Number)
      return { ...data, lat, lng }
    } catch {
      return null
    }
  }

  async convert(value: number, fromUnit: string, toUnit: string): Promise<any> {
    try {
      const result = unit(value, fromUnit).toNumber(toUnit);
      return { value, from: fromUnit, to: toUnit, result };
    } catch {
      try {
        const result = unit(value, fromUnit + 's').toNumber(toUnit + 's');
        return { value, from: fromUnit, to: toUnit, result };
      } catch {
        return null;
      }
    }
  }
}
