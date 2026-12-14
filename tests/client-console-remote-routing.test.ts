import { beforeEach, describe, expect, test, vi } from 'vitest'

const spies = vi.hoisted(() => ({ register: vi.fn(), applyTools: vi.fn(), topology: vi.fn() }))
vi.mock('../src/client/index.js', () => ({ apply: spies.applyTools, inject: ['conversation'] }))
vi.mock('../src/client/workspace-sidebar/index.js', () => ({ registerManagedWorkspaceSidebar: spies.register }))
vi.mock('../src/client/console-remote/adapter.js', () => ({
  createWorktreeConsoleRemoteAdapter: () => ({ sidebarTopology: spies.topology }),
}))

import { apply } from '../src/client/console-remote/index.js'

type ClientContext = Parameters<typeof apply>[0]
function fixture(remote: unknown = {}) {
  const disposeRemote = vi.fn()
  const sidebar = {}
  const tools = {}
  const ctx = {
    remote: { $mount: vi.fn(async () => disposeRemote) },
    effect: vi.fn((_install: () => () => void) => {}),
    provide: vi.fn(),
    inject: vi.fn((_deps: string[], callback: (child: unknown) => void) => {
      callback(_deps.includes('workspaces') ? sidebar : tools)
    }),
    get: vi.fn((key: string) => key === 'remote.gitWorktree' ? remote : undefined),
  }
  return { ctx, runtime: ctx as unknown as ClientContext, sidebar, tools, disposeRemote }
}

beforeEach(() => vi.clearAllMocks())

describe('Workspace sidebar client routing', () => {
  test('uses the same public service dependencies without consulting Host topology or displacing official navigation', async () => {
    const { ctx, runtime, sidebar, tools, disposeRemote } = fixture()
    await apply(runtime)
    expect(ctx.remote.$mount).toHaveBeenCalledOnce()
    expect(ctx.effect.mock.calls[0]?.[0]()).toBe(disposeRemote)
    expect(ctx.inject.mock.calls.map(([deps]) => deps)).toEqual([
      ['workspaces', 'sessions', 'uiWorkspace', 'locale', 'contextMenus'], ['conversation', 'uiWorkspace'],
    ])
    const adapter = expect.objectContaining({ sidebarTopology: spies.topology })
    expect(ctx.provide.mock.calls).toEqual([['worktreeConsole', adapter]])
    expect(spies.register.mock.calls).toEqual([[sidebar, adapter]])
    expect(spies.applyTools.mock.calls).toEqual([[tools, adapter]])
    expect(spies.topology).not.toHaveBeenCalled()
  })

  test('a failed Remote mount does not install either client contribution', async () => {
    const { ctx, runtime } = fixture()
    ctx.remote.$mount.mockRejectedValueOnce(new Error('transport setup failed'))
    await expect(apply(runtime)).rejects.toThrow('transport setup failed')
    expect(ctx.inject).not.toHaveBeenCalled()
    expect(spies.register).not.toHaveBeenCalled()
  })
})
