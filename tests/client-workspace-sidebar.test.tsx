// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { useState, type ComponentProps, type ReactNode } from 'react'
import { ClientI18nProvider } from '../src/client/i18n.js'
import { ManagedOfficialWorkspaceBrowser, projectWorkspaceOrderActions, registerManagedWorkspaceSidebar } from '../src/client/workspace-sidebar/index.js'
import { WORKTREE_REVIEW_REFRESH_EVENT } from '../src/client/review-console/status-events.js'
import { createWorktreeConsoleAdapterFixture } from './support/worktree-console.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', async () => {
  const { readV022Rc3WorkspaceClient } = await import('../scripts/workspace-sidebar-upstream-022-rc3.mjs')
  const names = [...new Set([...readV022Rc3WorkspaceClient().matchAll(/_deepseek_ai_dsh_client_ui_primitives\.([\w]+)/gu)].map(m => m[1]!))]
  return Object.fromEntries(names.map(name => [name,
    name === 'relativeTime' ? () => ({ unit: 'minute', value: 2 })
      : name === 'useRowDragPreview' ? () => ({ start() {}, clear() {} })
        : name === 'HoverCard' ? ({ anchor }: { anchor: ReactNode }) => anchor
          : ['Tooltip', 'HoverCardGroup', 'AnimatedRows'].includes(name) ? ({ children }: { children: ReactNode }) => children
            : name.startsWith('Icon') ? () => <i data-icon={name} /> : () => null,
  ]))
})

const BROWSER = 'sidebar.workspaces'
const DIRECTORY = 'sidebar.workspaces.directoryFlow'
const moduleName = '@deepseek-ai/dsh-client-ui-workspace'
const topology = { projects: [{
  project: { id: 'main', name: 'Main' },
  memberships: { workspaceIds: ['managed-root'], sessionIds: ['owner'] },
  displayMemberships: { workspaceIds: ['manual-root'], sessionIds: ['manual'] },
  tasks: [{ checkoutId: 'checkout', ownerSessionId: 'owner', sourceSessionId: 'local', iteration: 1,
    revision: 1, phase: 'ready' as const, state: 'ready_for_review' as const }],
}] }
const select = <T,>(value: T) => (read: (state: T) => unknown) => read(value)
const createdAt = new Date(0).toISOString()
const workspaces = { items: [
  { workspaceId: 'main', title: 'Main', path: '/repo', createdAt, sessionIds: ['local', 'blank'] },
  { workspaceId: 'manual-root', title: 'Manual checkout', path: '/manual', createdAt, sessionIds: ['manual'] },
  { workspaceId: 'managed-root', title: 'Managed checkout', path: '/managed', createdAt, sessionIds: ['owner'] },
], archivedSessionIds: [], pinnedSessionIds: [], phase: 'ready', state: 'idle' }
const ids = ['local', 'manual', 'owner', 'blank']
const sessions = { ids, phase: 'ready', projectionsBySession: {}, byId: Object.fromEntries(ids.map((id, index) => [id, {
  id, title: `Session ${id}`, displayTitle: `Session ${id}`, cwd: `/${id}`, blank: id === 'blank',
  running: false, updatedAt: Date.now() - (index + 1) * 120_000, origin: 'user', retainedBy: { mainView: id === 'blank' ? 1 : 0 },
}])) }
const actions = () => ({ retainAccountKeys: vi.fn(), setGroupExpanded: vi.fn(), setOrderBy: vi.fn(), syncSessionOrders: vi.fn(), setSessionOrder: vi.fn() })

function fixture() {
  const sidebarTopology = vi.fn(async () => ({ ok: true as const, value: topology }))
  const adapter = { ...createWorktreeConsoleAdapterFixture().adapter, sidebarTopology }
  const open = vi.fn()
  const getTriggerProps = vi.fn(() => ({}))
  const renderFactorySlot = vi.fn(() => null)
  const renderSlot = vi.fn(() => null)
  const props = {
    adapter, originalDirectory: true, wide: true, expandSidebar: vi.fn(),
    useWorkspaces: select(workspaces), useSessions: select(sessions),
    useStore: select({ groupBy: 'workspace', orderBy: 'manual', groupExpansion: { main: true, 'manual-root': true, 'managed-root': true }, sessionOrderByAccount: {} }),
    usePanelInfo: select({ activePanelId: null }), useSessionStatus: select(new Map()),
    useSessionAccess: () => true, useWorkspaceAccess: () => true, useRemoteAccess: () => true,
    useSectionScroller: () => ({ bindScrollerRef() {} }), useContextMenuTarget: select(null), useContextMenu: () => ({ getTriggerProps }),
    useWorkspaceActionRequest: select(null), useDirectoryFlow: select(true), useHostInfo: select({ home: '/home' }),
    useShortcuts: select([]), useWorkspaceShortcuts: select({ searchRequest: 0, addRequested: false }),
    open, startSession: vi.fn(), actions: actions(), renderSlot, renderFactorySlot, t: (key: string) => key,
  } as unknown as ComponentProps<typeof ManagedOfficialWorkspaceBrowser>
  return { adapter, sidebarTopology, props, open, getTriggerProps, renderFactorySlot, renderSlot }
}
function mount(f: ReturnType<typeof fixture>) {
  return render(<ClientI18nProvider language="en"><ManagedOfficialWorkspaceBrowser {...f.props} /></ClientI18nProvider>)
}

afterEach(cleanup)

describe('actual previous Workspace Browser', () => {
  test('uses upstream rows and timestamps while projecting intact Session IDs into one project', async () => {
    const f = fixture()
    const view = mount(f)
    await waitFor(() => expect(view.container.querySelectorAll('[data-row-key^="workspace:"]')).toHaveLength(1))
    const row = (id: string) => view.container.querySelector(`[data-row-key="session:${id}"]`)! as HTMLElement
    expect(row('local').className).toMatch(/_sessionRow/)
    expect(row('local').querySelector('[class$="_timestamp"]')).not.toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(row('local').parentElement).toBe(row('manual').parentElement)
    expect(row('local').parentElement).toBe(row('owner').parentElement)
    expect(row('owner').querySelector('.dsh-git-worktree-sidebar-badge')?.getAttribute('data-worktree-state')).toBe('ready_for_review')
    expect(row('manual').getAttribute('data-managed-worktree')).toBeNull()
    expect(row('manual').draggable).toBe(false)
    expect(row('owner').draggable).toBe(false)
    expect(row('blank').getAttribute('aria-selected')).toBe('true')
    expect(workspaces.items[1]?.sessionIds).toEqual(['manual'])
    fireEvent.click(row('manual'))
    expect(f.open).toHaveBeenCalledWith('manual')
    expect(f.getTriggerProps).toHaveBeenCalledWith(expect.objectContaining({ kind: 'git-worktree.sidebar-session', value: expect.objectContaining({ sessionId: 'owner' }) }), expect.anything())
  })

  test('restores grouping after a failed topology request without leaving the previous renderer', async () => {
    const f = fixture()
    f.sidebarTopology.mockRejectedValueOnce(new Error('offline'))
    const view = mount(f)
    await waitFor(() => expect(f.sidebarTopology).toHaveBeenCalledOnce())
    expect(view.container.querySelector('[data-row-key="workspace:manual-root"]')).not.toBeNull()
    const list = view.container.querySelector('[class$="_treeNav"]')
    act(() => window.dispatchEvent(new Event(WORKTREE_REVIEW_REFRESH_EVENT)))
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    expect(view.container.querySelector('[class$="_treeNav"]')).toBe(list)
  })

  test('retains real account keys without repeating the write when retention updates the shared view store', async () => {
    const f = fixture()
    const state = { groupBy: 'workspace', orderBy: 'manual', groupExpansion: { main: true }, sessionOrderByAccount: {} }
    let update!: (value: Record<string, string[]>) => void
    const retainAccountKeys = vi.fn((_keys: readonly string[]) => {
      if (retainAccountKeys.mock.calls.length <= 8) update({})
    })
    const sharedActions = { ...f.props.actions, retainAccountKeys }
    function HostStore() {
      const [saved, setSaved] = useState<Record<string, string[]>>({})
      update = setSaved
      return <ManagedOfficialWorkspaceBrowser {...f.props} actions={sharedActions}
        useStore={select({ ...state, sessionOrderByAccount: saved }) as typeof f.props.useStore} />
    }
    render(<ClientI18nProvider language="en"><HostStore /></ClientI18nProvider>)
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    expect(retainAccountKeys).toHaveBeenCalledTimes(2)
    expect(retainAccountKeys.mock.lastCall?.[0]).toEqual(expect.arrayContaining(['main', 'manual-root', 'managed-root']))
    const count = retainAccountKeys.mock.calls.length
    act(() => update({ main: ['local'] }))
    expect(retainAccountKeys).toHaveBeenCalledTimes(count)
  })

  test('never writes a projected order into a different real workspace', () => {
    const native = actions()
    const order = projectWorkspaceOrderActions(native, workspaces.items as never, { 'manual-root': ['manual'], 'managed-root': ['owner'] })
    order.setSessionOrder('main', ['owner', 'local', 'manual'], { main: ['owner', 'local', 'manual'] })
    expect(native.setSessionOrder).toHaveBeenCalledWith('main', ['local'], { main: ['local'], 'manual-root': ['manual'], 'managed-root': ['owner'] })
  })
})

describe('slot and action bridge', () => {
  test('keeps official slots and registers the picker only in its own child seat; managed menu forwards only authorized actions', async () => {
    const { adapter } = fixture()
    const target = { kind: 'git-worktree.sidebar-session', value: { sessionId: 'owner' } }
    const active = { getSnapshot: () => target, subscribe: () => () => {} }
    const menu = {
      resolve: vi.fn(), register: vi.fn(() => vi.fn()), active,
    }
    const selectAction = vi.fn()
    const disposeAction = vi.fn()
    menu.resolve.mockReturnValue({ ready: Promise.resolve(), source: { getSnapshot: () => [
      { id: 'session.pin/pin', label: 'Pin' }, { id: 'session.fork/fork', label: 'Fork' },
    ] }, select: selectAction, dispose: disposeAction })
    const stockStore = {}
    const stock = { component: () => null, registrant: moduleName, options: {}, store: stockStore, locale: 'workspace',
      inject: () => ({ hooks: {}, custom: 'kept' }), children: { [DIRECTORY]: {} } }
    const picker = { component: () => null, options: {} }
    const deregister = vi.fn()
    const register = vi.fn(() => deregister)
    const cleanup: (() => void)[] = []
    const ctx = { effect: (fn: () => () => void) => cleanup.push(fn()), logger: console,
      get: (name: string) => name === 'contextMenus' ? menu : undefined,
      slots: { inject: (_name: string, cb: () => () => void) => cb(), register,
        subscribe: () => () => {}, entries: () => [stock], entriesOfSlot: (name: string) => name === DIRECTORY ? [picker] : [] },
    } as unknown as Parameters<typeof registerManagedWorkspaceSidebar>[0]
    registerManagedWorkspaceSidebar(ctx, adapter)
    await waitFor(() => expect(register).toHaveBeenCalledTimes(2))
    const [browser, directory] = (register as ReturnType<typeof vi.fn>).mock.calls
    expect(browser?.[0]).toMatchObject({ name: BROWSER, priority: -1, store: stockStore })
    expect(browser?.[0].children).not.toHaveProperty(DIRECTORY)
    const injected = browser?.[0].inject()
    expect(injected.custom).toBe('kept')
    const snapshot = injected.hooks.contextMenuTarget
    expect(snapshot.getSnapshot()).toEqual({ kind: 'session', value: target.value })
    expect(snapshot.getSnapshot()).toBe(snapshot.getSnapshot())
    expect(active.getSnapshot()).toBe(target)
    expect(directory).toEqual([expect.objectContaining({ name: 'worktree.sidebar.directoryFlow' }), picker.component])
    const controller = new AbortController()
    const provider = (menu.register as ReturnType<typeof vi.fn>).mock.calls[0]![0]
    const actions = await provider.resolve({ sessionId: 'owner' }, controller.signal)
    expect(actions.map((action: { id: string }) => action.id)).toEqual(['session.pin/pin'])
    controller.abort()
    actions[0].run()
    expect(selectAction).toHaveBeenCalledWith('session.pin/pin')
    await Promise.resolve()
    expect(disposeAction).toHaveBeenCalledOnce()
    cleanup.forEach(stop => stop())
    expect(deregister).toHaveBeenCalledTimes(2)
  })
})
