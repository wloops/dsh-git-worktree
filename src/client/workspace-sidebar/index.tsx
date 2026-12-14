import { useEffect, useMemo, useState, useSyncExternalStore, type ComponentType, type DragEvent, type RefCallback } from 'react'
import { ChevronRight, Folder, FolderOpen, FolderPlus, GitBranch, MoreHorizontal, Plus, Search } from 'lucide-react'
import { Menu, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { IWorkspaces } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { WorktreeConsoleAdapter, WorktreeSidebarTopologyResponse } from '../../console-contract.js'
import { ClientI18nProvider, useClientTranslator } from '../i18n.js'
import { selectedSessionId, type SnapshotStore } from '../actions.js'
import { WORKTREE_REVIEW_REFRESH_EVENT } from '../review-console/status-events.js'
import { projectManagedWorkspaceSidebar } from './model.js'
import { WORKSPACE_SIDEBAR_STYLES } from './styles.js'

type WorkspaceId = Parameters<IWorkspaces['rename']>[0]
type SessionId = Parameters<UiWorkspace['archiveSession']>[0]
interface DirectoryListing {
  path: string
  crumbs: readonly { path: string; name: string }[]
  entries: readonly { path: string; name: string; hidden?: boolean }[]
}

function useList<T>(store: SnapshotStore<T>): T {
  const [subscribe, read] = useMemo(() => [store.subscribe.bind(store), store.getSnapshot.bind(store)], [store])
  return useSyncExternalStore(subscribe, read, read)
}
interface SidebarSessions {
  list: SnapshotStore<SessionListState>
  search?(query: string, signal: AbortSignal): Promise<{
    ok: true; value: { items: readonly { sessionId: SessionId }[] }
  } | { ok: false }>
  using?<T>(id: SessionId, options: { source: 'workspaceOperation' }, use: (reference: {
    binding: { session: { rename(title: string): Promise<{ ok: true } | { ok: false; error: { message: string } }> } }
  }) => Promise<T>): Promise<T>
}
export interface SidebarServices {
  sessions: SidebarSessions
  workspaces: IWorkspaces
  navigation: UiWorkspace
}
interface SidebarSlotProps {
  wide: boolean
  expandSidebar(): void
  useSectionScroller?(): { bindScrollerRef: RefCallback<HTMLElement> }
  useRemoteAccess?(action: string): boolean
  useWorkspaceAccess?(workspaceId: WorkspaceId, action: string): boolean
  useSessionAccess?(sessionId: SessionId, action: string): boolean
}
export interface SidebarContext {
  slots: {
    inject(name: string, callback: () => unknown): unknown
    register(descriptor: { name: string; priority: number }, component: ComponentType<SidebarSlotProps>): unknown
  }
  effect(setup: () => () => void, label?: string): unknown
  get(name: string): unknown
}
const EMPTY_TOPOLOGY: WorktreeSidebarTopologyResponse = { projects: [] }
const NO_SESSIONS: ReadonlySet<string> = new Set()
const DRAG_TYPE = 'application/x-dsh-session'
const allow = () => true // Older Hosts without view-access hooks still check every mutation on the Host.
const noScroller = () => undefined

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

function useContentMatches(sessions: SidebarSessions, query: string) {
  const [result, setResult] = useState<{ query: string; ids: ReadonlySet<string> }>()
  useEffect(() => {
    if (!query || !sessions.search) return
    const controller = new AbortController()
    const search = sessions.search.bind(sessions)
    const timer = setTimeout(() => {
      void search(query, controller.signal).then(response => {
        if (!controller.signal.aborted && response.ok) {
          setResult({ query, ids: new Set(response.value.items.map(item => item.sessionId)) })
        }
      }, () => { /* Title/path matches remain available while content search is unavailable. */ })
    }, 200)
    return () => { clearTimeout(timer); controller.abort() }
  }, [query, sessions])
  return result?.query === query ? result.ids : NO_SESSIONS
}

function DirectoryBrowser({ navigation, onPick, onClose }: {
  navigation: UiWorkspace
  onPick(path: string): Promise<void>
  onClose(): void
}) {
  const t = useClientTranslator()
  const [path, setPath] = useState<string>()
  const [listing, setListing] = useState<DirectoryListing>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    setListing(undefined)
    setError('')
    void navigation.listDirectory(path, controller.signal).then(result => {
      if (!controller.signal.aborted) setListing(result)
    }, (reason: unknown) => {
      if (!controller.signal.aborted) setError(String(reason))
    })
    return () => controller.abort()
  }, [navigation, path])
  return <Modal open title={t('sidebar.add')} onClose={onClose} footer={<>
    <button type="button" disabled={busy} onClick={onClose}>{t('cancel')}</button>
    <button type="button" disabled={!listing || busy} onClick={() => {
      if (!listing) return
      setBusy(true)
      void onPick(listing.path).then(onClose, (reason: unknown) => { setError(String(reason)); setBusy(false) })
    }}>{t('sidebar.choose.folder')}</button>
  </>}>
    {error && <p role="alert">{error}</p>}
    {listing ? <>
      <nav aria-label={t('sidebar.directory.path')}>{listing.crumbs.map(crumb => <button key={crumb.path}
        type="button" disabled={busy || crumb.path === listing.path} onClick={() => setPath(crumb.path)}>{crumb.name}</button>)}</nav>
      <div className="dsh-wt-directory-list">
        {listing.entries.filter(entry => !entry.hidden).map(entry => <button key={entry.path} disabled={busy}
          type="button" onClick={() => setPath(entry.path)}><Folder size={14} />{entry.name}</button>)}
      </div>
    </> : !error && <p>{t('loading')}</p>}
  </Modal>
}

type MenuItem = { label: string; action: () => void }
function RowMenu({ items }: { items: MenuItem[] }) {
  const t = useClientTranslator()
  const [open, setOpen] = useState(false)
  if (!items.length) return null
  const label = t('sidebar.actions')
  return <Menu open={open} portal compact align="end" items={items.map(item => ({ id: item.label, label: item.label }))}
    onClose={() => setOpen(false)} onSelect={id => {
      setOpen(false)
      items.find(item => item.label === id)?.action()
    }} anchor={<button type="button" className="dsh-wt-sidebar-more" title={label} aria-label={label}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)}><MoreHorizontal size={16} /></button>} />
}

function SessionRow({ id, title, active, blank, running, archived, pinned, label, state, worktree, canFork, movable,
  navigation, rename, archive, act, drop, useSessionAccess = allow }: {
  id: SessionId; title: string; active: boolean; blank: boolean; running: boolean; archived: boolean; pinned: boolean
  label?: string; state?: string; worktree: boolean; canFork: boolean; movable: boolean
  navigation: UiWorkspace
  rename?: () => void
  archive(): void
  act(mutation: () => unknown): void
  drop?(source: string): void
  useSessionAccess?: SidebarSlotProps['useSessionAccess']
}) {
  const t = useClientTranslator()
  const mayRename = useSessionAccess(id, 'session/rename')
  const mayFork = useSessionAccess(id, 'session/fork')
  const mayArchive = useSessionAccess(id, 'workspace/archiveSession')
  const mayRestore = useSessionAccess(id, 'workspace/unarchiveSession')
  const mayPin = useSessionAccess(id, 'workspace/pinSession')
  const mayUnpin = useSessionAccess(id, 'workspace/unpinSession')
  const mayReorder = useSessionAccess(id, 'workspace/insertSessionBefore')
  const menu: MenuItem[] = []
  if (!blank) {
    if (archived) {
      if (mayRestore && navigation.unarchiveSession) menu.push({ label: t('sidebar.restore'), action: () => act(() => navigation.unarchiveSession(id)) })
    } else {
      if (mayRename && rename) menu.push({ label: t('sidebar.rename'), action: rename })
      if (mayFork && canFork && navigation.forkSession) menu.push({ label: t('sidebar.fork'), action: () => act(async () => {
        const child = await navigation.forkSession(id)
        await navigation.openSession(child)
      }) })
      if (mayArchive && typeof navigation.archiveSession === 'function') menu.push({ label: t('sidebar.archive'), action: archive })
      if (pinned ? mayUnpin && navigation.unpinSession : mayPin && navigation.pinSession) {
        menu.push({ label: t(pinned ? 'sidebar.unpin' : 'sidebar.pin'), action: () => act(() => pinned ? navigation.unpinSession(id) : navigation.pinSession(id)) })
      }
    }
    if (typeof navigator.clipboard?.writeText === 'function') menu.push({ label: t('sidebar.copy.id'), action: () => act(() => navigator.clipboard.writeText(id)) })
  }
  const drag = movable && mayReorder && !blank && !archived
  return <li data-session-id={id} data-worktree-state={state} data-archived={archived || undefined}
    draggable={drag} onDragStart={drag ? event => {
      event.dataTransfer.effectAllowed = 'copyMove'
      event.dataTransfer.setData(DRAG_TYPE, id)
    } : undefined} onDragOver={drag ? event => {
      if (event.dataTransfer.types.includes(DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }
    } : undefined} onDrop={drag ? event => {
      event.preventDefault()
      drop?.(event.dataTransfer.getData(DRAG_TYPE))
    } : undefined}>
    <button className="dsh-wt-sidebar-open" type="button" title={archived ? t('sidebar.archived.unopenable') : title}
      aria-current={active ? 'page' : undefined} aria-disabled={archived || undefined}
      onClick={() => { if (!archived) act(() => navigation.openSession(id)) }}>
      {running && <span className="dsh-wt-sidebar-running" role="img" aria-label={t('in.progress')} />}
      {worktree && <GitBranch className="dsh-wt-sidebar-branch" size={13} role="img" aria-label={label ?? 'Worktree'} />}
      <span>{title}</span>{label && state !== 'working' && <small title={label}>{label}</small>}
    </button>
    <RowMenu items={menu} />
  </li>
}

function WorkspaceRow({ id, title, path, expanded, toggle, children, topologyReady, protectedWorkspace, services,
  useWorkspaceAccess = allow, act, requestChange, drop, dragAllowed }: {
  id: WorkspaceId; title: string; path: string; expanded: boolean; toggle(): void
  children: React.ReactNode; topologyReady: boolean; protectedWorkspace: boolean; services: SidebarServices
  useWorkspaceAccess?: SidebarSlotProps['useWorkspaceAccess']; act(mutation: () => unknown): void
  requestChange(kind: 'rename' | 'delete'): void
  drop(event: DragEvent): void; dragAllowed: boolean
}) {
  const t = useClientTranslator()
  const mayCreate = useWorkspaceAccess(id, 'session/create')
  const mayRename = useWorkspaceAccess(id, 'workspace/rename')
  const mayDelete = useWorkspaceAccess(id, 'workspace/delete')
  const mayReorder = useWorkspaceAccess(id, 'workspace/insertBefore')
  const canEdit = topologyReady && !protectedWorkspace
  const drag = canEdit && mayReorder && dragAllowed
  const menu: MenuItem[] = []
  if (canEdit && mayRename) menu.push({ label: t('sidebar.rename'), action: () => requestChange('rename') })
  if (canEdit && mayDelete) menu.push({ label: t('sidebar.remove'), action: () => requestChange('delete') })
  return <section data-workspace-id={id}>
    <div className="dsh-wt-sidebar-project" draggable={drag} onDragStart={drag ? event => {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-dsh-git-workspace', id)
    } : undefined} onDragOver={drag ? event => {
      if (event.dataTransfer.types.includes('application/x-dsh-git-workspace')) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' }
    } : undefined} onDrop={drag ? drop : undefined}>
      <button className="dsh-wt-sidebar-open" type="button" title={path} aria-expanded={expanded} onClick={toggle}>
        {expanded ? <FolderOpen size={15} /> : <Folder size={15} />}<span>{title}</span>
      </button>
      {mayCreate && canEdit && <button type="button" title={t('sidebar.new')} aria-label={t('sidebar.new')}
        onClick={() => act(() => services.navigation.startSession(id))}><Plus size={15} /></button>}
      <RowMenu items={menu} />
    </div>
    {expanded && <ul>{children}</ul>}
  </section>
}

type Change =
  | { kind: 'session' | 'archive'; id: SessionId; title: string }
  | { kind: 'rename' | 'delete'; id: WorkspaceId; title: string }

function isActiveSessionRefusal(reason: unknown): boolean {
  if (!(reason instanceof Error) || reason.name !== 'WorkspaceArchiveError' || !('rpcError' in reason)) return false
  const error = reason.rpcError
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'workspace/session-active'
}
export function ManagedWorkspaceSidebar({ adapter, services, ...slot }: SidebarSlotProps & {
  adapter: WorktreeConsoleAdapter; services: SidebarServices
}) {
  const t = useClientTranslator()
  const { navigation, workspaces, sessions } = services
  const ws = useList(workspaces.list)
  const sessionState = useList(sessions.list)
  const current = selectedSessionId(sessionState)
  const scroller = (slot.useSectionScroller ?? noScroller)()
  const mayAdd = (slot.useRemoteAccess ?? allow)('workspace/create')
  const refreshKey = JSON.stringify([ws.items.map(row => [row.workspaceId, row.path, row.sessionIds]),
    sessionState.ids.map(id => [id, sessionState.byId[id]?.cwd, sessionState.byId[id]?.blank])])
  const topologyState = useTopology(adapter, refreshKey)
  const topology = topologyState?.value
  const topologyReady = topologyState?.ready === true
  const projection = useMemo(() => projectManagedWorkspaceSidebar({
    workspaces: ws.items, sessions: sessionState.byId, topology: topology ?? EMPTY_TOPOLOGY,
    archivedSessionIds: ws.archivedSessionIds, currentSessionId: current,
  }, t), [ws.items, ws.archivedSessionIds, sessionState.byId, topology, current, t])
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(NO_SESSIONS)
  const [searching, setSearching] = useState(false)
  const [text, setText] = useState('')
  const [archivedMode, setArchivedMode] = useState<'hide' | 'show' | 'only'>('hide')
  const [browse, setBrowse] = useState(false)
  const [adding, setAdding] = useState(false)
  const [change, setChange] = useState<Change>()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const query = text.trim()
  const contentMatches = useContentMatches(sessions, query)
  const archived = new Set<string>(ws.archivedSessionIds)
  const pinned = new Set<string>(ws.pinnedSessionIds)
  const projectedIds = new Set(projection.workspaces.flatMap(group => group.sessionIds))
  const ungrouped = sessionState.ids.filter(id => !projectedIds.has(id) && !projection.suppressedSessionIds.has(id))
  // Derive mutation authorization from real memberships, never from the displayed project.
  const sourceBySession = new Map<string, WorkspaceId | null>()
  for (const group of ws.items) for (const id of group.sessionIds) {
    sourceBySession.set(id, sourceBySession.has(id) ? null : group.workspaceId)
  }
  const movable = (groupId: string | undefined, id: string) => topologyReady && typeof workspaces.insertSessionBefore === 'function'
    && groupId !== undefined && sourceBySession.get(id) === groupId
    && !projection.protectedSessionIds.has(id) && !projection.relocatedSessionIds.has(id)
    && !projection.protectedWorkspaceIds.has(groupId)
  const visible = (id: string, groupMatches: boolean) => {
    const session = sessionState.byId[id as SessionId]
    if (!session || (session.blank && id !== current)) return false
    if (archivedMode === 'hide' && archived.has(id) || archivedMode === 'only' && !archived.has(id)) return false
    return !query || groupMatches || contentMatches.has(id)
      || `${session.displayTitle}\n${session.cwd ?? ''}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())
  }
  const children = (ids: readonly string[], groupId?: string, groupMatches = false) => ids
    .filter(id => visible(id, groupMatches))
    .sort((a, b) => Number(b === current && !!sessionState.byId[b as SessionId]?.blank) - Number(a === current && !!sessionState.byId[a as SessionId]?.blank)
      || Number(pinned.has(b)) - Number(pinned.has(a)))
    .map(id => {
      const row = sessionState.byId[id as SessionId]!
      const task = projection.managedBySessionId[id]
      return <SessionRow key={id} id={id as SessionId} title={row.blank ? t('sidebar.new') : row.displayTitle}
        active={id === current} blank={row.blank} running={row.running} archived={archived.has(id)} pinned={pinned.has(id)}
        worktree={!!task || projection.relocatedSessionIds.has(id)} label={task?.label} state={task?.state}
        canFork={topologyReady && !projection.protectedSessionIds.has(id)} navigation={navigation}
        useSessionAccess={slot.useSessionAccess} act={act}
        rename={sessions.using ? () => ask({ kind: 'session', id: row.id, title: row.title ?? row.displayTitle }) : undefined}
        archive={() => act(async () => {
          try { await navigation.archiveSession(row.id) } catch (reason) {
            if (!isActiveSessionRefusal(reason)) throw reason
            ask({ kind: 'archive', id: row.id, title: row.displayTitle })
          }
        })}
        movable={movable(groupId, id)} drop={source => {
          if (!groupId || id === source || !movable(groupId, source) || archived.has(source) || sessionState.byId[source as SessionId]?.blank !== false) return
          act(() => workspaces.insertSessionBefore(groupId as WorkspaceId, source as SessionId, id as SessionId))
        }} />
    })

  function act(mutation: () => unknown) {
    setError('')
    void Promise.resolve().then(mutation).catch((reason: unknown) => setError(String(reason)))
  }
  function ask(request: Change) { setChange(request); setValue(request.title); setError('') }
  async function adopt(path: string) {
    const workspace = await workspaces.create({ path })
    await navigation.openWorkspace(workspace.workspaceId)
  }
  async function add() {
    setAdding(true)
    setError('')
    try {
      let path: string | null
      if (typeof navigation.pickDirectory !== 'function') { setBrowse(true); return }
      try { path = await navigation.pickDirectory() } catch (reason) {
        if (typeof navigation.listDirectory !== 'function') throw reason
        setBrowse(true)
        return
      }
      if (path !== null) await adopt(path)
    } catch (reason) { setError(String(reason)) } finally { setAdding(false) }
  }
  const changingName = change?.kind === 'session' || change?.kind === 'rename'
  const changeLabel = t(change?.kind === 'delete' ? 'sidebar.remove' : change?.kind === 'archive' ? 'sidebar.stop.and.archive' : 'sidebar.rename')
  async function save() {
    if (!change || busy || (changingName && !value.trim())) return
    if ((change.kind === 'rename' || change.kind === 'delete')
      && (!topologyReady || projection.protectedWorkspaceIds.has(change.id))) {
      setError(t(!topologyReady ? 'sidebar.workspace.refreshing' : 'sidebar.workspace.protected'))
      return
    }
    setError('')
    setBusy(true)
    try {
      if (change.kind === 'session') {
        const result = await sessions.using?.(change.id, { source: 'workspaceOperation' },
          reference => reference.binding.session.rename(value.trim()))
        if (result?.ok === false) throw new Error(result.error.message)
      } else if (change.kind === 'archive') await navigation.archiveSession(change.id, { stopActivity: true })
      else if (change.kind === 'delete') await workspaces.delete(change.id)
      else if (change.kind === 'rename') await workspaces.rename(change.id, value.trim())
      setChange(undefined)
    } catch (reason) { setError(String(reason)) } finally { setBusy(false) }
  }

  if (!slot.wide) return <div className="dsh-wt-sidebar"><button type="button" title={t('workspace')} aria-label={t('workspace')}
    onClick={slot.expandSidebar}><Folder size={16} /></button></div>
  const groups = projection.workspaces.map(group => {
    const matches = !!query && `${group.title}\n${group.path}`.toLocaleLowerCase().includes(query.toLocaleLowerCase())
    const rows = children(group.sessionIds, group.workspaceId, matches)
    if (!rows.length && (archivedMode === 'only' || query && !matches)) return null
    return <WorkspaceRow key={group.workspaceId} id={group.workspaceId as WorkspaceId} title={group.title} path={group.path}
      expanded={!!query || !collapsed.has(group.workspaceId)} toggle={() => {
        setCollapsed(previous => {
          const next = new Set(previous)
          if (!next.delete(group.workspaceId)) next.add(group.workspaceId)
          return next
        })
      }} topologyReady={topologyReady} protectedWorkspace={projection.protectedWorkspaceIds.has(group.workspaceId)} services={services}
      useWorkspaceAccess={slot.useWorkspaceAccess} act={act}
      requestChange={kind => ask({ kind, id: group.workspaceId as WorkspaceId, title: group.title })}
      dragAllowed={!query && archivedMode === 'hide' && typeof workspaces.insertBefore === 'function'} drop={event => {
        event.preventDefault()
        const source = event.dataTransfer.getData('application/x-dsh-git-workspace')
        if (source === group.workspaceId || !projection.workspaces.some(row => row.workspaceId === source)
          || projection.protectedWorkspaceIds.has(source)) return
        act(() => workspaces.insertBefore(source as WorkspaceId, group.workspaceId as WorkspaceId))
      }}>{rows}</WorkspaceRow>
  })
  const looseRows = children(ungrouped)
  return <div className="dsh-wt-sidebar">
    <header>
      <span>{t('workspace')}</span>
      <button type="button" title={t('sidebar.search')} aria-label={t('sidebar.search')} aria-expanded={searching}
        onClick={() => { if (searching) setText(''); setSearching(!searching) }}><Search size={15} /></button>
      <select aria-label={t('sidebar.archive.filter')} value={archivedMode} onChange={event => {
        const option = event.currentTarget.value
        if (option === 'hide' || option === 'show' || option === 'only') setArchivedMode(option)
      }}>
        <option value="hide">{t('sidebar.hide.archived')}</option>
        <option value="show">{t('sidebar.show.archived')}</option>
        <option value="only">{t('sidebar.only.archived')}</option>
      </select>
      {mayAdd && (typeof navigation.pickDirectory === 'function' || typeof navigation.listDirectory === 'function')
        && <button type="button" disabled={adding} aria-label={t('sidebar.add')} title={t('sidebar.add')}
          onClick={() => void add()}><FolderPlus size={15} /></button>}
    </header>
    {searching && <input type="search" autoFocus aria-label={t('sidebar.search')} placeholder={t('sidebar.search')}
      value={text} onChange={event => setText(event.currentTarget.value)} />}
    {error && !change && <p role="alert">{error}</p>}
    <div className="dsh-wt-sidebar-scroll" ref={scroller?.bindScrollerRef}>
      {groups}
      {!!looseRows.length && <section className="dsh-wt-sidebar-loose"><span><ChevronRight size={13} />{t('sidebar.ungrouped')}</span><ul>{looseRows}</ul></section>}
      {!groups.some(Boolean) && !looseRows.length && <p>{ws.phase === 'ready' ? t('sidebar.empty') : t('loading')}</p>}
    </div>
    {browse && <DirectoryBrowser navigation={navigation} onPick={adopt} onClose={() => setBrowse(false)} />}
    {change && <Modal open title={changeLabel}
      onClose={() => { if (!busy) setChange(undefined) }} footer={<>
        <button type="button" disabled={busy} onClick={() => setChange(undefined)}>{t('cancel')}</button>
        <button type="submit" form="dsh-wt-sidebar-change" disabled={busy || (changingName && !value.trim())}>{changeLabel}</button>
      </>}>
      <form id="dsh-wt-sidebar-change" onSubmit={event => { event.preventDefault(); void save() }}>
        {changingName ? <input autoFocus aria-label={t('sidebar.name')} value={value} onChange={event => setValue(event.currentTarget.value)} />
          : <p>{t(change.kind === 'archive' ? 'sidebar.stop.and.archive.description' : 'sidebar.remove.description', { p0: change.title })}</p>}
        {error && <p role="alert">{error}</p>}
      </form>
    </Modal>}
  </div>
}

/** Register only the public sidebar seat. The official provider remains registered at priority 0. */
export function registerManagedWorkspaceSidebar(ctx: SidebarContext, adapter: WorktreeConsoleAdapter): void {
  const workspaces = ctx.get('workspaces') as IWorkspaces | undefined
  const sessions = ctx.get('sessions') as SidebarSessions | undefined
  const navigation = ctx.get('uiWorkspace') as UiWorkspace | undefined
  if (!workspaces?.list || !sessions?.list || typeof ctx.slots.inject !== 'function' || typeof navigation?.openSession !== 'function'
    || typeof navigation.startSession !== 'function' || typeof navigation.openWorkspace !== 'function') return
  const services = { workspaces, sessions, navigation }
  const locale = ctx.get('locale')
  ctx.effect(() => {
    const style = document.createElement('style')
    style.dataset.dshGitWorktreeSidebar = 'true'
    style.textContent = WORKSPACE_SIDEBAR_STYLES
    document.head.append(style)
    return () => style.remove()
  }, 'dsh-git-worktree: workspace sidebar styles')
  ctx.slots.inject('sidebar.workspaces', () => ctx.slots.register({ name: 'sidebar.workspaces', priority: -1 }, props =>
    <ClientI18nProvider locale={locale}><ManagedWorkspaceSidebar {...props} adapter={adapter} services={services} /></ClientI18nProvider>))
}
