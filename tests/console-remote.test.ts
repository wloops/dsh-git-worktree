// @vitest-environment jsdom

import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry, type Agent } from '@deepseek-ai/dsh-agent'
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { describe, expect, it, vi } from 'vitest'
import { apply as applyTypertLoader, inject as typertLoaderInject, validateTypertManifest } from '@deepseek-ai/dsh-typert-loader'
import { WORKTREE_CONSOLE_DESCRIPTORS, WORKTREE_CONSOLE_REMOTE } from '../src/console-remote/descriptors.js'
import { TYPERT } from '../src/console-remote/typert.js'
import { WorktreeConsoleService } from '../src/console-host/service.js'
import type { WorktreeConsoleControlPlane } from '../src/console-host/control-plane.js'
import { createWorktreeConsoleRemoteAdapter } from '../src/client/console-remote/adapter.js'
import { createWorktreeConsoleAdapterFixture } from './support/worktree-console.js'
import { currentHostLanguage } from '../src/i18n/host.js'
import { loadOfficialBrowserClient } from './support/official-client.js'

// Test-only principal kind: no policy is registered, so it must not gain access.
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    compatibilityTest: { readonly kind: 'compatibilityTest' }
  }
}

async function loadRemoteClientModule(): Promise<{ apply: (ctx: Context) => void; inject: string[] }> {
  return loadOfficialBrowserClient('@deepseek-ai/dsh-api-gateway')
}

const METHODS = [
  'sidebarTopology',
  'deferredWorktree',
  'current',
  'list',
  'preflightCreate',
  'createWithInitialCommit',
  'create',
  'inspect',
  'reviewDiff',
  'acceptanceCheck',
  'preflight',
  'previewRecoveryPreflight',
  'preparePreviewRecoveryAnalysis',
  'createPreviewRecoveryHandoff',
  'preview',
  'checkpoint',
  'resumeRevision',
  'prepareReviewRegeneration',
  'rollbackPreview',
  'discard',
  'finalize',
  'finalizePreview',
  'setRetention',
  'retryCleanup',
  'beginNextIteration',
]

describe('manual strict Worktree Console Remote contribution', () => {
  it('shares one strict descriptor set between Host and Client artifacts', () => {
    expect(validateTypertManifest('dsh-git-worktree', TYPERT)).toBe(TYPERT)
    expect(TYPERT.invocations).toBe(WORKTREE_CONSOLE_DESCRIPTORS)
    expect(WORKTREE_CONSOLE_REMOTE.descriptors).toBe(WORKTREE_CONSOLE_DESCRIPTORS)
    expect(WORKTREE_CONSOLE_DESCRIPTORS.map((descriptor) => descriptor.method)).toEqual(METHODS)
    for (const descriptor of WORKTREE_CONSOLE_DESCRIPTORS) {
      expect(descriptor.namespace).toBe('gitWorktree')
      expect(descriptor.service).toBe('gitWorktree')
      expect(descriptor.result.mode).toBe('strict')
      if (descriptor.method === 'sidebarTopology') {
        expect(descriptor.parameters.map(parameter => parameter.name)).toEqual(['locale'])
      } else {
        expect(descriptor.parameters[0]).toMatchObject({
          name: 'agent',
          wire: 'agentId',
          source: 'lookup',
          lookup: 'agent',
        })
      }
      expect(descriptor.parameters.every((parameter) => parameter.codec.mode === 'strict')).toBe(true)
    }
  })

  it('supplies the same strict schema through both legacy and lazy codec contracts', () => {
    for (const descriptor of WORKTREE_CONSOLE_DESCRIPTORS) {
      for (const codec of [...descriptor.parameters.map(parameter => parameter.codec), descriptor.result]) {
        expect(codec.mode).toBe('strict')
        if (codec.mode !== 'strict') throw new Error('expected strict codec')
        const factory = (codec as typeof codec & { create: () => typeof codec.schema }).create
        expect(typeof factory).toBe('function')
        expect(factory()).toBe(codec.schema)
      }
    }
    const agent = WORKTREE_CONSOLE_DESCRIPTORS.find(item => item.method === 'current')!.parameters[0]!.codec
    if (agent.mode !== 'strict') throw new Error('expected strict agent codec')
    const factory = (agent as typeof agent & { create: () => typeof agent.schema }).create
    expect(() => factory().parse('')).toThrow()
  })

  it('keeps Sidebar topology path-free and callable without a current Agent Session', async () => {
    const descriptor = WORKTREE_CONSOLE_DESCRIPTORS.find(item => item.method === 'sidebarTopology')!
    expect(descriptor.parameters.map(parameter => parameter.name)).toEqual(['locale'])
    const payload = {
      ok: true as const,
      value: {
        projects: [{
          project: { id: 'project-1', name: 'Project' },
          memberships: { workspaceIds: ['cleaned'], sessionIds: ['cold'] },
          displayMemberships: { workspaceIds: ['manual-sibling'], sessionIds: ['manual-session'] },
          tasks: [{
            checkoutId: 'checkout-1', ownerSessionId: 'owner', sourceSessionId: 'source',
            iteration: 1, revision: 2, phase: 'ready' as const, state: 'working' as const,
          }],
        }],
      },
    }
    expect(descriptor.result.mode).toBe('strict')
    expect(descriptor.result.schema.parse(payload)).toEqual(payload)
    expect(() => descriptor.result.mode === 'strict' && descriptor.result.schema.parse({
      ...payload,
      value: { projects: [{ ...payload.value.projects[0], localRoot: 'D:/secret' }] },
    })).toThrow()
    expect(() => descriptor.result.schema.parse({
      ...payload,
      value: { projects: [{ ...payload.value.projects[0], displayMemberships: { workspaceIds: [''], sessionIds: [] } }] },
    })).toThrow()
    expect(() => descriptor.result.schema.parse({
      ...payload,
      value: { projects: [{ ...payload.value.projects[0], displayMemberships: { workspaceIds: [], sessionIds: [], localRoot: '/secret' } }] },
    })).toThrow()
  })

  it('ignores historical topology generation metadata without routing on it', () => {
    const codec = WORKTREE_CONSOLE_DESCRIPTORS.find(item => item.method === 'sidebarTopology')!.result
    for (const workspaceClientFlavor of ['legacy', 'modern', 'future-generation', { arbitrary: true }]) {
      expect(codec.schema.parse({ ok: true, value: { projects: [], workspaceClientFlavor } }))
        .toEqual({ ok: true, value: { projects: [] } })
    }
  })

  it('fails malformed wire input and business output closed at the shared Zod boundary', () => {
    const inspect = WORKTREE_CONSOLE_DESCRIPTORS.find((descriptor) => descriptor.method === 'inspect')!
    expect(() => inspect.parameters[0]!.codec.mode === 'strict'
      && inspect.parameters[0]!.codec.schema.parse('')).toThrow()
    expect(() => inspect.parameters[1]!.codec.mode === 'strict'
      && inspect.parameters[1]!.codec.schema.parse('../checkout')).toThrow()
    expect(() => inspect.result.mode === 'strict'
      && inspect.result.schema.parse({ ok: true, value: { target: { managedRoot: 42 } } })).toThrow()
    const finalize = WORKTREE_CONSOLE_DESCRIPTORS.find((descriptor) => descriptor.method === 'finalize')!
    const commitMessage = finalize.parameters.find(parameter => parameter.name === 'commitMessage')!
    expect(() => commitMessage.codec.mode === 'strict' && commitMessage.codec.schema.parse('   ')).toThrow()
    expect(() => commitMessage.codec.mode === 'strict' && commitMessage.codec.schema.parse('feat: invalid\0message')).toThrow()
  })

  it('accepts complete multiline Commit Messages beyond 500 characters for every commit action', () => {
    const message = `feat: 完整提交说明\n\n${'保留正文与 emoji 😀\n'.repeat(100)}`.trim()
    for (const method of ['checkpoint', 'finalize', 'finalizePreview']) {
      const descriptor = WORKTREE_CONSOLE_DESCRIPTORS.find(item => item.method === method)!
      const codec = descriptor.parameters.find(parameter => parameter.name === 'commitMessage')!.codec
      if (codec.mode !== 'strict') throw new Error('expected strict codec')
      expect(codec.schema.parse(`  ${message}\n`)).toBe(message)
      expect(() => codec.schema.parse(' \n ')).toThrow()
      expect(() => codec.schema.parse('feat: bad\0message')).toThrow()
    }
  })

  it('roundtrips path-free acceptance blocker and delivery proof through strict schemas', () => {
    const current = WORKTREE_CONSOLE_DESCRIPTORS.find((descriptor) => descriptor.method === 'current')!
    const fixture = createWorktreeConsoleAdapterFixture()
    const response = {
      ok: true as const,
      value: {
        target: {
          ...fixture.target,
          reviewSlot: 'waiting' as const,
          reviewSlotOwnerSessionId: 'holder-session',
          reviewSlotHolder: { checkoutId: 'checkout-holder', ownerSessionId: 'holder-session', revision: 11, state: 'preview_active' as const },
          deliveryProof: {
            localBranch: 'main', localHeadBefore: 'a'.repeat(40), localHeadAfter: 'b'.repeat(40),
            changedFiles: ['src/index.ts'], validationStatus: 'passed' as const,
            validationSummary: 'full validation passed', commitInLocalHistory: true,
          },
        },
      },
    }

    expect(current.result.mode).toBe('strict')
    if (current.result.mode !== 'strict') throw new Error('expected strict current result')
    expect(current.result.schema.parse(response)).toEqual(response)
    expect(() => current.result.schema.parse({
      ...response,
      value: { target: { ...response.value.target, reviewSlotHolder: { ...response.value.target.reviewSlotHolder, managedRoot: '/secret' } } },
    })).toThrow()
  })

  it('roundtrips a structured apply-conflict continuation and rejects malformed conflict facts', () => {
    const preview = WORKTREE_CONSOLE_DESCRIPTORS.find((descriptor) => descriptor.method === 'preview')!
    const response = {
      ok: false as const,
      error: {
        code: 'apply_conflict' as const,
        message: 'conflict',
        continuation: {
          kind: 'worktree_apply_conflict' as const,
          requestId: `apply-conflict:checkout-1:review-1:9:${'a'.repeat(40)}`,
          checkoutId: 'checkout-1', reviewId: 'review-1', revision: 9,
          localHeadOid: 'a'.repeat(40), conflictingFiles: ['src/index.ts'],
        },
      },
    }

    expect(preview.result.mode).toBe('strict')
    if (preview.result.mode !== 'strict') throw new Error('expected strict preview result')
    expect(preview.result.schema.parse(response)).toEqual(response)
    expect(() => preview.result.schema.parse({
      ...response,
      error: { ...response.error, continuation: { ...response.error.continuation, conflictingFiles: ['/unsafe'.repeat(1001)] } },
    })).toThrow()
  })

  it('keeps checkpoint request and response strict, path-free, and generation-bound', () => {
    const descriptor = WORKTREE_CONSOLE_DESCRIPTORS.find(item => item.method === 'checkpoint')!
    const parameter = (name: string) => descriptor.parameters.find(item => item.name === name)!
    expect(() => parameter('expectedGeneration').codec.mode === 'strict'
      && parameter('expectedGeneration').codec.schema.parse('bad')).toThrow()
    expect(() => parameter('requestId').codec.mode === 'strict'
      && parameter('requestId').codec.schema.parse('checkpoint:\nunsafe')).toThrow()
    expect(() => parameter('commitMessage').codec.mode === 'strict'
      && parameter('commitMessage').codec.schema.parse(' '.repeat(20))).toThrow()

    const fixture = createWorktreeConsoleAdapterFixture()
    const checkpoint = {
      checkpointId: 'checkpoint-1', sequence: 1, reviewId: 'review-1', createdAt: 2,
      summary: 'saved stage', validationStatus: 'passed' as const, changedFiles: ['src/index.ts'],
    }
    const { managedRoot: _managedRoot, sourceRoot: _sourceRoot, sourceOid: _sourceOid, currentBranch: _currentBranch, ...target } = fixture.target
    const response = { ok: true as const, value: { target: { ...target, checkpoints: [checkpoint] }, checkpoint } }
    expect(descriptor.result.mode).toBe('strict')
    if (descriptor.result.mode !== 'strict') throw new Error('expected strict result')
    expect(descriptor.result.schema.parse(response)).toEqual(response)
    expect(() => descriptor.result.schema.parse({
      ...response,
      value: { ...response.value, checkpoint: { ...checkpoint, changedFiles: ['../secret'] } },
    })).toThrow()
    expect(() => descriptor.result.schema.parse({
      ...response,
      value: { ...response.value, checkpoint: { ...checkpoint, internalRef: 'refs/dsh/private' } },
    })).toThrow()
  })

  it('roundtrips detached recovery proof and rejects unsafe paths, unknown fields, and malformed generation', () => {
    const descriptor = WORKTREE_CONSOLE_DESCRIPTORS.find(item => item.method === 'previewRecoveryPreflight')!
    const proof = {
      sessionId: 'target-session', checkoutId: 'checkout-1', reviewId: 'review-1', previewId: 'preview-1', revision: 8,
      generation: '1'.repeat(64), receiptFingerprint: '2'.repeat(64), localFingerprint: '3'.repeat(64),
      localHeadOid: 'a'.repeat(40), localHeadRef: 'refs/heads/main', localHeadTreeOid: 'b'.repeat(40),
      localIndexTreeOid: 'c'.repeat(40), localWorkingTreeOid: 'd'.repeat(40),
      rollback: { status: 'safe' as const, targetTreeOid: 'e'.repeat(40) },
      finalize: {
        status: 'blocked' as const, code: 'commit_isolation_conflict' as const,
        message: 'conflict', conflictingFiles: ['src/index.ts'],
      },
    }
    const response = { ok: true as const, value: { preflight: { status: 'assessed' as const, localModified: false as const, proof } } }
    expect(descriptor.result.mode).toBe('strict')
    if (descriptor.result.mode !== 'strict') throw new Error('expected strict result')
    expect(descriptor.result.schema.parse(response)).toEqual(response)
    expect(() => descriptor.result.schema.parse({
      ...response,
      value: { preflight: { ...response.value.preflight, proof: { ...proof, generation: 'bad' } } },
    })).toThrow()
    expect(() => descriptor.result.schema.parse({
      ...response,
      value: { preflight: { ...response.value.preflight, proof: {
        ...proof,
        finalize: { ...proof.finalize, conflictingFiles: ['../secret'] },
      } } },
    })).toThrow()
    expect(() => descriptor.result.schema.parse({
      ...response,
      value: { preflight: { ...response.value.preflight, proof: { ...proof, managedRoot: '/secret' } } },
    })).toThrow()
  })

  it('roundtrips detached recovery reason through the strict target response schema', () => {
    const current = WORKTREE_CONSOLE_DESCRIPTORS.find((descriptor) => descriptor.method === 'current')!
    const fixture = createWorktreeConsoleAdapterFixture()
    const response = {
      ok: true as const,
      value: {
        target: {
          ...fixture.target,
          state: 'preview_detached' as const,
          previewRecovery: {
            previewId: 'preview-1', detachedAt: 123,
            reason: 'stale_local' as const, attemptedAction: 'rollback_preview' as const,
          },
        },
      },
    }

    expect(current.result.mode).toBe('strict')
    if (current.result.mode !== 'strict') throw new Error('expected strict current result')
    expect(current.result.schema.parse(response)).toEqual(response)
  })

  it('is automatically discovered from the package ./typert export by the official Loader', async () => {
    const ctx = new Context()
    ctx.baseUrl = pathToFileURL(resolve('package.json')).href
    await ctx.plugin(TypertRegistry)
    ctx.provide('loader', {
      *entries() {
        yield { options: { name: 'dsh-git-worktree' }, fiber: {}, disabled: false }
      },
    } as never)
    const loader = ctx.plugin({ inject: typertLoaderInject, apply: applyTypertLoader }, { packages: [] })
    await loader

    expect(ctx.typert.local.list().map(descriptor => descriptor.method)).toEqual(METHODS)
    await loader.dispose()
    expect(ctx.typert.local.list()).toEqual([])
  })

  it('dispatches Sidebar topology without Agent lookup and keeps mutating faces identity-bound', async () => {
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    const topology = { ok: true as const, value: { projects: [] } }
    const expectedTopology = topology
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const seenLanguages: string[] = []
    const control = { sidebarTopology: vi.fn(async () => {
      seenLanguages.push(currentHostLanguage())
      return topology
    }) } as unknown as WorktreeConsoleControlPlane
    new WorktreeConsoleService(ctx, control)
    new TypertGatewayService(ctx)
    ctx.typert.register(TYPERT)

    await expect(ctx.typertGateway.invoke({ peer, namespace: 'gitWorktree', method: 'sidebarTopology', args: {} }))
      .resolves.toEqual(expectedTopology)
    expect(control.sidebarTopology).toHaveBeenCalledTimes(1)
    await expect(ctx.typertGateway.invoke({ peer, namespace: 'gitWorktree', method: 'sidebarTopology', args: { locale: 'en' } }))
      .resolves.toEqual(expectedTopology)
    expect(seenLanguages).toEqual(['zh', 'en'])
    await expect(ctx.typertGateway.invoke({ peer, namespace: 'gitWorktree', method: 'sidebarTopology', args: { locale: 'fr' } }))
      .rejects.toThrow()
    expect(control.sidebarTopology).toHaveBeenCalledTimes(2)
  })

  it('denies non-owner topology and agent calls before business dispatch, including unrelated resource grants', async () => {
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    const access = new RemoteAccessService(ctx)
    const control = { sidebarTopology: vi.fn(), current: vi.fn(), discard: vi.fn() } as unknown as WorktreeConsoleControlPlane
    new WorktreeConsoleService(ctx, control)
    new TypertGatewayService(ctx)
    ctx.typert.register(TYPERT)
    const peer = new Peer(ctx, { principal: { kind: 'compatibilityTest' }, interactions: 'none' })
    // No plugin sharing policy or global grant is installed. Granting an
    // unrelated resource must not implicitly authorize this plugin surface.
    for (const permissive of [false, true]) {
      const unregister = permissive ? access.registerPolicy('compatibilityTest', { bindings: () => [{ resource: { kind: 'session', id: 'agent-1' }, role: 'editor' }] }) : undefined
      for (const [method, args] of [
        ['sidebarTopology', {}],
        ['current', { agentId: 'agent-1' }],
      ] as const) {
        await expect(ctx.typertGateway.invoke({ peer, namespace: 'gitWorktree', method, args }))
          .rejects.toMatchObject({ code: 'remote-access/denied' })
      }
      unregister?.()
    }
    expect(control.sidebarTopology).not.toHaveBeenCalled()
    expect(control.current).not.toHaveBeenCalled()
    await peer.dispose()
  })

  it('registers the Host manifest and resolves the official agent lookup before dispatch', async () => {
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    const agents = new AgentRegistry(ctx)
    const agent = {
      id: 'agent-1', session: { id: 'agent-1' }, ctx, options: {}, status: 'idle', inbox: {},
      cancel: () => undefined, whenIdle: async () => undefined, runMaintenance: async () => undefined,
      send: () => undefined, followup: () => undefined,
    } as unknown as Agent
    agents.register(agent)
    const peer = new Peer(ctx, { principal: { kind: 'owner' } })
    const fixture = createWorktreeConsoleAdapterFixture()
    const expected = await fixture.adapter.current({ sessionId: 'agent-1' })
    const control = {
      current: vi.fn(async (sessionId: string) => {
        expect(sessionId).toBe('agent-1')
        return expected
      }),
    } as unknown as WorktreeConsoleControlPlane
    new WorktreeConsoleService(ctx, control)
    new TypertGatewayService(ctx)
    ctx.typert.register(TYPERT)

    await expect(ctx.typertGateway.invoke({ peer, namespace: 'gitWorktree', method: 'current', args: { agentId: 'agent-1' } }))
      .resolves.toEqual(expected)
    await expect(ctx.typertGateway.invoke({ peer, namespace: 'gitWorktree', method: 'current', args: { agentId: 'missing-agent' } }))
      .rejects.toThrow('did not resolve the requested identity')
    expect(control.current).toHaveBeenCalledTimes(1)
  })

  it('roundtrips Client $mount through the Host registry, Gateway, and official agent lookup, then withdraws', async () => {
    const fixture = createWorktreeConsoleAdapterFixture()
    const expected = await fixture.adapter.current({ sessionId: 'agent-1' })
    const host = new Context()
    await host.plugin(TypertRegistry)
    const agents = new AgentRegistry(host)
    agents.register({
      id: 'agent-1', session: { id: 'agent-1' }, ctx: host, options: {}, status: 'idle', inbox: {},
      cancel: () => undefined, whenIdle: async () => undefined, runMaintenance: async () => undefined,
      send: () => undefined, followup: () => undefined,
    } as unknown as Agent)
    const { managedRoot: _managedRoot, sourceRoot: _sourceRoot, sourceOid: _sourceOid, currentBranch: _currentBranch, ...summary } = fixture.target
    const listed = { ok: true as const, value: { project: fixture.target.project, worktrees: [summary] } }
    const control = {
      current: vi.fn(async () => expected),
      list: vi.fn(async () => listed),
    } as unknown as WorktreeConsoleControlPlane
    new WorktreeConsoleService(host, control)
    new TypertGatewayService(host)
    host.typert.register(TYPERT)

    const peer = new Peer(host, { principal: { kind: 'owner' } })
    const call = vi.fn(async (_channel: string, endpoint: string, payload: { args: Record<string, unknown> }) => {
      const [namespace, method] = endpoint.split('/') as [string, string]
      try {
        return { ok: true as const, value: await host.typertGateway.invoke({ peer, namespace, method, args: payload.args }) }
      } catch (error) {
        return { ok: false as const, error: { code: 'internal', message: String(error), details: {} } }
      }
    })
    const client = new Context()
    await client.plugin(TypertRegistry)
    client.provide('connection', {
      rpc: { call },
      registerGenerationSource: () => () => {},
      start: () => ({ stop() {} }),
    } as never)
    const remoteClient = await loadRemoteClientModule()
    await client.plugin({ inject: remoteClient.inject, apply: remoteClient.apply })

    const dispose = await client.remote.$mount(WORKTREE_CONSOLE_REMOTE)
    const retained = client.remote.gitWorktree.current
    await expect(client.remote.gitWorktree.current('agent-1', undefined)).resolves.toEqual({ ok: true, value: expected })
    expect(call).toHaveBeenCalledWith('/api', 'gitWorktree/current', { args: { agentId: 'agent-1' } }, expect.any(AbortSignal))
    expect(control.current).toHaveBeenCalledWith('agent-1')
    await expect(client.remote.gitWorktree.list('agent-1', undefined, undefined, undefined)).resolves.toEqual({ ok: true, value: listed })
    expect(call).toHaveBeenLastCalledWith('/api', 'gitWorktree/list', { args: { agentId: 'agent-1' } }, expect.any(AbortSignal))
    expect(control.list).toHaveBeenCalledWith({ sessionId: 'agent-1', needsAttention: undefined, includeDelivered: undefined })

    await dispose()
    expect((client.remote as unknown as Record<string, unknown>).gitWorktree).toBeUndefined()
    await expect(retained('agent-1')).resolves.toMatchObject({ ok: false, error: { code: 'gateway/internal' } })
  })

  it('keeps business errors distinct from carrier and malformed response failures', async () => {
    const business = { ok: false as const, error: { code: 'not_owner' as const, message: 'denied' } }
    const current = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: business })
      .mockResolvedValueOnce({ ok: false, error: { code: 'internal', message: 'carrier offline', details: {} } })
      .mockResolvedValueOnce({ ok: true, value: { ok: true, value: { target: { managedRoot: 42 } } } })
    const adapter = createWorktreeConsoleRemoteAdapter({ current } as never)

    await expect(adapter.current({ sessionId: 'agent-1' })).resolves.toEqual(business)
    await expect(adapter.current({ sessionId: 'agent-1' })).resolves.toEqual({
      ok: false, error: { code: 'transport_unavailable', message: 'carrier offline' },
    })
    await expect(adapter.current({ sessionId: 'agent-1' })).resolves.toEqual({
      ok: false,
      error: { code: 'malformed_response', message: 'Remote current 返回了不符合 strict contract 的 payload' },
    })

    const fixture = createWorktreeConsoleAdapterFixture()
    const checkpoint = vi.fn().mockResolvedValue({
      ok: true,
      value: await fixture.adapter.checkpoint({
        sessionId: 'agent-1', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
        expectedGeneration: '9'.repeat(64), requestId: `checkpoint:${'9'.repeat(64)}`, commitMessage: 'feat: save stage',
      }),
    })
    const checkpointAdapter = createWorktreeConsoleRemoteAdapter({ checkpoint } as never)
    await expect(checkpointAdapter.checkpoint({
      sessionId: 'agent-1', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
      expectedGeneration: '9'.repeat(64), requestId: `checkpoint:${'9'.repeat(64)}`, commitMessage: 'feat: save stage',
    })).resolves.toMatchObject({ ok: true, value: { checkpoint: { sequence: 1 }, target: { state: 'working' } } })
    expect(checkpoint).toHaveBeenCalledWith(
      'agent-1', 'checkout-1', 7, 'review-1', '9'.repeat(64), `checkpoint:${'9'.repeat(64)}`, 'feat: save stage', 'zh',
    )

    const resumeRevision = vi.fn().mockResolvedValue({
      ok: true,
      value: await fixture.adapter.resumeRevision({
        sessionId: 'agent-1', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
      }),
    })
    const resumeAdapter = createWorktreeConsoleRemoteAdapter({ resumeRevision } as never)
    await expect(resumeAdapter.resumeRevision({
      sessionId: 'agent-1', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
    })).resolves.toMatchObject({ ok: true, value: { target: { state: 'working', iteration: 1 } } })
    expect(resumeRevision).toHaveBeenCalledWith('agent-1', 'checkout-1', 7, 'review-1', undefined, 'zh')

    const beginNextIteration = vi.fn().mockResolvedValue({
      ok: true,
      value: await createWorktreeConsoleAdapterFixture().adapter.beginNextIteration({
        sessionId: 'agent-1', checkoutId: 'checkout-1', expectedRevision: 9,
      }),
    })
    const iterationAdapter = createWorktreeConsoleRemoteAdapter({ beginNextIteration } as never)
    await expect(iterationAdapter.beginNextIteration({
      sessionId: 'agent-1', checkoutId: 'checkout-1', expectedRevision: 9,
    })).resolves.toMatchObject({ ok: true, value: { target: { state: 'working', iteration: 2 } } })
    expect(beginNextIteration).toHaveBeenCalledWith('agent-1', 'checkout-1', 9, 'zh')

    const malformedInputAdapter = createWorktreeConsoleRemoteAdapter({
      inspect: vi.fn().mockRejectedValue(new Error('client api: gitWorktree/inspect rejected "checkoutId"')),
    } as never)
    await expect(malformedInputAdapter.inspect({ sessionId: 'agent-1', checkoutId: '../escape' })).resolves.toEqual({
      ok: false,
      error: { code: 'malformed_response', message: 'Remote inspect 返回了不符合 strict contract 的 payload' },
    })
  })
})


describe('initial version Remote boundary', () => {
  it('exposes read-only preflight and a distinct confirmation method, rejecting paths and malformed tokens', async () => {
    const preflight = WORKTREE_CONSOLE_DESCRIPTORS.find(item => item.method === 'preflightCreate')!
    const confirm = WORKTREE_CONSOLE_DESCRIPTORS.find(item => item.method === 'createWithInitialCommit')!
    expect(preflight.parameters.map(parameter => parameter.name)).toEqual(['agent', 'locale'])
    expect(confirm.parameters.map(parameter => parameter.name)).toEqual(['agent', 'confirmationToken', 'locale'])
    const proof = 'a328ea90-c7d2-4b30-aea2-d1b3ae2c5d85'
    if (preflight.result.mode !== 'strict') throw new Error('strict')
    expect(preflight.result.schema.parse({ ok: true, value: { kind: 'empty', confirmationToken: proof } })).toMatchObject({ ok: true })
    expect(() => preflight.result.schema.parse({ ok: true, value: { kind: 'empty', confirmationToken: proof, root: '/arbitrary' } })).toThrow()
    expect(() => preflight.result.schema.parse({ ok: true, value: { kind: 'empty' } })).toThrow()
    const preflightCreate = vi.fn(async () => ({ data: { ok: true, value: { kind: 'empty', confirmationToken: proof } } }))
    const createWithInitialCommit = vi.fn(async () => ({ data: { ok: false, error: { code: 'stale_local', message: 'changed' } } }))
    const adapter = createWorktreeConsoleRemoteAdapter({ preflightCreate, createWithInitialCommit } as never, () => 'en')
    await adapter.preflightCreate!({ sourceSessionId: 'source' })
    expect(preflightCreate).toHaveBeenCalledWith('source', 'en')
    expect(createWithInitialCommit).not.toHaveBeenCalled()
    expect(await adapter.createWithInitialCommit!({ sourceSessionId: 'source', confirmationToken: proof })).toMatchObject({ ok: false })
    expect(createWithInitialCommit).toHaveBeenCalledWith('source', proof, 'en')
  })
})
