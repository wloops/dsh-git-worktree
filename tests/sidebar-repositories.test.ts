import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { sidebarRepositoryGroups } from '../src/adapters/sidebar-repositories.js'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
const ws = (id: string, path: string, sessionIds: string[] = []) => ({ id, title: id, path, sessionIds })
function git(path: string, ...args: string[]) {
  return execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' } })
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'sidebar-git-')); roots.push(root)
  const local = join(root, 'local'), sibling = join(root, 'manual')
  await mkdir(local); git(local, 'init'); git(local, 'commit', '--allow-empty', '-m', 'initial')
  git(local, 'worktree', 'add', '--detach', sibling)
  return { root, local, sibling }
}

test('groups real linked siblings, nested accounts and cold headers without ownership or paths', async () => {
  const { local, sibling } = await fixture()
  const nested = join(sibling, 'nested'); await mkdir(nested)
  const groups = await sidebarRepositoryGroups([ws('local', local), ws('manual', sibling, ['live']), ws('nested', nested)], [{ id: 'cold', cwd: nested }], [])
  expect(groups).toEqual([{ project: { id: 'local', name: 'local' }, managedRoots: [], workspaceIds: ['manual', 'nested'], sessionIds: ['live', 'cold'] }])
})

test('canonicalizes symlink aliases and preserves registry root evidence', async () => {
  const { root, local, sibling } = await fixture()
  const alias = join(root, 'alias'); await symlink(local, alias, 'dir')
  const groups = await sidebarRepositoryGroups([ws('local', alias), ws('manual', sibling)], [], [sibling, join(root, 'missing')])
  expect(groups[0]?.project.id).toBe('local')
  expect(groups[0]?.managedRoots).toEqual([sibling])
})

test('unrelated clones and prefix lookalikes never group', async () => {
  const { root, local } = await fixture()
  const clone = join(root, 'local-clone'); git(root, 'clone', local, clone)
  expect(await sidebarRepositoryGroups([ws('local', local), ws('clone', clone)], [], [])).toEqual([])
})

test('ambiguous or absent Local primary fails open', async () => {
  const { local, sibling } = await fixture()
  expect(await sidebarRepositoryGroups([ws('a', local), ws('b', local), ws('manual', sibling)], [], [])).toEqual([])
  expect(await sidebarRepositoryGroups([ws('manual', sibling)], [], [])).toEqual([])
})

test('bare repository linked worktrees do not invent a Local primary', async () => {
  const { root, local } = await fixture()
  const bare = join(root, 'bare.git'), sibling = join(root, 'bare-sibling')
  git(root, 'clone', '--bare', local, bare); git(bare, 'worktree', 'add', '--detach', sibling)
  expect(await sidebarRepositoryGroups([ws('bare', bare), ws('linked', sibling)], [], [])).toEqual([])
})
