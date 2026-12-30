/**
 * DSH lookup adapter: maps sessions and projects onto the harness's
 * `workspaceRegistry` service (retrieved dynamically, like the ecosystem's
 * plugins, because the published package version lags the rc.6 runtime). A
 * session's project is found by scanning workspace session accounts; when a
 * cleaned immutable cwd makes Harness filter a still-live Session from that
 * projection, the immutable live header may restore the exact mapping. A
 * project record maps to a workspace's `id`/`title`/`path`. Missing service or
 * records degrade to `undefined`, which the state machine treats as
 * recovery/orphan facts rather than failures.
 * @module dsh-git-worktree/adapters/lookup
 */

import { workingDirectoryPort } from '../deferred-worktree.js'
import { sidebarRepositoryGroups } from './sidebar-repositories.js'
import type { Session } from '@deepseek-ai/dsh-session'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionCheckoutLookupPort, SessionCheckoutProjectRecord, SessionCheckoutSessionRecord } from '../ports.js'

/** Minimal structural view of the harness workspace registry (see `@deepseek-ai/dsh-workspace`). */
export interface WorkspaceLike {
  readonly id: string
  readonly title: string
  readonly sessionIds: readonly string[]
  /**
   * Schema v2 stored the main directory directly on the workspace record.
   * Schema v3 (DSH >= 0.4.0-rc) removed it in favour of
   * {@link WorkspaceRegistryLike.environments}; keep it optional so both
   * shapes satisfy this interface.
   */
  readonly path?: string
  readonly defaultEnvironmentId?: string
}

/** Minimal structural view of the v3 workspace environments store. */
export interface WorkspaceEnvironmentsLike {
  /** The main directory of the environment; throws on an unknown id. */
  mainDirectory(id: string): string
  get?(id: string): { readonly resources?: readonly { readonly path?: string }[] } | undefined
}

export interface WorkspaceRegistryLike {
  list(): WorkspaceLike[]
  get(id: string): WorkspaceLike | undefined
  resolveByPath(path: string): Promise<WorkspaceLike | undefined>
  create(path: string, title?: string): Promise<WorkspaceLike>
  delete(id: string): Promise<boolean>
  /** Present only on the DSH >= 0.4.0-rc.2 (workspace schema v3) registry. */
  readonly environments?: WorkspaceEnvironmentsLike
}

interface LiveSessionLike {
  readonly header?: { readonly cwd?: unknown }
}

interface SessionStoreLike {
  get(sessionId: string): LiveSessionLike | undefined
}

function isWorkspaceRegistryLike(value: unknown): value is WorkspaceRegistryLike {
  return Boolean(value)
    && typeof value === 'object'
    && typeof (value as WorkspaceRegistryLike).list === 'function'
    && typeof (value as WorkspaceRegistryLike).get === 'function'
}

function isSessionStoreLike(value: unknown): value is SessionStoreLike {
  return Boolean(value)
    && typeof value === 'object'
    && typeof (value as SessionStoreLike).get === 'function'
}

function sameResolvedPath(left: string, right: string): boolean {
  const normalizedLeft = resolve(left)
  const normalizedRight = resolve(right)
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight
}

/**
 * Resolve a workspace's main directory across Harness workspace schemas.
 *
 * Schema v2 stored `path` directly on the workspace record. Schema v3 (DSH
 * >= 0.4.0-rc) removed it: the path lives on the workspace's default
 * environment, whose first resource is the main directory. Reading `path` on
 * a v3 entity yields `undefined`, which downstream `existsSync` calls report
 * as a missing project root (`project_root_missing`).
 */
function workspaceRoot(registry: WorkspaceRegistryLike | undefined, workspace: WorkspaceLike): string | undefined {
  if (typeof workspace.path === 'string') return workspace.path
  const environments = registry?.environments
  const environmentId = workspace.defaultEnvironmentId
  if (environmentId === undefined || environments === undefined) return undefined
  try {
    const main = environments.mainDirectory?.(environmentId)
    if (typeof main === 'string') return main
  } catch {
    // Unknown environment: fall through to the raw record.
  }
  const resource = environments.get?.(environmentId)?.resources?.[0]
  return typeof resource?.path === 'string' ? resource.path : undefined
}

/**
 * Expose v3 workspace entities under the v2 `path` spelling for consumers
 * that read `workspace.path`. Derived entities stay prototype-chained
 * (getters such as `title` and `sessionIds` keep working); v2 records pass
 * through untouched, and entities whose root cannot be resolved keep no path
 * so callers degrade to "unknown project" instead of a bogus value.
 */
function withWorkspaceRoots(registry: WorkspaceRegistryLike | undefined, workspaces: readonly WorkspaceLike[]): WorkspaceLike[] {
  return workspaces.map(workspace => {
    if (typeof workspace.path === 'string') return workspace
    const root = workspaceRoot(registry, workspace)
    return root === undefined ? workspace : Object.assign(Object.create(workspace), { path: root })
  })
}

/** Build the lookup port over Harness workspace and live-session projections. */
export function createDshLookupPort(ctx: Context): SessionCheckoutLookupPort {
  const registry = (): WorkspaceRegistryLike | undefined => {
    const candidate: unknown = ctx.get('workspaceRegistry')
    return isWorkspaceRegistryLike(candidate) ? candidate : undefined
  }
  const sessions = (): SessionStoreLike | undefined => {
    const candidate: unknown = ctx.get('sessions')
    return isSessionStoreLike(candidate) ? candidate : undefined
  }

  const sidebarHeaders = async (): Promise<{ id: string; cwd?: string }[]> => {
    const query = ctx.get('sessionQuery') as {
      listSessions?(): Promise<readonly { header: { id: string; cwd?: string } }[]>
    } | undefined
    try {
      return query?.listSessions ? (await query.listSessions()).map(item => item.header) : []
    } catch {
      // The optional historical catalog does not invalidate known Workspace membership.
      return []
    }
  }

  return {
    getSessionWorkingDirectory: sessionId => {
      const session = sessions()?.get(sessionId)
      return session ? workingDirectoryPort(ctx)?.get(session as Session) : undefined
    },
    getSidebarRepositoryGroups: async managedRoots => {
      const reg = registry()
      const workspaces = withWorkspaceRoots(reg, reg?.list() ?? [])
      return sidebarRepositoryGroups(workspaces, await sidebarHeaders(), managedRoots)
    },
    getSidebarMemberships: async (managedRoots) => {
      if (managedRoots.length === 0) return []
      const reg = registry()
      const workspaces = withWorkspaceRoots(reg, reg?.list() ?? [])
      // A missing directory must not erase historical navigation identity.
      const headers = await sidebarHeaders()
      return [...new Set(managedRoots)].map(managedRoot => {
        const matches = workspaces.filter(workspace => {
          const root = workspaceRoot(reg, workspace)
          return root !== undefined && sameResolvedPath(root, managedRoot)
        })
        return {
          managedRoot,
          workspaceIds: matches.map(workspace => workspace.id),
          sessionIds: [...new Set([
            ...matches.flatMap(workspace => [...workspace.sessionIds]),
            ...headers.filter(header => typeof header.cwd === 'string' && sameResolvedPath(header.cwd, managedRoot))
              .map(header => header.id),
          ])],
        }
      })
    },
    getSession: (sessionId): SessionCheckoutSessionRecord | undefined => {
      const reg = registry()
      const workspaces = reg?.list() ?? []
      for (const workspace of workspaces) {
        if (workspace.sessionIds.includes(sessionId)) {
          return { id: sessionId, projectId: workspace.id }
        }
      }

      // Harness filters Workspace.sessionIds when an immutable cwd no longer
      // resolves. A cleaned delivered Session can still be live and retain that
      // exact cwd in its header, so recover only this authenticated live case.
      const liveCwd = sessions()?.get(sessionId)?.header?.cwd
      if (typeof liveCwd !== 'string') return undefined
      const matches = workspaces.filter(workspace => {
        const root = workspaceRoot(reg, workspace)
        return root !== undefined && sameResolvedPath(root, liveCwd)
      })
      return matches.length === 1
        ? { id: sessionId, projectId: matches[0]!.id }
        : undefined
    },
    getProject: (projectId): SessionCheckoutProjectRecord | undefined => {
      const reg = registry()
      const workspace = reg?.get(projectId)
      if (workspace === undefined) return undefined
      const root = workspaceRoot(reg, workspace)
      return root === undefined
        ? undefined
        : { id: workspace.id, name: workspace.title, root }
    },
  }
}
