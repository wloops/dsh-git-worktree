import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, test } from 'vitest'
import { createDshLookupPort, type WorkspaceEnvironmentsLike, type WorkspaceLike, type WorkspaceRegistryLike } from '../src/adapters/lookup.js'

interface LiveSessionFixture {
  header?: { cwd?: unknown }
}

function workspace(id: string, path: string, sessionIds: string[] = []): WorkspaceLike {
  return { id, path, title: id, sessionIds }
}

/** A DSH >= 0.4.0-rc.2 (workspace schema v3) entity: no `path`, only `defaultEnvironmentId`. */
function v3Workspace(id: string, environmentId: string, sessionIds: string[] = []): WorkspaceLike {
  return { id, title: id, sessionIds, defaultEnvironmentId: environmentId }
}

function v3Environments(paths: Record<string, string>): WorkspaceEnvironmentsLike {
  return {
    mainDirectory: id => {
      const path = paths[id]
      if (path === undefined) throw new Error(`unknown environment ${id}`)
      return path
    },
    get: id => paths[id] === undefined ? undefined : { resources: [{ path: paths[id] }] },
  }
}

function contextOf3(
  workspaces: WorkspaceLike[],
  environments: WorkspaceEnvironmentsLike,
  liveSessions: Record<string, LiveSessionFixture> = {},
): Context {
  const byId = new Map(workspaces.map(candidate => [candidate.id, candidate]))
  const registry: WorkspaceRegistryLike = {
    list: () => workspaces,
    get: id => byId.get(id),
    resolveByPath: async () => undefined,
    create: async () => { throw new Error('not used') },
    delete: async () => false,
    environments,
  }
  const sessions = { get: (sessionId: string) => liveSessions[sessionId] }
  return {
    get: (name: string) => name === 'workspaceRegistry'
      ? registry
      : name === 'sessions'
        ? sessions
        : undefined,
  } as unknown as Context
}

function contextOf(
  workspaces: WorkspaceLike[],
  liveSessions: Record<string, LiveSessionFixture> = {},
): Context {
  const byId = new Map(workspaces.map(candidate => [candidate.id, candidate]))
  const registry: WorkspaceRegistryLike = {
    list: () => workspaces,
    get: id => byId.get(id),
    resolveByPath: async path => workspaces.find(candidate => candidate.path === path),
    create: async () => { throw new Error('not used') },
    delete: async () => false,
  }
  const sessions = { get: (sessionId: string) => liveSessions[sessionId] }
  return {
    get: (name: string) => name === 'workspaceRegistry'
      ? registry
      : name === 'sessions'
        ? sessions
        : undefined,
  } as unknown as Context
}

describe('DSH lookup adapter', () => {
  test('uses the authoritative Workspace session projection when the Session remains accounted', () => {
    const managedRoot = resolve('fixtures', 'managed')
    const lookup = createDshLookupPort(contextOf([
      workspace('workspace-managed', managedRoot, ['target-session']),
    ], {
      'target-session': { header: { cwd: resolve('fixtures', 'wrong') } },
    }))

    expect(lookup.getSession('target-session')).toEqual({
      id: 'target-session',
      projectId: 'workspace-managed',
    })
  })

  test('recovers a filtered live Session from its immutable cwd header after cleanup', () => {
    const managedRoot = resolve('fixtures', 'cleaned-managed')
    const lookup = createDshLookupPort(contextOf([
      workspace('workspace-cleaned', managedRoot),
    ], {
      'target-session': { header: { cwd: managedRoot } },
    }))

    expect(lookup.getSession('target-session')).toEqual({
      id: 'target-session',
      projectId: 'workspace-cleaned',
    })
  })

  test('does not recover cold, mismatched, pathless, or ambiguously matched Sessions', () => {
    const managedRoot = resolve('fixtures', 'cleaned-managed')
    const duplicateRoot = resolve('fixtures', 'duplicate-managed')
    const lookup = createDshLookupPort(contextOf([
      workspace('workspace-cleaned', managedRoot),
      workspace('workspace-duplicate-a', duplicateRoot),
      workspace('workspace-duplicate-b', duplicateRoot),
    ], {
      mismatch: { header: { cwd: resolve('fixtures', 'other') } },
      pathless: { header: {} },
      ambiguous: { header: { cwd: duplicateRoot } },
    }))

    expect(lookup.getSession('cold')).toBeUndefined()
    expect(lookup.getSession('mismatch')).toBeUndefined()
    expect(lookup.getSession('pathless')).toBeUndefined()
    expect(lookup.getSession('ambiguous')).toBeUndefined()
  })
})


test('sidebar identity includes empty cleaned workspaces and cold headers, without granting getSession authority', async () => {
  const root = resolve('fixtures', 'cleaned-root')
  const base = contextOf([workspace('cleaned', root)])
  const ctx = { get: (name: string) => name === 'sessionQuery' ? {
    listSessions: async () => [
      { header: { id: 'cold', cwd: root } },
      { header: { id: 'other', cwd: root + '-lookalike' } },
      { header: { id: 'pathless' } },
    ],
  } : base.get(name) } as unknown as Context
  const lookup = createDshLookupPort(ctx)
  expect(await lookup.getSidebarMemberships!([root])).toEqual([{ managedRoot: root, workspaceIds: ['cleaned'], sessionIds: ['cold'] }])
  expect(lookup.getSession('cold')).toBeUndefined()
})

test('sidebar retains known Workspace memberships if the optional historical query is unavailable', async () => {
  const root = resolve('fixtures', 'managed-root')
  const base = contextOf([workspace('managed', root, ['live'])])
  const ctx = { get: (name: string) => name === 'sessionQuery' ? {
    listSessions: async () => { throw new Error('catalog unavailable') },
  } : base.get(name) } as unknown as Context
  const lookup = createDshLookupPort(ctx)
  expect(await lookup.getSidebarMemberships!([root])).toEqual([{ managedRoot: root, workspaceIds: ['managed'], sessionIds: ['live'] }])
})

describe('workspace schema v3 (DSH >= 0.4.0-rc): no `path` on the entity', () => {
  const root = resolve('fixtures', 'v3-root')

  test('getProject resolves the main directory through the default environment', () => {
    const lookup = createDshLookupPort(contextOf3(
      [v3Workspace('ws-v3', 'env-1', ['session-a'])],
      v3Environments({ 'env-1': root }),
    ))
    expect(lookup.getProject('ws-v3')).toEqual({ id: 'ws-v3', name: 'ws-v3', root })
  })

  test('getProject yields undefined instead of a bogus root when the environment is unreadable', () => {
    const lookup = createDshLookupPort(contextOf3([v3Workspace('ws-v3', 'env-missing')], v3Environments({})))
    expect(lookup.getProject('ws-v3')).toBeUndefined()
  })

  test('getSession maps accounted Sessions and recovers live cwd without throwing on `resolve(undefined)`', () => {
    const lookup = createDshLookupPort(contextOf3(
      [v3Workspace('ws-v3', 'env-1')],
      v3Environments({ 'env-1': root }),
      { 'live-session': { header: { cwd: root } } },
    ))
    expect(lookup.getSession('accounted')).toBeUndefined()
    const withAccount = createDshLookupPort(contextOf3(
      [v3Workspace('ws-v3', 'env-1', ['accounted'])],
      v3Environments({ 'env-1': root }),
    ))
    expect(withAccount.getSession('accounted')).toEqual({ id: 'accounted', projectId: 'ws-v3' })
    expect(lookup.getSession('live-session')).toEqual({ id: 'live-session', projectId: 'ws-v3' })
  })

  test('sidebar memberships match through the environment-derived path', async () => {
    const lookup = createDshLookupPort(contextOf3(
      [v3Workspace('ws-v3', 'env-1', ['member'])],
      v3Environments({ 'env-1': root }),
    ))
    expect(await lookup.getSidebarMemberships!([root])).toEqual([{ managedRoot: root, workspaceIds: ['ws-v3'], sessionIds: ['member'] }])
  })

  test('a v3 registry that lacks `environments` degrades to pathless entities without crashing', async () => {
    const broken = contextOf3([v3Workspace('ws-v3', 'env-1')], v3Environments({}))
    const ctx = { get: (name: string) => name === 'workspaceRegistry'
      ? { list: () => [v3Workspace('ws-v3', 'env-1')], get: () => v3Workspace('ws-v3', 'env-1') }
      : broken.get(name) } as unknown as Context
    const lookup = createDshLookupPort(ctx)
    expect(lookup.getProject('ws-v3')).toBeUndefined()
    expect(await lookup.getSidebarMemberships!([root])).toEqual([{ managedRoot: root, workspaceIds: [], sessionIds: [] }])
  })
})
