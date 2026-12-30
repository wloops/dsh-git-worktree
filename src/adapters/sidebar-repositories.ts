/** Read-only Git administrative links used only for sidebar navigation. */
import { lstat, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { SidebarRepositoryGroup } from '../ports.js'
import type { WorkspaceLike } from './lookup.js'

interface Identity { root: string; common: string; primary: string }

async function directory(path: string): Promise<string> {
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory()) throw new Error('not a directory')
  return canonical
}

/** Never infer repository identity from names, prefixes, branches or remotes. */
async function identity(path: string): Promise<Identity | undefined> {
  try {
    let root = await directory(path)
    for (;;) {
      const marker = join(root, '.git')
      let metadata
      try { metadata = await lstat(marker) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
        const parent = dirname(root)
        if (parent === root) return undefined
        root = parent
        continue
      }
      let gitDir: string
      if (metadata.isDirectory() || metadata.isSymbolicLink()) gitDir = await directory(marker)
      else {
        const match = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(await readFile(marker, 'utf8'))
        if (!match) return undefined
        gitDir = await directory(resolve(root, match[1]!))
      }
      let common = gitDir
      try { common = await directory(resolve(gitDir, (await readFile(join(gitDir, 'commondir'), 'utf8')).trim())) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined }
      // Require real Git storage, not an arbitrary .git-shaped path.
      await stat(join(common, 'HEAD'))
      await directory(join(common, 'objects'))
      if (gitDir !== common) {
        // A registered worktree link must point back to this very marker.
        const backlink = (await readFile(join(gitDir, 'gitdir'), 'utf8')).trim()
        if (await realpath(resolve(gitDir, backlink)) !== await realpath(marker)) return undefined
      }
      // A bare repository has no real Local Workspace to promote. Fail open.
      const primary = await directory(dirname(common))
      if (await directory(join(primary, '.git')) !== common) return undefined
      return { root, common, primary }
    }
  } catch { return undefined }
}

export async function sidebarRepositoryGroups(
  workspaces: readonly WorkspaceLike[],
  headers: readonly { id: string; cwd?: string }[],
  managedRoots: readonly string[],
): Promise<SidebarRepositoryGroup[]> {
  const cache = new Map<string, Promise<Identity | undefined>>()
  const inspect = (path: string) => {
    let result = cache.get(path)
    if (!result) { result = identity(path); cache.set(path, result) }
    return result
  }
  // A workspace whose root cannot be resolved (schema v3 without a readable
  // environment) simply has no repository identity.
  const workspaceFacts = await Promise.all(workspaces.map(async workspace => ({
    workspace,
    fact: typeof workspace.path === 'string' ? await inspect(workspace.path) : undefined,
  })))
  const headerFacts = await Promise.all(headers.map(async header => ({ header, fact: typeof header.cwd === 'string' ? await inspect(header.cwd) : undefined })))
  const managedFacts = await Promise.all(managedRoots.map(async root => ({ root, fact: await inspect(root) })))
  const groups: SidebarRepositoryGroup[] = []
  for (const common of new Set(workspaceFacts.flatMap(item => item.fact ? [item.fact.common] : []))) {
    const members = workspaceFacts.filter(item => item.fact?.common === common)
    const primary = members.filter(item => item.fact!.root === item.fact!.primary)
    // Nested accounts may join the group but must never become its Local primary.
    const exactPrimary = []
    for (const item of primary) {
      try {
        if (typeof item.workspace.path === 'string' && await directory(item.workspace.path) === item.fact!.primary) exactPrimary.push(item)
      } catch { /* disappeared */ }
    }
    if (exactPrimary.length !== 1) continue
    const siblings = members.filter(item => item.fact!.root !== item.fact!.primary)
    const coldSiblings = headerFacts.filter(item => item.fact?.common === common && item.fact.root !== item.fact.primary)
    if (!siblings.length && !coldSiblings.length) continue
    const local = exactPrimary[0]!.workspace
    groups.push({
      project: { id: local.id, name: local.title },
      managedRoots: managedFacts.filter(item => item.fact?.common === common).map(item => item.root),
      workspaceIds: siblings.map(item => item.workspace.id),
      sessionIds: [...new Set([...siblings.flatMap(item => [...item.workspace.sessionIds]), ...coldSiblings.map(item => item.header.id)])],
    })
  }
  return groups
}
