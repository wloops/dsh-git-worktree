import type { Context } from '@deepseek-ai/cordis'
import type { ClientRemote } from '@deepseek-ai/dsh-api-gateway/client'
import type { WorktreeConsoleAdapter } from '../../console-contract.js'
import contribution, { type GitWorktreeRemote } from '../../console-remote/remote.js'
import { createTranslator } from '../../i18n/core.js'
import { transportMessages } from '../../i18n/transport-messages.js'
import { readClientLanguage } from '../i18n.js'
import { apply as applyToolViews, inject as toolViewInject } from '../index.js'
import { registerManagedWorkspaceSidebar, type SidebarContext } from '../workspace-sidebar/index.js'
import { createWorktreeConsoleRemoteAdapter } from './adapter.js'

export { createWorktreeConsoleRemoteAdapter } from './adapter.js'

export const inject = ['remote', 'slots']

interface ConsoleClientContext extends Context {
  remote: ClientRemote & { gitWorktree: GitWorktreeRemote }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    worktreeConsole: WorktreeConsoleAdapter
  }
}

export async function apply(ctx: ConsoleClientContext): Promise<void> {
  const disposeRemote = await ctx.remote.$mount(contribution)
  ctx.effect(() => disposeRemote)
  const remote = ctx.get('remote.gitWorktree') as GitWorktreeRemote | undefined
  const getLanguage = () => readClientLanguage(ctx.get('locale'))
  if (remote === undefined) throw new Error(createTranslator(transportMessages, getLanguage())('mountFailed'))
  const adapter = createWorktreeConsoleRemoteAdapter(remote, getLanguage)
  ctx.provide('worktreeConsole', adapter)

  // Elect a view, not a service. When the required faces/seat are absent or
  // withdrawn the official renderer still owns its original registration.
  ctx.inject(['workspaces', 'sessions', 'uiWorkspace', 'locale', 'contextMenus'], child => {
    registerManagedWorkspaceSidebar(child as unknown as SidebarContext, adapter)
  })
  ctx.inject([...toolViewInject, 'uiWorkspace'], child => {
    applyToolViews(child as unknown as Parameters<typeof applyToolViews>[0], adapter)
  })
}
