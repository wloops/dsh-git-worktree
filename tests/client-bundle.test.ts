// @vitest-environment jsdom

import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createWorktreeConsoleAdapterFixture } from './support/worktree-console.js'
import { loadOfficialBrowserClient } from './support/official-client.js'

interface ClientHandoff {
  id: string
  factory(require: (specifier: string) => unknown): { apply(ctx: Context): Promise<void>; inject: string[] }
}

function executeBundle(): ClientHandoff {
  let handoff: ClientHandoff | undefined
  new Function('window', readFileSync(resolve('lib/client.js'), 'utf8'))({
    __ModuleLoader__: { load(value: ClientHandoff) {
      expect(handoff).toBeUndefined()
      handoff = value
    } },
  })
  if (handoff === undefined) throw new Error('bundle did not register a ModuleLoader handoff')
  return handoff
}

function platformRequire(specifier: string): unknown {
  if (specifier === '@deepseek-ai/dsh-client-ui-primitives') {
    // Only stub external host UI primitives; never supply a Browser factory.
    const names = [...readFileSync('lib/client.js', 'utf8').matchAll(/_deepseek_ai_dsh_client_ui_primitives\.([A-Za-z0-9_]+)/g)].map(match => match[1])
    return Object.fromEntries(names.map(name => [name,
      name === 'relativeTime' ? () => ({ unit: 'second', value: 1 })
        : name === 'Tooltip' || name === 'HoverCardGroup' || name === 'AnimatedRows' ? ({ children }: any) => children
          : name === 'useRowDragPreview' ? () => ({ start() {}, clear() {} })
            : name === 'HoverCard' ? ({ anchor }: any) => anchor
              : name.startsWith('Icon') ? () => createElement('i', { 'data-icon': name })
                : () => null,
    ]))
  }
  return createRequire(import.meta.url)(specifier)
}

afterEach(() => vi.unstubAllGlobals())

describe('built plugin-owned Workspace Browser artifact', () => {
  test('inlines the derived workspace renderer but has no Host flavor selector', () => {
    const source = readFileSync('lib/client.js', 'utf8')
    const required = [...new Set([...source.matchAll(/require\(["']([^"']+)["']\)/gu)].map(match => match[1]))]
    const allowed = ['react', 'react/jsx-runtime', '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives']
    expect(required.filter(name => !allowed.includes(name))).toEqual([])
    expect(source).not.toContain('virtual:dsh-official-workspace-client')
    expect(source).not.toContain('workspaceClientFlavor')
    expect(source).toContain('data-managed-worktree')
    expect(source).not.toContain('workspaceClientFlavorForSource')
  })

  test('publishes one package handoff and requires no picker or embedded UI provider', () => {
    const handoff = executeBundle()
    expect(handoff.id).toBe('dsh-git-worktree')
    const client = handoff.factory(platformRequire)
    expect(client.apply).toBeTypeOf('function')
    expect(client.inject).toEqual(expect.arrayContaining(['remote', 'slots']))
    expect(client.inject).not.toContain('remote.directoryPicker')
    expect(client.inject).not.toContain('conversation')
    expect(client.inject).not.toContain('connection')
  })

  test.each([
    { label: 'named', identity: { module: '@deepseek-ai/dsh-client-ui-workspace' } },
    { label: 'anonymous', identity: { registrant: 'root' } },
  ])('mounts with a $label stock sidebar and leaves official navigation intact on disposal', async ({ identity }) => {
    const client = executeBundle().factory(platformRequire)
    const gateway = loadOfficialBrowserClient('@deepseek-ai/dsh-api-gateway')
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    const fixture = createWorktreeConsoleAdapterFixture()
    const call = vi.fn(async (_url: string, method: string) => ({
      ok: true,
      value: method === 'gitWorktree/sidebarTopology'
        ? await fixture.adapter.sidebarTopology()
        : await fixture.adapter.current({ sessionId: 'agent-1' }),
    }))
    ctx.provide('connection', {
      rpc: { call }, registerGenerationSource: () => () => {}, start: () => ({ stop() {} }),
    } as never)
    await ctx.plugin({ inject: gateway.inject, apply: gateway.apply })
    const registrations = new Map<object, unknown>()
    const register = vi.fn((descriptor: object, Component: unknown) => {
      registrations.set(descriptor, Component)
      return () => { registrations.delete(descriptor) }
    })
    const nativeDescriptor = { name: 'sidebar.workspaces', priority: 0 }
    const renderNativeSidebar = () => null
    const nativeEntry = { ...identity, component: renderNativeSidebar, options: { priority: 0 },
      inject: () => ({ hooks: {} }), store: {}, locale: 'workspace', children: { 'sidebar.workspaces.directoryFlow': {} } }
    const unrelatedEntry = { ...nativeEntry, store: {}, children: { 'third-party.directoryFlow': {} } }
    const pin = { ...identity, component: () => null, options: { id: 'pin' }, inject: () => ({ hooks: {} }), locale: 'workspace' }
    const extra = { ...pin, options: { id: 'unrelated' } }
    registrations.set(nativeDescriptor, renderNativeSidebar)
    class SlotsFixture extends Service {
      constructor() { super(ctx, 'slots') }
      inject(name: string, callback: () => () => void) { return this.ctx.effect(callback, name) }
      register(descriptor: object, component: unknown) { return register(descriptor, component) }
      provideRoot() {}
      entries(name: string) { return name === 'sidebar.workspaces' ? [unrelatedEntry, nativeEntry] : [] }
      entriesOfSlot(name: string) { return name === 'sidebar.workspaces.session.row.action' ? [pin, extra] : [] }
      subscribe() { return () => {} }
    }
    new SlotsFixture()
    const source = <T,>(value: T) => ({ getSnapshot: () => value, subscribe: () => () => {} })
    ctx.provide('workspaces', { list: source({ items: [], archivedSessionIds: [], phase: 'ready' }) } as never)
    ctx.provide('sessions', { list: source({ ids: [], byId: {}, phase: 'ready' }), searchResultLimit: 100 } as never)
    ctx.provide('locale', { register: vi.fn(() => () => {}), bind: () => () => '' } as never)
    ctx.provide('contextMenus', { active: source(null), register: () => () => {}, resolve: vi.fn() } as never)
    ctx.provide('layout', { beginNavigation: () => new AbortController().signal } as never)
    ctx.provide('shortcuts', { register: () => () => {} } as never)
    ctx.provide('remoteAccess', { isOwner: source(true), has: () => true } as never)
    const officialNavigation = { openWorkspace: vi.fn(), openSession: vi.fn(), startSession: vi.fn() }
    ctx.provide('uiWorkspace', officialNavigation as never)
    const officialStyle = document.createElement('style')
    officialStyle.dataset.plugin = '@deepseek-ai/dsh-client-ui-workspace'
    document.head.appendChild(officialStyle)
    const fiber = ctx.plugin({ inject: client.inject, apply: client.apply })
    try {
      await fiber
      await vi.waitFor(() => expect(register).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'sidebar.workspaces', priority: -1, store: nativeEntry.store }), expect.any(Function),
      ))
      expect(ctx.get('uiWorkspace')).toBe(officialNavigation)
      const descriptors = register.mock.calls.map(([descriptor]) => descriptor)
      expect(descriptors.filter((descriptor: any) => descriptor.name === 'sidebar.workspaces')).toHaveLength(1)
      expect(register).toHaveBeenCalledWith(expect.objectContaining({ name: 'worktree.sidebar.quickActions', id: 'pin' }), pin.component)
      expect(descriptors).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: 'unrelated' })]))
      expect(descriptors).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'conversation.hero.workspace' }),
      ]))
      expect(ctx.get('worktreeConsole')).toBeDefined()
      await fiber.dispose()
      expect(ctx.get('uiWorkspace')).toBe(officialNavigation)
      expect(officialStyle.isConnected).toBe(true)
      expect([...registrations]).toEqual([[nativeDescriptor, renderNativeSidebar]])
    } finally {
      if (fiber.uid !== null) await fiber.dispose()
      officialStyle.remove()
      await ctx.fiber.dispose()
    }
  })
})
