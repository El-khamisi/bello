export type Service = {
  kind: 'server' | 'container'
  id: string
  name: string
  ports: number[]
}
export type Group = {
  key: string
  title: string
  folders: string[]
  services: Service[]
}
export type Snapshot = { current: string | null; groups: Group[] }

declare module 'claude-code' {
  interface PluginState {
    'bello': { snapshot: Snapshot; stopping: string[]; error: string }
  }
}
