const { contextBridge, ipcRenderer } = require("electron")

contextBridge.exposeInMainWorld("electron", {
  platform: () => ipcRenderer.invoke("platform"),
  getProfile: () => ipcRenderer.invoke("profile:get"),
  hide: () => ipcRenderer.invoke("window:hide"),
  toggle: () => ipcRenderer.invoke("window:toggle"),
  expand: (height: number) => ipcRenderer.invoke("window:expand", height),
  collapse: () => ipcRenderer.invoke("window:collapse"),
  backendSend: (message: string) => ipcRenderer.invoke("backend:send", message),
  onStateShow: (cb: () => void) => {
    ipcRenderer.on("state:show", cb)
    return () => ipcRenderer.removeListener("state:show", cb)
  },
  onStateHide: (cb: () => void) => {
    ipcRenderer.on("state:hide", cb)
    return () => ipcRenderer.removeListener("state:hide", cb)
  },
  onNavSettings: (cb: () => void) => {
    ipcRenderer.on("nav:settings", cb)
    return () => ipcRenderer.removeListener("nav:settings", cb)
  },
  onBackendStdout: (cb: (data: string) => void) => {
    ipcRenderer.on("backend:stdout", (_event: any, data: string) => cb(data))
    return () => ipcRenderer.removeAllListeners("backend:stdout")
  },
  onOpenwaQr: (cb: (data: any) => void) => {
    ipcRenderer.on("openwa:qr", (_event: any, data: any) => cb(data))
    return () => ipcRenderer.removeAllListeners("openwa:qr")
  },
  onInputFocus: (cb: () => void) => {
    ipcRenderer.on("input:focus", cb)
    return () => ipcRenderer.removeListener("input:focus", cb)
  },
})
