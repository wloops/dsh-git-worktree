# Worktree UI 开发说明

本文提供当前 UI 的源码入口、集成约束和验证方式。状态模型、权限边界与恢复语义见 [Worktree Console 架构](WORKTREE-CONSOLE-ARCHITECTURE.md)，产品操作见 [使用指南](USAGE.md)，发布流程见 [RELEASE.md](RELEASE.md)。

## 1. 入口与模块

| 入口 | 职责 |
| --- | --- |
| `src/client/console-remote/index.ts` | 实际 Client bundle 入口：mount 包内 Remote contribution、提供 adapter、注册 Workspace Sidebar 和会话 UI |
| `src/client/console-remote/adapter.ts` | 将 Gateway transport 结果与业务结果归一化为 `WorktreeConsoleOutcome<T>` |
| `src/client/index.tsx` | 注册 ToolView、Header、composer dock 和 pre-session UI，管理插件样式与本地化包装 |
| `src/client/pre-session/` | 新会话 Worktree 延迟创建；旧 Host 的确认和草稿交接兼容 |
| `src/client/target-console/` | Session Target 状态、关联 Worktree Manager 与 Review dock |
| `src/client/review-console/` | 验收详情、Preflight、Delivery Proof 与恢复操作 |
| `src/client/workspace-sidebar/` | 官方 Workspace Browser 的 Managed Worktree 展示集成 |
| `src/console-contract.ts` | Host/Client 共享 DTO 与 adapter 契约 |
| `src/console-host/`、`src/console-remote/` | Host control plane、strict Remote descriptors、schemas 与 contributions |

## 2. Client 与 Host 通信

当前实现使用 Harness Typert Remote，不使用早期动态原型的 `harness.handle()/host.call()`：

```text
Client entry
→ ctx.remote.$mount(package-owned contribution)
→ remote.gitWorktree
→ createWorktreeConsoleRemoteAdapter(remote)
→ WorktreeConsoleAdapter
→ UI
```

Host contribution 位于 `src/console-remote/typert.ts`，Client contribution 位于 `src/console-remote/remote.ts`；两者使用包内 descriptors 和 strict schemas。当前 Host contribution 是手工声明，不应假设构建会自动生成新的 Remote 方法。

新增或调整 API 时，同步维护共享契约、Host control plane、Remote descriptors/schemas、Client adapter 与相关测试。预期业务失败返回 `WorktreeConsoleOutcome<T>`；transport failure 由 adapter 归一化。UI 不根据错误文案推断权限或恢复能力，也不通过传入路径或 owner ID 获得授权。

Remote mount 的 disposer 由 Client effect 管理。Workspace Sidebar 先注册，会话相关 UI 在具备 `toolViewInject` 服务的 child fiber 中注册；不要把会话依赖提升到顶层，造成 Workspace 与 Conversation 的启动循环。

## 3. UI 挂载与呈现

现有会话 UI 由公共 Slots 注册：

| Slot | 用途 |
| --- | --- |
| `tool.call.toolview` | `worktree_create` 与 `worktree_ready_for_review` 的调用卡片 |
| `conversation.input.left` | blank Local Session 的 Worktree 开关与确认流程 |
| `conversation.session.header.actions` | Target 状态与关联 Manager 入口 |
| `conversation.input.dock` | 当前 Worktree 的验收入口与操作 |

当前不注册 `conversation.view` Worktree 页签。Manager 通过 Header 打开，不另建重复的常驻工作台。

- UI 使用 Host facts 与 capability，不维护第二套持久生命周期。
- 支持公开 `workingDirectory` 与 Session plugin record 的 Host 中，开关仅持久化当前 Session 的 Worktree 意图。首条原生消息进入 inbox 时挂起执行，创建并绑定同一 Session，提交有效目录后放行；不创建新 Session，不搬草稿或附件，不拦截私有 submit sink。
- 创建失败保留消息和意图，展示重试；pre-step 仍是最终执行门禁。恢复会话和清理后的目录必须重新核验，不允许自动在 Local 运行。
- 不支持该能力的旧 Host，以及需要初始化提交确认的空仓库，保留原有确认创建与草稿交接流程。
- 文案沿用 `src/client/i18n.tsx` 与 `src/i18n/` 的中英文目录，规则见 [i18n.md](i18n.md)。
- 样式沿用现有组件样式模块；`src/client/index.tsx` 通过 effect 插入带插件标识的 style，并在卸载时移除。
- Workspace Sidebar 通过公共 `sidebar.workspaces` 槽呈现原 `0.2.2-rc.3` Workspace Browser 派生视图；只嵌入渲染器，不调用旧 Workspace 插件的 `apply()`。参照[集成说明](SIDEBAR-NATIVE-INTEGRATION.md)：分组只影响显示，操作必须使用真实 Session/Workspace ID；不接管官方服务，也不按版本或产物指纹分支。

## 4. 构建与包配置

`package.json` 的 `dsh.client` 声明 Client 注入依赖，`exports["./client"]` 指向 `lib/client.js`。Host 和 Client 由同一个 npm 包发布，Host 挂载配置见 `cordis.patch.yml`。

`tsdown.config.ts` 从 `src/client/console-remote/index.ts` 构建 Client：

- CJS 格式，`platform: 'neutral'`，目标为 ES2022；
- 输出包装为 `window.__ModuleLoader__.load({ id, factory })`；
- React、Cordis、Client Store 与 UI Primitives 等平台模块保持 external，避免双实例；
- 通过 virtual module 在构建期嵌入受版本和哈希校验的官方 Workspace Client；
- TypeScript 编译与 Client bundling 由 `pnpm run build` 串联。

不要照搬旧原型的 bundle 配置或凭猜测增减平台依赖；以当前配置、上游契约和 `scripts/check-publish.mjs` 门禁为准。

### Review 信息与操作分工

- ToolView 中的 `WorktreeReviewPanel` 仅展示验收摘要、验证状态与文件数量；测试及版本标识通过详情展开，不挂载 `ReviewActions`。
- `conversation.input.dock` 是当前验收的唯一交付操作区；显示摘要、文件数与真实验证状态，保留冲突文件、恢复说明、操作反馈与交付凭证，不因紧凑样式隐藏必要信息。
- “查看详情”直接打开只读 `ReviewDetailsModal`，不依赖工具记录展开。复用宿主 headless Modal 的遮罩与 Esc 行为，自有标题/关闭区和滚动内容均使用 border-box，并补充焦点循环与关闭后焦点返回；文件列表、验证记录与折叠版本信息不包含 diff 或交付按钮。`ReviewIcon` 统一封装 `lucide-react` 图标；客户端构建优先解析 ESM 并将所需图标打入产物，React 仍由宿主提供。
- 验收详情中的文件列表和验证记录各自超过 5 项时，默认显示前 5 项，支持独立展开全部与收起；重新打开弹窗或切换验收版本时恢复默认折叠。阈值按条目数而非换行后的视觉行数计算，总文件数、总体验证状态与冲突/恢复提示始终保留。
- 正常预览成功使用底部当前状态，不重复追加成功提示；处理中由动作组件报告 busy 状态，错误及恢复反馈仍保留。
- 开发中与清理完成的 delivered 状态不显示常驻验收条。已交付任务的“开始下一轮修改”位于顶部 Worktree 菜单，仍受 `beginNextIteration` capability 约束。
- `tests/support/review-actions-harness.tsx` 仅为原有交付动作测试提供受控 target 更新，不属于产品界面。

## 5. 聚焦验证

根据改动选择对应测试，不要求每次执行所有命令。以下命令在已安装项目依赖后运行：

```bash
# Remote/契约变更
pnpm exec vitest run tests/console-contract.test.ts tests/console-host.test.ts tests/console-remote.test.ts

# 创建、Target 与 Review UI
pnpm exec vitest run tests/client-pre-session.test.tsx tests/client-target-console.test.tsx tests/client-review-console.test.tsx tests/client-toolview.test.tsx

# 本地化变更
pnpm exec vitest run tests/client-i18n.test.tsx tests/i18n-catalogs.test.ts

# 类型边界变更
pnpm run typecheck

# bundle、exports 或注入依赖变更
pnpm run build
pnpm run check:publish
pnpm exec vitest run tests/client-bundle.test.ts
```

Preflight、恢复和 Sidebar 另有对应的 `tests/client-*.test.*`，涉及这些行为时补充相关测试。Sidebar 上游升级应验证公共接口、槽位选取和卸载回退，不以依赖版本或构建指纹代替运行验证。

实际 Harness 中检查：新会话开关与确认、Header/Manager、Review 卡与 dock、Workspace Sidebar、语言切换，以及插件启停后的清理。自动化测试不等同于真实浏览器验证；交付时应区分已执行与未执行的检查。完整发布门禁以 [RELEASE.md](RELEASE.md) 为准。
