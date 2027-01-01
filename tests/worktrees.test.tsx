import { expect, mock, test } from 'claude-code/testing'

const done = {
  path: '/code/shop-login', branch: 'login', tip: 'aaa', ports: [4001], changes: 0,
  merged: 'yes', running: 2, isCurrent: false, hasTeardown: true, canAdopt: false, keepsData: false,
}
const open = { ...done, path: '/code/shop-search', branch: 'search', tip: 'bbb', merged: 'unknown' }
const edited = { ...done, path: '/code/shop-cart', branch: 'cart', changes: 3 }
const foreign = { ...done, path: '/code/shop-mine', branch: 'mine', hasTeardown: false, canAdopt: true, keepsData: true }
const look = { path: foreign.path, digest: 'd1', teardown: 'docker compose down -v', ports: [4003], volumes: ['shop-mine_db'] }
const current = { ...done, path: '/code/shop-now', branch: 'now', isCurrent: true }

const scroll = { offset: 0, bodyRows: 40 }
const PANE = {
  plugin: 'bello', component: 'Pane', requestId: 'worktrees', surface: 'desktop',
  props: { title: 'Worktrees', isFocused: false, bodyColumns: 80, placement: 'dock', scroll, view: {} },
} as const

// Stands for the engine and for worktrees.py.
const start = async ($: any, on: any, worktrees: any[], extra: any = {}) => {
  const calls: string[][] = []
  mock.clock(on)
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
  on('process.run', (_: any, e: any) => {
    const [, file, ...args] = e.argv
    if (file.endsWith('services.py')) {
      return { value: { exitCode: 0, stdout: '{"current":null,"groups":[]}', stderr: '' } }
    }
    calls.push(args)
    if (args[0] === 'rm' && extra.fails) {
      return { value: { exitCode: 1, stdout: '', stderr: `error: ${extra.fails}\n` } }
    }
    if (args[0] === 'adopt') {
      if (extra.refuses) return { value: { exitCode: 1, stdout: '', stderr: `error: ${extra.refuses}\n` } }
      return { value: { exitCode: 0, stdout: JSON.stringify(args[2] ? { adopted: args[1] } : look), stderr: '' } }
    }
    const list = { repo: 'shop', base: 'main', behind: 0, problem: '', allow: null, isSetUp: true, worktrees, ...extra.list }
    const out = args[0] === 'list' ? list : args[0] === 'rm' ? { removed: args[1], notes: [] } : { trusted: true }
    return { value: { exitCode: 0, stdout: JSON.stringify(out), stderr: '' } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'worktrees', args: '' })
  const ui = await $.ui.mount(PANE)
  for (let i = 0; i < 50 && !(await ui.find({ key: 'check', text: /again/ })); i++) await Promise.resolve()
  return { calls, ui, removals: () => calls.filter(c => c[0] === 'rm') }
}

test('clean up asks first, and Keep removes nothing', async ($, on) => {
  const { ui, removals } = await start($, on, [done])
  await ui.press({ key: `clean ${done.path}` })
  expect(await ui.find({ type: 'Text', text: /can delete its database/ })).toBeDefined()
  await ui.press({ key: `keep ${done.path}` })
  expect(await ui.find({ key: `delete ${done.path}` })).toBeUndefined()
  expect(removals()).toEqual([])
  await ui.unmount()
})

test('a merged worktree is removed at the commit that was shown', async ($, on) => {
  const { ui, removals } = await start($, on, [done, open])
  await ui.press({ key: `clean ${done.path}` })
  await ui.press({ key: `delete ${done.path}` })
  expect(removals()).toEqual([['rm', done.path, '--tip', 'aaa']])
  await ui.unmount()
})

test('an unmerged one says so before it goes', async ($, on) => {
  const { ui, removals } = await start($, on, [open])
  await ui.press({ key: `clean ${open.path}` })
  expect(await ui.find({ type: 'Text', text: /not known to be merged/ })).toBeDefined()
  await ui.press({ key: `delete ${open.path}` })
  expect(removals()).toEqual([['rm', open.path, '--tip', 'bbb', '--unmerged']])
  await ui.unmount()
})

test('uncommitted work and this session have no clean up button', async ($, on) => {
  const { ui } = await start($, on, [edited, current])
  expect(await ui.find({ key: `clean ${edited.path}` })).toBeUndefined()
  expect(await ui.find({ key: `clean ${current.path}` })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /3 uncommitted/ })).toBeDefined()
  await ui.unmount()
})

test('a refusal is shown', async ($, on) => {
  const { ui } = await start($, on, [done], { fails: 'close it first' })
  await ui.press({ key: `clean ${done.path}` })
  await ui.press({ key: `delete ${done.path}` })
  expect(await ui.find({ type: 'Text', text: /shop-login: close it first/ })).toBeDefined()
  await ui.unmount()
})

test('Allow accepts exactly the commands that were shown', async ($, on) => {
  const list = { allow: { repo: 'shop', digest: 'd1', commands: [{ name: 'setup', command: 'npm ci' }] } }
  const { ui, calls } = await start($, on, [], { list })
  expect(await ui.find({ type: 'Text', text: /setup: npm ci/ })).toBeDefined()
  await ui.press({ key: 'allow' })
  expect(calls.filter(c => c[0] === 'trust')).toEqual([['trust', 'd1']])
  await ui.unmount()
})

test('an empty project says how to begin', async ($, on) => {
  const { ui } = await start($, on, [], { list: { isSetUp: false } })
  expect(await ui.find({ type: 'Text', text: /\/bello:setup/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /start a feature/ })).toBeDefined()
  await ui.unmount()
})

const strip = async ($: any, on: any, command: string, props: any = {}) => {
  const allow = { repo: 'shop', digest: 'd1', commands: [{ name: 'setup', command }] }
  let waits: any = allow
  const calls: string[][] = []
  const clock = mock.clock(on)
  on('command.register', (_: any, e: any) => ({ value: { command: e.name } }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
  on('process.run', (_: any, e: any) => {
    const [, file, ...args] = e.argv
    calls.push(args)
    if (args[0] === 'trust') waits = null
    const out = file.endsWith('services.py') ? { current: null, groups: [] } : { allow: waits }
    return { value: { exitCode: 0, stdout: JSON.stringify(out), stderr: '' } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(10_000)
  const ui = await $.ui.mount({
    plugin: 'bello', component: 'AbovePrompt', surface: 'desktop',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 10, bodyColumns: 80, scroll, view: {}, ...props },
  })
  return { ui, trusted: () => calls.filter(c => c[0] === 'trust') }
}

test('the strip shows the commands and allows them in one press', async ($, on) => {
  const { ui, trusted } = await strip($, on, 'npm ci')
  expect(await ui.find({ type: 'Text', text: /setup: npm ci/ })).toBeDefined()
  await ui.press({ key: 'allow' })
  expect(trusted()).toEqual([['trust', 'd1']])
  expect(await ui.find({ key: 'allow' })).toBeUndefined()
  await ui.unmount()
})

test('Not now hides the question and allows nothing', async ($, on) => {
  const { ui, trusted } = await strip($, on, 'npm ci')
  await ui.press({ key: 'later' })
  expect(await ui.find({ key: 'allow' })).toBeUndefined()
  expect(trusted()).toEqual([])
  await ui.unmount()
})

test('commands too long for the strip can only be read, not allowed', async ($, on) => {
  const { ui } = await strip($, on, 'x'.repeat(900))
  expect(await ui.find({ key: 'allow' })).toBeUndefined()
  expect(await ui.find({ key: 'read' })).toBeDefined()
  await ui.unmount()
})

test('hidden characters in a command are shown', async ($, on) => {
  const { ui } = await strip($, on, 'npm ci \u202e\u001b[8m; rm -rf x')
  expect(await ui.find({ type: 'Text', text: /\\u\{202e\}\\u\{1b\}\[8m; rm -rf x/ })).toBeDefined()
  await ui.unmount()
})

test('the question waits until Claude has finished', async ($, on) => {
  const { ui } = await strip($, on, 'npm ci', { isWorking: true })
  expect(await ui.find({ key: 'allow' })).toBeUndefined()
  await ui.unmount()
})

for (const [name, project, told] of [
  ['a project that is set up', { main: '/code/shop', base: 'trunk' }, true],
  ['any other project', null, false],
] as const) {
  test(`Claude is ${told ? 'told' : 'not told'} about worktrees in ${name}`, async ($, on) => {
    mock.clock(on)
    on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: '/mod' } }))
    on('process.run', () => ({
      value: {
        exitCode: 0, stdout: JSON.stringify({ allow: null, project }), stderr: '',
        isStdoutTruncated: false, isStderrTruncated: false,
      },
    }))
    on('prompt.compose', () => ({ sections: [{ id: 'core', text: 'core', scope: 'shared' }] }))
    const { sections } = await $.prompt.compose({
      model: 'm', promptModel: 'm', surfaces: [], tools: [], outputStyle: null, traits: [],
    })
    const ours = sections.find(one => one.id === 'bello-worktrees')
    expect(sections[0]?.id).toBe('core')
    expect(ours !== undefined).toBe(told)
    if (told) expect(ours?.text).toContain('"/code/shop" and its base branch is trunk')
  })
}

const adoptions = (calls: string[][]) => calls.filter(c => c[0] === 'adopt')

test('adopt shows what it means, and Not now adopts nothing', async ($, on) => {
  const { ui, calls } = await start($, on, [foreign, done])
  expect(await ui.find({ key: `adopt ${done.path}` })).toBeUndefined()
  await ui.press({ key: `adopt ${foreign.path}` })
  expect(await ui.find({ type: 'Text', text: /docker compose down -v/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /shop-mine_db/ })).toBeDefined()
  await ui.press({ key: `leave ${foreign.path}` })
  expect(await ui.find({ key: `take ${foreign.path}` })).toBeUndefined()
  expect(adoptions(calls)).toEqual([['adopt', foreign.path]])
  await ui.unmount()
})

test('adopting sends back exactly what was shown', async ($, on) => {
  const { ui, calls } = await start($, on, [foreign])
  await ui.press({ key: `adopt ${foreign.path}` })
  await ui.press({ key: `take ${foreign.path}` })
  expect(adoptions(calls)).toEqual([['adopt', foreign.path], ['adopt', foreign.path, '--seen', 'd1']])
  await ui.unmount()
})

test('a worktree that is not its own says why it cannot be adopted', async ($, on) => {
  const { ui } = await start($, on, [foreign], { refuses: "its DB_PORT is the same as the main checkout's" })
  await ui.press({ key: `adopt ${foreign.path}` })
  expect(await ui.find({ type: 'Text', text: /Can't adopt shop-mine: its DB_PORT is the same/ })).toBeDefined()
  expect(await ui.find({ key: `take ${foreign.path}` })).toBeUndefined()
  await ui.unmount()
})

test('clean up says when a database is left behind', async ($, on) => {
  const { ui } = await start($, on, [foreign])
  await ui.press({ key: `clean ${foreign.path}` })
  expect(await ui.find({ type: 'Text', text: /left behind: adopt it first/ })).toBeDefined()
  await ui.unmount()
})
