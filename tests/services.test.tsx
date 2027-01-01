import { expect, mock, test } from 'claude-code/testing'

const server = { kind: 'server', id: '1', name: 'Phoenix', ports: [4001], web: [4001], folder: '/code/shop-login' }
const container = { kind: 'container', id: 'a', name: 'db', ports: [5433], web: [], folder: '/code/shop-login' }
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
const start = async ($: any, on: any, groups: any[], apps: any[] = [], fails = '') => {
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
    if (e.argv[1].endsWith('worktrees.py')) {
      if (fails && args[0] === 'serve') return { value: { exitCode: 1, stdout: '', stderr: `error: ${fails}\n` } }
      const answers: any = { pending: { allow: null, project: null, apps }, log: { lines: ['boot', 'no such module'] } }
      return { value: { exitCode: 0, stdout: JSON.stringify(answers[args[0]] ?? { state: 'running' }), stderr: '' } }
    }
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

test('the strip links to the server', async ($, on) => {
  await start($, on, [mine])
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Link' }))?.props.href).toBe('http://localhost:4001')
  await ui.unmount()
})

test('the panel lists containers, and links only to what a browser can open', async ($, on) => {
  await start($, on, [mine])
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /Phoenix :4001 · db :5433/ })).toBeDefined()
  expect(await ui.find({ type: 'Link', text: /4001/ })).toBeDefined()
  expect(await ui.find({ type: 'Link', text: /5433/ })).toBeUndefined()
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

const app = { path: '/code/shop-login', branch: 'login', state: 'running', why: '', ports: [4001], canReset: true }
const idle = { ...app, path: '/code/shop-cart', branch: 'cart', state: 'stopped', ports: [4002] }
const made = (calls: string[][]) => calls.filter(c => ['serve', 'reset', 'stop', 'log'].includes(c[0]!))

test('a running app can be restarted, and a stopped one started', async ($, on) => {
  const calls = await start($, on, [mine], [app, idle])
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ key: `serve ${app.path}` }))?.text).toContain('Restart')
  expect(await ui.find({ type: 'Text', text: /Stopped · uses :4002/ })).toBeDefined()
  await ui.press({ key: `serve ${app.path}` })
  await ui.press({ key: `serve ${idle.path}` })
  expect(made(calls)).toEqual([['serve', app.path], ['serve', idle.path]])
  await ui.unmount()
})

test('reset asks first, and Keep resets nothing', async ($, on) => {
  const calls = await start($, on, [mine], [app])
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: `reset ${app.path}` })
  expect(await ui.find({ type: 'Text', text: /deletes its data/ })).toBeDefined()
  await ui.press({ key: `unreset ${app.path}` })
  expect(await ui.find({ key: `confirm ${app.path}` })).toBeUndefined()
  expect(made(calls)).toEqual([])
  await ui.press({ key: `reset ${app.path}` })
  await ui.press({ key: `confirm ${app.path}` })
  expect(made(calls)).toEqual([['reset', app.path]])
  await ui.unmount()
})

test('without teardown there is no reset', async ($, on) => {
  await start($, on, [], [{ ...idle, canReset: false }])
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ key: `serve ${idle.path}` })).toBeDefined()
  expect(await ui.find({ key: `reset ${idle.path}` })).toBeUndefined()
  await ui.unmount()
})

test('a crash says why and offers the log', async ($, on) => {
  const calls = await start($, on, [], [{ ...idle, state: 'failed', why: 'no such module' }])
  const ui = await $.ui.mount(PANE)
  expect(await ui.find({ type: 'Text', text: /stopped by itself: no such module/ })).toBeDefined()
  await ui.press({ key: `log ${idle.path}` })
  expect(made(calls)).toEqual([['log', idle.path]])
  await ui.unmount()
  const pane = await $.ui.mount({ ...PANE, requestId: 'log' })
  expect(await pane.find({ type: 'Text', text: 'no such module' })).toBeDefined()
  await pane.unmount()
})

test('a start that fails is shown', async ($, on) => {
  await start($, on, [], [idle], '"start" failed: port is already allocated')
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: `serve ${idle.path}` })
  expect(await ui.find({ type: 'Text', text: /shop-cart: "start" failed: port is already allocated/ })).toBeDefined()
  await ui.unmount()
})

test('an app that only has containers up can be started', async ($, on) => {
  await start($, on, [{ ...mine, services: [container] }], [{ ...app, state: 'stopped' }])
  const ui = await $.ui.mount(PANE)
  expect((await ui.find({ key: `serve ${app.path}` }))?.text).toContain('Start')
  await ui.unmount()
})

test('an app in two groups has its buttons once, with its server', async ($, on) => {
  const boxes = { ...other, key: 'folder:/code/shop-login', services: [container] }
  await start($, on, [boxes, { ...mine, services: [server] }], [app])
  const ui = await $.ui.mount(PANE)
  expect((await ui.findAll({ key: `serve ${app.path}` })).length).toBe(1)
  await ui.unmount()
})
