declare module "bun_nltk" {
  export function tokenizeAsciiNative(text: string): string[]

  export function loadBundledMiniCorpus(): {
    words(): string[]
  }

  export function posTagAsciiNative(text: string): Array<{
    token?: string
    tag: string
  }>
}
