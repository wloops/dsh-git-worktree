import { JSDOM } from 'jsdom'
import { Session } from '@deepseek-ai/dsh-session'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { act, cleanup, render } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { mountDeferredWorktree } from '../src/deferred-worktree.js'
import { DeferredWorktreeToggle } from '../src/client/pre-session/DeferredWorktreeToggle.js'
import type { PreSessionWorktreeServices } from '../src/client/actions.js'
import { createWorktreeConsoleAdapterFixture } from './support/worktree-console.js'

test.each(['same controller', 'reloaded controller'])('polling does not report creation during step revalidation (%s)', async (mode) => {
  // Use the browser DOM without replacing the Node Host's AbortSignal.
  const dom = new JSDOM('', { url: 'http://localhost/' })
  vi.stubGlobal('window', dom.window)
  vi.stubGlobal('document', dom.window.document)
  vi.useFakeTimers()
  const creation = Promise.withResolvers<string>()
  const validation = Promise.withResolvers<string>()
  try {
    const session = Session.create('issue-18' as never)
    const agent = { id: session.id, session, inbox: { nextStep: [] } } as unknown as Agent
    const signal = new AbortController().signal
    const root = '/managed-worktree'
    let cwd = '/local'
    type PreStep = (event: { agent: Agent; signal: AbortSignal }, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>
    const hooks: { preStep?: PreStep } = {}
    const set = vi.fn(async (_agent: Agent, path: string) => { cwd = path; return path })
    const ctx = {
      get: (name: string) => name === 'workingDirectory' ? { get: () => cwd, set } : undefined,
      on: (name: string, hook: PreStep) => { if (name === 'agent/pre-step') hooks.preStep = hook },
      effect() {},
    } as unknown as Context
    const ensureTarget = vi.fn<(_agent: Agent, onCreating: () => void) => Promise<string>>()
      .mockImplementationOnce((_agent, onCreating) => {
        onCreating()
        return creation.promise
      })
      .mockImplementationOnce(() => validation.promise)
    let controller = mountDeferredWorktree(ctx, ensureTarget)
    const next = vi.fn(async (): Promise<PreStepDecision> => ({ kind: 'enter', messages: [] }))
    controller.update(agent, true)

    const adapter = createWorktreeConsoleAdapterFixture().adapter
    const readState = vi.fn(async () => ({ ok: true as const, value: controller.state(agent) }))
    adapter.deferredWorktree = readState
    const view = render(<DeferredWorktreeToggle sessionId={session.id} blank={false} adapter={adapter} services={{} as PreSessionWorktreeServices} legacy={null} />)
    await act(async () => {})
    expect(readState).toHaveBeenCalledTimes(1)

    const first = hooks.preStep!({ agent, signal }, next)
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(readState).toHaveBeenCalledTimes(2)
      expect(view.getByRole('status').textContent).toBe('正在创建 Worktree，消息等待中')
      expect(next).not.toHaveBeenCalled()
    } finally {
      creation.resolve(root)
      await first
    }
    expect(controller.state(agent).phase).toBe('ready')
    expect(cwd).toBe(root)
    if (mode === 'reloaded controller') controller = mountDeferredWorktree(ctx, ensureTarget)

    const subsequent = hooks.preStep!({ agent, signal }, next)
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(1500) })
      expect(readState).toHaveBeenCalledTimes(3)
      expect(ensureTarget).toHaveBeenCalledTimes(2)
      expect(next).toHaveBeenCalledTimes(1)
      expect(view.queryByRole('status')).toBeNull()
    } finally {
      validation.resolve(root)
      await subsequent
    }
    expect(next).toHaveBeenCalledTimes(2)
    expect(set).toHaveBeenCalledTimes(1)
    expect(cwd).toBe(root)
    expect(controller.state(agent).phase).toBe('ready')
  } finally {
    cleanup()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    dom.window.close()
  }
})
