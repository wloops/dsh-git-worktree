// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  decorateV022Rc3WorkspaceClient,
  materializeWorkspaceBrowserLegacyModule,
  readV022Rc3WorkspaceClient,
  workspaceBrowserLegacyPlugin,
} from '../scripts/workspace-sidebar-upstream-022-rc3.mjs'

const source = readV022Rc3WorkspaceClient()
const derived = decorateV022Rc3WorkspaceClient(source)

// Evaluate individual original factory functions to exercise the exact patched
// drag/data seams without mocking or mounting the whole Workspace plugin.
function factoryFunction(name: string, nextName: string, globals: Record<string, unknown> = {}) {
  const start = derived.indexOf(`function ${name}(`)
  const end = derived.indexOf(`function ${nextName}(`, start)
  expect(start).toBeGreaterThan(-1)
  expect(end).toBeGreaterThan(start)
  return runInContext(`(${derived.slice(start, end)})`, createContext(globals))
}

describe('legacy Workspace Browser build derivative', () => {
  it('uses one static dev source pin, with no runtime version/hash election', () => {
    const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(manifest.devDependencies['@deepseek-ai/dsh-client-ui-workspace-022-rc3'])
      .toBe('npm:@deepseek-ai/dsh-client-ui-workspace@0.2.2-rc.3')
    const materializer = readFileSync('scripts/workspace-sidebar-upstream-022-rc3.mjs', 'utf8')
    expect(materializer).not.toMatch(/createHash|sha256|manifest\.version|verifyV022/)
    expect(derived).not.toContain('__dshGitWorktreeManagedGuard')
  })

  it('exports only the Browser and never registers or applies the upstream plugin', async () => {
    const renderer = await import('virtual:dsh-workspace-browser-legacy')
    expect(Object.keys(renderer)).toEqual(['WorkspaceBrowser'])
    expect(typeof renderer.WorkspaceBrowser).toBe('function')
    const module = materializeWorkspaceBrowserLegacyModule()
    expect(module).not.toContain('window.__ModuleLoader__.load')
    expect(module).not.toContain('exports.apply=apply')
    expect(module).not.toContain('export const apply')
    expect(module).toContain('return { WorkspaceBrowser }')
  })

  it('preserves all original CSS bytes/class maps but isolates style ownership', () => {
    const module = materializeWorkspaceBrowserLegacyModule()
    const css = (text: string) => [...text.matchAll(/const css(?:\$\d+)?=(`(?:\\.|[^`])*`)/gu)].map(match => match[1])
    expect(css(source)).toHaveLength(3)
    expect(css(module)).toEqual(css(source))
    expect([...module.matchAll(/tag\.dataset\.plugin = "dsh-git-worktree"/gu)]).toHaveLength(3)
    expect([...module.matchAll(/const tagId(?:\$\d+)? = "dsh-git-worktree\/workspace-0\.2\.2-rc\.3\//gu)]).toHaveLength(3)
    expect(module).not.toContain('tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-workspace"')
    for (const name of ['Rows_module_css_default', 'WorkspaceBrowser_module_css_default']) {
      const declaration = (text: string) => text.slice(text.indexOf(`var ${name}=`), text.indexOf(';', text.indexOf(`var ${name}=`)))
      expect(declaration(module)).toEqual(declaration(source))
    }
  })

  it('fails closed on missing or duplicate structural seams, not source fingerprints', () => {
    const needle = 'updatedAt:s.updatedAt,'
    expect(() => decorateV022Rc3WorkspaceClient(source.replace(needle, 'updatedAt:s.changedAt,'))).toThrow('Session metadata')
    expect(() => decorateV022Rc3WorkspaceClient(source + needle)).toThrow('Session metadata')
    expect(() => materializeWorkspaceBrowserLegacyModule(source + '\n// unrelated build comment')).not.toThrow()
  })

  it('retains native child slot names and managed visual seams', () => {
    for (const name of ['sidebar.session.row.hover', 'sidebar.workspaces.session.row.action', 'sidebar.workspaces.directoryFlow']) {
      expect(derived).toContain(name)
    }
    expect(derived).toContain('protectedWorkspaces.has(activeDrag.workspaceId)||protectedWorkspaces.has(over.id)')
    expect(derived).toContain('node.__dshGitWorktree===void 0&&!node.__dshGitWorktreeRelocated')
    const identity = derived.slice(derived.indexOf('function ManagedWorktreeIdentity'), derived.indexOf('function SessionHoverContent'))
    expect(identity).toContain('node.__dshGitWorktree')
    expect(identity).not.toContain('__dshGitWorktreeRelocated')
  })

  it('carries relocation metadata to rendered nodes without inventing a badge', () => {
    const sessionNode = factoryFunction('sessionNode', 'deriveGroups', {
      visiblePendingKind: () => undefined,
      sessionTitle: (session: { title: string }) => session.title,
      runningChildCount: () => 0,
    })
    const row = sessionNode({ id: 'relocated', title: 'moved', updatedAt: 'now', __dshGitWorktreeRelocated: true }, {}, new Map(), new Set(), new Set())
    expect(row.__dshGitWorktreeRelocated).toBe(true)
    expect(row.__dshGitWorktree).toBeUndefined()
  })

  it('blocks relocated and managed sessions as both drag source and target', () => {
    // Find the reorder function by its unique guard, rather than relying on a
    // guessed helper name from another upstream release.
    const guard = derived.indexOf('if(source===void 0||target===void 0||source.__dshGitWorktree')
    const start = derived.lastIndexOf('function ', guard)
    const end = derived.indexOf('function workspaceGroupHalf(', guard)
    const reorder = runInContext(`(${derived.slice(start, end)})`, createContext({ pinCurrentBlank: (ids: string[]) => ids }))
    expect(typeof reorder).toBe('function')
    // The exact function parameter names are part of the original source.
    expect(derived.slice(start, start + 200)).toContain('function ')
    const args = derived.slice(start, derived.indexOf('){', start))
    expect(args).toContain('drag')
    // Assert the guard's boolean behavior directly with real patched expression.
    const expression = derived.slice(guard + 3, derived.indexOf(')return;', guard))
    const blocked = (source: object, target: object) => runInContext(expression, createContext({ source, target, drag: { pinned: false }, order: ['a', 'b'] }))
    const a = { id: 'a', pinned: false, blank: false }
    const b = { id: 'b', pinned: false, blank: false }
    expect(blocked(a, b)).toBe(false)
    for (const decoration of [{ __dshGitWorktreeRelocated: true }, { __dshGitWorktree: { kind: 'managed-worktree' } }]) {
      expect(blocked({ ...a, ...decoration }, b)).toBe(true)
      expect(blocked(a, { ...b, ...decoration })).toBe(true)
    }
  })

  it('shares a lazy virtual module plugin across build and test', () => {
    const plugin = workspaceBrowserLegacyPlugin()
    expect(plugin.resolveId('unrelated')).toBeNull()
    expect(plugin.load('unrelated')).toBeNull()
    const resolved = plugin.resolveId('virtual:dsh-workspace-browser-legacy')
    expect(resolved).toBe('\0virtual:dsh-workspace-browser-legacy')
    expect(plugin.load(resolved!)).toBe(materializeWorkspaceBrowserLegacyModule())
  })
})
