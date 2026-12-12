import { mountDeferredWorktree } from './deferred-worktree.js'
import { ProjectSkillStore } from './adapters/project-skills.js'
import { mountProjectSkillProvider } from './adapters/project-skill-provider.js'
/**
 * dsh-git-worktree plugin entry. The session-checkout domain (state machine,
 * apply engine, ports) is Domi-ported and host-agnostic; this file is the DSH
 * plugin face: exports the domain error type and module contract, builds the
 * DSH adapters, mounts the state machine, and registers safe model tools,
 * human `/worktree` acceptance commands, and Session Target runtime context.
 * @module dsh-git-worktree
 */

import type { Context } from '@deepseek-ai/cordis'
import type {
  GitCheckoutSnapshot,
  ManagedApplyConflictRecoveryContinuation,
  ManagedPreviewRecoveryAnalysisContinuation,
  ManagedPreviewRecoveryHandoffContinuation,
  ManagedReviewRegenerationContinuation,
} from './ports.js'
import type {
  ManagedWorktreeSummaryView,
  BulkCleanupManagedWorktreeCandidate,
  BulkCleanupManagedWorktreesResult,
  SessionCheckoutErrorCode,
  SessionCheckoutOperation,
  SessionCheckoutOperationResult,
  SessionTargetBindChoice,
  SessionTargetView,
  WorktreeRetentionMode,
  WorktreeValidationItem,
  WorktreeValidationStatus,
  WorktreeApplyPreflightView,
  WorktreePreviewRecoveryPreflightView,
  WorktreePreviewRecoveryProof,
} from './types.js'

/** Stable domain failure raised by the session-checkout state machine and its adapters. */
export class SessionCheckoutError extends Error {
  readonly code: SessionCheckoutErrorCode

  /**
   * @param code - stable error code from `SESSION_CHECKOUT_ERROR_CODES`.
   * @param message - user-facing message, surfaced verbatim by tools.
   */
  constructor(code: SessionCheckoutErrorCode, message: string) {
    super(message)
    this.name = 'SessionCheckoutError'
    this.code = code
  }
}

export interface SessionCheckoutReconcileSummary {
  recoveryRequiredCheckoutIds: string[]
  orphanedCheckoutIds: string[]
  dirtyOrphanedCheckoutIds: string[]
  retainedCheckoutCount: number
}

export interface ManageManagedWorktreeInput {
  checkoutId: string
  expectedRevision: number
  action: 'cleanup_retained' | 'retry_cleanup' | 'set_retention' | 'discard'
  retention?: Exclude<WorktreeRetentionMode, 'cleanup'>
  confirmDirty?: boolean
  rollbackPreview?: boolean
}

export interface ListManagedWorktreesInput {
  projectId?: string
  needsAttention?: boolean
  checkoutId?: string
  includeDiagnostics?: boolean
}

export interface MarkReadyForReviewInput {
  detailsMarkdown?: string
  summary: string
  validationStatus: WorktreeValidationStatus
  validationSummary?: string
  tests: WorktreeValidationItem[]
  suggestedCommitMessage: string
}

/** Handoff data used by the client to create the authoritative isolated Workspace/Session. */
export interface IsolatedTargetLaunch {
  targetSessionId: string
  managedRoot: string
  target: SessionTargetView
}

/** Complete core interface the session-checkout module exposes to business callers. */
export interface SessionCheckoutModule {
  inspect(sessionId: string): Promise<SessionTargetView>
  /** Synchronous registry snapshot for replay-stable model runtime context. */
  runtimeContext(sessionId: string): string
  /** Read-only sync preflight; modifies no Local, worktree, registry, review state, or Git refs. */
  preflight?(sessionId: string, expectedRevision: number): Promise<WorktreeApplyPreflightView>
  /** Strictly read-only detached Preview recovery assessment and deterministic revalidation context. */
  preflightPreviewRecovery?(
    sessionId: string,
    expectedRevision: number,
    expectedReviewId: string,
    expectedPreviewId: string,
  ): Promise<WorktreePreviewRecoveryPreflightView>
  /** Cross-module mutation under the same exclusive lock as bind/apply/discard/cleanup. */
  runExclusiveSessionMutation<T>(
    sessionId: string,
    operation: (target: SessionTargetView) => Promise<T>,
  ): Promise<T>
  bind(sessionId: string, choice: SessionTargetBindChoice): Promise<SessionTargetView>
  /** Create/revalidate a same-Session launch. Notify only for new provisioning under the binding lock. */
  createDeferredTarget(sessionId: string, onCreating?: () => void): Promise<Omit<IsolatedTargetLaunch, 'managedRoot'> & { managedRoot?: string }>
  /** Reserve a distinct owner session and checkout without changing the source session cwd/identity. */
  createIsolatedTarget(sourceSessionId: string, targetSessionId: string): Promise<IsolatedTargetLaunch>
  /** Recreate a cleaned delivered owner's immutable cwd as the next isolated iteration. */
  beginNextIteration(sessionId: string, expectedRevision: number): Promise<SessionTargetView>
  /** Invalidate an unsynced review and resume the same iteration without touching Local. */
  resumeRevision(
    sessionId: string,
    expectedRevision: number,
    expectedReviewId: string,
    recovery?: Omit<ManagedApplyConflictRecoveryContinuation, 'workingRevision'>,
  ): Promise<SessionTargetView>
  /** Persist a Host-authoritative one-shot Read Only review-regeneration request. */
  prepareReviewRegeneration(
    sessionId: string,
    expectedRevision: number,
    expectedReviewId: string,
    requestId: string,
  ): Promise<ManagedReviewRegenerationContinuation>
  /** Persist an exact detached Recovery proof before the Client prompts the owner Agent for read-only analysis. */
  preparePreviewRecoveryAnalysis(
    sessionId: string,
    proof: WorktreePreviewRecoveryProof,
    requestId: string,
  ): Promise<ManagedPreviewRecoveryAnalysisContinuation>
  /** Create a fresh managed Worktree at latest Local HEAD while preserving all old detached evidence. */
  createPreviewRecoveryHandoff(
    sessionId: string,
    proof: WorktreePreviewRecoveryProof,
    targetSessionId: string,
    requestId: string,
  ): Promise<IsolatedTargetLaunch & { continuation: ManagedPreviewRecoveryHandoffContinuation }>
  markReadyForReview(sessionId: string, input: MarkReadyForReviewInput): Promise<SessionTargetView>
  operate(input: SessionCheckoutOperation): Promise<SessionCheckoutOperationResult>
  listManagedWorktrees(input?: ListManagedWorktreesInput): Promise<ManagedWorktreeSummaryView[]>
  /** Caller-scoped list for model and human session surfaces. */
  listManagedWorktreesForSession(sessionId: string, input?: Omit<ListManagedWorktreesInput, 'projectId'>): Promise<ManagedWorktreeSummaryView[]>
  /** Caller-scoped management; never treats persisted owner ids as authorization. */
  manageManagedWorktreeForSession(sessionId: string, input: ManageManagedWorktreeInput): Promise<ManagedWorktreeSummaryView>
  /** Main-owned read-only cleanup inspection; writes no registry, refs, or directories. */
  inspectManagedWorktreeCleanup(input?: ListManagedWorktreesInput): Promise<ManagedWorktreeSummaryView[]>
  bulkCleanupManagedWorktrees(candidates: BulkCleanupManagedWorktreeCandidate[]): Promise<BulkCleanupManagedWorktreesResult>
  manageManagedWorktree(input: ManageManagedWorktreeInput): Promise<ManagedWorktreeSummaryView>
  /** Resolve a managed checkout's canonical root after identity validation (workspace registration). */
  resolveManagedRoot(checkoutId: string): Promise<string>
  /** Fresh validated observation; callers can project it without re-reading Git. */
  observeManagedCheckout?(checkoutId: string): Promise<{ managedRoot: string; snapshot: GitCheckoutSnapshot; dirty: boolean }>
  cleanupExpiredRetained(now?: number): Promise<string[]>
  reconcile(): Promise<SessionCheckoutReconcileSummary>
}

import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import z from '@deepseek-ai/schemastery'
import { createDshGitPort } from './adapters/git.js'
import { DEFAULT_GIT_TIMEOUT_MS, MAX_GIT_TIMEOUT_MS, validateGitTimeouts, type GitTimeoutOptions } from './adapters/git-options.js'
import { createNodeFilesPort } from './adapters/files.js'
import { AtomicJsonCheckoutRegistry } from './adapters/registry.js'
import { mountWorkspaceProviderLifecycle } from './workspace-provider-lifecycle.js'
import { resolveWorkspaceClientFlavor } from './host-compat.js'
import { createDshLookupPort } from './adapters/lookup.js'
import { createSessionCheckoutApplyEngine } from './session-checkout-apply.js'
import { createSessionCheckoutModule } from './session-checkout-module.js'
import { registerTools } from './tools.js'
import { registerWorktreeCommand } from './commands.js'
import { registerSessionTargetContext } from './session-target-context.js'
import { createWorktreeConsoleControlPlane } from './console-host/control-plane.js'
import { createGitWorktreeReviewDiffReader } from './console-host/review-diff.js'
import { WorktreeConsoleService } from './console-host/service.js'

export * from './console-contract.js'

const name = 'git-worktree'
// Named export: the loader reads inject/apply named exports as plugin
// metadata. A bare function export mounts with no injection list, and the
// first ctx.tools access then fails with "cannot get property without inject".
export const inject = { tools: {}, commands: {}, subprocess: {}, loader: { await: false } }

export const Config = z.object({
  /**
   * Plugin state directory (registry, disabled-hooks root). Defaults to
   * `$DSH_HOME/plugins/dsh-git-worktree` (`~/.dsh` when `DSH_HOME` is unset).
   * The property is optional by construction (schemastery object properties
   * are optional inputs).
   */
  stateDir: z.string(),
  gitTimeoutMs: z.number().min(1_000).max(MAX_GIT_TIMEOUT_MS).step(1).default(DEFAULT_GIT_TIMEOUT_MS),
  worktreeAddTimeoutMs: z.number().min(1_000).max(MAX_GIT_TIMEOUT_MS).step(1).default(300_000),
})

function resolveStateDir(config: { stateDir?: string }): string {
  if (config.stateDir) return resolve(config.stateDir)
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'plugins', 'dsh-git-worktree')
}

const RETENTION_MAINTENANCE_INTERVAL_MS = 15 * 60 * 1000

/**
 * Mount the plugin: DSH adapters, the session-checkout module, safe worktree
 * tools, human acceptance command, dynamic target context, startup recovery,
 * the retention-expiry timer, and — last, without ever blocking activation —
 * the Workspace provider election. Every Remote, tool, and command surface
 * above must be live before that election so a wedged Loader reconciliation
 * cannot starve the Client boot chain.
 */
export async function apply(ctx: Context, config: { stateDir?: string } & GitTimeoutOptions = {}): Promise<void> {
  validateGitTimeouts(config)
  const stateDir = resolveStateDir(config)
  mkdirSync(stateDir, { recursive: true })
  const hooksPath = join(stateDir, 'disabled-git-hooks')
  mkdirSync(hooksPath, { recursive: true })

  const lookup = createDshLookupPort(ctx)
  const projectSkills = new ProjectSkillStore(join(stateDir, 'project-skills'))
  const git = createDshGitPort(ctx, { hooksPath, projectSkills, gitTimeoutMs: config.gitTimeoutMs, worktreeAddTimeoutMs: config.worktreeAddTimeoutMs })
  const files = createNodeFilesPort()
  const registry = new AtomicJsonCheckoutRegistry(join(stateDir, 'managed-checkouts.json'))
  mountProjectSkillProvider(ctx, registry)
  const module = createSessionCheckoutModule({
    lookup,
    git,
    files,
    registry,
    applyEngine: createSessionCheckoutApplyEngine({ projectSkills }),
    managedCheckoutsRoot: stateDir,
    createCheckoutId: randomUUID,
  })

  const deferred = mountDeferredWorktree(ctx, async (agent, onCreating) => {
    const launch = await module.createDeferredTarget(agent.id, onCreating)
    return launch.managedRoot
  })
  const workspaceClientFlavor = resolveWorkspaceClientFlavor(ctx)
  new WorktreeConsoleService(ctx, createWorktreeConsoleControlPlane({
    module,
    lookup,
    files,
    registry,
    git,
    reviewDiff: createGitWorktreeReviewDiffReader(projectSkills),
  }), deferred, workspaceClientFlavor)

  registerTools(ctx, module)
  registerWorktreeCommand(ctx, module)
  registerSessionTargetContext(ctx, module)

  // Elected last and synchronously: the service provide below flips the
  // conditional patch so any not-yet-started official Workspace entry stays
  // out of the Web module graph, while the fire-and-forget reconciliation
  // stops one that raced ahead without holding activation hostage.
  mountWorkspaceProviderLifecycle(ctx, workspaceClientFlavor)

  // Startup recovery plus periodic expiry of retained worktrees. cordis's
  // typed Events map omits the runtime 'ready' event; the events service's
  // loose runtime signature covers it.
  const reconcileOnReady = ctx.events.on('ready', () => {
    void module.reconcile().catch((error) => {
      console.warn('[dsh-git-worktree] reconcile failed:', error)
    })
  })
  const retentionTimer = setInterval(() => {
    void module.cleanupExpiredRetained().catch((error) => {
      console.warn('[dsh-git-worktree] retained worktree maintenance failed:', error)
    })
  }, RETENTION_MAINTENANCE_INTERVAL_MS)
  retentionTimer.unref?.()
  ctx.effect(() => () => {
    reconcileOnReady()
    clearInterval(retentionTimer)
  })
}
