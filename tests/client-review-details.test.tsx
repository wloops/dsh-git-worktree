// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { ClientI18nProvider } from '../src/client/i18n.js'
import { ReviewDetailsModal } from '../src/client/review-console/ReviewDetailsModal.js'
import { WorktreeReviewStatus } from '../src/client/target-console/WorktreeReviewStatus.js'
import { createWorktreeConsoleAdapterFixture } from './support/worktree-console.js'
import type { WorktreeClientServices } from '../src/client/actions.js'

afterEach(cleanup)
const services = {} as WorktreeClientServices

test('只读详情不显示 diff 或交付按钮，关闭后返回入口焦点', () => {
  const { target } = createWorktreeConsoleAdapterFixture()
  function Harness() {
    const [open, setOpen] = useState(false)
    return <><button onClick={() => setOpen(true)}>查看详情</button><ReviewDetailsModal open={open} onClose={() => setOpen(false)} target={target} /></>
  }
  render(<Harness />)
  const trigger = screen.getByRole('button', { name: '查看详情' })
  trigger.focus(); fireEvent.click(trigger)
  const dialog = screen.getByRole('dialog', { name: '验收详情' })
  expect(within(dialog).getByText('Fixture review')).toBeTruthy()
  expect(within(dialog).getByText('pnpm test')).toBeTruthy()
  expect(within(dialog).queryByRole('button', { name: /预览|保存|撤回/ })).toBeNull()
  expect(dialog.querySelector('pre')).toBeNull()
  expect(dialog.querySelectorAll('svg.lucide').length).toBeGreaterThan(3)
  expect(dialog.querySelector('.lucide-x')).toBeTruthy()
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '关闭验收详情' }))
  fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
  expect(document.activeElement?.tagName).toBe('SUMMARY')
  fireEvent.keyDown(document, { key: 'Tab' })
  expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '关闭验收详情' }))
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test.each(['passed', 'failed', 'partial', 'not_run'] as const)('保留真实验证状态 %s 与空记录', status => {
  const { target } = createWorktreeConsoleAdapterFixture()
  target.review = { ...target.review!, validationStatus: status, tests: [] }
  const { container } = render(<ReviewDetailsModal open onClose={() => {}} target={target} />)
  expect(container.querySelector(`[data-validation="${status}"]`)).toBeTruthy()
  expect(screen.getByText('未提供验证记录。')).toBeTruthy()
})

test('预览、恢复、冲突及语言切换均来自当前数据', async () => {
  const { target, adapter } = createWorktreeConsoleAdapterFixture()
  const response = await adapter.preflight({ sessionId: 'target-session', checkoutId: target.checkoutId!, expectedRevision: target.revision, expectedReviewId: target.review!.reviewId })
  if (!response.ok || response.value.preflight.status === 'blocked') throw new Error('Expected ready preflight')
  const preflight = response.value.preflight
  const view = render(<ReviewDetailsModal open onClose={() => {}} target={{ ...target, state: 'preview_active' }} />)
  expect(screen.getByText('正在本地预览，尚未保存。')).toBeTruthy()
  view.rerender(<ReviewDetailsModal open onClose={() => {}} target={{ ...target, state: 'preview_detached' }} />)
  expect(screen.getByText('需要恢复')).toBeTruthy()
  expect(screen.queryByText('正在本地预览，尚未保存。')).toBeNull()
  view.rerender(<ReviewDetailsModal open onClose={() => {}} target={target} preflight={{ ...preflight, status: 'conflict', localModified: false, conflictingFiles: target.review!.changedFiles }} />)
  expect(screen.getByText('预览受阻')).toBeTruthy()
  expect(screen.getAllByText('冲突').length).toBeGreaterThan(0)
  view.rerender(<ClientI18nProvider language="en"><ReviewDetailsModal open onClose={() => {}} target={target} /></ClientI18nProvider>)
  expect(screen.getByRole('dialog', { name: 'Review details' })).toBeTruthy()
  expect(screen.getByText('Fixture review')).toBeTruthy()
})

test('无需展开工具记录即可打开详情，换会话后关闭，读取详情不调用写操作或 diff', async () => {
  const fixture = createWorktreeConsoleAdapterFixture()
  const view = render(<WorktreeReviewStatus session={{ sessionId: 'target-session' }} adapter={fixture.adapter} services={services} />)
  fireEvent.click(await screen.findByRole('button', { name: '查看详情' }))
  expect(screen.getByRole('dialog', { name: '验收详情' })).toBeTruthy()
  expect(fixture.calls.every(call => ['current', 'preflight', 'previewRecoveryPreflight'].includes(call.method))).toBe(true)
  view.rerender(<WorktreeReviewStatus session={{ sessionId: 'another-session' }} adapter={fixture.adapter} services={services} />)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('验收前检查由用户发起，且以当前验收版本和任务要求调用', async () => {
  const { target } = createWorktreeConsoleAdapterFixture()
  const identity = { sessionId: target.ownerSessionId, checkoutId: target.checkoutId!, expectedRevision: target.revision, expectedReviewId: target.review!.reviewId }
  const run = vi.fn(async () => ({
    ok: true as const,
    value: { mode: 'grok' as const, reviewId: identity.expectedReviewId, revision: identity.expectedRevision, inspectedFiles: 1, partial: false,
      findings: [{ kind: 'tests' as const, message: '核对回归行为', file: 'src/index.ts' }] },
  }))
  render(<ReviewDetailsModal open onClose={() => {}} target={target} acceptanceCheck={run} identity={identity} />)
  expect(run).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('按任务要求检查'))
  const trigger = screen.getByRole('button', { name: '用 Grok 检查任务' }) as HTMLButtonElement
  expect(trigger.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('原始任务或验收条件'), { target: { value: ' 保留现有文件内容 ' } })
  fireEvent.click(trigger)
  expect(run).toHaveBeenCalledWith({ ...identity, check: { mode: 'grok', task: '保留现有文件内容' } })
  expect(await screen.findByText('核对回归行为')).toBeTruthy()
})

test('更多及预览操作使用 Lucide，长文本 Modal 使用独立可滚动布局', async () => {
  const fixture = createWorktreeConsoleAdapterFixture()
  fixture.target.review!.summary = '很长的验收标题'.repeat(30)
  fixture.target.review!.changedFiles = ['src/' + 'long-path/'.repeat(30) + 'file.ts']
  render(<WorktreeReviewStatus session={{ sessionId: 'target-session' }} adapter={fixture.adapter} services={services} />)
  expect((await screen.findByRole('button', { name: '预览修改' })).querySelector('.lucide-tv-minimal-play')).toBeTruthy()
  expect(document.querySelector('.dsh-wt-more-trigger .lucide-circle-ellipsis')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '查看详情' }))
  const dialog = screen.getByRole('dialog', { name: '验收详情' })
  expect(dialog.querySelector('.dsh-wt-details-header .lucide-x')).toBeTruthy()
  expect(dialog.querySelector('.dsh-wt-details-body')).toBeTruthy()
  expect(within(dialog).getByText(fixture.target.review!.changedFiles[0]!)).toBeTruthy()
})

test.each([0, 5, 6])('详情列表 %s 项时遵循 5 项折叠阈值', count => {
  const { target } = createWorktreeConsoleAdapterFixture()
  target.review!.changedFiles = Array.from({ length: count }, (_, index) => `src/file-${index}.ts`)
  target.review!.tests = Array.from({ length: count }, (_, index) => ({ command: `test-${index}`, status: 'passed' as const }))
  render(<ReviewDetailsModal open onClose={() => {}} target={target} />)
  const files = screen.getByRole('list', { name: '修改文件' })
  expect(within(files).queryAllByRole('listitem')).toHaveLength(Math.min(count, 5))
  if (count) {
    expect(within(screen.getByRole('list', { name: '验证记录' })).getAllByRole('listitem')).toHaveLength(Math.min(count, 5))
  } else {
    expect(screen.getByText('未提供验证记录。')).toBeTruthy()
  }
  expect(screen.queryAllByRole('button', { name: /展开全部/ })).toHaveLength(count > 5 ? 2 : 0)
})

function longReviewTarget() {
  const { target } = createWorktreeConsoleAdapterFixture()
  target.review!.changedFiles = Array.from({ length: 8 }, (_, index) => `src/file-${index}.ts`)
  target.review!.tests = Array.from({ length: 7 }, (_, index) => ({ command: `test-${index}`, status: index === 6 ? 'failed' as const : 'passed' as const, summary: `result-${index}` }))
  target.review!.validationStatus = 'failed'
  return target
}

test('长列表独立展开和收起，保留总数、验证摘要和完整记录', () => {
  const target = longReviewTarget()
  render(<ReviewDetailsModal open onClose={() => {}} target={target} />)
  expect(screen.getByText('8 个文件')).toBeTruthy()
  expect(screen.getByText('focused tests passed')).toBeTruthy()
  expect(document.querySelector('.dsh-wt-details-meta [data-validation="failed"]')).toBeTruthy()
  const filesToggle = screen.getByRole('button', { name: '修改文件: 展开全部 8 项' })
  expect(filesToggle.getAttribute('aria-expanded')).toBe('false')
  expect(filesToggle.getAttribute('aria-controls')).toBe(screen.getByRole('list', { name: '修改文件' }).id)
  fireEvent.click(filesToggle)
  expect(filesToggle.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('src/file-7.ts')).toBeTruthy()
  expect(screen.queryByText('test-6')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '验证记录: 展开全部 7 项' }))
  expect(screen.getByText('test-6')).toBeTruthy()
  expect(screen.getByText('result-6')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '修改文件: 收起' }))
  expect(screen.queryByText('src/file-7.ts')).toBeNull()
  expect(screen.getByText('test-6')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '验证记录: 收起' }))
  expect(screen.queryByText('test-6')).toBeNull()
})

test.each(['reopen', 'review', 'revision', 'checkout'] as const)('详情列表在 %s 后恢复默认折叠', change => {
  const target = longReviewTarget()
  const view = render(<ReviewDetailsModal open onClose={() => {}} target={target} />)
  fireEvent.click(screen.getByRole('button', { name: '修改文件: 展开全部 8 项' }))
  fireEvent.click(screen.getByRole('button', { name: '验证记录: 展开全部 7 项' }))
  view.rerender(<ReviewDetailsModal open onClose={() => {}} target={{ ...target }} />)
  expect(screen.getByText('src/file-7.ts')).toBeTruthy()
  if (change === 'reopen') {
    view.rerender(<ReviewDetailsModal open={false} onClose={() => {}} target={target} />)
  } else if (change === 'review') {
    target.review = { ...target.review!, reviewId: 'review-2' }
  } else if (change === 'revision') {
    target.revision++
  } else {
    target.checkoutId = 'checkout-2'
  }
  view.rerender(<ReviewDetailsModal open onClose={() => {}} target={target} />)
  expect(screen.queryByText('src/file-7.ts')).toBeNull()
  expect(screen.queryByText('test-6')).toBeNull()
  expect(screen.getAllByRole('button', { name: /展开全部/ })).toHaveLength(2)
})

test('长列表切换英文后保留展开状态且提供本地化操作', () => {
  const target = longReviewTarget()
  const view = render(<ClientI18nProvider language="zh"><ReviewDetailsModal open onClose={() => {}} target={target} /></ClientI18nProvider>)
  fireEvent.click(screen.getByRole('button', { name: '修改文件: 展开全部 8 项' }))
  view.rerender(<ClientI18nProvider language="en"><ReviewDetailsModal open onClose={() => {}} target={target} /></ClientI18nProvider>)
  expect(screen.getByText('src/file-7.ts')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Changed files: Show fewer' }))
  expect(screen.getByRole('button', { name: 'Changed files: Show all 8 items' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Validation records: Show all 7 items' })).toBeTruthy()
})

test('待验收更多菜单每个操作均有语义图标且不重复插入', async () => {
  const fixture = createWorktreeConsoleAdapterFixture()
  render(<WorktreeReviewStatus session={{ sessionId: 'target-session' }} adapter={fixture.adapter} services={services} />)
  await screen.findByRole('button', { name: '预览修改' })
  const trigger = document.querySelector<HTMLElement>('.dsh-wt-more-trigger')!
  expect(trigger.querySelector('.lucide-circle-ellipsis')).toBeTruthy()
  fireEvent.click(trigger)
  const items = document.querySelectorAll('.dsh-wt-more-item')
  expect(items.length).toBeGreaterThan(2)
  for (const item of Array.from(items)) expect(item.querySelectorAll('svg.lucide')).toHaveLength(1)
})
