export type Service = {
  kind: 'server' | 'container'
  id: string
  name: string
  ports: number[]
  web: number[] // those of the ports that a browser can open
  folder: string
}
export type Group = {
  key: string
  title: string
  folders: string[]
  services: Service[]
}
export type Snapshot = { current: string | null; groups: Group[] }

export type Worktree = {
  path: string
  branch: string
  tip: string
  ports: number[]
  changes: number // uncommitted files; -1 when git can't tell
  merged: 'yes' | 'no' | 'empty' | 'unknown'
  running: number
  isCurrent: boolean
  hasTeardown: boolean
  canAdopt: boolean
  keepsData: boolean // clean up would leave its database behind, as bello didn't make it
}
// What adopting a worktree would mean. The digest goes back with the yes.
export type Adoption = { path: string; digest: string; teardown: string; ports: number[]; volumes: string[] }
// A worktree bello made or adopted, and its app: what "serve" runs.
export type App = {
  path: string
  branch: string
  state: 'running' | 'starting' | 'failed' | 'stopped'
  why: string // the last line a failed app printed
  ports: number[]
  canReset: boolean
}
export type Log = { title: string; lines: string[] }
export type Allow = {
  repo: string
  digest: string
  commands: { name: string; command: string }[]
}
export type Worktrees = {
  repo: string | null
  base: string
  behind: number
  problem: string
  allow: Allow | null
  isSetUp: boolean
  worktrees: Worktree[]
}

declare module 'claude-code' {
  interface PluginState {
    'bello': {
      snapshot: Snapshot
      stopping: string[]
      error: string
      waiting: Allow | null
      dismissed: string
      worktrees: Worktrees | null
      isChecking: boolean
      confirming: string
      removing: string[]
      worktreeError: string
      adopting: string
      adoption: Adoption | null
      apps: App[]
      working: Record<string, string>
      resetting: string
      appError: string
      log: Log | null
    }
  }
}
