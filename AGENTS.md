# 给在这个仓库里写代码的 agent

开工前读 `docs/requirements.md`（需求原文、已定决策、核实过的数据格式）和 `README.md`（目录、命令、基准测试用法）。那里定下的事不要重新选型；觉得某条不对，在汇报里提出来，不要自己改。

## 分层

- `crates/gitool-core`：git、会话、存储的全部逻辑。**不能依赖 Tauri**，这样不开窗口也能测。
- `src-tauri`：薄壳。命令只做参数转换和转发，值得测试的东西都放进核心 crate。
- `src/lib/backend.ts`：页面调后端的唯一入口，每个命令一个带类型的函数。新增或删除命令时，`src-tauri/src/lib.rs` 的 `generate_handler!` 和这里要一起改，`tests/backend-commands.test.ts` 会检查。
- `src/lib/bindings`：`cargo test` 用 ts-rs 生成的类型，不要手改。给传到页面的 Rust 类型加 `#[derive(TS)]` 和 `#[ts(export)]`。

## 必须遵守

- **git 一律经 `crates/gitool-core/src/git.rs` 的封装调用**。它带 `--no-optional-locks`，否则后台的 `git status` 或 `git diff` 会抢 `index.lock`，让正在提交的 agent 失败。
- **大数据不走 JSON**：补丁这类内容用 `tauri::ipc::Response`（原始字节）或 `Channel` 流式传。
- **依赖版本现查**：`npm view <包> version`、`cargo info <crate>`。Tauri 相关包锁精确版本，其余用最新稳定版。
- **改动 diff 的加载或渲染后重跑基准**（`README.md` 有命令），并在汇报里给出数字。基准同时检查代码是否真的上了色：只看帧率会被"什么都没画"的配置骗。
- **代码和注释用英文，文档用中文。** 注释写"为什么"和不明显的约束，不复述代码。
- 给纯逻辑写测试。Rust 测试可以用真实的 git 建临时仓库（见 `diff.rs` 的测试）。

## 不要做

- 不要执行任何 git 写操作（`add`、`commit`、`reset`、`checkout`、`stash` 等），除非任务说明明确要求。
- 不要运行 `pnpm tauri dev`：它不会退出，而且占用固定端口。验证用 `pnpm tauri build --no-bundle` 加自测模式。
- 不要改 `bench/run.mjs` 里的达标线，也不要为了达标缩小样本。不达标就报原始数字。
- 不要为了通过 lint 关规则或加大范围的忽略。个别误报用带理由的单行 `oxlint-disable-next-line`。项目级只关了一条：`react/incompatible-library`。它是给 React Compiler 用的，会把 `@tanstack/react-virtual` 的 `useVirtualizer` 判为错误，而本项目没有启用 React Compiler；哪天启用了要把它打开。
- 不要把任何人的真实会话记录、仓库路径或其他个人数据写进仓库（包括测试夹具），夹具一律手写合成。
- 不要动任务说明划定范围之外的文件；确实需要时，停下来在汇报里说明。

## 完成的标准

```sh
pnpm check                              # 格式、lint、类型、前端测试、Rust fmt/clippy/测试
pnpm tauri build --no-bundle
GITOOL_SELFTEST=ping ./target/release/gitool
```

三条都通过才算完成。自测窗口必须被绘制，被遮挡的窗口拿不到动画帧：MacBook 同时接着别的显示器时，窗口放在自带屏幕上并置顶，不激活应用、不抢键盘焦点；只有一块屏幕时置顶到最前并获得焦点。`GITOOL_SELFTEST_DISPLAY` 可以改选显示器（见 `README.md`），每个自测结果里都带 `display`。页面里的报错通过 `backend.selftestLog` 打到 stderr。

汇报时写清：改了哪些文件、做了什么、哪些没做及原因、跑了哪些验证及结果、需要负责人决定的事。

## 已知未解的问题

- 约 3 MB 以上的超大文件，在加载并上色之后**第一次滚过它**时会有一帧 350 到 500 ms 的卡顿（不是高亮结果落地的那一刻）。原因未找到：把 `@pierre/diffs` 各类的方法都计时后，最长的单次调用只有 45 ms，剩下的时间在样式、布局、绘制或 GC 里。目前的缓解是默认不主动加载超过 1 MB 的文件（`DEFAULT_MAX_FILE_BYTES`），点开才取。
- `@pierre/diffs` 会把单边超过 10 万行的文件直接按纯文本显示（它的 `tokenizeMaxLength`），和上面的大小上限无关。
- 基准对机器状态很敏感：先跑 `GITOOL_SELFTEST=frames`，2 秒内约 120 帧才是 60 Hz（低电量模式下只有约 60 帧，帧时间达标线没有意义）；其他程序占满 CPU 时 p95 会从 18 到 19 ms 升到 21 ms；窗口被别的桌面或全屏应用盖住时会报 "no animation frame"，那一遍作废重跑。正式视图在 60 Hz 下已验收：不设上限 5 遍里 4 遍达标，未达标的那遍系统负载约 14。自测窗口改到自带屏幕（Retina 2x、不在前台）后又测了 3 遍：默认上限 3 遍都达标，不设上限和对照各 2 遍达标，未达标的那遍 p95 是 22 到 23 ms，当时有别的 agent 在同一台机器上干活。
- 前端不能中止后端的补丁流：切换来源后旧的流会跑完，结果被丢弃。
- 基准只测过单栏视图、1280×768。

## 参考资料

本机可能有临时克隆，但随时会被清理，以上游为准：

- Magpie（UI/UX 参考）：https://github.com/yetone/magpie ，UI 规则在 `docs/subsystems/gui-shell.md` 的 "Shared UI rules"，样式在 `internal/gui/assets/app.css`。
- GitButler（Tauri 架构与 React 组件约定参考）：https://github.com/gitbutlerapp/gitbutler ，看 `packages/but-ui-react`。
- `@pierre/diffs` 文档全文：https://diffs.com/llms-full.txt
- Tauri 3 alpha 的变更：https://github.com/tauri-apps/tauri/blob/v3/crates/tauri/CHANGELOG.md
