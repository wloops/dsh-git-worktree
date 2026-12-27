import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { createGrokAcceptanceReviewer, localAcceptanceFindings } from '../src/console-host/acceptance-check.js'
import { createGitWorktreeReviewDiffReader } from '../src/console-host/review-diff.js'
import { withHostLanguage } from '../src/i18n/host.js'
import type { WorktreeConsoleReviewDiffResponse } from '../src/console-contract.js'

const sampleDiff: WorktreeConsoleReviewDiffResponse = {
  reviewId: 'review-1', revision: 7, truncated: false,
  files: [{ path: 'src/index.ts', status: 'modified', patch: '@@ -1 +1 @@\n-old\n+new\n', truncated: false }],
}

const validation = { validationStatus: 'not_run', tests: [] } as const

function modelReply(findings: unknown, status = 'completed') {
  return Response.json({ status, output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ findings }) }] }] })
}

describe('acceptance checks', () => {
  it('checks a real Git diff and validation evidence without changing the index or calling a network service', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-acceptance-check-'))
    function git(args: string[]) { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim() }
    try {
      git(['init', '-q'])
      writeFileSync(join(root, 'cart.ts'), 'export const taxRate = 0.05\n')
      writeFileSync(join(root, 'cart.test.ts'), 'export const rates = [0.05]\n')
      git(['add', '.'])
      git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', 'commit', '-qm', 'base'])
      const base = git(['rev-parse', 'HEAD'])
      writeFileSync(join(root, 'cart.ts'), 'export const taxRate = 0.07\n')
      rmSync(join(root, 'cart.test.ts'))
      const indexBefore = readFileSync(join(root, '.git', 'index'))
      const diff = await createGitWorktreeReviewDiffReader().read({
        managedRoot: root, baseOid: base, reviewId: 'check', revision: 1, changedFiles: ['cart.ts', 'cart.test.ts'],
      })
      const findings = withHostLanguage('en', () => localAcceptanceFindings(diff, validation))
      expect(findings).toEqual([
        { kind: 'tests', message: expect.stringContaining('No validation records') },
        { kind: 'tests', file: 'cart.test.ts', message: expect.stringContaining('removed') },
      ])
      expect(readFileSync(join(root, '.git', 'index'))).toEqual(indexBefore)
      expect(git(['rev-parse', 'HEAD'])).toBe(base)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('flags partial coverage and pending validation without claiming a full review', () => {
    const diff = { ...sampleDiff, truncated: true, files: [] }
    const findings = withHostLanguage('en', () => localAcceptanceFindings(diff, {
      validationStatus: 'partial', tests: [{ command: 'pnpm test', status: 'not_run' }],
    }))
    expect(findings.map(finding => finding.kind)).toEqual(['coverage', 'tests'])
    expect(findings[1]?.message).toContain('incomplete')
  })

  it('sends bounded review evidence to the official Responses API and shows only known file references', async () => {
    const transport = vi.fn(async (_url: string | URL | Request, _options?: RequestInit) => modelReply([
      { kind: 'tests', message: 'Run the cart regression.', file: 'src/index.ts' },
      { kind: 'requirements', message: 'Verify the original condition.', file: '/invented.txt' },
    ]))
    const review = createGrokAcceptanceReviewer('test-key', transport)!
    await expect(withHostLanguage('en', () => review('Keep the original behavior', sampleDiff, validation))).resolves.toEqual([
      { kind: 'tests', message: 'Run the cart regression.', file: 'src/index.ts' },
      { kind: 'requirements', message: 'Verify the original condition.' },
    ])
    const [url, options] = transport.mock.calls[0]!
    expect(url).toBe('https://api.grok.com/v1/responses')
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer test-key' } })
    const body = JSON.parse(String(options?.body))
    expect(body).toMatchObject({ model: 'grok-4.7', store: false, text: { format: { type: 'json_schema' } } })
    expect(JSON.parse(body.input)).toEqual({ task: 'Keep the original behavior', validation, files: sampleDiff.files, partial: false })
    expect(body.instructions).toContain('English')
    expect(body).not.toHaveProperty('tools')
  })

  it('does not return unsolicited text or send an oversized patch', async () => {
    const transport = vi.fn(async () => modelReply([{ kind: 'invalid', message: 'bad' }]))
    const review = createGrokAcceptanceReviewer('test-key', transport)!
    await expect(review('task', sampleDiff, validation)).rejects.toMatchObject({ code: 'git_error' })
    const giant = { ...sampleDiff, files: [{ ...sampleDiff.files[0]!, patch: 'x'.repeat(260 * 1024) }] }
    await expect(review('task', giant, validation)).rejects.toMatchObject({ code: 'invalid_input' })
    expect(transport).toHaveBeenCalledTimes(1)
    expect(createGrokAcceptanceReviewer('  ', transport)).toBeUndefined()
  })
})
