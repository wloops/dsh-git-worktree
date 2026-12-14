// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ClientI18nProvider } from '../src/client/i18n.js'
import { ManagedWorkspaceSidebar, registerManagedWorkspaceSidebar, type SidebarServices } from '../src/client/workspace-sidebar/index.js'
import { WORKTREE_REVIEW_REFRESH_EVENT } from '../src/client/review-console/status-events.js'
import { createWorktreeConsoleAdapterFixture } from './support/worktree-console.js'

vi.mock('@deepseek-ai/dsh-client-ui-primitives', () => ({
  Menu: ({ open, anchor, items, onSelect }: { open: boolean; anchor: React.ReactNode; items: { id: string; label: string }[];
    onSelect(id: string): void }) => <>{anchor}{open && <div role="menu">{items.map(item => <button key={item.id}
      type="button" onClick={() => onSelect(item.id)}>{item.label}</button>)}</div>}</>,
  Modal: ({ open, title, children, footer }: { open: boolean; title: string; children: React.ReactNode; footer: React.ReactNode }) =>
    open ? <div role="dialog" aria-label={title}>{children}{footer}</div> : null,
}))

const sessions = ['local', 'local2', 'manual', 'owner', 'blank', 'archived']
const topology = {
  projects: [{
    project: { id: 'main', name: 'Main' },
    memberships: { workspaceIds: ['managed-root'], sessionIds: ['owner', 'blank'] },
    displayMemberships: { workspaceIds: ['manual-root'], sessionIds: ['manual'] },
    tasks: [{ checkoutId: 'checkout', ownerSessionId: 'owner', sourceSessionId: 'local', iteration: 1,
      revision: 1, phase: 'ready' as const, state: 'ready_for_review' as const }],
  }],
}

function store<T>(initial: T) {
  return {
    value: initial,
    listeners: new Set<() => void>(),
    getSnapshot() { return this.value },
    subscribe(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener) },
    update(next: T) { this.value = next; for (const listener of this.listeners) listener() },
  }
}

function fixture() {
  const rename = vi.fn(async () => ({ ok: true as const }))
  const openSession = vi.fn()
  const openWorkspace = vi.fn()
  const startSession = vi.fn()
  const archiveSession = vi.fn()
  const unarchiveSession = vi.fn()
  const pinSession = vi.fn()
  const forkSession = vi.fn(async () => 'child')
  const pickDirectory = vi.fn<() => Promise<string | null>>(async () => null)
  const create = vi.fn(async (_input: { path: string }) => ({ workspaceId: 'created' }))
  const insertSessionBefore = vi.fn()
  const workspaces = store({ phase: 'ready', archivedSessionIds: ['archived'], pinnedSessionIds: [], items: [
    { workspaceId: 'main', title: 'Main', path: '/repo', sessionIds: ['local', 'local2', 'archived'] },
    { workspaceId: 'manual-root', title: 'Manual checkout', path: '/manual', sessionIds: ['manual'] },
    { workspaceId: 'managed-root', title: 'Managed checkout', path: '/managed', sessionIds: ['owner', 'blank'] },
    { workspaceId: 'unrelated', title: 'Unrelated', path: '/unrelated', sessionIds: [] },
  ] })
  const sessionStore = store({ ids: sessions, byId: Object.fromEntries(sessions.map(id => [id, {
    id, displayTitle: `Session ${id}`, cwd: `/${id}`, blank: id === 'blank', running: false,
    retainedBy: { mainView: id === 'blank' ? 1 : 0 },
  }])) })
  const sidebarTopology = vi.fn(async () => ({ ok: true as const, value: topology }))
  const adapter = { ...createWorktreeConsoleAdapterFixture().adapter, sidebarTopology }
  const stores = {
    workspaces: { list: workspaces, create, insertSessionBefore, insertBefore: vi.fn() },
    sessions: { list: sessionStore, using: (_id: string, _policy: unknown, apply: (ref: unknown) => unknown) =>
      apply({ binding: { session: { rename } } }) },
    navigation: { openSession, openWorkspace, startSession, archiveSession, unarchiveSession, pinSession, forkSession, pickDirectory },
  }
  const services = stores as unknown as SidebarServices
  return { adapter, sidebarTopology, services, stores, workspaces, sessionStore, rename, openSession, openWorkspace,
    startSession, archiveSession, unarchiveSession, pinSession, forkSession, pickDirectory, create, insertSessionBefore }
}

type F = ReturnType<typeof fixture>
function mount(f: F, props: Partial<React.ComponentProps<typeof ManagedWorkspaceSidebar>> = {}) {
  return render(<ClientI18nProvider language="en"><ManagedWorkspaceSidebar adapter={f.adapter} services={f.services}
    wide expandSidebar={vi.fn()} {...props} /></ClientI18nProvider>)
}
function row(anchor: HTMLElement) {
  const element = anchor.closest('li')
  if (!element) throw new Error('Expected Session row')
  return element
}
function menu(anchor: HTMLElement) {
  const item = row(anchor)
  fireEvent.click(within(item).getByLabelText('More actions'))
  return within(item)
}

afterEach(cleanup)

describe('Workspace sidebar', () => {
  test('renders one real project with flat Local and Worktree peers and opens the original Session', async () => {
    const f = fixture()
    mount(f)
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    expect(screen.queryByText('Managed checkout')).toBeNull()
    const local = screen.getByText('Session local')
    const manual = screen.getByText('Session manual')
    const managed = screen.getByText('Session owner')
    expect(row(local).parentElement).toBe(row(manual).parentElement)
    expect(row(local).parentElement).toBe(row(managed).parentElement)
    expect(row(managed).dataset.worktreeState).toBe('ready_for_review')
    expect(row(manual).dataset.worktreeState).toBeUndefined()
    expect(screen.getByText('New Session').closest('button')?.getAttribute('aria-current')).toBe('page')
    expect(screen.getByText('Unrelated')).toBeDefined()
    expect(f.workspaces.getSnapshot().items[1]?.sessionIds).toEqual(['manual'])
    expect(f.sessionStore.getSnapshot().byId.owner?.cwd).toBe('/owner')
    fireEvent.click(manual)
    await waitFor(() => expect(f.openSession).toHaveBeenCalledWith('manual'))
  })

  test('keeps action guards while routing allowed actions to official services with real IDs', async () => {
    const f = fixture()
    mount(f, { useSessionAccess: (id, action) => !(id === 'manual' && (action === 'workspace/pinSession' || action === 'session/fork')) })
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    const managed = menu(screen.getByText('Session owner'))
    expect(managed.queryByText('Fork Session')).toBeNull()
    fireEvent.click(managed.getByText('Archive Session'))
    await waitFor(() => expect(f.archiveSession).toHaveBeenCalledWith('owner'))
    const manual = menu(screen.getByText('Session manual'))
    expect(manual.queryByText('Pin Session')).toBeNull()
    expect(manual.queryByText('Fork Session')).toBeNull()
    const local = menu(screen.getByText('Session local'))
    fireEvent.click(local.getByText('Fork Session'))
    await waitFor(() => expect(f.openSession).toHaveBeenCalledWith('child'))
    expect(f.forkSession).toHaveBeenCalledWith('local')
    fireEvent.click(screen.getByText('Main').closest('section')!.querySelector('[aria-label="New Session"]')!)
    await waitFor(() => expect(f.startSession).toHaveBeenCalledWith('main'))
  })

  test('requires explicit confirmation before asking the Host to stop work and archive', async () => {
    const f = fixture()
    const refusal = Object.assign(new Error('active work'), { name: 'WorkspaceArchiveError', rpcError: { code: 'workspace/session-active' } })
    f.archiveSession.mockRejectedValueOnce(refusal).mockRejectedValueOnce(refusal)
    mount(f)
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    const item = screen.getByText('Session manual')
    fireEvent.click(menu(item).getByText('Archive Session'))
    const dialog = await screen.findByRole('dialog', { name: 'Stop and Archive' })
    expect(f.archiveSession.mock.calls).toEqual([['manual']])
    fireEvent.click(within(dialog).getByText('Cancel'))
    expect(f.archiveSession).toHaveBeenCalledTimes(1)
    fireEvent.click(menu(item).getByText('Archive Session'))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Stop and Archive' })).getByText('Stop and Archive'))
    await waitFor(() => expect(f.archiveSession.mock.calls).toEqual([['manual'], ['manual'], ['manual', { stopActivity: true }]]))
  })

  test('never reorders projected sessions as though they belonged to the Local account', async () => {
    const f = fixture()
    mount(f)
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    const local = row(screen.getByText('Session local'))
    const manual = row(screen.getByText('Session manual'))
    const owner = row(screen.getByText('Session owner'))
    expect(local.draggable).toBe(true)
    expect(manual.draggable).toBe(false)
    expect(owner.draggable).toBe(false)
    fireEvent.drop(local, { dataTransfer: { getData: () => 'manual' } })
    fireEvent.drop(local, { dataTransfer: { getData: () => 'owner' } })
    fireEvent.drop(local, { dataTransfer: { getData: () => 'local2' } })
    await waitFor(() => expect(f.insertSessionBefore.mock.calls).toEqual([['main', 'local2', 'local']]))
  })

  test('keeps original rows visible and risky actions disabled when topology is unavailable; recovers without remount', async () => {
    const f = fixture()
    f.sidebarTopology.mockRejectedValueOnce(new Error('offline'))
    mount(f)
    await waitFor(() => expect(f.sidebarTopology).toHaveBeenCalledOnce())
    expect(screen.getByText('Manual checkout')).toBeDefined()
    expect(menu(screen.getByText('Session owner')).queryByText('Fork Session')).toBeNull()
    act(() => window.dispatchEvent(new Event(WORKTREE_REVIEW_REFRESH_EVENT)))
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    expect(screen.getByText('Session manual')).toBeDefined()
  })

  test('keeps grouping while memberships refresh and explains why a stale workspace edit is blocked', async () => {
    const f = fixture()
    mount(f)
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    const project = screen.getByText('Main').closest('section')!
    fireEvent.click(within(project).getAllByLabelText('More actions')[0]!)
    fireEvent.click(within(project).getByText('Remove Workspace'))
    let settle!: (result: Awaited<ReturnType<typeof f.sidebarTopology>>) => void
    f.sidebarTopology.mockImplementationOnce(() => new Promise(resolve => { settle = resolve }))
    const previous = f.workspaces.getSnapshot()
    act(() => f.workspaces.update({ ...previous, items: [...previous.items,
      { workspaceId: 'new', title: 'New workspace', path: '/new', sessionIds: [] }] }))
    expect(screen.queryByText('Manual checkout')).toBeNull()
    expect(screen.getByText('Session manual').closest('section')).toBe(project)
    const dialog = screen.getByRole('dialog', { name: 'Remove Workspace' })
    fireEvent.submit(dialog.querySelector('form')!)
    expect(within(dialog).getByRole('alert').textContent).toContain('Workspace membership cannot be confirmed yet')
    await act(async () => settle({ ok: true, value: topology }))
    expect(within(project).getByRole('button', { name: 'New Session' })).toBeDefined()
  })

  test('updates through the native stores and handles archive search and directory adoption', async () => {
    const f = fixture()
    f.pickDirectory.mockResolvedValueOnce('/new-repo')
    mount(f)
    await waitFor(() => expect(screen.queryByText('Manual checkout')).toBeNull())
    expect(screen.queryByText('Session archived')).toBeNull()
    fireEvent.change(screen.getByLabelText('Archive filter'), { target: { value: 'only' } })
    expect(screen.queryByText('Session local')).toBeNull()
    const archivedRow = screen.getByText('Session archived')
    expect(archivedRow.closest('button')?.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(archivedRow)
    expect(f.openSession).not.toHaveBeenCalled()
    fireEvent.click(menu(archivedRow).getByText('Unarchive Session'))
    await waitFor(() => expect(f.unarchiveSession).toHaveBeenCalledWith('archived'))
    fireEvent.change(screen.getByLabelText('Archive filter'), { target: { value: 'hide' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search Sessions' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'manual' } })
    expect(screen.queryByText('Session local')).toBeNull()
    expect(screen.getByText('Session manual')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Add Workspace' }))
    await waitFor(() => expect(f.openWorkspace).toHaveBeenCalledWith('created'))
    expect(f.create).toHaveBeenCalledWith({ path: '/new-repo' })
    const previous = f.sessionStore.getSnapshot()
    const manual = previous.byId.manual!
    act(() => f.sessionStore.update({ ...previous, byId: { ...previous.byId, manual: { ...manual, displayTitle: 'Manual title changed' } } }))
    expect(screen.getByText('Manual title changed')).toBeDefined()
  })

  test('fills only the public singleton seat when navigation capabilities exist', () => {
    const f = fixture()
    const register = vi.fn(() => () => {})
    const inject = vi.fn((_name, callback: () => unknown) => callback())
    const dispose: Array<() => void> = []
    const services = { sessions: f.stores.sessions, workspaces: f.stores.workspaces, uiWorkspace: f.stores.navigation }
    const ctx = { slots: { inject, register }, effect: (setup: () => () => void) => { dispose.push(setup()) },
      get: (key: string) => services[key as keyof typeof services] }
    try {
      registerManagedWorkspaceSidebar({ ...ctx, get: () => undefined }, f.adapter)
      expect(register).not.toHaveBeenCalled()
      registerManagedWorkspaceSidebar(ctx, f.adapter)
      expect(inject.mock.calls.map(([name]) => name)).toEqual(['sidebar.workspaces'])
      expect(register).toHaveBeenCalledOnce()
      expect(register).toHaveBeenCalledWith({ name: 'sidebar.workspaces', priority: -1 }, expect.any(Function))
      expect(f.sidebarTopology).not.toHaveBeenCalled()
    } finally { dispose.forEach(fn => fn()) }
  })
})
