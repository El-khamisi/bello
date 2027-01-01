import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register } from 'claude-code'

import type { Adoption, Allow, App, Group, Service, Snapshot, Worktree, Worktrees } from '../types'

const PANE = 'services'
const TREES = 'worktrees'
const LOG = 'log'
const POLL_MS = 10_000
const EMPTY: Snapshot = { current: null, groups: [] }

const snapshot = atom({ plugin: 'bello', key: 'snapshot' } as const, EMPTY)
const stopping = atom({ plugin: 'bello', key: 'stopping' } as const, [])
const error = atom({ plugin: 'bello', key: 'error' } as const, '')

const waiting = atom({ plugin: 'bello', key: 'waiting' } as const, null)
const dismissed = atom({ plugin: 'bello', key: 'dismissed' } as const, '')
const worktrees = atom({ plugin: 'bello', key: 'worktrees' } as const, null)
const isChecking = atom({ plugin: 'bello', key: 'isChecking' } as const, false)
const confirming = atom({ plugin: 'bello', key: 'confirming' } as const, '')
const removing = atom({ plugin: 'bello', key: 'removing' } as const, [])
const worktreeError = atom({ plugin: 'bello', key: 'worktreeError' } as const, '')

const adopting = atom({ plugin: 'bello', key: 'adopting' } as const, '')
const adoption = atom({ plugin: 'bello', key: 'adoption' } as const, null)
const apps = atom({ plugin: 'bello', key: 'apps' } as const, [])
const working = atom({ plugin: 'bello', key: 'working' } as const, {})
const resetting = atom({ plugin: 'bello', key: 'resetting' } as const, '')
const appError = atom({ plugin: 'bello', key: 'appError' } as const, '')
const log = atom({ plugin: 'bello', key: 'log' } as const, null)

const python = async ($: EngineInterface, file: string, args: string[], timeoutMs: number) => {
  const env = await $.process.hookEnv()
  const ran = await $.process.run(
    ['python3', `${env.CLAUDE_PLUGIN_ROOT}/scripts/${file}`, ...args],
    { env, timeoutMs },
  )
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim().split('\n').pop())

  return JSON.parse(ran.stdout)
}
const script = ($: EngineInterface, ...args: string[]) => python($, 'services.py', args, 120_000)
const tree = ($: EngineInterface, args: string[]) => python($, 'worktrees.py', args, 600_000)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^error: /, '')

const refresh = async ($: EngineInterface) => {
  try {
    const next: Snapshot = await script($, 'list')
    const before = await read($, snapshot)
    // Write only a change: each write redraws the strip and the panel.
    if (JSON.stringify(before) !== JSON.stringify(next)) await update($, snapshot, () => next)
    if ((await read($, error)) !== '') await update($, error, () => '')
  } catch (e) {
    const text = `Can't check services: ${e instanceof Error ? e.message : e}`
    await update($, error, () => text)
  }
}

// The project bello is set up in; undefined until the first look.
let project: { main: string; base: string } | null | undefined

const checkWaiting = async ($: EngineInterface) => {
  try {
    const found = await tree($, ['pending'])
    project = found.project ?? null
    const next: Allow | null = found.allow ?? null
    const now: App[] = found.apps ?? []
    if (JSON.stringify(await read($, apps)) !== JSON.stringify(now)) await update($, apps, () => now)
    if ((await read($, waiting))?.digest !== next?.digest) await update($, waiting, () => next)
  } catch {
    // /worktrees reports what is wrong with a project; the strip only asks.
  }
}

const guidance = (main: string, base: string) => `# bello worktrees

This project is set up for bello: each feature gets its own git worktree, with its own ports, services and dependencies. The main checkout is ${JSON.stringify(main)} and its base branch is ${base}.

- When the user asks for a feature or a fix and the session is in the main checkout on ${base}, ask one question before the first edit, with AskUserQuestion if you have it: work in a new worktree (recommended), or here. For a worktree, use the bello:start-feature skill.
- Ask once for each piece of work. Don't ask if the user already said where to work, if the session is already in a worktree, or for a question, a small edit to docs or settings, or bello's own setup.
- Never copy the project to a scratch folder to install its dependencies, build it or test it. A worktree is the place for that. If the user chose to work in the main checkout and its dependencies are out of date, ask before updating them there.
- Subagents: work where you were told to, and don't ask.`

const poll = async ($: EngineInterface) => {
  await refresh($)
  await checkWaiting($)
}

const stop = async ($: EngineInterface, group: Group) => {
  if ((await read($, stopping)).includes(group.key)) return
  await update($, stopping, keys => [...keys, group.key])
  try {
    const { stopped, failed } = await script($, 'stop', group.key)
    $.ui.toast(
      failed.length > 0
        ? `Still running: ${failed.join(', ')}`
        : `Stopped ${stopped} service${stopped === 1 ? '' : 's'} of ${group.title}`,
    )
  } catch (e) {
    $.ui.toast(`Stop failed: ${e instanceof Error ? e.message : e}`)
  } finally {
    await update($, stopping, keys => keys.filter(key => key !== group.key))
    await refresh($)
  }
}

const nameOf = (path: string) => path.split('/').pop() ?? path

const act = async ($: EngineInterface, app: App, command: 'serve' | 'stop' | 'reset', label: string) => {
  if ((await read($, working))[app.path]) return
  await update($, working, all => ({ ...all, [app.path]: label }))
  await update($, resetting, () => '')
  await update($, appError, () => '')
  try {
    const { state } = await tree($, [command, app.path])
    const done = { running: 'is running', starting: 'is still starting', stopped: 'is stopped' }[state as string]
    $.ui.toast(`${nameOf(app.path)} ${command === 'reset' ? 'has fresh data and ' : ''}${done}`)
  } catch (e) {
    await update($, appError, () => `${nameOf(app.path)}: ${visible(message(e))}`)
    $.ui.toast(`${nameOf(app.path)}: ${visible(message(e))}`)
  } finally {
    await update($, working, ({ [app.path]: _, ...rest }) => rest)
    await poll($)
  }
}

const showLog = async ($: EngineInterface, app: App) => {
  const title = nameOf(app.path)
  try {
    const { lines } = await tree($, ['log', app.path])
    await update($, log, () => ({ title, lines }))
  } catch (e) {
    await update($, log, () => ({ title, lines: [message(e)] }))
  }
  await $.ui.open({ id: LOG, title: `Log of ${title}`, focus: true, closeOnEscape: true })
}

// Local answers first, then the slower ones that need the network.
const checkWorktrees = async ($: EngineInterface) => {
  if (await read($, isChecking)) return
  await update($, isChecking, () => true)
  try {
    for (const args of [['list'], ['list', '--online']]) {
      const next: Worktrees = await tree($, args)
      await update($, worktrees, () => next)
    }
  } catch (e) {
    await update($, worktreeError, () => `Can't check worktrees: ${message(e)}`)
  } finally {
    await update($, isChecking, () => false)
  }
}

const openWorktrees = async ($: EngineInterface) => {
  await update($, confirming, () => '')
  await update($, adoption, () => null)
  await update($, worktreeError, () => '')
  await $.ui.open({ id: TREES, title: 'Worktrees' })
  void checkWorktrees($)
}

const allow = async ($: EngineInterface, asked: Allow) => {
  try {
    // The digest goes along, so settings that changed since they were drawn are refused.
    await tree($, ['trust', asked.digest])
    await update($, worktreeError, () => '')
    $.ui.toast(`bello may now run the commands of ${asked.repo}`)
  } catch (e) {
    await update($, worktreeError, () => message(e))
    $.ui.toast(`Not allowed: ${message(e)}`)
  }
  await checkWaiting($)
  if (await read($, worktrees)) await checkWorktrees($)
}

// Characters that don't show could hide part of a command from the person who allows it.
const visible = (text: string) =>
  text.replace(/[^\P{C}\n]/gu, char => `\\u{${char.codePointAt(0)!.toString(16)}}`)
const commandLines = (asked: Allow) => asked.commands.map(one => visible(`${one.name}: ${one.command}`))
const height = (lines: string[], columns: number) =>
  lines.flatMap(text => text.split('\n')).reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / columns)), 0)

const isSafe = (one: Worktree) => one.merged === 'yes' || one.merged === 'empty'

const cleanUp = async ($: EngineInterface, one: Worktree) => {
  if ((await read($, removing)).includes(one.path)) return
  await update($, confirming, () => '')
  await update($, worktreeError, () => '')
  await update($, removing, paths => [...paths, one.path])
  try {
    // The commit goes along, so a branch that moved since it was drawn is refused.
    const args = ['rm', one.path, '--tip', one.tip, ...(isSafe(one) ? [] : ['--unmerged'])]
    const { notes } = await tree($, args)
    $.ui.toast([`Removed ${folder(one)}`, ...notes].join(' · '))
  } catch (e) {
    await update($, worktreeError, () => `${folder(one)}: ${message(e)}`)
  } finally {
    await update($, removing, paths => paths.filter(path => path !== one.path))
    await checkWorktrees($)
    await refresh($)
  }
}

const folder = (one: Worktree) => nameOf(one.path)

// First looks, which changes nothing; the yes sends back the digest of what was shown.
const adopt = async ($: EngineInterface, one: Worktree, seen?: Adoption) => {
  if ((await read($, adopting)) !== '') return
  await update($, adopting, () => one.path)
  await update($, confirming, () => '')
  await update($, adoption, () => null)
  await update($, worktreeError, () => '')
  try {
    const answer = await tree($, ['adopt', one.path, ...(seen ? ['--seen', seen.digest] : [])])
    if (seen) $.ui.toast(`bello now looks after ${folder(one)}`)
    else await update($, adoption, () => answer as Adoption)
  } catch (e) {
    await update($, worktreeError, () => `Can't adopt ${folder(one)}: ${visible(message(e))}`)
  } finally {
    await update($, adopting, () => '')
    if (seen) {
      await checkWorktrees($)
      await poll($)
    }
  }
}

const state = (one: Worktree, base: string) => {
  const merged = {
    yes: `merged into ${base}`,
    no: 'not merged',
    empty: 'no commits yet',
    unknown: `not found in ${base}`,
  }[one.merged]
  const changes = one.changes < 0 ? "can't read changes" : `${one.changes} uncommitted`

  return [
    merged,
    one.changes !== 0 && changes,
    one.canAdopt && 'not made by bello',
    one.running > 0 && `${one.running} running`,
    ...one.ports.map(port => `:${port}`),
  ].filter(Boolean).join(' · ')
}

const consequence = (one: Worktree) =>
  [
    one.running > 0 && 'Stops its services.',
    `Deletes the folder, with ignored files such as .env${one.hasTeardown ? ', and runs "teardown", which can delete its database' : ''}.`,
    one.keepsData && `If it has a database of its own, that is left behind${one.canAdopt ? ': adopt it first to delete that too' : ''}.`,
    !isSafe(one) && 'Its work is not known to be merged; the branch is kept.',
  ].filter(Boolean).join(' ')

type Drawn = Pick<Elements['desktop'], 'Link' | 'Text'>

// One service and its ports; those a browser can open are links.
const ported = ({ Link, Text }: Drawn, one: Service) => (
  <Text key={one.id}>
    {one.name}
    {one.ports.map(port => (
      <Text key={`${port}`}>
        {' '}
        {one.web.includes(port) ? <Link href={`http://localhost:${port}`} label={`:${port}`} /> : `:${port}`}
      </Text>
    ))}
  </Text>
)

const separated = ({ Text }: Drawn, parts: JSX.Element[]) =>
  parts.map((part, i) => <Text key={`${i}`}>{i > 0 ? ' · ' : ''}{part}</Text>)

// The strip has one line, so it only counts the containers; the panel lists them.
const summary = (elements: Drawn, group: Group) => {
  const { Text } = elements
  const parts = group.services.filter(s => s.kind === 'server').map(s => ported(elements, s))
  const count = group.services.length - parts.length
  if (count > 0) parts.push(<Text key="containers">{count} container{count === 1 ? '' : 's'}</Text>)

  return separated(elements, parts)
}

const isIn = (service: Service, app: App) => `${service.folder}/`.startsWith(`${app.path}/`)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'services',
      description: 'Show the services every session has running',
    })
    await $.command.register({
      name: 'worktrees',
      description: "Show this project's worktrees and clean up the finished ones",
    })
    $.clock.every(POLL_MS, () => void poll($))
    void poll($)

    return next(e)
  })

  on('prompt.compose', async ($, e, next) => {
    if (project === undefined) await checkWaiting($)
    const composed = await next(e)
    if (!project) return composed
    const text = guidance(project.main, project.base)

    return { sections: [...composed.sections, { id: 'bello-worktrees', text, scope: 'session' }] }
  })

  on('command.run', { command: 'services' }, async $ => {
    await update($, resetting, () => '')
    await update($, appError, () => '')
    await poll($)
    await $.ui.open({ id: PANE, title: 'Services' })

    return { text: 'Services panel opened.' }
  })

  on('command.run', { command: 'worktrees' }, async $ => {
    await openWorktrees($)

    return { text: 'Worktrees panel opened.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { current, groups } = await read($, snapshot)
    const mine = groups.find(group => group.key === current)
    const others = groups.length - (mine ? 1 : 0)
    const found = await read($, waiting)
    const asked = found && found.digest !== (await read($, dismissed)) && !e.props.isWorking ? found : null
    if (e.props.hasSurvey || (groups.length === 0 && !asked)) return next(e)

    const { Box, Button, Link, Text } = $.ui.resolve(e)
    const busy = mine !== undefined && (await read($, stopping)).includes(mine.key)

    const services = groups.length > 0 && (
      <Box gap={1} justifyContent="space-between">
        <Text dimColor={!mine}>
          {mine ? <Text color="success">● </Text> : ''}
          {mine ? summary({ Link, Text }, mine) : 'Nothing running in this session'}
          {others > 0 ? <Text dimColor> · {others} other session{others === 1 ? '' : 's'} running</Text> : ''}
        </Text>
        <Box gap={1}>
          <Button key="show" label="Show all" dimColor onPress={() => void $.ui.open({ id: PANE, title: 'Services' })} />
          {mine && (
            <Button key="stop" label={busy ? 'Stopping…' : 'Stop all'} onPress={() => void stop($, mine)} />
          )}
        </Box>
      </Box>
    )
    if (!asked) return services || next(e)

    // Never offer Allow next to commands that are cut off: the panel shows them in full.
    const lines = commandLines(asked)
    const fits = height(lines, e.props.bodyColumns) + 4 <= e.props.maxRows

    return (
      <Box flexDirection="column">
        <Text bold>bello wants to run these commands for {asked.repo}:</Text>
        {fits ? lines.map(line => <Text key={line}>{line}</Text>) : <Text>Too long to show here.</Text>}
        <Box gap={1}>
          {fits ? (
            <Button key="allow" label="Allow" onPress={() => void allow($, asked)} />
          ) : (
            <Button key="read" label="Read them" onPress={() => void openWorktrees($)} />
          )}
          <Button key="later" label="Not now" dimColor onPress={() => void update($, dismissed, () => asked.digest)} />
        </Box>
        {services}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Link, Text } = $.ui.resolve(e)
    const { current, groups } = await read($, snapshot)
    const busy = await read($, stopping)
    const problem = await read($, error)
    const known = await read($, apps)
    const acting = await read($, working)
    const asked = await read($, resetting)
    const failure = await read($, appError)
    // Its server and its containers can be in two groups: the buttons go with the server.
    const groupOf = (app: App) => {
      const all = groups.filter(group => group.services.some(one => isIn(one, app)))

      return all.find(group => group.services.some(one => one.kind === 'server' && isIn(one, app))) ?? all[0]
    }
    const idle = known.filter(app => !groupOf(app))

    const buttons = (app: App) =>
      acting[app.path] ? (
        <Text dimColor>{acting[app.path]}</Text>
      ) : (
        <Box gap={1}>
          {app.state === 'failed' && (
            <Button key={`log ${app.path}`} label="Show log" dimColor onPress={() => void showLog($, app)} />
          )}
          {app.canReset && (
            <Button key={`reset ${app.path}`} label="Reset data" dimColor onPress={() => void update($, resetting, () => app.path)} />
          )}
          {app.state === 'starting' && (
            <Button key={`halt ${app.path}`} label="Stop" onPress={() => void act($, app, 'stop', 'Stopping…')} />
          )}
          {app.state === 'running' || app.state === 'starting' ? (
            <Button key={`serve ${app.path}`} label="Restart" onPress={() => void act($, app, 'serve', 'Restarting…')} />
          ) : (
            <Button key={`serve ${app.path}`} label="Start" onPress={() => void act($, app, 'serve', 'Starting…')} />
          )}
        </Box>
      )
    const details = (app: App) => (
      <Box key={`details ${app.path}`} flexDirection="column">
        {app.state === 'failed' && !acting[app.path] && (
          <Text color="error">The app stopped by itself{app.why ? `: ${app.why}` : ''}</Text>
        )}
        {app.state === 'starting' && <Text dimColor>The app is starting: no port is open yet</Text>}
        {asked === app.path && (
          <Box flexDirection="column">
            <Text color="warning">
              Stops {nameOf(app.path)}, runs "teardown", which deletes its data, then sets it up again.
            </Text>
            <Box gap={1}>
              <Button key={`unreset ${app.path}`} label="Keep" dimColor onPress={() => void update($, resetting, () => '')} />
              <Button key={`confirm ${app.path}`} label="Reset" onPress={() => void act($, app, 'reset', 'Resetting…')} />
            </Box>
          </Box>
        )}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {problem !== '' && <Text color="error">{problem}</Text>}
        {failure !== '' && <Text color="error">{failure}</Text>}
        {groups.length === 0 && <Text dimColor>No services running.</Text>}
        {groups.map(group => (
          <Box key={group.key} flexDirection="column">
            <Box gap={1} justifyContent="space-between">
              <Text bold>
                <Text color="success">● </Text>
                {group.title}
                {group.key === current ? <Text dimColor> (this session)</Text> : ''}
              </Text>
              <Button
                key={`stop ${group.key}`}
                label={busy.includes(group.key) ? 'Stopping…' : 'Stop'}
                onPress={() => void stop($, group)}
              />
            </Box>
            <Text>{separated({ Link, Text }, group.services.map(one => ported({ Link, Text }, one)))}</Text>
            <Text dimColor>
              {group.key.startsWith('folder:') ? 'No known session · ' : ''}
              {group.folders.join(', ')}
            </Text>
            {known.filter(app => groupOf(app) === group).map(app => (
              <Box key={app.path} flexDirection="column">
                <Box gap={1} justifyContent="space-between">
                  <Text dimColor>{app.branch || nameOf(app.path)}</Text>
                  {buttons(app)}
                </Box>
                {details(app)}
              </Box>
            ))}
          </Box>
        ))}
        {idle.map(app => (
          <Box key={app.path} flexDirection="column">
            <Box gap={1} justifyContent="space-between">
              <Text bold>
                <Text color={app.state === 'failed' ? 'error' : undefined} dimColor={app.state !== 'failed'}>○ </Text>
                {app.branch || nameOf(app.path)}
              </Text>
              {buttons(app)}
            </Box>
            {app.state === 'stopped' && (
              <Text dimColor>Stopped{app.ports.length > 0 ? ` · uses ${app.ports.map(port => `:${port}`).join(' ')}` : ''}</Text>
            )}
            {details(app)}
            <Text dimColor>{nameOf(app.path)}</Text>
          </Box>
        ))}
        <Box>
          <Button key="worktrees" label="Worktrees" dimColor onPress={() => void openWorktrees($)} />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: LOG }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const shown = await read($, log)

    return (
      <Box flexDirection="column">
        {!shown?.lines.length && <Text dimColor>The log is empty.</Text>}
        {shown?.lines.map((line, i) => <Text key={`${i}`}>{line}</Text>)}
        <Box marginTop={1}>
          <Button key="close" label="Close" onPress={() => void $.ui.close({ id: LOG })} />
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: TREES }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const found = await read($, worktrees)
    const checking = await read($, isChecking)
    const asked = await read($, confirming)
    const looking = await read($, adopting)
    const offer = await read($, adoption)
    const busy = await read($, removing)
    const problem = await read($, worktreeError)

    return (
      <Box flexDirection="column" gap={1}>
        <Box gap={1} justifyContent="space-between">
          <Text dimColor>
            {found?.repo ? `${found.repo}${found.behind > 0 ? ` · ${found.base} is ${found.behind} behind` : ''}` : ''}
          </Text>
          <Button key="check" label={checking ? 'Checking…' : 'Check again'} dimColor onPress={() => void checkWorktrees($)} />
        </Box>
        {problem !== '' && <Text color="error">{problem}</Text>}
        {found && found.problem !== '' && <Text color="error">{found.problem}</Text>}
        {found?.repo === null && <Text dimColor>This session is not in a git repository.</Text>}
        {found?.allow && (
          <Box flexDirection="column">
            <Text bold>This project's .bello.json wants to run:</Text>
            {commandLines(found.allow).map(line => <Text key={line}>{line}</Text>)}
            <Box>
              <Button key="allow" label="Allow" onPress={() => void allow($, found.allow!)} />
            </Box>
          </Box>
        )}
        {found?.repo && !found.isSetUp && (
          <Text>Type /bello:setup to give each worktree its own ports, services and database.</Text>
        )}
        {found?.repo && found.worktrees.length === 0 && (
          <Text dimColor>No worktrees yet. Ask Claude to start a feature, such as "start a feature for the login page".</Text>
        )}
        {found?.worktrees.map(one => (
          <Box key={one.path} flexDirection="column">
            <Box gap={1} justifyContent="space-between">
              <Text bold>
                {one.branch || folder(one)}
                {one.isCurrent ? <Text dimColor> (this session)</Text> : ''}
              </Text>
              <Box gap={1}>
                {one.canAdopt && !busy.includes(one.path) && offer?.path !== one.path && (
                  <Button
                    key={`adopt ${one.path}`}
                    label={looking === one.path ? 'Checking…' : 'Adopt'}
                    onPress={() => void adopt($, one)}
                  />
                )}
                {!one.isCurrent && one.changes === 0 && asked !== one.path && (
                  <Button
                    key={`clean ${one.path}`}
                    label={busy.includes(one.path) ? 'Cleaning up…' : 'Clean up'}
                    onPress={() => void (busy.includes(one.path) || update($, confirming, () => one.path))}
                  />
                )}
              </Box>
            </Box>
            <Text color={isSafe(one) && one.changes === 0 ? 'success' : undefined}>{state(one, found.base)}</Text>
            <Text dimColor>{one.path}</Text>
            {offer?.path === one.path && (
              <Box flexDirection="column">
                <Text color="warning">
                  {offer.teardown
                    ? 'Nothing is deleted now. Clean up and Reset data will then delete its data, with:'
                    : 'Nothing is deleted. You can then start and restart it in /services.'}
                </Text>
                {offer.teardown !== '' && <Text>  {visible(offer.teardown)}</Text>}
                {offer.volumes.length > 0 && <Text>Its Docker volumes, used by nothing else:</Text>}
                {offer.volumes.map(name => <Text key={name}>  {name}</Text>)}
                <Box gap={1}>
                  <Button key={`leave ${one.path}`} label="Not now" dimColor onPress={() => void update($, adoption, () => null)} />
                  <Button key={`take ${one.path}`} label="Adopt" onPress={() => void adopt($, one, offer)} />
                </Box>
              </Box>
            )}
            {asked === one.path && (
              <Box flexDirection="column">
                <Text color="warning">{consequence(one)}</Text>
                <Box gap={1}>
                  <Button key={`keep ${one.path}`} label="Keep" dimColor onPress={() => void update($, confirming, () => '')} />
                  <Button
                    key={`delete ${one.path}`}
                    label={isSafe(one) ? 'Delete' : 'Delete anyway'}
                    onPress={() => void cleanUp($, one)}
                  />
                </Box>
              </Box>
            )}
          </Box>
        ))}
      </Box>
    )
  })
}
