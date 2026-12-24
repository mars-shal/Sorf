interface Suggestion {
  label: string
  query: string
  kbd?: string
}

const suggestions: Suggestion[] = [
  { label: "What's the weather?", query: "What's the weather?", kbd: "↵" },
  { label: "Search the web for", query: "Search the web for" },
  { label: "Summarize today's terminal errors", query: "What errors occurred today?" },
  { label: "Translate hello to French", query: "Translate hello to French" },
]

interface SuggestionListProps {
  onAction: (query: string) => void
  visible: boolean
}

export function SuggestionList({ onAction, visible }: SuggestionListProps) {
  if (!visible) return null

  return (
    <div className="flex flex-col gap-[2px] mb-4 animate-fade-in">
      {suggestions.map((s) => (
        <button
          key={s.label}
          onClick={() => onAction(s.query)}
          className="group flex items-center gap-[10px] w-full px-3 py-[10px] rounded-md text-body text-ink hover:bg-white/[0.04] transition-colors duration-120 text-left"
        >
          <span className="text-mist group-hover:text-ember transition-colors duration-120">→</span>
          <span className="flex-1">{s.label}</span>
          {s.kbd && <span className="text-mono-sm text-mist opacity-50">{s.kbd}</span>}
        </button>
      ))}
    </div>
  )
}
