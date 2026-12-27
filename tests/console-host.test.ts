import { longCommitMessage } from './support/commit-message.js'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SessionCheckoutModule } from '../src/index.js'
import type {
  ManagedCheckoutRecord,
  ManagedCheckoutsRegistry,
  SessionCheckoutFilesPort,
  SessionCheckoutGitPort,
  SessionCheckoutLookupPort,
  SessionCheckoutRegistryPort,
} from '../src/ports.js'
import type { SessionTargetView } from '../src/types.js'
import { checkpointGenerationForRecord } from '../src/checkpoint.js'
import { createWorktreeConsoleControlPlane, type WorktreeConsoleControlPlaneOptions } from '../src/console-host/control-plane.js'
import {
  createGitWorktreeReviewDiffReader,
  REVIEW_DIFF_MAX_PATCH_BYTES,
  REVIEW_DIFF_MAX_PAYLOAD_BYTES,
} from '../src/console-host/review-diff.js'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)

function runGit(cwd: string, args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

function local(sessionId = 'source-session'): SessionTargetView {
  return {
    project: { id: 'project-1', name: 'Project' },
    checkout: { id: 'local', kind: 'local', label: 'Local', phase: 'ready' },
    source: { ref: 'refs/heads/main', oid: A },
    current: { branch: 'main', oid: A },
    ownership: 'owner', dirty: false, revision: 1,
  }
}

function readyRecord(): ManagedCheckoutRecord {
  return {
    checkoutId: 'checkout-1', projectId: 'project-1', projectName: 'Project',
    ownerSessionId: 'target-session', sourceSessionId: 'source-session',
    localRoot: '/local', managedRoot: '/managed', managedGitRoot: '/managed',
    gitCommonDir: '/git/common', gitDir: '/git/worktrees/one', baseOid: A,
    sourceRef: 'refs/heads/main', phase: 'ready', journal: null, revision: 7,
    delivery: {
      state: 'ready_for_review',
      review: {
        reviewId: 'review-1', iteration: 1, preparedAt: 1, summary: 'Ready',
        validationStatus: 'passed', tests: [], changedFiles: ['src/index.ts'],
        suggestedCommitMessage: 'fix: persisted review', isolatedFingerprint: 'fingerprint-1', isolatedHeadOid: B,
      },
    },
  }
}

function registry(record = readyRecord()): SessionCheckoutRegistryPort {
  const value: ManagedCheckoutsRegistry = {
    version: 2, revision: 1, sessionBindings: {}, managedCheckouts: { [record.checkoutId]: record },
  }
  return { read: () => structuredClone(value), write: vi.fn() }
}

function moduleDouble(record = readyRecord()): SessionCheckoutModule {
  const isolated: SessionTargetView = {
    project: { id: record.projectId, name: record.projectName },
    checkout: { id: record.checkoutId, kind: 'isolated', label: 'Task', phase: record.phase },
    source: { ref: record.sourceRef, oid: record.baseOid },
    current: { branch: null, oid: B }, ownership: 'owner', dirty: true, revision: record.revision,
    delivery: {
      state: 'ready_for_review',
      review: {
        reviewId: 'review-1', iteration: 1, preparedAt: 1, summary: 'Ready', validationStatus: 'passed',
        tests: [], changedFiles: ['src/index.ts'], suggestedCommitMessage: 'fix: persisted review',
      },
    },
  }
  return {
    inspect: vi.fn(async sessionId => sessionId === 'target-session' ? isolated : local(sessionId)),
    runtimeContext: vi.fn(),
    preflight: vi.fn(async () => ({
      status: 'ready', localModified: false, checkoutId: record.checkoutId, reviewId: 'review-1', revision: 7,
      configuredBaseOid: A, effectiveBaseOid: A, baseStrategy: 'recorded_base', localBranch: 'main',
      localHeadOid: A, isolatedHeadOid: B, changedFiles: ['src/index.ts'],
    })),
    runExclusiveSessionMutation: vi.fn(), bind: vi.fn(), beginNextIteration: vi.fn(), resumeRevision: vi.fn(),
    prepareReviewRegeneration: vi.fn(), markReadyForReview: vi.fn(),
    createIsolatedTarget: vi.fn(async (sourceSessionId, targetSessionId) => ({ targetSessionId, managedRoot: '/managed', target: isolated })),
    operate: vi.fn(), listManagedWorktrees: vi.fn(), inspectManagedWorktreeCleanup: vi.fn(), bulkCleanupManagedWorktrees: vi.fn(),
    listManagedWorktreesForSession: vi.fn(async sessionId => sessionId === 'intruder-session' ? [] : [{
      checkoutId: record.checkoutId, revision: record.revision, ownerSessionId: record.ownerSessionId, ownerSessionTitle: 'Task',
      project: { id: record.projectId, name: record.projectName }, iteration: 1, state: 'ready_for_review', phase: record.phase,
      dirty: true, commitOid: null, approximateBytes: null, updatedAt: 1, canCleanup: false,
    }]),
    manageManagedWorktreeForSession: vi.fn(), manageManagedWorktree: vi.fn(),
    resolveManagedRoot: vi.fn(async () => '/managed'), cleanupExpiredRetained: vi.fn(), reconcile: vi.fn(),
  } as unknown as SessionCheckoutModule
}

function lookupDouble(): SessionCheckoutLookupPort {
  return {
    getSession: sessionId => ({ id: sessionId, projectId: sessionId === 'target-session' ? 'workspace-target' : 'project-1' }),
    getProject: projectId => ({ id: projectId, name: 'Project', root: projectId === 'workspace-target' ? '/managed' : '/local' }),
  }
}

function filesDouble(): SessionCheckoutFilesPort {
  return {
    exists: () => true,
    canonicalize: vi.fn(async path => path),
    inspectDirectoryIdentity: vi.fn(), ensureDirectory: vi.fn(), removeEmptyDirectoryTree: vi.fn(),
    quarantineDirectoryTree: vi.fn(), removeDirectoryTree: vi.fn(), measureDirectoryBytes: vi.fn(),
  }
}

function gitDouble(): SessionCheckoutGitPort {
  return {
    inspect: vi.fn(async () => ({ root: '/managed', commonDir: '/git/common', gitDir: '/git/worktrees/one', branch: null, headOid: B, headRef: 'HEAD' })),
    findContainingWorktreeRoot: vi.fn(), status: vi.fn(async () => ({ dirty: true })), createDetachedWorktree: vi.fn(),
    removeWorktree: vi.fn(), retainApplyBase: vi.fn(), releaseApplyBase: vi.fn(), retainInternalArtifact: vi.fn(),
    readInternalArtifact: vi.fn(), releaseInternalArtifacts: vi.fn(), isAncestor: vi.fn(),
  }
}

function plane(record = readyRecord(), overrides: {
  lookup?: SessionCheckoutLookupPort
  files?: SessionCheckoutFilesPort
  registry?: SessionCheckoutRegistryPort
  git?: SessionCheckoutGitPort
  grokAcceptanceReview?: WorktreeConsoleControlPlaneOptions['grokAcceptanceReview']
} = {}) {
  const module = moduleDouble(record)
  return {
    module,
    control: createWorktreeConsoleControlPlane({
      module,
      lookup: overrides.lookup ?? lookupDouble(),
      files: overrides.files ?? filesDouble(),
      registry: overrides.registry ?? registry(record), git: overrides.git ?? gitDouble(), createTargetSessionId: () => 'host-target',
      reviewDiff: { read: vi.fn(async input => ({ reviewId: input.reviewId, revision: input.revision, files: [], truncated: false })) },
      grokAcceptanceReview: overrides.grokAcceptanceReview,
    }),
  }
}

describe('Worktree Console Host control plane', () => {
  it('authorizes a same-Session owner using effective cwd without changing source project identity', async () => {
    const record = readyRecord()
    record.sourceSessionId = record.ownerSessionId
    const lookup: SessionCheckoutLookupPort = {
      getSession: id => ({ id, projectId: 'project-1' }),
      getProject: id => ({ id, name: 'Project', root: '/local' }),
      getSessionWorkingDirectory: () => '/managed',
    }
    const { control } = plane(record, { lookup })
    expect(await control.inspect('target-session', record.checkoutId)).toMatchObject({ ok: true })
    lookup.getSessionWorkingDirectory = () => '/local'
    expect(await control.inspect('target-session', record.checkoutId)).toMatchObject({ ok: false, error: { code: 'project_mismatch' } })
  })

  it('projects an unselected live Git Session as Local without mutating its binding', async () => {
    const { module, control } = plane()
    vi.mocked(module.inspect).mockRejectedValueOnce(Object.assign(
      new Error('会话尚未选择 Session Target'),
      { code: 'target_unselected' },
    ))

    const result = await control.current('source-session')

    expect(result).toMatchObject({
      ok: true,
      value: {
        target: {
          state: 'local',
          phase: 'local',
          sourceSessionId: 'source-session',
          managedRoot: null,
          capabilities: { create: true },
        },
      },
    })
    expect(module.bind).not.toHaveBeenCalled()
  })

  it('does not advertise Worktree creation for a bound Local Session outside a Git repository', async () => {
    const { module, control } = plane()
    vi.mocked(module.inspect).mockResolvedValueOnce({
      ...local('source-session'),
      source: { ref: 'WORKING_TREE', oid: 'unversioned' },
      current: { branch: null, oid: 'unversioned' },
    })

    await expect(control.current('source-session')).resolves.toMatchObject({
      ok: true,
      value: { target: { state: 'local', currentOid: 'unversioned', capabilities: { create: false } } },
    })
  })

  it('reports an unbound non-Git Session as unsupported without reading Git status', async () => {
    const gitPort = gitDouble()
    vi.mocked(gitPort.inspect).mockResolvedValueOnce(null)
    const { module, control } = plane(readyRecord(), { git: gitPort })
    vi.mocked(module.inspect).mockRejectedValueOnce(Object.assign(
      new Error('会话尚未选择 Session Target'),
      { code: 'target_unselected' },
    ))

    await expect(control.current('source-session')).resolves.toMatchObject({
      ok: false,
      error: { code: 'not_git_repository' },
    })
    expect(gitPort.status).not.toHaveBeenCalled()
  })

  it('allocates target identity on Host and never changes the source Session target', async () => {
    const record = readyRecord()
    record.ownerSessionId = 'host-target'
    const { module, control } = plane(record)
    const result = await control.create('source-session')
    expect(result).toMatchObject({ ok: true, value: { targetSessionId: 'host-target', managedRoot: '/managed' } })
    expect(module.createIsolatedTarget).toHaveBeenCalledWith('source-session', 'host-target')
    expect(module.inspect).not.toHaveBeenCalledWith('host-target')
  })

  it('projects path-free Sidebar tasks and keeps only the latest iteration for one owner Session', async () => {
    const previous = readyRecord()
    previous.checkoutId = 'checkout-previous'
    previous.phase = 'discarded'
    previous.delivery = { state: 'delivered', iteration: 1, commitOid: A, deliveredAt: 10 }
    previous.revision = 9
    const current = readyRecord()
    current.checkoutId = 'checkout-current'
    if (current.delivery.state !== 'ready_for_review') throw new Error('fixture must be ready')
    current.delivery.review.iteration = 2
    current.revision = 3
    const other = readyRecord()
    other.checkoutId = 'checkout-discarded'
    other.ownerSessionId = 'discarded-owner'
    other.sourceSessionId = 'discarded-source'
    other.phase = 'discarded'
    other.delivery = { state: 'delivered', iteration: 1, commitOid: null, deliveredAt: 12 }

    const sidebarRegistry: ManagedCheckoutsRegistry = {
      version: 2,
      revision: 3,
      sessionBindings: {},
      managedCheckouts: {
        [previous.checkoutId]: previous,
        [current.checkoutId]: current,
        [other.checkoutId]: other,
      },
    }
    const { control } = plane(current, {
      registry: { read: () => structuredClone(sidebarRegistry), write: vi.fn() },
    })

    await expect(control.sidebarTopology()).resolves.toEqual({
      ok: true,
      value: {
        projects: [{
          project: { id: 'project-1', name: 'Project' },
          tasks: [
            expect.objectContaining({
              checkoutId: 'checkout-current',
              ownerSessionId: 'target-session',
              iteration: 2,
              state: 'ready_for_review',
            }),
            expect.objectContaining({
              checkoutId: 'checkout-discarded',
              ownerSessionId: 'discarded-owner',
              state: 'discarded',
            }),
          ],
        }],
      },
    })
  })

  it('carries directory memberships from every iteration without exposing paths', async () => {
    const old = readyRecord()
    old.checkoutId = 'old'
    old.managedRoot = '/old-root'
    old.delivery = { state: 'delivered', iteration: 1, commitOid: A, deliveredAt: 10 }
    const current = readyRecord()
    current.managedRoot = '/new-root'
    if (current.delivery.state !== 'ready_for_review') throw new Error('fixture')
    current.delivery.review.iteration = 2
    const lookup = {
      getProject: vi.fn(), getSession: vi.fn(),
      getSidebarMemberships: vi.fn(async () => [
        { managedRoot: '/old-root', workspaceIds: ['empty-old'], sessionIds: ['cold'] },
        { managedRoot: '/new-root', workspaceIds: ['current'], sessionIds: ['target-session'] },
      ]),
    }
    const { control } = plane(current, {
      lookup,
      registry: { read: () => ({ version: 2, revision: 1, sessionBindings: {}, managedCheckouts: { old, current } }), write: vi.fn() },
    })
    const result = await control.sidebarTopology()
    expect(lookup.getSidebarMemberships).toHaveBeenCalledWith(['/old-root', '/new-root'])
    expect(result.ok && result.value.projects[0]?.memberships).toEqual({ workspaceIds: ['empty-old', 'current'], sessionIds: ['cold', 'target-session'] })
    expect(JSON.stringify(result)).not.toContain('/old-root')
    expect(JSON.stringify(result)).not.toContain('/new-root')
    expect(result.ok && result.value.projects[0]?.tasks).toHaveLength(1)
  })

  it('emits standalone verified siblings as display-only without inventing managed tasks', async () => {
    const { control } = plane(readyRecord(), {
      registry: { read: () => ({ version: 2, revision: 1, sessionBindings: {}, managedCheckouts: {} }), write: vi.fn() },
      lookup: {
        ...lookupDouble(),
        getSidebarRepositoryGroups: async () => [{ project: { id: 'local-account', name: 'Local' }, managedRoots: [], workspaceIds: ['manual'], sessionIds: ['ordinary'] }],
      },
    })
    const result = await control.sidebarTopology()
    expect(result.ok && result.value.projects).toEqual([{
      project: { id: 'local-account', name: 'Local' }, tasks: [],
      displayMemberships: { workspaceIds: ['manual'], sessionIds: ['ordinary'] },
    }])
  })

  it('merges verified repository display groups while keeping managed evidence distinct', async () => {
    const { control } = plane(readyRecord(), {
      lookup: {
        ...lookupDouble(),
        getSidebarMemberships: async () => [{ managedRoot: '/managed', workspaceIds: ['managed-account'], sessionIds: ['target-session'] }],
        getSidebarRepositoryGroups: async () => [{ project: { id: 'real-local', name: 'Local' }, managedRoots: ['/managed'], workspaceIds: ['manual', 'managed-account'], sessionIds: ['ordinary', 'target-session'] }],
      },
    })
    const result = await control.sidebarTopology()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.projects).toHaveLength(1)
    expect(result.value.projects[0]).toMatchObject({
      project: { id: 'real-local', name: 'Local' },
      memberships: { workspaceIds: ['managed-account'], sessionIds: ['target-session'] },
      displayMemberships: { workspaceIds: ['manual'], sessionIds: ['ordinary'] },
      tasks: [{ checkoutId: 'checkout-1', ownerSessionId: 'target-session' }],
    })
    expect(JSON.stringify(result)).not.toContain('/managed')
  })

  it('preserves registry topology if optional repository discovery fails', async () => {
    const { control } = plane(readyRecord(), {
      lookup: { ...lookupDouble(), getSidebarRepositoryGroups: async () => { throw new Error('unavailable') } },
    })
    const result = await control.sidebarTopology()
    expect(result.ok && result.value.projects[0]?.project.id).toBe('project-1')
    expect(result.ok && result.value.projects[0]?.tasks).toHaveLength(1)
  })

  it('projects a cleaned delivered owner even though its immutable Workspace path is temporarily absent', async () => {
    const delivered = readyRecord()
    delivered.phase = 'discarded'
    delivered.revision = 9
    delivered.delivery = { state: 'delivered', iteration: 1, commitOid: B, deliveredAt: 10 }
    const lookup = lookupDouble()
    lookup.getSession = sessionId => ({ id: sessionId, projectId: sessionId === 'target-session' ? 'workspace-target' : 'project-1' })
    lookup.getProject = projectId => ({ id: projectId, name: 'Project', root: projectId === 'workspace-target' ? '/managed' : '/local' })
    const files = filesDouble()
    files.exists = path => path !== '/managed'
    const { module, control } = plane(delivered, { lookup, files })
    vi.mocked(module.inspect).mockResolvedValue({
      project: { id: delivered.projectId, name: delivered.projectName },
      checkout: { id: delivered.checkoutId, kind: 'isolated', label: 'Task', phase: 'discarded' },
      source: { ref: delivered.sourceRef, oid: delivered.baseOid },
      current: { branch: 'main', oid: B }, ownership: 'owner', dirty: false, revision: delivered.revision,
      delivery: { state: 'delivered', iteration: 1, commitOid: B, deliveredAt: 10 },
    })

    const result = await control.current('target-session')

    expect(result).toMatchObject({
      ok: true,
      value: { target: { state: 'delivered', managedRoot: null, capabilities: { beginNextIteration: true } } },
    })
  })

  it('resumes the exact unsynced review without writing Local or changing checkout identity', async () => {
    const record = readyRecord()
    let registryValue: ManagedCheckoutsRegistry = {
      version: 2, revision: 1, sessionBindings: {}, managedCheckouts: { [record.checkoutId]: record },
    }
    const registryPort: SessionCheckoutRegistryPort = {
      read: () => structuredClone(registryValue),
      write: nextValue => { registryValue = structuredClone(nextValue) },
    }
    const { module, control } = plane(record, { registry: registryPort })
    vi.mocked(module.resumeRevision).mockImplementation(async () => {
      const current = registryValue.managedCheckouts[record.checkoutId]!
      registryValue = {
        ...registryValue,
        revision: registryValue.revision + 1,
        managedCheckouts: {
          ...registryValue.managedCheckouts,
          [record.checkoutId]: { ...current, revision: 8, delivery: { state: 'working', iteration: 1 } },
        },
      }
      return {
        project: { id: record.projectId, name: record.projectName },
        checkout: { id: record.checkoutId, kind: 'isolated', label: 'Task', phase: 'ready' },
        source: { ref: record.sourceRef, oid: record.baseOid }, current: { branch: null, oid: B },
        ownership: 'owner', dirty: true, revision: 8, delivery: { state: 'working', iteration: 1 },
      }
    })

    const result = await control.resumeRevision({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
    })

    expect(result).toMatchObject({
      ok: true,
      value: { target: { checkoutId: 'checkout-1', state: 'working', iteration: 1, revision: 8 } },
    })
    expect(module.resumeRevision).toHaveBeenCalledWith('target-session', 7, 'review-1')
  })

  it('persists and returns an exact Host conflict proof before renderer continuation', async () => {
    const record = readyRecord()
    let value: ManagedCheckoutsRegistry = {
      version: 2, revision: 1, sessionBindings: {}, managedCheckouts: { [record.checkoutId]: record },
    }
    const registryPort: SessionCheckoutRegistryPort = {
      read: () => structuredClone(value),
      write: nextValue => { value = structuredClone(nextValue) },
    }
    const { module, control } = plane(record, { registry: registryPort })
    vi.mocked(module.preflight!).mockResolvedValue({
      status: 'conflict', localModified: false, checkoutId: record.checkoutId, reviewId: 'review-1', revision: 7,
      configuredBaseOid: A, effectiveBaseOid: A, baseStrategy: 'recorded_base', localBranch: 'main',
      localHeadOid: A, isolatedHeadOid: B, changedFiles: ['src/index.ts'], conflictingFiles: ['src/index.ts'],
    })
    vi.mocked(module.resumeRevision).mockImplementation(async (_sessionId, _revision, _reviewId, recovery) => {
      if (!recovery) throw new Error('expected recovery')
      const current = value.managedCheckouts[record.checkoutId]!
      value = {
        ...value,
        revision: value.revision + 1,
        managedCheckouts: {
          ...value.managedCheckouts,
          [record.checkoutId]: {
            ...current,
            revision: 8,
            delivery: { state: 'working', iteration: 1 },
            recoveryContinuation: { ...recovery, workingRevision: 8 },
          },
        },
      }
      return {
        project: { id: record.projectId, name: record.projectName },
        checkout: { id: record.checkoutId, kind: 'isolated', label: 'Task', phase: 'ready' },
        source: { ref: record.sourceRef, oid: record.baseOid }, current: { branch: null, oid: B },
        ownership: 'owner', dirty: true, revision: 8, delivery: { state: 'working', iteration: 1 },
      }
    })

    const result = await control.resumeRevision({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
      conflictContinuation: {
        kind: 'worktree_apply_conflict', requestId: 'renderer-context-only', checkoutId: 'checkout-1',
        reviewId: 'review-1', revision: 7, localHeadOid: A, conflictingFiles: ['src/index.ts'],
      },
    })

    expect(result).toMatchObject({
      ok: true,
      value: {
        target: { state: 'working', revision: 8 },
        recoveryContinuation: {
          kind: 'worktree_apply_conflict', checkoutId: 'checkout-1', reviewId: 'review-1', revision: 8,
          localHeadOid: A, conflictingFiles: ['src/index.ts'], requestId: expect.stringMatching(/^conflict-recovery:/),
        },
      },
    })
    expect(module.resumeRevision).toHaveBeenCalledWith(
      'target-session', 7, 'review-1', expect.objectContaining({
        kind: 'worktree_apply_conflict', requestId: expect.stringMatching(/^conflict-recovery:/), readyRevision: 7,
      }),
    )
  })

  it('persists a separate read-only regeneration proof without resuming Working', async () => {
    const record = readyRecord()
    let value: ManagedCheckoutsRegistry = {
      version: 2, revision: 1, sessionBindings: {}, managedCheckouts: { [record.checkoutId]: record },
    }
    const registryPort: SessionCheckoutRegistryPort = {
      read: () => structuredClone(value),
      write: nextValue => { value = structuredClone(nextValue) },
    }
    const { module, control } = plane(record, { registry: registryPort })
    vi.mocked(module.prepareReviewRegeneration!).mockImplementation(async (_sessionId, revision, reviewId, requestId) => {
      const proof = { kind: 'worktree_review_regeneration' as const, requestId, reviewId, revision }
      value = {
        ...value,
        revision: value.revision + 1,
        managedCheckouts: { ...value.managedCheckouts, [record.checkoutId]: { ...record, recoveryContinuation: proof } },
      }
      return proof
    })

    const result = await control.prepareReviewRegeneration({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
    })

    expect(result).toMatchObject({
      ok: true,
      value: {
        target: { state: 'ready_for_review', revision: 7 },
        recoveryContinuation: {
          kind: 'worktree_review_regeneration', checkoutId: 'checkout-1', reviewId: 'review-1', revision: 7,
          requestId: expect.stringMatching(/^review-regeneration:/),
        },
      },
    })
    expect(module.resumeRevision).not.toHaveBeenCalled()
  })

  it('saves an exact generation-bound checkpoint and returns the Working projection without leaking internal refs', async () => {
    const record = readyRecord()
    const generation = checkpointGenerationForRecord(record)
    if (!generation) throw new Error('expected checkpoint generation')
    let value: ManagedCheckoutsRegistry = {
      version: 2, revision: 1, sessionBindings: {}, managedCheckouts: { [record.checkoutId]: record },
    }
    const registryPort: SessionCheckoutRegistryPort = {
      read: () => structuredClone(value),
      write: nextValue => { value = structuredClone(nextValue) },
    }
    const { module, control } = plane(record, { registry: registryPort })
    vi.mocked(module.operate).mockImplementation(async operation => {
      if (operation.action !== 'checkpoint') throw new Error('expected checkpoint')
      const checkpoint = {
        checkpointId: 'checkpoint-1', sequence: 1, reviewId: operation.expectedReviewId, createdAt: 2,
        summary: 'Ready', validationStatus: 'passed' as const, changedFiles: ['src/index.ts'],
      }
      const current = value.managedCheckouts[record.checkoutId]!
      value.managedCheckouts[record.checkoutId] = {
        ...current,
        revision: 10,
        delivery: { state: 'working', iteration: 1 },
        checkpoints: [{
          ...checkpoint,
          requestId: operation.requestId,
          requestedRevision: operation.expectedRevision,
          generation: operation.expectedGeneration,
          iteration: 1,
          commitOid: B,
          parentOid: A,
          commitMessage: operation.commitMessage,
        }],
      }
      return {
        status: 'checkpointed',
        target: { ...(await module.inspect('target-session')), revision: 10, delivery: { state: 'working', iteration: 1 }, checkpoints: [checkpoint] },
        checkpoint,
        changedFiles: ['src/index.ts'],
      }
    })

    const result = await control.checkpoint({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
      expectedGeneration: generation, requestId: `checkpoint:${generation}`, commitMessage: longCommitMessage,
    })

    expect(result).toMatchObject({
      ok: true,
      value: {
        target: { state: 'working', revision: 10, checkpoints: [expect.objectContaining({ sequence: 1 })] },
        checkpoint: { checkpointId: 'checkpoint-1', sequence: 1 },
      },
    })
    expect(module.operate).toHaveBeenCalledWith({
      action: 'checkpoint', sessionId: 'target-session', expectedRevision: 7, expectedReviewId: 'review-1',
      expectedGeneration: generation, requestId: `checkpoint:${generation}`, commitMessage: longCommitMessage,
    })
    expect(JSON.stringify(result)).not.toContain('refs/dsh')
  })

  it('returns a structured apply-conflict continuation from a Preview race', async () => {
    const { module, control } = plane()
    vi.mocked(module.operate).mockResolvedValue({
      status: 'conflict', code: 'apply_conflict', reason: 'content_conflict',
      target: { ...(await module.inspect('target-session')), revision: 9 },
      baseStrategy: 'recorded_base', effectiveBaseOid: A, localHeadOid: A, isolatedHeadOid: B,
      canRetryAfterRefresh: false, conflictingFiles: ['src/index.ts'],
    })

    const result = await control.preview({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
    })

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'apply_conflict',
        message: 'Local Preview 预检发现内容冲突',
        continuation: {
          kind: 'worktree_apply_conflict',
          requestId: `apply-conflict:checkout-1:review-1:9:${A}`,
          checkoutId: 'checkout-1', reviewId: 'review-1', revision: 9,
          localHeadOid: A, conflictingFiles: ['src/index.ts'],
        },
      },
    })
  })

  it('rejects a stale review identity before resuming revision', async () => {
    const { module, control } = plane()
    const result = await control.resumeRevision({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-old',
    })
    expect(result).toMatchObject({ ok: false, error: { code: 'stale_target' } })
    expect(module.resumeRevision).not.toHaveBeenCalled()
  })

  it('starts iteration 2 for the exact delivered owner while preserving the immutable cwd identity', async () => {
    const delivered = readyRecord()
    delivered.phase = 'discarded'
    delivered.revision = 9
    delivered.delivery = {
      state: 'delivered', iteration: 1, commitOid: B, deliveredAt: 10,
    }
    const next: ManagedCheckoutRecord = {
      ...delivered,
      checkoutId: 'checkout-2',
      predecessorCheckoutId: delivered.checkoutId,
      phase: 'ready',
      delivery: { state: 'working', iteration: 2 },
      journal: null,
      revision: 11,
      baseOid: B,
      gitDir: '/git/worktrees/two',
    }
    let registryValue: ManagedCheckoutsRegistry = {
      version: 2, revision: 1,
      sessionBindings: {},
      managedCheckouts: { [delivered.checkoutId]: delivered },
    }
    const registryPort: SessionCheckoutRegistryPort = {
      read: () => structuredClone(registryValue),
      write: nextValue => { registryValue = structuredClone(nextValue) },
    }
    const lookup = lookupDouble()
    lookup.getSession = sessionId => ({ id: sessionId, projectId: sessionId === 'target-session' ? 'workspace-target' : 'project-1' })
    lookup.getProject = projectId => ({ id: projectId, name: 'Project', root: projectId === 'workspace-target' ? '/managed' : '/local' })
    const { module, control } = plane(delivered, { registry: registryPort, lookup })
    vi.mocked(module.beginNextIteration).mockImplementation(async () => {
      registryValue = {
        ...registryValue,
        revision: registryValue.revision + 1,
        managedCheckouts: { ...registryValue.managedCheckouts, [next.checkoutId]: next },
      }
      return {
        project: { id: next.projectId, name: next.projectName },
        checkout: { id: next.checkoutId, kind: 'isolated', label: 'Task', phase: 'ready' },
        source: { ref: next.sourceRef, oid: next.baseOid },
        current: { branch: null, oid: B }, ownership: 'owner', dirty: false, revision: next.revision,
        delivery: { state: 'working', iteration: 2 },
      }
    })

    const result = await control.beginNextIteration({
      sessionId: 'target-session', checkoutId: delivered.checkoutId, expectedRevision: delivered.revision,
    })

    expect(result).toMatchObject({
      ok: true,
      value: { target: { checkoutId: 'checkout-2', ownerSessionId: 'target-session', state: 'working', iteration: 2 } },
    })
    expect(module.beginNextIteration).toHaveBeenCalledWith('target-session', delivered.revision)
  })

  it('lets an owner list and inspect a same-source sibling without inheriting mutation capabilities', async () => {
    const first = readyRecord()
    const sibling: ManagedCheckoutRecord = {
      ...readyRecord(),
      checkoutId: 'checkout-2',
      ownerSessionId: 'target-session-2',
      managedRoot: '/managed-2',
      managedGitRoot: '/managed-2',
      gitDir: '/git/worktrees/two',
      revision: 8,
    }
    const value: ManagedCheckoutsRegistry = {
      version: 2,
      revision: 1,
      sessionBindings: {},
      managedCheckouts: { [first.checkoutId]: first, [sibling.checkoutId]: sibling },
    }
    const registryPort: SessionCheckoutRegistryPort = { read: () => structuredClone(value), write: vi.fn() }
    const lookup = lookupDouble()
    lookup.getSession = sessionId => ({
      id: sessionId,
      projectId: sessionId === 'target-session'
        ? 'workspace-target'
        : sessionId === 'target-session-2' ? 'workspace-target-2' : 'project-1',
    })
    lookup.getProject = projectId => ({
      id: projectId,
      name: 'Project',
      root: projectId === 'workspace-target'
        ? '/managed'
        : projectId === 'workspace-target-2' ? '/managed-2' : '/local',
    })
    const { module, control } = plane(first, { registry: registryPort, lookup })
    vi.mocked(module.resolveManagedRoot).mockImplementation(async checkoutId => checkoutId === 'checkout-2' ? '/managed-2' : '/managed')
    vi.mocked(module.listManagedWorktreesForSession).mockResolvedValue([
      {
        checkoutId: first.checkoutId, revision: first.revision, ownerSessionId: first.ownerSessionId, ownerSessionTitle: 'Task 1',
        project: { id: first.projectId, name: first.projectName }, iteration: 1, state: 'ready_for_review', phase: first.phase,
        dirty: true, commitOid: null, approximateBytes: null, updatedAt: 1, canCleanup: false,
      },
      {
        checkoutId: sibling.checkoutId, revision: sibling.revision, ownerSessionId: sibling.ownerSessionId, ownerSessionTitle: 'Task 2',
        project: { id: sibling.projectId, name: sibling.projectName }, iteration: 1, state: 'ready_for_review', phase: sibling.phase,
        dirty: true, commitOid: null, approximateBytes: null, updatedAt: 2, canCleanup: false,
      },
    ])

    const listed = await control.list({ sessionId: 'target-session' })
    expect(listed).toMatchObject({
      ok: true,
      value: {
        worktrees: [
          expect.objectContaining({ checkoutId: 'checkout-1' }),
          expect.objectContaining({
            checkoutId: 'checkout-2',
            capabilities: expect.objectContaining({
              open: true,
              inspect: true,
              discard: false,
              preview: false,
              finalize: false,
              retryCleanup: false,
            }),
          }),
        ],
      },
    })
    if (!listed.ok) throw new Error('expected linked list success')
    expect(listed.value.worktrees[1]).not.toHaveProperty('managedRoot')

    const inspected = await control.inspect('target-session', 'checkout-2')
    expect(inspected).toMatchObject({
      ok: true,
      value: { target: { checkoutId: 'checkout-2', managedRoot: '/managed-2' } },
    })

    const preview = await control.preview({
      sessionId: 'target-session', checkoutId: 'checkout-2', expectedRevision: 8, expectedReviewId: 'review-1',
    })
    expect(preview).toMatchObject({ ok: false, error: { code: 'not_owner' } })
  })

  it('keeps read-only Preflight available while exposing a path-free acceptance holder and disabling Local mutations', async () => {
    const waiting = readyRecord()
    waiting.checkoutId = 'checkout-waiting'
    waiting.ownerSessionId = 'target-session'
    waiting.managedRoot = '/managed'
    waiting.managedGitRoot = '/managed'
    waiting.gitDir = '/git/worktrees/waiting'
    const holderReviewRecord = readyRecord()
    if (holderReviewRecord.delivery.state !== 'ready_for_review') throw new Error('expected ready review fixture')
    const holder: ManagedCheckoutRecord = {
      ...holderReviewRecord,
      checkoutId: 'checkout-holder',
      ownerSessionId: 'holder-session',
      sourceSessionId: 'other-source',
      managedRoot: '/holder',
      managedGitRoot: '/holder',
      gitDir: '/git/worktrees/holder',
      revision: 9,
      delivery: {
        state: 'preview_active',
        review: holderReviewRecord.delivery.review,
        preview: {
          previewId: 'preview-1', reviewId: 'review-1', iteration: 1, previewedAt: 1,
          configuredBaseOid: A, effectiveBaseOid: A, baseStrategy: 'recorded_base',
          localHeadOid: A, localHeadRef: 'refs/heads/main', localFingerprintBefore: 'local-before',
          localFingerprintPreview: 'local-preview', localWorkingTreeOid: A, localIndexTreeOid: A,
          previewWorkingTreeOid: B, isolatedHeadOid: B, isolatedFingerprint: 'fingerprint-1',
          isolatedSnapshotOid: B, changedFiles: ['src/index.ts'],
        },
      },
    }
    const value: ManagedCheckoutsRegistry = {
      version: 2, revision: 1, sessionBindings: {},
      managedCheckouts: { [waiting.checkoutId]: waiting, [holder.checkoutId]: holder },
    }
    const lookup = lookupDouble()
    lookup.getSession = sessionId => ({
      id: sessionId,
      projectId: sessionId === 'target-session' ? 'workspace-target'
        : sessionId === 'holder-session' ? 'workspace-holder' : 'project-1',
    })
    lookup.getProject = projectId => ({
      id: projectId, name: 'Project',
      root: projectId === 'workspace-target' ? '/managed'
        : projectId === 'workspace-holder' ? '/holder' : '/local',
    })
    const { module, control } = plane(waiting, {
      registry: { read: () => structuredClone(value), write: vi.fn() },
      lookup,
    })
    vi.mocked(module.resolveManagedRoot).mockImplementation(async checkoutId => checkoutId === holder.checkoutId ? '/holder' : '/managed')
    vi.mocked(module.preflight!).mockResolvedValue({
      status: 'blocked', localModified: false, checkoutId: waiting.checkoutId, reviewId: 'review-1', revision: waiting.revision,
      reason: 'project_acceptance_busy', message: 'busy',
      blocker: { checkoutId: holder.checkoutId, ownerSessionId: holder.ownerSessionId, revision: holder.revision, state: 'preview_active' },
    })

    const current = await control.current('target-session')
    expect(current).toMatchObject({
      ok: true,
      value: {
        target: {
          reviewSlot: 'waiting',
          reviewSlotHolder: { checkoutId: 'checkout-holder', ownerSessionId: 'holder-session', revision: 9, state: 'preview_active' },
          capabilities: { preflight: true, preview: false, finalize: false },
        },
      },
    })
    expect(JSON.stringify(current)).not.toContain('/holder')
    expect(await control.preflight({
      sessionId: 'target-session', checkoutId: waiting.checkoutId, expectedRevision: waiting.revision, expectedReviewId: 'review-1',
    })).toMatchObject({
      ok: true,
      value: { preflight: { reason: 'project_acceptance_busy', blocker: { checkoutId: 'checkout-holder' } } },
    })

    const opened = await control.inspect('target-session', holder.checkoutId)
    expect(opened).toMatchObject({
      ok: true,
      value: {
        target: {
          checkoutId: holder.checkoutId,
          managedRoot: '/holder',
          capabilities: { open: true, inspect: true, preview: false, finalize: false },
        },
      },
    })

    vi.mocked(module.resolveManagedRoot).mockImplementationOnce(async () => {
      value.managedCheckouts[holder.checkoutId]!.delivery = { state: 'working', iteration: 1 }
      return '/holder'
    })
    const releasedDuringObserve = await control.inspect('target-session', holder.checkoutId)
    expect(releasedDuringObserve).toMatchObject({ ok: false, error: { code: 'not_owner' } })
    expect(JSON.stringify(releasedDuringObserve)).not.toContain('/holder')
  })

  it('does not extend acceptance-holder read access to another cross-source Worktree', async () => {
    const anchor = readyRecord()
    const unrelated: ManagedCheckoutRecord = {
      ...readyRecord(), checkoutId: 'checkout-unrelated', ownerSessionId: 'other-owner', sourceSessionId: 'other-source',
      managedRoot: '/other', managedGitRoot: '/other', gitDir: '/git/worktrees/other',
    }
    const value: ManagedCheckoutsRegistry = {
      version: 2, revision: 1, sessionBindings: {},
      managedCheckouts: { [anchor.checkoutId]: anchor, [unrelated.checkoutId]: unrelated },
    }
    const { control } = plane(anchor, { registry: { read: () => structuredClone(value), write: vi.fn() } })
    expect(await control.inspect('target-session', unrelated.checkoutId)).toMatchObject({ ok: false, error: { code: 'not_owner' } })
  })

  it('projects durable delivery proof while preserving dynamic Local-history evidence', async () => {
    const delivered = readyRecord()
    delivered.phase = 'discarded'
    delivered.revision = 9
    delivered.delivery = {
      state: 'delivered', iteration: 1, commitOid: B, deliveredAt: 10,
      proof: {
        localBranch: 'main', localHeadBefore: A, localHeadAfter: B, changedFiles: ['src/index.ts'],
        validationStatus: 'passed', validationSummary: 'full validation passed',
      },
    }
    const { module, control } = plane(delivered)
    vi.mocked(module.inspect).mockResolvedValue({
      project: { id: delivered.projectId, name: delivered.projectName },
      checkout: { id: delivered.checkoutId, kind: 'isolated', label: 'Task', phase: 'discarded' },
      source: { ref: delivered.sourceRef, oid: delivered.baseOid }, current: { branch: 'main', oid: B },
      ownership: 'owner', dirty: false, revision: delivered.revision,
      delivery: {
        state: 'delivered', iteration: 1, commitOid: B, deliveredAt: 10,
        proof: {
          ...delivered.delivery.proof,
          commitInLocalHistory: true,
        },
      },
    })

    expect(await control.current('target-session')).toMatchObject({
      ok: true,
      value: {
        target: {
          state: 'delivered',
          deliveryProof: {
            localBranch: 'main', localHeadBefore: A, localHeadAfter: B,
            changedFiles: ['src/index.ts'], validationStatus: 'passed',
            validationSummary: 'full validation passed', commitInLocalHistory: true,
          },
        },
      },
    })
  })

  it('rejects a live same-project Session that is neither source nor owner before revealing managedRoot', async () => {
    const { module, control } = plane()
    const result = await control.inspect('intruder-session', 'checkout-1')
    expect(result).toEqual({ ok: false, error: { code: 'not_owner', message: '当前 Session 无权访问该 Worktree' } })
    expect(module.resolveManagedRoot).not.toHaveBeenCalled()
  })

  it('fails closed when the live owner Workspace cwd no longer matches managedRoot', async () => {
    const lookup = lookupDouble()
    lookup.getProject = vi.fn(projectId => ({ id: projectId, name: 'Project', root: '/elsewhere' }))
    const { module, control } = plane(readyRecord(), { lookup })
    const result = await control.inspect('target-session', 'checkout-1')
    expect(result).toMatchObject({ ok: false, error: { code: 'project_mismatch' } })
    expect(module.resolveManagedRoot).not.toHaveBeenCalled()
  })

  it('keeps list rows path-free while authorized detail contains the validated managedRoot', async () => {
    const { control } = plane()
    const listed = await control.list({ sessionId: 'source-session' })
    expect(listed.ok).toBe(true)
    if (!listed.ok) throw new Error('expected list success')
    expect(listed.value.worktrees).toHaveLength(1)
    expect(listed.value.worktrees[0]).not.toHaveProperty('managedRoot')
    const inspected = await control.inspect('source-session', 'checkout-1')
    expect(inspected).toMatchObject({ ok: true, value: { target: { managedRoot: '/managed' } } })
  })

  it('finalizes only the persisted review identity with the complete long user-confirmed commit message', async () => {
    const { module, control } = plane()
    vi.mocked(module.operate).mockResolvedValue({
      status: 'finished', target: local(), changedFiles: ['src/index.ts'], commitOid: B, cleanup: 'discarded',
    })
    const result = await control.finalize({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7,
      expectedReviewId: 'review-1', commitMessage: longCommitMessage, retention: 'cleanup',
    })
    expect(result.ok).toBe(true)
    expect(module.operate).toHaveBeenCalledWith({
      sessionId: 'target-session', expectedRevision: 7, action: 'finish', expectedReviewId: 'review-1',
      commitMessage: longCommitMessage, retention: 'cleanup',
    })
  })

  it('returns the same structured continuation when direct Finalize races into a conflict', async () => {
    const { module, control } = plane()
    vi.mocked(module.operate).mockResolvedValue({
      status: 'conflict', code: 'apply_conflict', reason: 'content_conflict',
      target: { ...(await module.inspect('target-session')), revision: 9 },
      baseStrategy: 'recorded_base', effectiveBaseOid: A, localHeadOid: A, isolatedHeadOid: B,
      canRetryAfterRefresh: false, conflictingFiles: ['src/index.ts'],
    })

    const result = await control.finalize({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7,
      expectedReviewId: 'review-1', commitMessage: 'feat: finish', retention: 'cleanup',
    })

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'apply_conflict',
        continuation: {
          kind: 'worktree_apply_conflict', checkoutId: 'checkout-1', reviewId: 'review-1', revision: 9,
          localHeadOid: A, conflictingFiles: ['src/index.ts'],
        },
      },
    })
  })

  it('rejects an empty or NUL-containing user Commit Message before any Local operation', async () => {
    const { module, control } = plane()
    for (const commitMessage of ['   ', 'feat: bad\0message']) {
      const result = await control.finalize({
        sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7,
        expectedReviewId: 'review-1', commitMessage, retention: 'cleanup',
      })
      expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    }
    expect(module.operate).not.toHaveBeenCalled()
  })

  it('accepts a complete long message for preview finalization and rejects invalid bodies without operating', async () => {
    const record = readyRecord()
    if (record.delivery.state !== 'ready_for_review') throw new Error('expected ready')
    record.delivery = {
      state: 'preview_active', review: record.delivery.review,
      preview: {
        previewId: 'preview-1', reviewId: 'review-1', iteration: 1, previewedAt: 1,
        configuredBaseOid: A, effectiveBaseOid: A, baseStrategy: 'recorded_base',
        localHeadOid: A, localHeadRef: 'refs/heads/main',
        localFingerprintBefore: 'before', localFingerprintPreview: 'preview',
        localWorkingTreeOid: A, localIndexTreeOid: A, previewWorkingTreeOid: B, isolatedSnapshotOid: B,
        changedFiles: ['src/index.ts'], isolatedHeadOid: B, isolatedFingerprint: 'fingerprint-1',
      },
    }
    const { module, control } = plane(record)
    vi.mocked(module.operate).mockResolvedValue({
      status: 'finished', target: local(), changedFiles: ['src/index.ts'], commitOid: B, cleanup: 'discarded',
    })
    const request = {
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7,
      expectedReviewId: 'review-1', commitMessage: longCommitMessage, retention: 'cleanup' as const,
    }
    for (const commitMessage of [' \n ', 'feat: bad\0message']) {
      expect(await control.finalizePreview({ ...request, commitMessage })).toMatchObject({ ok: false, error: { code: 'invalid_input' } })
    }
    expect(module.operate).not.toHaveBeenCalled()
    expect(await control.finalizePreview(request)).toMatchObject({ ok: true })
    expect(module.operate).toHaveBeenCalledWith(expect.objectContaining({ action: 'finalize_preview', commitMessage: longCommitMessage }))
  })

  it('rejects source-side Discard after the owner Session is live', async () => {
    const { module, control } = plane()
    const result = await control.discard({
      sessionId: 'source-session', checkoutId: 'checkout-1', expectedRevision: 7, confirmDirty: true,
    })
    expect(result).toEqual({
      ok: false,
      error: { code: 'not_owner', message: 'Owner Session 已接管该 Worktree，只有 owner 可以 Discard' },
    })
    expect(module.manageManagedWorktreeForSession).not.toHaveBeenCalled()
  })

  it('allows the Local source to discard only an unopened owner reservation', async () => {
    const lookup = lookupDouble()
    lookup.getSession = vi.fn(sessionId => sessionId === 'target-session'
      ? undefined
      : { id: sessionId, projectId: 'project-1' })
    const { module, control } = plane(readyRecord(), { lookup })
    const result = await control.discard({
      sessionId: 'source-session', checkoutId: 'checkout-1', expectedRevision: 7, confirmDirty: true,
    })
    expect(result.ok).toBe(true)
    expect(module.manageManagedWorktreeForSession).toHaveBeenCalledWith('source-session', {
      checkoutId: 'checkout-1', expectedRevision: 7, action: 'discard', confirmDirty: true,
    })
  })

  it('routes owner Discard through the Preview-aware operation and keeps retention/cleanup caller-scoped', async () => {
    const { module, control } = plane()
    vi.mocked(module.operate).mockResolvedValueOnce({ status: 'discarded', checkoutId: 'checkout-1', changedFiles: [] })
    await control.discard({ sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7, confirmDirty: true })
    await control.setRetention({ sessionId: 'source-session', checkoutId: 'checkout-1', expectedRevision: 8, retention: 'retain_manual' })
    await control.retryCleanup({ sessionId: 'source-session', checkoutId: 'checkout-1', expectedRevision: 9 })
    expect(module.operate).toHaveBeenCalledWith({
      action: 'discard', sessionId: 'target-session', expectedRevision: 7, confirmDirty: true,
    })
    expect(module.manageManagedWorktreeForSession).toHaveBeenNthCalledWith(1, 'source-session', {
      checkoutId: 'checkout-1', expectedRevision: 8, action: 'set_retention', retention: 'retain_manual',
    })
    expect(module.manageManagedWorktreeForSession).toHaveBeenNthCalledWith(2, 'source-session', {
      checkoutId: 'checkout-1', expectedRevision: 9, action: 'retry_cleanup',
    })
  })

  it('only sends the current owner review to Grok and discards results if the review grows stale', async () => {
    const record = readyRecord()
    const reviewer = vi.fn(async () => {
      record.revision += 1
      return []
    })
    const { module, control } = plane(record, { grokAcceptanceReview: reviewer })
    const request = {
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7,
      expectedReviewId: 'review-1', check: { mode: 'grok', task: 'Keep the main branch untouched.' } as const,
    }
    expect(await control.acceptanceCheck({ ...request, sessionId: 'source-session' })).toMatchObject({ ok: false, error: { code: 'not_owner' } })
    expect(await control.acceptanceCheck({ ...request, expectedRevision: 6 })).toMatchObject({ ok: false, error: { code: 'stale_target' } })
    expect(reviewer).not.toHaveBeenCalled()
    expect(await control.acceptanceCheck({ ...request, check: { mode: 'local' } })).toMatchObject({ ok: true, value: { mode: 'local', reviewId: 'review-1' } })
    expect(reviewer).not.toHaveBeenCalled()
    expect(await control.acceptanceCheck(request)).toMatchObject({ ok: false, error: { code: 'stale_isolated' } })
    expect(reviewer).toHaveBeenCalledOnce()
    expect(module.operate).not.toHaveBeenCalled()
  })

  it('drops all diff bytes when the reviewed snapshot becomes stale during the read', async () => {
    const { module, control } = plane()
    vi.mocked(module.preflight!).mockResolvedValueOnce({
      status: 'ready', localModified: false, checkoutId: 'checkout-1', reviewId: 'review-1', revision: 7,
      configuredBaseOid: A, effectiveBaseOid: A, baseStrategy: 'recorded_base', localBranch: 'main',
      localHeadOid: A, isolatedHeadOid: B, changedFiles: ['src/index.ts'],
    }).mockResolvedValueOnce({
      status: 'blocked', localModified: false, checkoutId: 'checkout-1', reviewId: 'review-1', revision: 7,
      reason: 'stale_isolated', message: 'changed after review',
    })
    const result = await control.reviewDiff({
      sessionId: 'target-session', checkoutId: 'checkout-1', expectedRevision: 7, expectedReviewId: 'review-1',
    })
    expect(result).toEqual({ ok: false, error: { code: 'stale_isolated', message: 'Ready 后 Isolated 内容已变化，Diff bytes 已丢弃' } })
    expect(JSON.stringify(result)).not.toContain('@@')
  })

  it('enforces the complete 1 MiB response budget across individually bounded patches', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-console-total-budget-'))
    try {
      runGit(root, ['init'])
      runGit(root, ['config', 'user.email', 'fixture@example.com'])
      runGit(root, ['config', 'user.name', 'Fixture'])
      writeFileSync(join(root, 'base.txt'), 'base\n')
      runGit(root, ['add', '.'])
      runGit(root, ['commit', '-m', 'base'])
      const baseOid = runGit(root, ['rev-parse', 'HEAD'])
      const changedFiles: string[] = []
      for (let index = 0; index < 12; index += 1) {
        const path = `large-${String(index).padStart(2, '0')}.txt`
        changedFiles.push(path)
        writeFileSync(join(root, path), `${String(index)}${'x'.repeat(REVIEW_DIFF_MAX_PATCH_BYTES + 4096)}`)
      }
      const result = await createGitWorktreeReviewDiffReader().read({
        managedRoot: root, baseOid, reviewId: 'review-total', revision: 8, changedFiles,
      })
      expect(result.truncated).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(REVIEW_DIFF_MAX_PAYLOAD_BYTES)
      expect(result.files.length).toBeLessThan(changedFiles.length)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)

  it('renders binary and rename entries within the file, patch, and file-count budgets', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-console-diff-test-'))
    try {
      runGit(root, ['init'])
      runGit(root, ['config', 'user.email', 'fixture@example.com'])
      runGit(root, ['config', 'user.name', 'Fixture'])
      writeFileSync(join(root, '000-binary.bin'), Buffer.from([0, 1, 2]))
      writeFileSync(join(root, '001-old.txt'), 'old\n')
      writeFileSync(join(root, 'base.txt'), 'base\n')
      runGit(root, ['add', '.'])
      runGit(root, ['commit', '-m', 'base'])
      const baseOid = runGit(root, ['rev-parse', 'HEAD'])

      writeFileSync(join(root, '000-binary.bin'), Buffer.from([0, 9, 8, 7]))
      runGit(root, ['mv', '001-old.txt', '001-new.txt'])
      writeFileSync(join(root, '002-large.txt'), 'x'.repeat(REVIEW_DIFF_MAX_PATCH_BYTES + 4096))
      const extra: string[] = []
      for (let index = 0; index < 201; index += 1) {
        const path = `100-file-${String(index).padStart(3, '0')}.txt`
        extra.push(path)
        writeFileSync(join(root, path), `${index}\n`)
      }
      const changedFiles = ['000-binary.bin', '001-old.txt', '001-new.txt', '002-large.txt', ...extra].sort()
      const result = await createGitWorktreeReviewDiffReader().read({
        managedRoot: root, baseOid, reviewId: 'review-1', revision: 7, changedFiles,
      })

      expect(result.files).toHaveLength(200)
      expect(result.truncated).toBe(true)
      expect(result.files.find(file => file.path === '000-binary.bin')).toMatchObject({ status: 'binary', patch: null })
      expect(result.files.find(file => file.path === '001-new.txt')).toMatchObject({ status: 'renamed', previousPath: '001-old.txt' })
      const large = result.files.find(file => file.path === '002-large.txt')
      expect(large?.truncated).toBe(true)
      expect(Buffer.byteLength(large?.patch ?? '', 'utf8')).toBeLessThanOrEqual(REVIEW_DIFF_MAX_PATCH_BYTES)
      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(REVIEW_DIFF_MAX_PAYLOAD_BYTES)
      expect(result.files.every(file => !file.path.startsWith('/') && !file.path.includes('..'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)
})


describe('initial version confirmation on the host', () => {
  function setup() {
    const record = readyRecord()
    record.ownerSessionId = 'host-target'
    const git = gitDouble()
    const state = { kind: 'empty' as 'empty' | 'files' | 'ready', fingerprint: 'snapshot-1',
      snapshot: { root: '/local', commonDir: '/local/.git', gitDir: '/local/.git', headOid: 'unborn', headRef: 'refs/heads/main', branch: 'main' } }
    git.preflightInitialCommit = vi.fn(async () => ({ ...state }))
    git.initializeEmptyRepository = vi.fn(async (_root, fingerprint, authorize) => {
      await authorize?.()
      if (state.kind !== 'empty' || fingerprint !== state.fingerprint) throw Object.assign(new Error('changed'), { code: 'stale_local' })
      state.kind = 'ready'
      return A
    })
    const fixture = plane(record, { git })
    return { ...fixture, git, state }
  }
  async function token(control: ReturnType<typeof setup>['control']) {
    const result = await control.preflightCreate('source-session')
    if (!result.ok || result.value.kind !== 'empty') throw new Error('expected confirmation')
    return result.value.confirmationToken
  }
  it('preflight and cancellation have no writes; confirmation is bound to the source session', async () => {
    const { control, module, git } = setup()
    const proof = await token(control)
    expect(git.initializeEmptyRepository).not.toHaveBeenCalled()
    expect(module.createIsolatedTarget).not.toHaveBeenCalled()
    expect(await control.createWithInitialCommit('intruder-session', proof)).toMatchObject({ ok: false })
    expect(git.initializeEmptyRepository).not.toHaveBeenCalled()
    expect(await control.createWithInitialCommit('source-session', proof)).toMatchObject({ ok: true })
    expect(git.initializeEmptyRepository).toHaveBeenCalledTimes(1)
    expect(module.createIsolatedTarget).toHaveBeenCalledWith('source-session', 'host-target')
    expect(await control.createWithInitialCommit('source-session', proof)).toMatchObject({ ok: false })
    expect(git.initializeEmptyRepository).toHaveBeenCalledTimes(1)
  })
  it('does not offer initialization for files and rejects state changed after confirmation', async () => {
    const { control, module, git, state } = setup()
    const proof = await token(control)
    state.kind = 'files'
    expect(await control.preflightCreate('source-session')).toEqual({ ok: true, value: { kind: 'files' } })
    expect(await control.createWithInitialCommit('source-session', proof)).toMatchObject({ ok: false })
    expect(git.initializeEmptyRepository).not.toHaveBeenCalled()
    state.kind = 'empty'
    const next = await token(control)
    state.fingerprint = 'snapshot-2'
    expect(await control.createWithInitialCommit('source-session', next)).toMatchObject({ ok: false, error: { code: 'stale_local' } })
    expect(module.createIsolatedTarget).not.toHaveBeenCalled()
  })
  it('consumes expired confirmation without writing', async () => {
    const { control, git } = setup()
    const proof = await token(control)
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 301_000)
    try { expect(await control.createWithInitialCommit('source-session', proof)).toMatchObject({ ok: false, error: { code: 'stale_local' } }) }
    finally { clock.mockRestore() }
    expect(git.initializeEmptyRepository).not.toHaveBeenCalled()
  })
  it('reports partial success, retains the commit and retries only worktree creation', async () => {
    const { control, module, git } = setup()
    const proof = await token(control)
    vi.mocked(module.createIsolatedTarget).mockRejectedValueOnce(new Error('creation failed'))
    expect(await control.createWithInitialCommit('source-session', proof)).toMatchObject({ ok: false, error: { message: expect.stringContaining('初始版本已创建') } })
    expect(await control.preflightCreate('source-session')).toEqual({ ok: true, value: { kind: 'ready' } })
    expect(await control.create('source-session')).toMatchObject({ ok: true })
    expect(git.initializeEmptyRepository).toHaveBeenCalledTimes(1)
  })
  it('rejects duplicate pending operations instead of creating a second target', async () => {
    const { control, module, git } = setup()
    const proof = await token(control)
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    vi.mocked(git.initializeEmptyRepository!).mockImplementationOnce(async () => { await gate; return A })
    const first = control.createWithInitialCommit('source-session', proof)
    expect(await control.createWithInitialCommit('source-session', proof)).toMatchObject({ ok: false, error: { code: 'operation_not_allowed' } })
    release()
    expect(await first).toMatchObject({ ok: true })
    expect(module.createIsolatedTarget).toHaveBeenCalledTimes(1)
  })
})
