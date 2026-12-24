import { LLm } from "../model/LLm";
import { convertWithMarkItDown } from "../util/markitdown";
import { logger } from "../util/logger";
import { compressPrompt } from "../util/promptCompress";

type DocumentSummary = {
  source: string;
  markdown: string;
  chunkSummaries: string[];
  summary: string;
};

type SummaryOptions = {
  chunkSize?: number;
  overlap?: number;
  concurrency?: number;
  maxFiles?: number;
  maxChunks?: number;
};

const DEFAULT_OPTIONS: Required<SummaryOptions> = {
  chunkSize: 4500,
  overlap: 300,
  concurrency: 2,
  maxFiles: 3,
  maxChunks: 8,
};

export class Study {
  private readonly llm = new LLm();

  private normalizeMarkdown(markdown: string): string {
    return markdown
      .replace(/\r\n/g, "\n")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  private chunkText(text: string, chunkSize: number, overlap: number): string[] {
    const chunks: string[] = [];
    const step = Math.max(1, chunkSize - overlap);

    for (let start = 0; start < text.length; start += step) {
      const end = Math.min(text.length, start + chunkSize);
      const chunk = text.slice(start, end).trim();
      if (chunk.length > 0) chunks.push(chunk);
      if (end >= text.length) break;
    }

    return chunks;
  }

  private async mapWithConcurrency<T, R>(
    items: T[],
    limit: number,
    mapper: (item: T, index: number) => Promise<R>,
  ): Promise<R[]> {
    const results = new Array<R>(items.length);
    let nextIndex = 0;

    const workers = Array.from({ length: Math.max(1, limit) }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await mapper(items[index]!, index);
      }
    });

    await Promise.all(workers);
    return results;
  }

  private async convertDocumentsToMarkdown(documentPaths: string[], maxFiles: number): Promise<Array<{ path: string; markdown: string }>> {
    const files = documentPaths.slice(0, Math.max(1, maxFiles));
    return this.mapWithConcurrency(files, 2, async (path) => {
      const result = await convertWithMarkItDown({ kind: "file", path });
      return { path, markdown: this.normalizeMarkdown(result.markdown) };
    });
  }

  private async summarizeChunk(chunk: string, source: string, chunkIndex: number, totalChunks: number): Promise<string> {
    const prompt = [
      "Summarize this document chunk for study notes.",
      "Keep the original meaning, headings, definitions, formulas, steps, and key facts.",
      "Remove filler and repetition.",
      "Preserve concise structure using bullets or short paragraphs.",
      `Source: ${source}`,
      `Chunk: ${chunkIndex + 1}/${totalChunks}`,
    ].join("\n");

    const compressed = await compressPrompt(chunk, { minChars: 300 });
    return this.llm.subAgent(prompt, compressed);
  }

  private async summarizeDocument(path: string, markdown: string, options: Required<SummaryOptions>): Promise<DocumentSummary> {
    const started = Date.now();
    await logger(`summarize: ${path} chars=${markdown.length} options=${JSON.stringify(options)}`, "./log/agenticFunction.log")
    const allChunks = this.chunkText(markdown, options.chunkSize, options.overlap);
    let chunks = allChunks;
    const maxChunks = Math.max(1, Math.min(options.maxChunks, 20));
    if (allChunks.length > maxChunks) {
      // Huge files used to spawn hundreds of sub-agent calls and stall for
      // 15+ minutes. Sample evenly across the document (keeping start and end)
      // so one summary stays within a few bounded LLM calls.
      const sampled: string[] = [];
      for (let i = 0; i < maxChunks; i += 1) {
        const index = maxChunks === 1
          ? 0
          : Math.round((i * (allChunks.length - 1)) / (maxChunks - 1));
        sampled.push(allChunks[index]!);
      }
      chunks = sampled;
    }
    const chunkSummaries = await this.mapWithConcurrency(chunks, Math.max(1, options.concurrency), async (chunk, index) => {
      return this.summarizeChunk(chunk, path, index, chunks.length);
    });

    const summary = this.normalizeMarkdown(chunkSummaries.join("\n\n"));
    await logger(`summarize-done: ${path} chunks=${chunks.length}/${allChunks.length} ms=${Date.now() - started}`, "./log/agenticFunction.log")
    return { source: path, markdown, chunkSummaries, summary };
  }

  private async finalSynthesis(documentSummaries: DocumentSummary[]): Promise<string> {
    const synthesisInput = documentSummaries
      .map((doc, index) => {
        return [
          `## Document ${index + 1}: ${doc.source}`,
          doc.summary,
        ].join("\n");
      })
      .join("\n\n");

    const finalPrompt = [
      "Create a clean combined study guide from the document summaries below.",
      "Preserve important facts, definitions, procedures, formulas, and named entities.",
      "Group related concepts together.",
      "Use headings and bullets where helpful.",
      "Do not invent new facts.",
    ].join("\n");

    const combined = await this.llm.subAgent(finalPrompt, synthesisInput);
    return this.normalizeMarkdown(combined || synthesisInput);
  }

  async summarize(documentPaths: string[], options: SummaryOptions = {}): Promise<{
    documents: DocumentSummary[];
    combined: string;
  }> {
    const mergedOptions = { ...DEFAULT_OPTIONS, ...options };

    const converted = await this.convertDocumentsToMarkdown(documentPaths, mergedOptions.maxFiles);
    const documents = await this.mapWithConcurrency(converted, 2, async (file) => {
      return this.summarizeDocument(file.path, file.markdown, mergedOptions);
    });

    const combined = documents.length > 0 ? await this.finalSynthesis(documents) : "";
    return { documents, combined };
  }

  async summarizeSearchQuery(query: string, options: SummaryOptions = {}): Promise<{
    query: string;
    documents: DocumentSummary[];
    combined: string;
    markdown: string;
  }> {
    const { find_similar_files } = await import("../util/findFiles");
    const candidateFiles = await find_similar_files(query, options.maxFiles ?? DEFAULT_OPTIONS.maxFiles);

    if (candidateFiles.length === 0) {
      return {
        query,
        documents: [],
        combined: "",
        markdown: `# Document Summary\n\n## Query\n${query}\n\n## Results\nNo matching documents were found.`,
      };
    }

    const result = await this.summarize(candidateFiles, options);
    const markdown = [
      "# Document Summary",
      `## Query\n${query}`,
      "## Matched Files",
      ...candidateFiles.map((file) => `- ${file}`),
      "## Combined Summary",
      result.combined || "No summary generated.",
    ].join("\n\n");

    return {
      query,
      documents: result.documents,
      combined: result.combined,
      markdown,
    };
  }

}
