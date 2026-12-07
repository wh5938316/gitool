# gitool 需求与已定决策

这份文档是项目的事实来源：第一部分是需求原文，第二部分是之后讨论中定下的决定，第三部分是在开发机上核实过的外部数据格式。和代码冲突时，以这里为准并修正代码；要改这里的内容，先问项目负责人。

## 一、需求原文

做一个 macOS 桌面应用（Tauri），给小团队可视化地管理仓库和任务。任务就是分支，应用要让人一眼看清：每个仓库有哪些任务、各自检出在哪、改了什么、进展如何、由哪些 agent 会话做的，并能完成拉取、合并、开 PR 这几个基本操作。

不做的事：不管理或展示会话内容，不做复杂的团队协作，不做完整的 git 客户端。

### 背景

- 团队几个人，基本一人一任务，代码大多由 agent 写（Claude Code、Claude Code Desktop、Codex）。
- 工作流以 worktree + branch 为主，也会在主仓库里不开 worktree 直接干活。
- 现有 agent 管理工具（ccmanager、Overseer 等）要求从它那里启动 agent，这里需要的是事后观察和关联。

### 核心模型

- **任务 = 分支，位置 = 检出在哪**：主仓库、某个 worktree、未检出。主仓库就是 `git worktree list` 的第一项，不做特殊处理。
- **未提交改动属于目录**：暂存区和工作区文件按位置显示，不挂在分支上。
- **git 状态实时读，不入库**：本地 SQLite 只存 git 没有的东西，即仓库列表、任务描述和状态、会话索引、手动绑定关系。
- **会话只是链接**：存来源、id、路径、分支、时间、标题，点击复制恢复命令或打开目录。

### 会话数据在哪

- **Claude Code**：明文 JSONL，在 `~/.claude/projects/<encoded-cwd>/<session-uuid>.jsonl`；`sessionId`、`cwd`、`gitBranch` 基本每行都有。子代理文件要跳过。
- **Claude Code Desktop**：transcript 和 CLI 写在同一处，另有一份索引在 `~/Library/Application Support/Claude/claude-code-sessions/` 下，用 `cliSessionId` 指回去。云端会话不在本地，第一版不管。
- **Codex**：全局按日期存在 `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`，不按项目分；首行 `session_meta` 带 `cwd`，可选的 git 字段里有分支，只在开头记一次。

三个注意点：

- **会被清理**：扫到的元数据要立刻入库。
- **格式会变**：schema 没有正式文档，解析要宽松。
- **匹配规则**：cwd 按最长路径前缀匹配 worktree（Claude Code 的 worktree 常建在主仓库目录内）；落在主仓库时按分支名归属；允许手动改绑。

### 技术决定

- **调本机 git 和 gh**：由 Rust 后端执行，前端只调一组参数固定的命令。好处是用户已有的 SSH key、凭据和 hooks 配置自动生效。
- **PATH**：从 Finder 启动的应用拿不到 shell 的 PATH，启动时要解析一次，并允许手动指定 git/gh 路径。
- **不开 App Sandbox**：要读任意仓库和 `~/.claude`、`~/.codex`，团队内分发需签名和公证。
- **刷新**：监听各仓库的变化并防抖，窗口获得焦点时再刷一次。
- **diff 用现成组件**：先单栏，并排对比放后面。
- **危险操作先确认**：第一版不做 force push 和 rebase。

## 二、已定决策（2026-12-04）

### 范围

- 暂存区第一版只看，不做暂存、取消暂存、提交。
- PR 平台第一版只做 GitHub。
- 任务描述和状态只存本地 SQLite，队友看不到，暂时接受。
- 任务状态可选五种：待办、进行中、评审中、受阻、完成；也可以不设。
- 从列表里拿掉仓库是**归档**，不是删除：归档后可以恢复，任务备注和状态都保留；只有在归档列表里才能永久删除，永久删除时才清掉备注。
- "已合并"目前按"相对基线没有独有提交"判断，所以刚建还没提交的分支也会显示已合并，squash 合并识别不出。留到做 GitHub PR 那一步用 PR 状态一起解决，在那之前不改。
- 基线分支（每个仓库一条，所有任务都和它比）目前自动选：远端默认分支，其次远端的 `main` 或 `master`，再其次本地的，最后是主检出所在的分支。是否改成可手动指定、是否允许单个任务另设基线，尚未决定。
- 不支持 GitButler 工作区模式（HEAD 为 `gitbutler/workspace` 的仓库）。历史会话里记着这个分支名的，只能按目录归到主仓库位置。
- 参考 Magpie（https://github.com/yetone/magpie）的是 UI/UX，不是技术栈；第一版连它的滚动稳定规则和动效一起做。提取出的设计令牌和规则在 `docs/ui-magpie-reference.md`；令牌、组件样式、滚动稳定规则和动效都已落地；和上游的出入、需要人亲手看的项目也列在那份文档里。

### 界面

- **信息分层展示，不要一股脑堆在界面上。** 默认只放看一眼就够用的那一小部分，其余收进 tooltip、hover card、drawer 这类按需出现的地方。这是通用思路，不只针对下面这一条。
- **路径不完整显示**，因为路径长度不可预知：默认只显示最后一段（比如文件夹名），悬停显示完整路径，点击复制，复制后要有反馈。目前有两处例外，是实现时加的，负责人还没确认：可执行程序保留两层上级目录（如 `…/homebrew/bin/git`，只显示 `git` 分不清是哪一个），PATH 里的文件夹保留一层（如 `…/homebrew/bin`）。
- **列表里每行的操作收进右侧的下拉菜单按钮**，不要在每行摆一排按钮。
- **页面不乱动**（来自 Magpie 的滚动规则）：点击、打字、数据刷新都不让读者正在看的内容移位；离开一个列表再回来，停在离开时的位置；滚过一屏后右下角出现回到顶部和底部的胶囊。
- **外观设置**：配色（跟随系统、浅色、深色）和动效（跟随系统、减少）在设置页里选，存在本机。这一条是实现时照 Magpie 加的，负责人还没确认。
- **会话在哪看**：任务行上显示会话数和最近一次活动的时间，点开是这个任务的会话抽屉；每个仓库有一页 Sessions，按任务、无任务、已删除的分支、检出四种方式列出全部会话；设置页里有扫描的目录、上次扫描的结果和“立即扫描”。每个会话的操作在行尾菜单里：复制恢复命令、打开目录、复制会话 id、手动移到别的任务、放回原处。目录已经不在的会话仍然可以复制恢复命令，不能打开目录。
- 会话页面里下面几条是实现时定的，负责人还没确认：
  - Codex 由别的线程启动的子线程不显示、不计数。
  - 没有标题的会话用来源、目录、时间命名，英文、24 小时制，如 “Claude Code in app, Nov 20, 05:09”。会话里说过的话不会被拿来当标题。
  - 改了扫描的目录不会自动扫描，要点“立即扫描”。
  - 名字以 `.app` 结尾的目录在 Finder 里选中，不打开，免得把那个应用启动起来。
  - 移动会话的对话框里也列出它当前所在的任务，标为 here。
  - Sessions 页切换栏上 “Gone branches · n” 的 n 是分支数，不是会话数。

### 技术栈

- 桌面壳：Tauri **3.0 alpha**（追 alpha，不用 2.x 稳定版）。所有 `tauri*` crate 和 `@tauri-apps/*` 包锁精确版本，升级时一起升并重跑检查。
- Rust 1.100.1，`rust-toolchain.toml` 固定。
- 前端：React + TypeScript，Vite + **TanStack Router**（不用 TanStack Start），Tailwind 4，shadcn/ui 的 Base UI 版本（`base-nova` 风格），其余优先用 TanStack 系列。
- Lint 和格式化用 oxc 系列（oxlint 开类型感知、oxfmt），测试用 Vitest；Rust 侧用 clippy、rustfmt、`cargo test`。
- **依赖都用最新稳定版**：加依赖时先查 registry 当前版本，不凭记忆写版本号。例外只有上面的 Tauri alpha。
- Rust 到 TypeScript 的类型用 ts-rs 导出（`cargo test` 生成到 `src/lib/bindings`）；不用 tauri-specta。前端只通过 `src/lib/backend.ts` 调后端，`tests/backend-commands.test.ts` 保证两边命令名一一对应。
- 可以参考 GitButler 上游最新代码（https://github.com/gitbutlerapp/gitbutler），最对口的是 `packages/but-ui-react` 及其 `AGENTS.md`；本机旧拷贝已过时，不要读。

### 大 diff（性能关键）

diff 可能非常大，不能一次性渲染。下面的配置是在真实窗口里用基准测试选出来的，改动前先重跑基准（见 `README.md`），不要凭文档或直觉重选：

- 渲染用 `@pierre/diffs` 的 `CodeView`，由它接管整个滚动区并逐行虚拟化；items 用命令式的 `initialItems` + `addItems`，不走 React state。
- 语法高亮用 `highlights` 后端，放在 worker 池里。
- 加载：文件清单用 `git diff --name-status -z` 先出；补丁用一个 `git diff` 进程流式分批推给前端（Tauri `Channel` 传原始字节）。不要按文件逐个调 git。
- 不能用的配置：Shiki 在主线程（首屏后主线程卡约 74 秒）；Shiki 在 worker（10 万行的文件 10 秒内不上色）；`@pierre/diffs` 底层的 `Virtualizer` 加每文件一个 `FileDiff`（首屏 5 到 8 秒）。
- 达标线：首屏 ≤ 300 ms，每段滚动 p95 帧时间 ≤ 20 ms，看到的代码必须真的上了色。写在 `bench/run.mjs` 顶部，是产品决定，不是调参项。

## 三、在开发机上核实过的外部数据格式（2026-12-04）

只代表一台机器，用到时抽查是否仍成立。解析一律宽松，缺字段不报错。

- **Claude Code**：`~/.claude/projects/<encoded-cwd>/<uuid>.jsonl`。子代理在 `<uuid>/subagents/agent-*.jsonl`，只扫第一层 `*.jsonl` 即可跳过。消息行带 `sessionId`、`cwd`、`gitBranch`、`entrypoint`、`isSidechain`；`last-prompt`、`queue-operation` 等记账行不带。一台重度使用的机器上有 844 个会话共 9.1 GB，必须增量扫描，不能整文件解析。
- **会话内 cwd 会变**：约 64% 的会话出现两个以上 cwd 字符串，但折叠到仓库或 worktree 根、去掉非 git 目录后，绝大多数只对应一个位置。约 8% 的会话中途换过分支，会话和分支要存成多对多。
- **配置根目录不唯一**：`CLAUDE_CONFIG_DIR` 可以把它指到别处（见到过 `~/.claude-magpie-desktop`），扫描根要做成可配置列表。
- **Desktop 索引**：`~/Library/Application Support/Claude/claude-code-sessions/<uuid>/<uuid>/local_<uuid>.json`，另有 `deleted_<uuid>` 墓碑文件。绝大多数记录有 `cliSessionId` 且能对上 transcript。可选字段含 `title`、`originCwd`、`worktreePath`、`branch`、`prs[]`、`priorCliSessionIds`、`gitAnchors`。
- **Codex**：`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`，旧会话会被压成 `.jsonl.zst`，两种后缀都要认。首行 `session_meta` 的 `payload` 有 `id`、`cwd`、`git.branch`、`originator`。标题在 `~/.codex/session_index.jsonl`（`id`、`thread_name`、`updated_at`）。
- **恢复命令**：`claude --resume <id>`、`codex resume <id>`。复制给用户时带上 `cd <目录> &&`。
- **git 耗时参考**（501 个文件、8 MB 补丁的样本）：`--name-status` 9 ms，`--numstat` 90 ms，整份补丁 110 ms，单个文件的补丁约 6 ms。

## 四、进度

| 里程碑                                            | 状态                                                                                          |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 骨架（Tauri 3 + 前端栈 + 检查脚本）               | 完成                                                                                          |
| diff 后端命令与基准测试                           | 完成                                                                                          |
| 正式 diff 视图（`src/features/diff`）             | 完成，60 Hz 下已验收                                                                          |
| 仓库表（SQLite）、worktree 与分支列表、各位置状态 | 完成（含仓库归档）                                                                            |
| PATH 解析、文件监听与刷新                         | 完成                                                                                          |
| 会话扫描、匹配、索引、页面                        | 完成；真的打开目录、目录选择器、扫描进度的显示没有人看过，扫描摘要把 Codex 子线程算进了新增数 |
| 拉取、合并、开 PR                                 | 未开始                                                                                        |
| Magpie 主题、滚动稳定、动效                       | 完成；列表偶发移位 4 像素的原因未完全确定，键盘焦点、触控板惯性等要人看的项目未确认           |
