interface Permission {
  id: string
  label: string
  description: string
}

interface PermissionCardProps {
  permission: Permission
  onApprove: (id: string) => void
  onDeny: (id: string) => void
}

const permissions: Permission[] = [
  {
    id: "mic",
    label: "Microphone",
    description: "The assistant needs mic access for voice input.",
  },
  {
    id: "notifications",
    label: "Notifications",
    description: "The assistant can send you desktop notifications.",
  },
]

export function PermissionCard({ permission, onApprove, onDeny }: PermissionCardProps) {
  return (
    <div className="-mx-1 mb-2 p-3 rounded-md bg-[rgba(255,255,255,0.03)] border border-hairline animate-slide-up">
      <div className="text-body font-medium text-ink mb-1">{permission.label}</div>
      <div className="text-body-sm text-mist mb-3">{permission.description}</div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onApprove(permission.id)}
          className="px-3 py-1.5 text-label uppercase tracking-wider text-void bg-ember rounded-pill hover:scale-105 transition-transform"
        >
          Allow
        </button>
        <button
          type="button"
          onClick={() => onDeny(permission.id)}
          className="px-3 py-1.5 text-label uppercase tracking-wider text-mist border border-hairline rounded-pill hover:bg-white/[0.04] transition-colors"
        >
          Deny
        </button>
      </div>
    </div>
  )
}

export { permissions }
