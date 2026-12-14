# 侧栏聚合与官方接口

## 当前集成

插件在公共 `sidebar.workspaces` 槽注册之前使用的 `0.2.2-rc.3` Workspace Browser 派生渲染器，保留其行组件和 CSS。构建时只取视图，不调用旧模块的 `apply()`；运行时不比较 Host 版本或构建指纹，不替换 `uiWorkspace` 或禁用官方模块。卸载或缺少适配所需的 Slot 和菜单接口时，仍显示官方列表。

- Host 以真实 Git common dir 和 Worktree 反向链接确认同仓库。缺少唯一 Local Workspace 或证据有歧义时，不移动相关会话。项目注册表仍独立负责托管 Worktree 的所有权和任务状态。
- `model.ts` 只投影展示。导航用真实 Session ID，不写回 Workspace 成员归属；无法证明归属的行不隐藏，手工 Worktree 不继承托管操作权限。
- 列表复用官方视图 Store、导航、搜索与菜单动作。目录选择与官方行快捷操作接入插件自己的子槽；其他扩展注册在官方子槽上，不会自动出现在派生列表里。托管会话的行菜单不转发分叉，列表的排序也不会写入虚构的归属。Shell 顶部的「新会话」和官方全局分叉快捷键依旧走官方导航，不经过列表的托管保护。

## 已核对的官方 0.2.2-rc.1 事实

本结论来自发布包的 JS 与类型声明，不依赖页面外观推断。

### 1. 可直接使用的公共接口

`dsh-client-ui-workspace/lib/types/client/contract/slots.d.ts`：

- `sidebar.session.row.leading`：idle 时使用的 16px 位置，活跃状态会被官方状态点替换。
- `sidebar.session.row.trailing`：时间后、置顶前的非交互装饰，遵循官方 hover/focus/menu 隐藏策略。
- `sidebar.session.row.hover`：悬浮卡片的扩展区。
- `sidebar.workspaces.session.row.action` 与外部菜单 Slot；内置菜单使用 `contextMenus`。

`slots.inject()` 等待声明并管理声明生命周期；扩展只注册自己的贡献，不重新声明官方 children。

### 2. 不能用 shadow 冒充透明装饰器

`dsh-client-ui-slots/lib/types/index.d.ts` 的 `ChildrenDecl`、`SlotCore.register`、`StoredEntry` 规定：

- child declaration 同时确定唯一授权 entry；
- shadow entry 不继承原 entry 的 `renderSlot` 授权；
- 复制 child declarations 会因重复声明失败；
- 官方 entry 销毁时会递归清除其 children；保留旧 renderer 不能恢复授权。

因此不采用修改 `StoredEntry.component`、伪造 `renderSlot`、劫持全局 registry 或 DOM 移动来实现聚合。

### 3. 动态 import 不能替代唯一官方实例接入

`dsh-client-modules` 的 Host `processOne()` 跳过 disabled 或没有 fiber 的 entry。`dsh.client.inject`、`external` 是已有 graph row 的依赖，不会让被禁用的官方包重新成为可导入 row。

官方启用时 `ctx.modules.import()` 能读到模块 exports，但再次执行 `apply(proxy)` 会第二次创建 `uiWorkspace`，并重复菜单、快捷键和 Slot 注册。官方包没有独立导出的运行时 Browser 组件。缓存残留不是受支持的分发契约。

## 最小上游能力建议（尚未提交）

优先建议由 **Workspace UI 自己提供列表投影和身份展示契约**，而非扩大通用 Slot 权限。下列描述是提案要求，不是已经存在的 API，也未在插件中虚构并调用：

1. **只作用于 Workspace Browser 的视图投影注册**：输入权威 sessions/workspaces 快照，输出展示分组、可见成员与会话装饰。不得改变 Controller、Session cwd、持久 Workspace membership、权限或导航目标。
2. **明确展示与身份分离**：会话可以展示在原项目下，但 open/fork/rename/archive 的捕获目标仍是原 Session ID；排序/拖动不得把虚拟分组写回真实成员归属。普通 Local 会话行为保持不变。
3. **专用行身份/tag seat**：不占用官方运行状态点，容纳 Worktree 图标与短状态 tag，明确截断、归档、触屏、悬停、搜索结果及可访问性行为。
4. **统一动作保护**：投影可声明哪些行不允许 fork、移动或在其底层 Workspace 新建；菜单、快捷键及服务路径仍由同一执行保护验证，不以隐藏按钮作为授权。
5. **生命周期和冲突契约**：注册可撤销，卸载/HMR 自动恢复；多插件有顺序或冲突规则，歧义不隐藏会话；未知能力时保留官方列表。

可讨论的另一条路是 Host 模块“可分发但不自动激活”，使插件动态导入当前官方 apply 并唯一激活；但它扩大模块生命周期改造范围，且不能自动解决动作保护与稳定标签，因此不是首选。

## 验收要求

- 不为新 Host 增加版本分支；缺少公共槽或必需服务时保留官方列表，插件卸载可恢复默认列表。
- 同仓库 Linked Worktree 归入原项目；歧义成员不丢失；归档会话和当前 blank 遵循可见性规则；导航身份不变；不通过投影向其他 Workspace 写入排序。
- 验证区分插件源码、构建产物与真实 Desktop。官方提供列表投影契约之前，不把插件列表称作官方 Browser 的原位扩展。
