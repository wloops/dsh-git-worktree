import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { ownWorkspaceStyles } from './workspace-sidebar-resources.mjs'

// This dev-only npm alias is a build source, not a host compatibility policy.
export const V022_RC3_WORKSPACE_VERSION = '0.2.2-rc.3'
export const WORKSPACE_BROWSER_LEGACY_VIRTUAL_ID = 'virtual:dsh-workspace-browser-legacy'
export const RESOLVED_WORKSPACE_BROWSER_LEGACY_VIRTUAL_ID = `\0${WORKSPACE_BROWSER_LEGACY_VIRTUAL_ID}`

export function readV022Rc3WorkspaceClient() {
  const require = createRequire(import.meta.url)
  return readFileSync(require.resolve('@deepseek-ai/dsh-client-ui-workspace-022-rc3/client'), 'utf8')
}

function once(source, needle, replacement, label) {
  const at = source.indexOf(needle)
  if (at < 0 || at !== source.lastIndexOf(needle)) {
    throw new Error(`Cannot derive Workspace ${V022_RC3_WORKSPACE_VERSION} ${label}: expected one stable source seam`)
  }
  return source.slice(0, at) + replacement + source.slice(at + needle.length)
}

// Pin literal minified seams rather than reformatting the upstream factory.
// Its native context menus, search, navigation, access, and Slots stay intact.
export function decorateV022Rc3WorkspaceClient(source) {
  let derived = source
  const replace = (needle, replacement, label) => { derived = once(derived, needle, replacement, label) }
  replace('const commitWorkspaceDrag=(activeDrag,over)=>{',
    'const protectedWorkspaces=new Set(workspaces.filter(workspace=>workspace.__dshGitWorktreeProtected===true).map(workspace=>workspace.workspaceId));const commitWorkspaceDrag=(activeDrag,over)=>{', 'protected Workspace drag IDs')
  replace('setWorkspaceDrag(null);const owner=parents.get(activeDrag.workspaceId);',
    'setWorkspaceDrag(null);if(protectedWorkspaces.has(activeDrag.workspaceId)||protectedWorkspaces.has(over.id))return;const owner=parents.get(activeDrag.workspaceId);', 'managed Workspace drop')
  replace('const workspaceDragProps=workspaceId===void 0?void 0:', 'const workspaceDragProps=workspaceId===void 0||protectedWorkspaces.has(workspaceId)?void 0:', 'managed Workspace drag origin')
  replace('const compatibleDrag=workspaceDrag!==null&&parents.get(workspaceDrag.workspaceId)===parents.get(group.key);',
    'const compatibleDrag=workspaceDrag!==null&&parents.get(workspaceDrag.workspaceId)===parents.get(group.key)&&!protectedWorkspaces.has(workspaceId);', 'managed Workspace drag target')
  replace('updatedAt:s.updatedAt,', 'updatedAt:s.updatedAt,__dshGitWorktree:s.__dshGitWorktree,__dshGitWorktreeRelocated:s.__dshGitWorktreeRelocated,', 'Session metadata')
  replace('workspace:labelOf(summary),', 'workspace:labelOf(summary),__dshGitWorktree:summary.__dshGitWorktree,', 'search metadata')
  replace('const draggable=drag!==void 0&&reorderable&&!row.blank&&!row.archived;', 'const draggable=drag!==void 0&&reorderable&&!row.blank&&!row.archived&&node.__dshGitWorktree===void 0&&!node.__dshGitWorktreeRelocated;', 'managed Session drag')
  replace('if(source===void 0||target===void 0||source.blank||source.pinned!==drag.pinned',
    'if(source===void 0||target===void 0||source.__dshGitWorktree!==void 0||target.__dshGitWorktree!==void 0||source.__dshGitWorktreeRelocated||target.__dshGitWorktreeRelocated||source.blank||source.pinned!==drag.pinned', 'managed Session drop')
  replace('function SessionHoverContent({node,cwd,now,renderSlot,t}){', `function ManagedWorktreeIdentity({ node, hover = false }) {
    const decoration = node.__dshGitWorktree;
    if (decoration?.kind !== "managed-worktree") return null;
    return (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
      (0, react_jsx_runtime.jsx)("span", {
        className: hover ? Rows_module_css_default.hoverStatus : "dsh-git-worktree-sidebar-icon",
        "data-worktree-state": decoration.state,
        "aria-label": decoration.label,
        children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconBranchOutlineRegular, {})
      }), (hover || decoration.state !== "working") && (0, react_jsx_runtime.jsx)("span", {
        className: hover ? void 0 : "dsh-git-worktree-sidebar-badge",
        "data-worktree-state": decoration.state, children: decoration.label
      })
    ] });
  }
  function SessionHoverContent({node,cwd,now,renderSlot,t}){`, 'Worktree identity component')
  replace('renderSlot(`sidebar.session.row.hover`,{sessionId:node.id}),', '(0,react_jsx_runtime.jsx)(ManagedWorktreeIdentity,{node,hover:true}),renderSlot(`sidebar.session.row.hover`,{sessionId:node.id}),', 'Session hover identity')
  replace('"data-row-key":`session:${node.id}`,', '"data-row-key":`session:${node.id}`,"data-managed-worktree":node.__dshGitWorktree===void 0?void 0:"true",', 'Session row marker')
  replace('(0,react_jsx_runtime.jsx)(`span`,{ref:titleRef,', '(0,react_jsx_runtime.jsx)(ManagedWorktreeIdentity,{node}),(0,react_jsx_runtime.jsx)(`span`,{ref:titleRef,', 'Session row identity')
  replace('className:clsx(Rows_module_css_default.searchResultRow,selected&&Rows_module_css_default.selected,result.archived&&Rows_module_css_default.archived),', 'className:clsx(Rows_module_css_default.searchResultRow,selected&&Rows_module_css_default.selected,result.archived&&Rows_module_css_default.archived),"data-managed-worktree":result.__dshGitWorktree===void 0?void 0:"true",', 'search result marker')
  replace('(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.searchResultTitle,', '(0,react_jsx_runtime.jsx)(ManagedWorktreeIdentity,{node:result}),(0,react_jsx_runtime.jsx)(`span`,{className:Rows_module_css_default.searchResultTitle,', 'search result identity')
  return derived
}

/** Extract the renderer without registering or applying the upstream plugin. */
export function materializeWorkspaceBrowserLegacyModule(source = readV022Rc3WorkspaceClient()) {
  let derived = decorateV022Rc3WorkspaceClient(source)
  // Keep all three CSS bodies and class maps; isolate only ownership/dedup keys.
  derived = derived.replace(/const (tagId(?:\$\d+)?)=`(@deepseek-ai\/dsh-client-ui-workspace\/[^`]+\.module\.css)`;/gu,
    (_match, name, id) => `const ${name} = ${JSON.stringify(id)};`)
  derived = derived.replaceAll('tag.dataset.plugin=`@deepseek-ai/dsh-client-ui-workspace`;', 'tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-workspace";')
  derived = ownWorkspaceStyles(derived, V022_RC3_WORKSPACE_VERSION, 3)
  const opening = 'factory:require=>{'
  const closing = 'exports.apply=apply;exports.inject=inject;return module.exports}});'
  const start = derived.indexOf(opening)
  const end = derived.indexOf(closing)
  if (start < 0 || start !== derived.lastIndexOf(opening) || end <= start || end !== derived.lastIndexOf(closing)) {
    throw new Error('Cannot extract legacy Workspace Browser factory')
  }
  const body = derived.slice(start + opening.length, end)
  return `
import * as cordis from '@deepseek-ai/cordis'
import * as store from '@deepseek-ai/dsh-client-store'
import * as jsxRuntime from 'react/jsx-runtime'
import * as react from 'react'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives'
const modules = {
  '@deepseek-ai/cordis': cordis,
  '@deepseek-ai/dsh-client-store': store,
  'react/jsx-runtime': jsxRuntime,
  'react': react,
  '@deepseek-ai/dsh-client-ui-primitives': primitives,
}
const legacy = ((require) => {${body}
return { WorkspaceBrowser }
})(specifier => {
  const value = modules[specifier]
  if (value === undefined) throw new Error('Unsupported legacy Workspace Browser require: ' + specifier)
  return value
})
export const WorkspaceBrowser = legacy.WorkspaceBrowser
`
}

/** Shared by tsdown and Vitest: tests execute the actual derivative, not a mock. */
export function workspaceBrowserLegacyPlugin() {
  return {
    name: 'workspace-browser-legacy-source',
    resolveId(id) {
      return id === WORKSPACE_BROWSER_LEGACY_VIRTUAL_ID ? RESOLVED_WORKSPACE_BROWSER_LEGACY_VIRTUAL_ID : null
    },
    load(id) {
      return id === RESOLVED_WORKSPACE_BROWSER_LEGACY_VIRTUAL_ID ? materializeWorkspaceBrowserLegacyModule() : null
    },
  }
}
