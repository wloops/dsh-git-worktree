import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { WorkspaceBrowser } from 'virtual:dsh-workspace-browser-legacy'
import type { WorktreeConsoleAdapter, WorktreeSidebarTopologyResponse } from '../../console-contract.js'
import { selectedSessionId, type SnapshotStore } from '../actions.js'
import { ClientI18nProvider, useClientTranslator } from '../i18n.js'
import { WORKTREE_REVIEW_REFRESH_EVENT } from '../review-console/status-events.js'
import { projectManagedWorkspaceSidebar } from './model.js'

const BROWSER = 'sidebar.workspaces'
const DIRECTORY = 'sidebar.workspaces.directoryFlow'
const QUICK_ACTIONS = 'sidebar.workspaces.session.row.action'
const PRIVATE_DIRECTORY = 'worktree.sidebar.directoryFlow'
const PRIVATE_QUICK_ACTIONS = 'worktree.sidebar.quickActions'
const EMPTY_TOPOLOGY: WorktreeSidebarTopologyResponse = { projects: [] }
const EMPTY_ORDER: AccountOrders = {}
const FLAT = '__flat_session_order__'

type Observable<T> = SnapshotStore<T>
type Selector<S> = <T>(select: (state: S) => T) => T
type AccountOrders = Readonly<Record<string, readonly string[]>>
interface ViewState { sessionOrderByAccount?: AccountOrders }
interface ViewActions {
  retainAccountKeys(keys: readonly string[]): void
  setOrderBy(mode: string, orders: AccountOrders): void
  syncSessionOrders(orders: AccountOrders): void
  setSessionOrder(account: string, order: readonly string[], orders: AccountOrders): void
}
interface Target {
  kind: string
  value: { sessionId?: string; workspaceId?: string; displayTitle?: string }
}
type Renderer = (name: string, owner?: Record<string, unknown>, options?: unknown) => ReactNode
interface LegacyProps extends Record<string, unknown> {
  useWorkspaces: Selector<WorkspaceSnapshot>
  useSessions: Selector<SessionListState>
  useStore: Selector<ViewState>
  actions: ViewActions
  renderSlot: Renderer
  renderFactorySlot: Renderer
  useContextMenu(): {
    getTriggerProps(target?: Target, ...args: unknown[]): Record<string, unknown>
  }
  startSession(workspaceId?: string, ...args: unknown[]): void
  renameWorkspace(workspaceId: string, title: string): Promise<void>
  deleteWorkspace(workspaceId: string): Promise<void>
  insertWorkspaceBefore(workspaceId: string, beforeWorkspaceId: string): Promise<void>
}
interface Injected extends Record<string, unknown> { hooks?: Record<string, unknown> }
interface SlotEntry {
  component: ComponentType<Record<string, unknown>>
  options: { id?: string; order?: number; priority?: number }
  inject?: (actions?: unknown) => Injected
  children?: Readonly<Record<string, unknown>>
  store?: object
  locale?: string
}
interface MenuAction {
  id: string
  label: string
  disabled?: boolean
  children?: readonly MenuAction[]
}
interface MenuResolution {
  source: Observable<readonly MenuAction[]>
  ready: Promise<void>
  select(id: string): void
  dispose(): void
}
interface ContextMenus {
  active: Observable<Target | null>
  register(provider: {
    id: string
    target: string
    order: number
    resolve(value: Target['value'], signal: AbortSignal): Promise<readonly (MenuAction & { run(): void })[]>
  }): () => void
  resolve(target: Target): MenuResolution
}
export interface SidebarContext {
  slots: {
    inject(name: string, callback: () => () => void): () => void
    register(descriptor: Record<string, unknown>, component: SlotEntry['component']): () => void
    entries(name: string): readonly SlotEntry[]
    entriesOfSlot(name: string): readonly SlotEntry[]
    subscribe(name: string, listener: () => void): () => void
  }
  effect(setup: () => () => void, label?: string): unknown
  get(name: string): unknown
  logger: { warn(message: string, reason?: unknown): void }
}

function useTopology(adapter: WorktreeConsoleAdapter, key: string) {
  const [snapshot, setSnapshot] = useState<{ adapter: WorktreeConsoleAdapter; key: string; value: WorktreeSidebarTopologyResponse; pending: boolean }>()
  useEffect(() => {
    let active = true
    let loading = false
    let changed = false
    async function refresh() {
      if (!active) return
      if (loading) { changed = true; return }
      loading = true
      setSnapshot(previous => previous?.adapter === adapter ? { ...previous, pending: true } : undefined)
      try {
        const result = await adapter.sidebarTopology()
        if (active && !changed) setSnapshot(result.ok ? { adapter, key, value: result.value, pending: false } : undefined)
      } catch {
        if (active && !changed) setSnapshot(undefined)
      } finally {
        loading = false
        if (changed) { changed = false; void refresh() }
      }
    }
    void refresh()
    window.addEventListener(WORKTREE_REVIEW_REFRESH_EVENT, refresh)
    return () => { active = false; window.removeEventListener(WORKTREE_REVIEW_REFRESH_EVENT, refresh) }
  }, [adapter, key])
  return snapshot?.adapter === adapter
    ? { value: snapshot.value, ready: snapshot.key === key && !snapshot.pending }
    : undefined
}

/** Only real members can enter an account's saved order. Keep the unprojected
 * tail for source accounts that have some or all of their rows hidden. */
export function projectWorkspaceOrderActions(
  actions: ViewActions, workspaces: WorkspaceSnapshot['items'], saved: AccountOrders,
): ViewActions {
  const members = new Map(workspaces.map(row => [String(row.workspaceId), new Set<string>(row.sessionIds)]))
  const grouped = new Set([...members.values()].flatMap(set => [...set]))
  const realOrder = (key: string, ids: readonly string[]) => {
    if (key === FLAT) return [...new Set([...ids, ...(saved[key] ?? [])])]
    const belongs = (id: string) => key === '' ? !grouped.has(id) : members.get(key)?.has(id) === true
    return [...new Set([...ids, ...(saved[key] ?? [])])].filter(belongs)
  }
  const realOrders = (orders: AccountOrders): AccountOrders => Object.fromEntries(
    [...new Set([...Object.keys(orders), ...members.keys()])]
      .filter(key => Object.hasOwn(orders, key) || Object.hasOwn(saved, key))
      .map(key => [key, realOrder(key, orders[key] ?? [])]),
  )
  return {
    ...actions,
    setOrderBy: (mode, orders) => actions.setOrderBy(mode, realOrders(orders)),
    syncSessionOrders: orders => {
      const changed = Object.fromEntries(Object.entries(realOrders(orders)).filter(([key, ids]) => {
        const previous = saved[key]
        return previous === undefined || ids.length !== previous.length || ids.some((id, index) => id !== previous[index])
      }))
      if (Object.keys(changed).length) actions.syncSessionOrders(changed)
    },
    setSessionOrder: (key, order, orders) => actions.setSessionOrder(key, realOrder(key, order), realOrders(orders)),
  }
}

export function ManagedOfficialWorkspaceBrowser({ adapter, originalDirectory, ...props }: LegacyProps & {
  adapter: WorktreeConsoleAdapter
  originalDirectory: boolean
}) {
  const t = useClientTranslator()
  const workspaces = props.useWorkspaces(state => state)
  const sessions = props.useSessions(state => state)
  const current = selectedSessionId(sessions)
  const saved = props.useStore(state => state.sessionOrderByAccount) ?? EMPTY_ORDER
  const key = JSON.stringify([workspaces.items.map(row => [row.workspaceId, row.path, row.sessionIds]), sessions.ids])
  const topology = useTopology(adapter, key)
  const value = topology?.value ?? EMPTY_TOPOLOGY
  const ready = topology?.ready === true
  const projection = useMemo(() => projectManagedWorkspaceSidebar({
    workspaces: workspaces.items, sessions: sessions.byId, archivedSessionIds: workspaces.archivedSessionIds,
    currentSessionId: current, topology: value,
  }, t), [workspaces.items, workspaces.archivedSessionIds, sessions.byId, current, value, t])
  const visibleWorkspaces: WorkspaceSnapshot = useMemo(() => {
    const rows = new Map(projection.workspaces.map(row => [row.workspaceId, row.sessionIds]))
    return {
      ...workspaces,
      items: workspaces.items.flatMap(row => {
        const members = rows.get(row.workspaceId)
        return members ? [{ ...row, sessionIds: members as typeof row.sessionIds,
          __dshGitWorktreeProtected: !ready || projection.protectedWorkspaceIds.has(row.workspaceId) }] : []
      }),
    }
  }, [workspaces, projection, ready])
  const visibleSessions: SessionListState = useMemo(() => {
    const byId = { ...sessions.byId }
    for (const id of projection.suppressedSessionIds) delete byId[id as keyof typeof byId]
    for (const id of new Set([...Object.keys(projection.managedBySessionId), ...projection.relocatedSessionIds])) {
      const key = id as keyof typeof byId
      const summary = byId[key]
      if (!summary) continue
      const task = projection.managedBySessionId[id]
      byId[key] = {
        ...summary,
        __dshGitWorktreeRelocated: projection.relocatedSessionIds.has(id),
        ...(task && { __dshGitWorktree: { kind: 'managed-worktree', state: task.state, label: task.label, originalTitle: summary.displayTitle } }),
      } as typeof summary
    }
    return { ...sessions, byId, ids: sessions.ids.filter(id => !projection.suppressedSessionIds.has(id)) }
  }, [projection, sessions])
  const actions = useMemo(() => projectWorkspaceOrderActions(props.actions, workspaces.items, saved), [props.actions, workspaces.items, saved])
  const retain = props.actions.retainAccountKeys
  // The Browser calls this in an effect. Retaining keys writes the order store,
  // so this callback must not change when the saved order does.
  const retainAccountKeys = useCallback((keys: readonly string[]) => {
    retain([...new Set([...keys, ...workspaces.items.map(row => String(row.workspaceId))])])
  }, [retain, workspaces.items])
  const blockedWorkspace = (id: string) => !ready || projection.protectedWorkspaceIds.has(id)
  const safeTarget = (target?: Target): Target | undefined => {
    if (target?.kind === 'workspace' && target.value.workspaceId && blockedWorkspace(target.value.workspaceId)) return
    if (target?.kind === 'session' && target.value.sessionId && (!ready || projection.protectedSessionIds.has(target.value.sessionId))) {
      return { ...target, kind: MANAGED_SESSION_MENU }
    }
    return target
  }
  return <WorkspaceBrowser
    {...props}
    useWorkspaces={(select: (state: WorkspaceSnapshot) => unknown) => select(visibleWorkspaces)}
    useSessions={(select: (state: SessionListState) => unknown) => select(visibleSessions)}
    actions={{ ...actions, retainAccountKeys }}
    useDirectoryFlow={(select: (occupied: boolean) => unknown) => select(originalDirectory)}
    useContextMenu={() => {
      const bindings = props.useContextMenu()
      return { ...bindings, getTriggerProps: (target?: Target, ...args: unknown[]) => bindings.getTriggerProps(safeTarget(target), ...args) }
    }}
    renderSlot={(name: string, owner?: Record<string, unknown>, options?: unknown) => {
      if (name === DIRECTORY) return originalDirectory ? props.renderSlot(PRIVATE_DIRECTORY, owner, options) : null
      if (name === QUICK_ACTIONS) return props.renderSlot(PRIVATE_QUICK_ACTIONS, owner, options)
      // This entry does not own the stock renderer's third-party children.
      return null
    }}
    renderFactorySlot={(name: string, owner?: Record<string, unknown>, options?: unknown) => {
      if (name !== 'contextMenu.button' || !owner) return props.renderFactorySlot(name, owner, options)
      const target = safeTarget(owner.target as Target | undefined)
      return target ? props.renderFactorySlot(name, { ...owner, target, size: 'row' }, options) : null
    }}
    startSession={(id?: string, ...args: unknown[]) => { if (id === undefined || !blockedWorkspace(id)) props.startSession(id, ...args) }}
    renameWorkspace={async (id: string, title: string) => {
      if (!ready) throw new Error(t('sidebar.workspace.refreshing'))
      if (blockedWorkspace(id)) throw new Error(t('sidebar.workspace.protected'))
      await props.renameWorkspace(id, title)
    }}
    deleteWorkspace={async (id: string) => {
      if (!ready) throw new Error(t('sidebar.workspace.refreshing'))
      if (blockedWorkspace(id)) throw new Error(t('sidebar.workspace.protected'))
      await props.deleteWorkspace(id)
    }}
    insertWorkspaceBefore={async (id: string, before: string) => {
      if (!blockedWorkspace(id) && !blockedWorkspace(before)) await props.insertWorkspaceBefore(id, before)
    }}
  />
}

const MANAGED_SESSION_MENU = 'git-worktree.sidebar-session'
// The official providers still authorize and execute these non-fork actions.
const SAFE_MENU_PROVIDERS = new Set(['session.pin', 'session.rename', 'session.id', 'session.archive', 'session.read-state'])
function browserMenuTarget(active: ContextMenus['active']): ContextMenus['active'] {
  let original: Target | null | undefined
  let visible: Target | null = null
  return {
    subscribe: listener => active.subscribe(listener),
    getSnapshot() {
      const target = active.getSnapshot()
      if (target !== original) {
        original = target
        visible = target?.kind === MANAGED_SESSION_MENU ? { ...target, kind: 'session' } : target
      }
      return visible
    },
  }
}
function registerManagedMenu(menus: ContextMenus) {
  return menus.register({
    id: MANAGED_SESSION_MENU, target: MANAGED_SESSION_MENU, order: 100,
    async resolve(value, signal) {
      if (!value.sessionId || signal.aborted) return []
      const menu = menus.resolve({ kind: 'session', value })
      // The outer registry aborts its occurrence immediately before it invokes run.
      signal.addEventListener('abort', () => queueMicrotask(() => menu.dispose()), { once: true })
      await menu.ready
      if (signal.aborted) return []
      return menu.source.getSnapshot().filter(action => !action.children && SAFE_MENU_PROVIDERS.has(action.id.split('/')[0]!))
        .map(action => ({ ...action, run: () => { menu.select(action.id) } }))
    },
  })
}

function isStockBrowser(entry: SlotEntry): entry is SlotEntry & Required<Pick<SlotEntry, 'inject' | 'store' | 'locale'>> {
  // The ledger lets exactly one entry declare the stock directory seat.
  // The registrant is diagnostic metadata and can be an unnamed root fiber.
  return typeof entry.inject === 'function' && !!entry.store && typeof entry.locale === 'string'
    && !!entry.children && Object.hasOwn(entry.children, DIRECTORY)
}

export function registerManagedWorkspaceSidebar(ctx: SidebarContext, adapter: WorktreeConsoleAdapter): void {
  const { slots } = ctx
  const menus = ctx.get('contextMenus') as ContextMenus | undefined
  if (typeof slots.entries !== 'function' || typeof slots.entriesOfSlot !== 'function' || typeof slots.subscribe !== 'function'
    || typeof menus?.register !== 'function' || typeof menus.resolve !== 'function' || !menus.active) return

  ctx.effect(() => {
    const contextMenuTarget = browserMenuTarget(menus.active)
    const disposeMenu = registerManagedMenu(menus)
    const disposeBrowser = slots.inject(BROWSER, () => {
      let original: SlotEntry | undefined
      let directory: SlotEntry | undefined
      let quick: readonly SlotEntry[] = []
      let dispose: (() => void) | undefined
      let queued = false
      let active = true
      const reconcile = () => {
        if (queued || !active) return
        queued = true
        queueMicrotask(() => {
          queued = false
          if (!active) return
          const stock = slots.entries(BROWSER).find(isStockBrowser)
          const nextDirectory = slots.entriesOfSlot(DIRECTORY)[0]
          const nextQuick = slots.entriesOfSlot(QUICK_ACTIONS).filter(entry =>
            (entry.options.id === 'pin' || entry.options.id === 'archive') && !entry.children && !entry.store)
          if (stock === original && nextDirectory === directory && quick.length === nextQuick.length && quick.every((entry, i) => entry === nextQuick[i])) return
          dispose?.()
          dispose = undefined
          original = stock
          directory = nextDirectory
          quick = nextQuick
          if (!stock) return
          const registrations: (() => void)[] = []
          const cleanup = () => { for (const unregister of registrations.reverse()) unregister() }
          try {
            const locale = ctx.get('locale') as Parameters<typeof ClientI18nProvider>[0]['locale']
            registrations.push(slots.register({
              name: BROWSER, priority: -1, store: stock.store, locale: stock.locale,
              children: {
                [PRIVATE_DIRECTORY]: { kind: 'single', scope: 'root' },
                [PRIVATE_QUICK_ACTIONS]: { kind: 'list', scope: 'root' },
              },
              inject: (actions: unknown) => {
                const injected = stock.inject(actions)
                return { ...injected, hooks: { ...injected.hooks, contextMenuTarget } }
              },
            }, props => <ClientI18nProvider locale={locale}>
              <ManagedOfficialWorkspaceBrowser {...props as LegacyProps} adapter={adapter}
                originalDirectory={!!nextDirectory && !nextDirectory.children && !nextDirectory.store} />
            </ClientI18nProvider>))
            const registerLeaf = (name: string, entry: SlotEntry) => slots.register({
              name, ...entry.options, inject: entry.inject, locale: entry.locale,
            }, entry.component)
            if (nextDirectory && !nextDirectory.children && !nextDirectory.store) {
              registrations.push(registerLeaf(PRIVATE_DIRECTORY, nextDirectory))
            }
            for (const action of nextQuick) registrations.push(registerLeaf(PRIVATE_QUICK_ACTIONS, action))
            dispose = cleanup
          } catch (reason) {
            cleanup()
            ctx.logger.warn('dsh-git-worktree: keeping the official Workspace Browser after derivative registration failed', reason)
          }
        })
      }
      const subscriptions = [BROWSER, DIRECTORY, QUICK_ACTIONS].map(name => slots.subscribe(name, reconcile))
      reconcile()
      return () => { active = false; subscriptions.forEach(detach => detach()); dispose?.() }
    })
    return () => { disposeBrowser(); disposeMenu() }
  }, 'worktree: render the derived Workspace Browser without replacing official navigation')
}
