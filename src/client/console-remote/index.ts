import { registerNativeWorkspaceDecorations } from '../workspace-sidebar/native.js'
import { apply as applyV022Workspace, inject as v022WorkspaceInject } from 'virtual:dsh-official-workspace-client-022'
import { apply as applyV022Rc3Workspace, inject as v022Rc3WorkspaceInject } from 'virtual:dsh-official-workspace-client-022-rc3'
import { readClientLanguage } from '../i18n.js'
import { createTranslator } from '../../i18n/core.js'
import { transportMessages } from '../../i18n/transport-messages.js'
import type { Context } from '@deepseek-ai/cordis'
import type { ClientRemote } from '@deepseek-ai/dsh-api-gateway/client'
import type { WorktreeConsoleAdapter } from '../../console-contract.js'
import contribution, { type GitWorktreeRemote } from '../../console-remote/remote.js'
import { apply as applyToolViews, inject as toolViewInject } from '../index.js'
import { registerManagedWorkspaceSidebar } from '../workspace-sidebar/index.js'
import { apply as applyOfficialWorkspace, inject as officialWorkspaceInject } from 'virtual:dsh-official-workspace-client'
import { apply as applyNextWorkspace, inject as nextWorkspaceInject } from 'virtual:dsh-official-workspace-client-next'
import { apply as applyAlphaWorkspace, inject as alphaWorkspaceInject } from 'virtual:dsh-official-workspace-client-alpha'
import { apply as applyRc5Workspace, inject as rc5WorkspaceInject } from 'virtual:dsh-official-workspace-client-rc5'
import { createWorktreeConsoleRemoteAdapter } from './adapter.js'

export { createWorktreeConsoleRemoteAdapter } from './adapter.js'

/**
 * Activate on nearly the same prerequisites as the official Workspace Client.
 * The conversation-dependent Worktree surfaces run in a child fiber below so
 * the Workspace service can break the uiConversation -> uiWorkspace boot edge.
 *
 * The modern (0.2.x) official Browser additionally injects
 * `remote.directoryPicker`, whose provider entry waits for `uiWorkspace`
 * itself. Requiring it here would deadlock the web boot: this entry could not
 * provide `uiWorkspace` before the picker activates, and the picker would wait
 * for `uiWorkspace` forever. The picker is therefore resolved lazily at call
 * time through the managed context proxy (see officialContextProxy).
 */
export const inject = officialWorkspaceInject.filter(service => service !== 'remote.directoryPicker')

interface ConsoleClientContext extends Context {
  remote: ClientRemote & { gitWorktree: GitWorktreeRemote }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    worktreeConsole: WorktreeConsoleAdapter
  }
}

/** Mount the package-owned strict Remote contribution in this Client fiber. */
export async function apply(ctx: ConsoleClientContext): Promise<void> {
  const disposeRemote = await ctx.remote.$mount(contribution)
  ctx.effect(() => disposeRemote)
  const remote = ctx.get('remote.gitWorktree') as GitWorktreeRemote | undefined
  const getLanguage = () => readClientLanguage(ctx.get('locale'))
  if (remote === undefined) throw new Error(createTranslator(transportMessages, getLanguage())('mountFailed'))
  const adapter = createWorktreeConsoleRemoteAdapter(remote, getLanguage)
  ctx.provide('worktreeConsole', adapter)

  const mountNative = (child: Context): void => {
    registerNativeWorkspaceDecorations(child as unknown as Parameters<typeof registerNativeWorkspaceDecorations>[0], adapter)
  }
  const mountSidebar = (required: string[], applyWorkspace?: typeof applyOfficialWorkspace): void => {
    // Keep partial registrations in a separate fiber so Cordis rolls them back on failure.
    ctx.inject(required, child => {
      // A provider still starting owns the service too. Pinned apply is synchronous.
      if (child.get('uiWorkspace', false) !== undefined) {
        child.logger.warn('dsh-git-worktree: uiWorkspace is already registered; keeping the existing Browser without Worktree grouping or managed sidebar action guards.')
        mountNative(child)
        return
      }
      registerManagedWorkspaceSidebar(
        child as unknown as Parameters<typeof registerManagedWorkspaceSidebar>[0], adapter, applyWorkspace,
      )
    })
  }

  // Select the pinned Browser by Host artifact, not by service startup order.
  const topology = await adapter.sidebarTopology()
  const flavor = topology.ok ? topology.value.workspaceClientFlavor : undefined
  let toolServices = toolViewInject
  if (flavor === 'legacy') {
    if (typeof (ctx.get('sessions') as { open?: unknown }).open !== 'function') {
      throw new Error('Legacy Workspace Browser requires sessions.open().')
    }
    mountSidebar([])
  } else if (flavor === 'modern' || flavor === 'modern-rc5' || flavor === 'modern-022' || flavor === 'modern-022-rc3') {
    const modernFactories = {
      modern: [officialWorkspaceInject, applyOfficialWorkspace],
      'modern-rc5': [rc5WorkspaceInject, applyRc5Workspace],
      'modern-022': [v022WorkspaceInject, applyV022Workspace],
      'modern-022-rc3': [v022Rc3WorkspaceInject, applyV022Rc3Workspace],
    } as const
    const [services, applyWorkspace] = modernFactories[flavor]
    // Providing uiWorkspace must not wait for the picker that depends on it.
    mountSidebar(services.filter(service => service !== 'remote.directoryPicker'), applyWorkspace)
    toolServices = [...toolViewInject, 'uiWorkspace']
  } else if (flavor === 'alpha' || flavor === 'next') {
    const [required, applyWorkspace] = flavor === 'alpha'
      ? [alphaWorkspaceInject, applyAlphaWorkspace] as const
      : [nextWorkspaceInject, applyNextWorkspace] as const
    mountSidebar(required, applyWorkspace)
    toolServices = [...toolViewInject, 'uiWorkspace']
  } else {
    // Unknown Host or unavailable metadata: do not take over the official Browser.
    ctx.inject([], mountNative)
  }
  // Depend on navigation itself, not on which Browser supplied it.
  ctx.inject(toolServices, child => {
    applyToolViews(child as unknown as Parameters<typeof applyToolViews>[0], adapter)
  })
}
