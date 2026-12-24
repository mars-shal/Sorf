/// <reference types="vite/client" />

interface Window {
  electron?: {
    platform: () => Promise<string>
    getProfile?: () => Promise<any>
    hide: () => void
    toggle: () => void
    expand: (height: number) => void
    collapse: () => void
    backendSend: (message: string) => Promise<string | null>
    onStateShow: (cb: () => void) => void
    onStateHide: (cb: () => void) => void
    onNavSettings: (cb: () => void) => void
    onBackendStdout: (cb: (data: string) => void) => void
    onOpenwaQr: (cb: (data: any) => void) => void
    onInputFocus: (cb: () => void) => void
  }
}
