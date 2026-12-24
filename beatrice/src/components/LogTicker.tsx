export function LogTicker() {
  return (
    <div className="absolute bottom-0 left-0 w-full overflow-hidden pointer-events-none z-[1]">
      <span className="inline-block whitespace-nowrap text-mono-sm text-[rgba(236,234,228,0.15)] animate-ticker-scroll"
        style={{ paddingLeft: "100%" }}
      >
        msg=load request='{'{'}Operation:close LoraPath:{'}'} Parallel:true{'}'} · status=ready · ctx=4096 · uptime=02:14:07 · model=gemma3:1b
      </span>
    </div>
  )
}
