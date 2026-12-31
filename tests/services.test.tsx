import { expect, mock, test } from 'claude-code/testing'

const server = { kind: 'server', id: '1', name: 'Phoenix', ports: [4001] }
const container = { kind: 'container', id: 'a', name: 'db', ports: [] }
const mine = { key: 'session:me', title: 'My feature', folders: ['shop-login'], services: [server, container] }
const other = { key: 'session:old', title: 'Old feature', folders: ['shop-search'], services: [server] }

const scroll = { offset: 0, bodyRows: 20 }
const BAND = {
  plugin: 'bello', component: 'AbovePrompt', surface: 'desktop',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll, view: {} },
} as const
const PANE = {
  plugin: 'bello', component: 'Pane', requestId: 'services', surface: 'desktop',
  props: { title: 'Services', isFocused: false, bodyColumns: 60, placement: 'dock', scroll, view: {} },
} as const

// Stands for the engine and for services.py: a stop removes the group it names.
const start = async ($: any, on: any, groups: any[]) => {
  const calls: string[][] = []
  let live = groups
  mock.clock(on)
  on('command.register', () => ({ value: { command: 'services' } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
  on('process.run', (_: any, e: any) => {
    const args = e.argv.slice(2)
    calls.push(args)
    if (args[0] === 'stop') live = live.filter(g => g.key !== args[1])
    const out = args[0] === 'stop' ? { stopped: 1, failed: [] } : { current: 'session:me', groups: live }
    return { value: { exitCode: 0, stdout: JSON.stringify(out), stderr: '' } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'services', args: '' })
  return calls
}

test('the strip shows this session and stops only it', async ($, on) => {
  const calls = await start($, on, [mine, other])
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /Phoenix/ }))?.text).toContain('Phoenix :4001 · 1 container')
  await ui.press({ key: 'stop' })
  expect(calls.filter(c => c[0] === 'stop')).toEqual([['stop', 'session:me']])
  await ui.unmount()
})

test('the strip has no stop button when only others run', async ($, on) => {
  await start($, on, [other])
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ key: 'stop' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /1 other session running/ })).toBeDefined()
  await ui.unmount()
})

test('the panel stops another session', async ($, on) => {
  const calls = await start($, on, [mine, other])
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'stop session:old' })
  expect(calls.filter(c => c[0] === 'stop')).toEqual([['stop', 'session:old']])
  await ui.unmount()
})

test('a command name another plugin owns does not stop the rest', async ($, on) => {
  const registered: string[] = []
  const toasts: string[] = []
  const clock = mock.clock(on)
  on('command.register', (_: any, e: any) => {
    if (e.name === 'services') throw new Error('"/services" refused: another plugin registered it already')
    registered.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('ui.toast', (_: any, e: any) => {
    toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
  on('process.run', () => ({
    value: { exitCode: 0, stdout: JSON.stringify({ current: 'session:me', groups: [mine] }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(registered).toEqual(['worktrees'])
  expect(toasts.join()).toContain('/services')
  await clock.advance(10_000)
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /Phoenix/ })).toBeDefined()
  await ui.unmount()
})
