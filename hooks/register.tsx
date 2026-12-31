import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Group, Snapshot } from '../types'

const PANE = 'services'
const POLL_MS = 10_000
const EMPTY: Snapshot = { current: null, groups: [] }

const snapshot = atom({ plugin: 'bello', key: 'snapshot' } as const, EMPTY)
const stopping = atom({ plugin: 'bello', key: 'stopping' } as const, [])
const error = atom({ plugin: 'bello', key: 'error' } as const, '')

const script = async ($: EngineInterface, ...args: string[]) => {
  const env = await $.process.hookEnv()
  const ran = await $.process.run(
    ['python3', `${env.CLAUDE_PLUGIN_ROOT}/scripts/services.py`, ...args],
    { env, timeoutMs: 120_000 },
  )
  if (ran.exitCode !== 0) throw new Error(ran.stderr.trim().split('\n').pop())

  return JSON.parse(ran.stdout)
}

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

const summary = (group: Group) => {
  const servers = group.services
    .filter(s => s.kind === 'server')
    .map(s => `${s.name} ${s.ports.map(port => `:${port}`).join(' ')}`)
  const count = group.services.length - servers.length
  if (count > 0) servers.push(`${count} container${count === 1 ? '' : 's'}`)

  return servers.join(' · ')
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'services',
      description: 'Show the services every session has running',
    })
    $.clock.every(POLL_MS, () => void refresh($))
    void refresh($)

    return next(e)
  })

  on('command.run', { command: 'services' }, async $ => {
    await refresh($)
    await $.ui.open({ id: PANE, title: 'Services' })

    return { text: 'Services panel opened.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { current, groups } = await read($, snapshot)
    const mine = groups.find(group => group.key === current)
    const others = groups.length - (mine ? 1 : 0)
    if (e.props.hasSurvey || groups.length === 0) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const busy = mine !== undefined && (await read($, stopping)).includes(mine.key)

    return (
      <Box gap={1} justifyContent="space-between">
        <Text dimColor={!mine}>
          {mine ? <Text color="success">● </Text> : ''}
          {mine ? summary(mine) : 'Nothing running in this session'}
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
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const { current, groups } = await read($, snapshot)
    const busy = await read($, stopping)
    const problem = await read($, error)

    return (
      <Box flexDirection="column" gap={1}>
        {problem !== '' && <Text color="error">{problem}</Text>}
        {groups.length === 0 && <Text dimColor>No services running.</Text>}
        {groups.map(group => (
          <Box key={group.key} gap={1} justifyContent="space-between">
            <Box flexDirection="column">
              <Text bold>
                <Text color="success">● </Text>
                {group.title}
                {group.key === current ? <Text dimColor> (this session)</Text> : ''}
              </Text>
              <Text>{summary(group)}</Text>
              <Text dimColor>
                {group.key.startsWith('folder:') ? 'No known session · ' : ''}
                {group.folders.join(', ')}
              </Text>
            </Box>
            <Button
              key={`stop ${group.key}`}
              label={busy.includes(group.key) ? 'Stopping…' : 'Stop'}
              onPress={() => void stop($, group)}
            />
          </Box>
        ))}
      </Box>
    )
  })
}
