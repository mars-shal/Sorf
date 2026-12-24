import { existsSync } from "fs";
import { join } from "path";

export type MarkItDownInput =
  | { kind: "file"; path: string }
  | { kind: "url"; url: string }
  | {
      kind: "stream";
      data: Uint8Array | ArrayBuffer;
      extension?: string;
      mimeType?: string;
      charset?: string;
    };

export type MarkItDownResult = {
  markdown: string;
  title: string | null;
};

export type MarkItDownOptions = {
  python?: string;
  projectRoot?: string;
  usePlugins?: boolean;
  keepDataUris?: boolean;
  useDocIntel?: boolean;
  endpoint?: string;
  cuEndpoint?: string;
  cuAnalyzer?: string;
  cuFileTypes?: string;
};

function resolvePython(options: MarkItDownOptions): string {
  if (options.python) return options.python;
  if (process.platform === "win32" && existsSync("tools/markitdown/.venv/Scripts/python.exe")) return "tools/markitdown/.venv/Scripts/python.exe";
  if (process.platform === "win32" && existsSync(".venv/Scripts/python.exe")) return ".venv/Scripts/python.exe";
  if (existsSync(".venv/bin/python")) return ".venv/bin/python";
  // The vendored MarkItDown tool lives in its own uv venv under tools/.
  const bundled = join(process.cwd(), "tools", "markitdown", ".venv", "bin", "python");
  if (existsSync(bundled)) return bundled;
  return "python3";
}

function resolveProjectRoot(options: MarkItDownOptions): string {
  return options.projectRoot ?? process.cwd();
}

function buildArgs(input: MarkItDownInput, options: MarkItDownOptions): string[] {
  const args = ["-m", "markitdown"];

  if (options.usePlugins) args.push("--use-plugins");
  if (options.keepDataUris) args.push("--keep-data-uris");

  if (options.useDocIntel) {
    args.push("--use-docintel");
    if (options.endpoint) args.push("--endpoint", options.endpoint);
  }

  if (options.cuEndpoint) {
    args.push("--use-cu", "--cu-endpoint", options.cuEndpoint);
    if (options.cuAnalyzer) args.push("--cu-analyzer", options.cuAnalyzer);
    if (options.cuFileTypes) args.push("--cu-file-types", options.cuFileTypes);
  }

  switch (input.kind) {
    case "file":
      args.push(input.path);
      break;
    case "url":
      args.push(input.url);
      break;
    case "stream":
      args.push("-");
      if (input.extension) args.push("-x", input.extension);
      if (input.mimeType) args.push("-m", input.mimeType);
      if (input.charset) args.push("-c", input.charset);
      break;
  }

  return args;
}

async function runMarkItDown(
  input: MarkItDownInput,
  options: MarkItDownOptions = {},
): Promise<MarkItDownResult> {
  const proc = Bun.spawn([resolvePython(options), ...buildArgs(input, options)], {
    cwd: resolveProjectRoot(options),
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });

  if (input.kind === "stream") {
    const bytes = input.data instanceof Uint8Array ? input.data : new Uint8Array(input.data);
    await proc.stdin?.write(bytes);
  }
  proc.stdin?.end();

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (exitCode !== 0) {
    throw new Error(`MarkItDown failed (${exitCode}): ${stderr || stdout}`);
  }

  return { markdown: stdout.trimEnd(), title: null };
}

export class MarkItDownClient {
  constructor(private readonly options: MarkItDownOptions = {}) {}

  convertLocal(path: string): Promise<MarkItDownResult> {
    return runMarkItDown({ kind: "file", path }, this.options);
  }

  convertUrl(url: string): Promise<MarkItDownResult> {
    return runMarkItDown({ kind: "url", url }, this.options);
  }

  convertStream(
    data: Uint8Array | ArrayBuffer,
    hints?: { extension?: string; mimeType?: string; charset?: string },
  ): Promise<MarkItDownResult> {
    return runMarkItDown(
      { kind: "stream", data, ...hints },
      this.options,
    );
  }
}

export async function convertWithMarkItDown(
  input: MarkItDownInput,
  options: MarkItDownOptions = {},
): Promise<MarkItDownResult> {
  return runMarkItDown(input, options);
}

