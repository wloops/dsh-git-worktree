import type { Context } from '@deepseek-ai/cordis'
import { Session } from '@deepseek-ai/dsh-session'
import { describe, expect, test, vi } from 'vitest'
import { DeferredWorktree, mountDeferredWorktree } from '../src/deferred-worktree.js'

function fixture() {
  const events: any[] = []
  const session = { id: 's', get seq() { return events.length }, eventAt: (i: number) => events[i] }
  const calls: string[] = []
  let fail = false
  const launch = new DeferredWorktree({
    supported: () => true,
    append: (_session, data) => { events.push({ type: 'plugin:git-worktree/launch', data }) },
    ensureTarget: async (_agent, onCreating) => {
      onCreating()
      calls.push('create')
      if (fail) throw new Error('disk full')
      return '/isolated'
    },
    enter: async () => { calls.push('enter') },
  })
  const agent = { id: 's', session } as any
  return { launch, agent, calls, events, fail: () => { fail = true }, recover: () => { fail = false } }
}

describe('deferred worktree execution boundary', () => {
  test('selection records intent without creating resources', () => {
    const f = fixture()
    expect(f.launch.update(f.agent, true).requested).toBe(true)
    expect(f.calls).toEqual([])
    f.launch.update(f.agent, false)
    expect(f.launch.state(f.agent).requested).toBe(false)
  })
  test('creation and directory binding precede admission and are deduplicated', async () => {
    const f = fixture()
    f.launch.update(f.agent, true)
    const signal = new AbortController().signal
    const first = f.launch.ensure(f.agent, signal)
    const second = f.launch.ensure(f.agent, signal)
    expect(f.launch.state(f.agent).phase).toBe('idle')
    await Promise.resolve()
    expect(f.launch.state(f.agent).phase).toBe('creating')
    await Promise.all([first, second])
    expect(f.calls).toEqual(['create', 'enter'])
    expect(f.launch.state(f.agent).phase).toBe('ready')
  })
  test('failure never marks ready; retry reuses intent and cannot cancel after send', async () => {
    const f = fixture()
    f.launch.update(f.agent, true)
    f.fail()
    await expect(f.launch.ensure(f.agent, new AbortController().signal)).rejects.toThrow('disk full')
    expect(f.calls).toEqual(['create'])
    expect(f.launch.state(f.agent).phase).toBe('failed')
    expect(() => f.launch.update(f.agent, false)).toThrow()
    f.recover()
    await f.launch.ensure(f.agent, new AbortController().signal)
    expect(f.calls).toEqual(['create', 'create', 'enter'])
  })
  test('cancellation during provisioning clears the creation phase without entering the directory', async () => {
    const f = fixture()
    f.launch.update(f.agent, true)
    const abort = new AbortController()
    const attempt = f.launch.ensure(f.agent, abort.signal)
    await Promise.resolve()
    expect(f.launch.state(f.agent).phase).toBe('creating')
    const reason = new Error('cancelled')
    abort.abort(reason)
    await expect(attempt).rejects.toBe(reason)
    expect(f.calls).toEqual(['create'])
    expect(f.launch.state(f.agent).phase).toBe('failed')
  })
  test('durable requested/started state survives controller reload', async () => {
    const f = fixture()
    f.launch.update(f.agent, true)
    f.events.push({ type: 'turn/start' })
    expect(() => f.launch.update(f.agent, false)).toThrow()
  })
})

type LaunchSession = Parameters<DeferredWorktree['state']>[0]['session']

// Like the newer SessionStore, a writer only accepts instances from its own module.
function sessionStore() {
  class StoreSession {
    readonly id = 'store-session'
    #events: { type: string; data: unknown }[] = []
    get seq() { return this.#events.length }
    eventAt(index: number) { return this.#events[index] }
    static appendPluginRecord = vi.fn((session: StoreSession, type: string, data: unknown) => {
      session.#events.push({ type, data })
    })
  }
  return { Session: StoreSession, appendPluginRecord: StoreSession.appendPluginRecord }
}

function storeEntry(moduleNamespace: unknown) {
  return { options: { name: '@deepseek-ai/dsh-session-store' }, moduleNamespace }
}

function mounted(session: LaunchSession = Session.create('session-launch' as never), entries: readonly unknown[] = []) {
  const callbacks: Record<string, Function> = {}
  const calls: string[] = []
  let cwd = '/local'
  let failing = false
  const inbox = { nextTurn: [] as { id: string }[], nextStep: [], remove() {} }
  const agent = { id: session.id, session, inbox,
    runMaintenance: (task: (signal: AbortSignal) => Promise<void>) => task(new AbortController().signal),
  }
  const ctx = {
    get: (name: string) => name === 'loader' ? { entries: () => entries } : name === 'workingDirectory' ? {
      get: () => cwd,
      set: async (_agent: unknown, root: string) => { calls.push('enter'); cwd = root; return root },
    } : undefined,
    on: (name: string, callback: Function) => { callbacks[name] = callback }, effect() {},
  } as unknown as Context
  const controller = mountDeferredWorktree(ctx, async (_agent, onCreating) => {
    if (cwd === '/managed') return cwd
    onCreating()
    calls.push('create')
    if (failing) throw new Error('unavailable')
    return '/managed'
  })
  return { controller, callbacks, calls, agent, ctx, cwd: () => cwd, fail: () => { failing = true }, recover: () => { failing = false } }
}

test('real Session records replay into a new launch controller', () => {
  const f = mounted()
  f.controller.update(f.agent, true)
  const restored = mountDeferredWorktree(f.ctx, async () => '/managed')
  expect(restored.state(f.agent)).toMatchObject({ requested: true, locked: false })
})

test('pre-step holds the original message on failure until retry then admits it in isolation', async () => {
  const f = mounted()
  f.controller.update(f.agent, true)
  f.fail()
  let admitted = false
  const message = { id: 'original', content: [{ type: 'text', text: 'native attachment and text' }] }
  const next = async () => { admitted = true; return { kind: 'enter', messages: [message] } }
  const step = f.callbacks['agent/pre-step']!({ agent: f.agent, signal: new AbortController().signal }, next)
  await new Promise(resolve => setTimeout(resolve, 5))
  expect(admitted).toBe(false)
  expect(f.controller.state(f.agent).phase).toBe('failed')
  f.recover()
  f.controller.retry(f.agent)
  expect(await step).toEqual({ kind: 'enter', messages: [message] })
  expect(f.calls).toEqual(['create', 'create', 'enter'])
})

test('inbox maintenance claims idle synchronously before asynchronous creation', async () => {
  const f = mounted()
  f.controller.update(f.agent, true)
  let held = false
  let task: Promise<void> | undefined
  f.agent.runMaintenance = (body: (signal: AbortSignal) => Promise<void>) => {
    held = true
    task = body(new AbortController().signal)
    return task
  }
  const message = { id: 'first-send' }
  f.agent.inbox.nextTurn.push(message)
  f.callbacks['agent/inbox/inserted']!({ agent: f.agent, message })
  expect(held).toBe(true)
  expect(f.calls).toEqual([])
  expect(() => f.controller.update(f.agent, false)).toThrow()
  await task
  expect(f.calls).toEqual(['create', 'enter'])
})

test('the active SessionStore owns first-send intent and isolates the original queued message', async () => {
  const foreign = sessionStore()
  const runtime = sessionStore()
  const session = new runtime.Session()
  const entries = [storeEntry(foreign), storeEntry(runtime)]
  const f = mounted(session, entries)
  expect(f.controller.state(f.agent).supported).toBe(true)
  expect(f.controller.update(f.agent, true)).toMatchObject({ requested: true, locked: false })
  const restored = mounted(session, entries)
  expect(restored.controller.state(restored.agent)).toMatchObject({ requested: true, locked: false })
  expect(foreign.appendPluginRecord).not.toHaveBeenCalled()
  expect(runtime.appendPluginRecord).toHaveBeenCalledTimes(1)
  expect(runtime.appendPluginRecord).toHaveBeenCalledWith(session, 'plugin:git-worktree/launch', { requested: true, started: false })

  const maintenance = vi.spyOn(f.agent, 'runMaintenance')
  const inserted = (message: { id: string }) => f.callbacks['agent/inbox/inserted']!({ agent: f.agent, message })
  inserted({ id: 'internal-notice' })
  expect(maintenance).not.toHaveBeenCalled()
  expect(f.calls).toEqual([])

  const message = { id: 'native-send', content: [{ type: 'text', text: 'run here' }] }
  f.agent.inbox.nextTurn.push(message)
  f.fail()
  inserted(message)
  expect(maintenance).toHaveBeenCalledTimes(1)
  expect(f.calls).toEqual([])
  expect(f.controller.state(f.agent).locked).toBe(true)
  const hold = maintenance.mock.results[0]!.value
  await vi.waitFor(() => expect(f.controller.state(f.agent).phase).toBe('failed'))
  expect(f.cwd()).toBe('/local')
  expect(f.agent.inbox.nextTurn[0]).toBe(message)

  f.recover()
  f.controller.retry(f.agent)
  await hold
  const next = vi.fn(async () => {
    expect(f.cwd()).toBe('/managed')
    expect(f.agent.session).toBe(session)
    return { kind: 'enter', messages: [message] }
  })
  const decision = await f.callbacks['agent/pre-step']!({ agent: f.agent, signal: new AbortController().signal }, next)
  expect(next).toHaveBeenCalledTimes(1)
  expect(decision.messages[0]).toBe(message)
  expect(f.calls).toEqual(['create', 'create', 'enter'])
})

test('a writer from a different SessionStore does not advertise the capability', () => {
  const runtime = sessionStore()
  const f = mounted(new runtime.Session(), [storeEntry(sessionStore())])
  expect(f.controller.state(f.agent).supported).toBe(false)
  expect(() => f.controller.update(f.agent, true)).toThrow()
  expect(runtime.appendPluginRecord).not.toHaveBeenCalled()
})
