# 给在这个仓库里写代码的 agent

开工前读 `docs/requirements.md`（需求原文、已定决策、核实过的数据格式）和 `README.md`（目录、命令、基准测试用法）。那里定下的事不要重新选型；觉得某条不对，在汇报里提出来，不要自己改。

## 分层

- `crates/gitool-core`：git、会话、存储的全部逻辑。**不能依赖 Tauri**，这样不开窗口也能测。
- `crates/gitool-core/src/machine`：一台机器的核心（`Machine`，2026-12-09 起；以后远端机器上的助手用的也是它）。数据库、文件监听、会话索引、读到的 PR 和头像、正在跑的操作和重启要等的闸门、启动时问登录 shell，都归它。方法分三组，互相拿不到：`reads()` 不改仓库、也不改人定下和写下的东西（按 id 寻址的仓库在已归档或目录不在时一律拒绝，说的是同一句话；页面已经在看的检出按文件夹寻址；补丁只交字节，不走 JSON）；`bookkeeping()` 改登记的仓库、分支的备注、会话的手动绑定、扫描根和 git、gh 的路径；`operations()` 改仓库。交给别的电脑的是第四个面 `Served`（`machine/served.rs`），而且只有它：白名单里的读（检出按 key 寻址，key 是 `Location.path` 的原文，对着 `git worktree list` 逐字匹配并且要有工作区，不当路径解析，拿到的是 `Checkout`，只有工作区的读；提交记录和提交之间的 diff 只按仓库 id，用登记的路径，拿到的是 `RepositoryFolder`，只有历史的读）和允许的改记录（登记、归档、恢复、删除仓库，备注，会话的手动绑定，扫描根）。它上面没有改仓库的面、工具路径、打开会话或目录、这台电脑的设置，只能由核心自己构造；给远端加能力就是给它加方法，不要把 `Machine` 或别的面交出去。一个进程只有一个 `Machine` 去问登录 shell（`EnvironmentStart::Resolve`），测试一律用 `Inherit`。
- `crates/gitool-core/src/remote` 和 `crates/gitool-core/src/bin/gitool-helper.rs`：别的电脑怎么用一台机器的核心（2026-12-10 起；规矩见下面“远端机器上的助手”）。协议的帧、消息、上限、请求的白名单、服务端、客户端、助手的启动、常驻进程（管连接的 `daemon.rs`，`daemon`、`connect`、`stop` 三个子命令的 `resident.rs`）、日志文件（`log.rs`）、socket 和 pid 文件的位置（`place.rs`）都在 `remote` 里，可执行文件只解析参数。应用这一侧也在这里：ssh 的命令行（`ssh.rs`）、机器的名单（`listed.rs`）、连接和它们的状态（`links.rs`）、页面能问的请求（`page.rs`），规矩见下面“应用连别的机器”。页面还没有远端的界面，发布也还不带助手。
- `src-tauri`：薄壳。`manage` 的是一个 `Machine`、应用更新的 `Updates`、别的机器的连接（`machines.rs` 里包着核心的 `Links`），命令只做参数转换和转发，值得测试的东西都放进核心 crate。本机的命令在 `lib.rs`，远端的 9 个 `machine_*` 命令在 `machines.rs`，后者不碰本机的 `reads()`、`bookkeeping()`、`operations()`。剪贴板、Finder、浏览器、终端、应用更新、窗口属于“面前这台电脑”，留在外壳；这台电脑的两项设置经 `Machine` 上各自的方法读写：`terminal()`、`set_terminal()`（`terminal_info`、`terminal_set`、`session_open` 用）和 `set_auto_check()`（`update_auto_set` 用）；另外 `Updates::new` 启动时用 `store::setting_in` 自己开只读连接。`Machine` 没有通用的碰库的口子（2026-12-09 收掉的），别处要碰库，就给 `Machine` 加专门的方法。
- `src/lib/backend.ts`：页面调后端的唯一入口，每个命令一个带类型的函数。新增或删除命令时，`src-tauri/src/lib.rs` 的 `generate_handler!` 和这里要一起改，`tests/backend-commands.test.ts` 会检查。
- `src/lib/bindings`：`cargo test` 用 ts-rs 生成的类型，不要手改。给传到页面的 Rust 类型加 `#[derive(TS)]` 和 `#[ts(export)]`。类型名在整个工作区里必须唯一：生成的文件按类型名命名，同名的会互相覆盖（更新模块的 `Step` 就盖掉过操作模块的 `Step.ts`，所以它叫 `UpdateStep`）。

## 必须遵守

- **git 一律经 `crates/gitool-core/src/git.rs` 的封装调用**。它带 `--no-optional-locks`，否则后台的 `git status` 或 `git diff` 会抢 `index.lock`，让正在提交的 agent 失败。它还给子进程带上启动时从登录 shell 解析出的 PATH（`tools.rs`），以后调 gh 也要走同样的环境，不要直接 `Command::new`（测试辅助除外；不依赖 PATH、用绝对路径调的系统程序也除外，比如 `clipboard.rs` 的 `/usr/bin/pbcopy`）。
- **应用自己的读操作不能写仓库**：文件监听会把写入当成外部变化，自己触发自己。新增 git 调用要保持只读；`watch` 自测里有"30 秒没人动、刷新次数为 0"的检查。
- **启动时的后台工作不能等 `Machine` 共享的数据库锁**：添加仓库会持锁跑 git，而 git 在等环境解析完成，互相等就会卡到超时。环境解析的步骤在 `machine/environment.rs`（先后由用假步骤的单测钉住），读启动设置、记住 PATH 都用自己开的连接；把仓库名单交给文件监听要拿共享的锁，所以它只在环境装好之后做。
- **agent 会话目录只读**（`~/.claude`、`~/.codex`、Desktop 的 `claude-code-sessions` 等扫描根）：扫描器绝不往里写。测试、自测、样本一律用手写合成的目录树放在系统临时目录，靠可配置的扫描根指过去；自测模式下索引器不会自己扫描（`Schedule::manual()`），自测必须先 `sessionRootsSet` 再 `sessionScan`。会打开设置页的自测也要先 `sessionRootsSet`（合成目录或空数组）：设置页会查每个扫描根是否存在，而默认的扫描根是本人的目录。在真实目录上测性能只能用 `examples/sessions.rs scan`，数据库放临时目录、跑完删除，只输出汇总数字；它的输出和扫描摘要（`ScanSummary`）都只有计数，不要往里加路径、id、标题或错误原文。
- **会话的归属不入库**：会话属于哪个仓库、分支、位置，每次查询时对着 `git worktree list` 和分支列表现算（`sessions::for_repository`），库里只存扫到的事实和手动绑定。
- **改仓库的操作只有一个入口**：fetch、pull、push、合并、开 PR 一律经 `operations::preview`（只读）和 `operations::run`。`run` 接收预览时读到的快照，执行前重读一遍，有任何不同就拒绝。每一步的命令用 `git::step_command` 加 `prompt_free` 构造（没有终端、不等编辑器和提示），gh 一律经 `github::gh_command`。预览显示的命令和执行的命令出自同一个 `plan()`。外壳里只经 `Machine::operations()` 调这两个函数（`tests/machine-only.test.ts` 按文本查外壳里没有直接调 `operations::run(`、`operations::run_now(` 的地方）。不要在别处拼会写仓库或联网的命令，也不要加任何形式的强推。
  - **保留更改并拉取**（`Operation::Pull { keep_changes }`，`operations/keep.rs`；负责人 2026-12-08 同意做成受限的形态）：普通拉取在**确定** git 会因为快进要覆盖未提交的改动而拒绝时，预览里直接拦下并给出这个选项；拿不准的一律不拦、照原来只警告，由 git 自己决定。这个选项只在预测能干净放回时提供：预览用 `merge-tree` 在系统临时目录里自己的对象库和 index 上只读地算，不写仓库。已暂存的内容和文件夹里的一样时照样提供，但带一条警告：拉取之后它们按文件夹里的样子回来，不再是已暂存的，要重新暂存（git 的 autostash 放回时不保留已暂存和未暂存的区分；负责人 2026-12-08 选的，原话“选2”）。不提供的情况逐条说明：暂存之后又改过或撤掉的内容（放回时会丢掉其中一份）、`git rm --cached` 而文件还在、`add -N` 的条目、仓库会运行 `post-merge` hook（它运行时改动是移开的状态）、未跟踪的文件挡路、两边都改了却不能按内容合并、遗留的 `MERGE_AUTOSTASH`、git 低于 2.38、仓库设了 `diff.algorithm` 而 git 低于 2.43（不带着它预测，结果可能和真正放回时不一样）。执行的命令是 `merge --ff-only --autostash <预览时的提交>`，不自己拼 stash 三步；fetch 之后上游不是预览时那个提交就停下。git 在放回冲突时退出码仍是 0，所以执行完不看退出码，读分支、`MERGE_AUTOSTASH`、新增的 stash 和未合并的条目来判断结局。不要放宽成“撞了也拉”：应用里没有解决冲突和管理 stash 的界面。
  - 暂存、取消暂存、提交也是这个入口里的操作（`Operation::Stage`、`Unstage`、`Commit`）。暂存和取消暂存在界面上不弹确认框，经 `operations::run_now`（先 preview、再用那份快照 run，所以读两遍）；提交照常先预览、确认。不要在别处写索引。
  - 页面只传位置和指纹（哪个文件、旧侧或新侧的行号），不传补丁文本。暂存的内容由核心拼出新版本（`staging/lines.rs`），用 `git hash-object -w` 和 `git update-index --index-info` 写入，不要改用补丁加 `git apply`。
  - `diff.rs` 的 `UNCOMMITTED_PINNED`（Uncommitted 目标钉死的 diff 选项）不要随手改：页面画的 diff 和核心暂存时读的 diff 必须逐行一致。
  - 提交不加 `--no-verify`、`--amend`、`--allow-empty`、`-a`；`index.lock` 被占时失败一次并带回 git 的原话，不重试，不碰锁文件。
  - 提交对话框里 ⌘↩ 等于点了底部的主按钮（负责人 2026-12-08 要的）：能不能点由 `src/features/operations/model.ts` 的 `canConfirm` 一处判断，按钮的点击和快捷键调的是 `runner.ts` 里同一个 `pressConfirm`，页面上没有第二条提交的路径，不要另写。输入法组字中、重复按键、带别的修饰键都不触发；别的操作的对话框没有这个快捷键。说明第一行超过 72 个字（按字素数，`commit-message.ts`）时标签那一行右端出现计数，只提醒、不拦，不占布局。
  - **打勾的交互**（`src/features/staging`，负责人 2026-12-08 边试边定的，照 GitHub Desktop）：右侧 diff 里行号那一格本身就是开关，已暂存是强调色底加对号，未暂存是灰底，代码一侧照旧红绿；按下就切换这一行、不等松开，按着拖过的行一起变（往回拖会缩回去），松开时合成一次 `run_now` 发出，不需要任何修饰键，也不带“配对的那一行”。每一块左边一条窄条管整块；新增、删除、未跟踪的文件整个算一块。按住 Shift 是区间（点行号是同一文件里的行，点窄条是块、可以跨文件，左侧列表里是文件）。左侧列表每个文件只有一行和它的三态勾，不展开出块，也不放“只能整个文件勾”的提示；列表默认是树形，文件夹行也有三态的勾（管它下面全部文件，不管折叠没有），表头有全选的勾，这两种都合成一次操作。右侧没有任何 checkbox：没有行可点的文件（二进制、只改权限、空文件）在文件标题下面有一行占位，左侧是和普通行一样的窄条和行号格开关，右侧写这是什么（`src/features/diff/placeholder.ts` 在文件交给 diff 之前给它加一行替身改动行，只有 Uncommitted 视图这样做）；内容和权限都改了的文件，权限单独占第一行之前的一行（用库的插行接口）。负责人的原话是“右侧不要用一堆checkbox”和“不要用checkbox，可以在文件标题下放一个占位空间，左侧和普通文本一样”。
  - 勾的状态只按核心读回的画，不做乐观更新；唯一的例外是按行号（含拖动）和按权限那一行：按下就画成切换后的样子，暂存进行中也按目标状态画，读回之后按真实状态画，被拒绝就退回（否则松开时会闪一下，负责人指出过）。在这个文件以外松开、窗口失焦、按 Escape、按着时 diff 被重读，都什么也不发（`drag.ts` 是不碰 DOM 的状态机）。拖动中只给已画出的格子加属性，不读布局、不重画。打勾按顺序一个个执行，每个都用上一个做完后重读的列表来决定做什么、带哪个指纹（`controller.ts`）；重读不接已经在进行中的读取。打勾不能让 diff 重载，也不调 `afterOperation`。
  - 行上的标记只在 `src/features/staging/line-marks.ts` 里用 `@pierre/diffs` 没写进文档的行装饰钩子，所以这个库锁了精确版本，升级前先确认钩子还在（`line-marks.test.ts` 会在它消失时失败；运行时找不到就退回只按文件和块勾）。标记里的对号和减号用 CSS 遮罩画，是“图标只用 `icons.tsx` 的组件”唯一的例外：shadow root 里用不了组件，路径数据出自 Nucleo micro 的 `check` 和 `minus`，用脚本核对过。
  - 改仓库的命令带着检出的文件夹（`operation_preview`、`operation_run`、`operation_run_now` 的 `folder`，核心的 `checkout_folder` 核对它确实是这个仓库自己的检出）：否则在 worktree 里的暂存和提交会落到主仓库去。
  - **一次打勾之后列表只读一次**：列表和文件监听的报告各带一个暂存区的“戳”（`crates/gitool-core/src/index_stamp.rs`，对 `.git/index` 里每条记录的路径、模式、对象 id、stage 和几个标志算的哈希，不看时间和校验和）。监听报告“这个检出只有暂存区变了”而且戳和屏幕上列表的相同，页面就不再读一遍（`src/features/live/refresh.ts`）。拿不准一律照常读：同时有文件事件、refs 动了、丢了事件、戳不同或没有戳、合并和 rebase 这类进行中的标记变了（`staging/read.rs` 的 `UNDER_WAY`，监听直接引用它，不要另写一份清单）。宁可多读，不能少读。
- **测试和自测是离线的**（`guard.rs`）：`cargo test` 和带 `GITOOL_SELFTEST` 的进程里，git 只允许 `file` 协议、不读全局和系统配置，不在临时目录下的 gh 一律不运行，改仓库的操作拒绝临时目录以外的仓库。样本放在系统临时目录，远端用本地裸仓库，gh 用 `bench/fake-gh.mjs`；每个样本仓库要自己配提交身份。不要为了让某个测试通过去放宽这道护栏，也不要查询真实仓库来了解 gh 的输出，看 `--help` 和手册。会在测试仓库里提交、之后又复制或逐文件比较这个仓库的测试，要先设 `maintenance.auto false` 和 `gc.auto 0`：否则 git 在提交之后自动打包对象，文件会在比较中途消失。
- **扫描状态只订阅一次**：`sessionScanSubscribe` 只在 `src/features/sessions/scan-status.ts` 里调用，后端（`Machine::listen_scan_status`；文件监听是 `Machine::listen_changes`）每种只留一个订阅位，第二个订阅会顶掉第一个；别处用 `onScanStatus` 或 `useScanStatus`。会话查询的键带着分支和检出的指纹（`shapeKey`），分支或 worktree 变了才重取，改文件不会。
- **打开目录只认会话的 key**：`session_open_folder` 不收路径，目录在核心 crate 里按 key 解析（`Machine::reads().session_folder`，里面是 `sessions::session_folder`），页面因此没法让应用打开任意目录。`opener.rs` 用绝对路径调 `/usr/bin/open`，属于上面“用绝对路径调的系统程序”那一类例外。自测里它什么都不打开，只把目录交回来供检查。
- **打开会话只认会话的 key**（菜单里的 “Open session”，点会话名也是它）：`session_open` 只收 key，去向由核心的 `Machine::reads().session_opening`（里面是 `sessions::opening`）按会话从哪儿起的定（用哪个终端是面前这台电脑的设置，外壳自己读），页面因此没法让应用打开任意链接或运行任意命令。不要放宽 `open_url` 只认 https 的限制。
  - Claude Desktop 起的会话交给 Claude Desktop（`claude://resume?session=<id>`），Codex 的交给 Codex 应用（`codex://threads/<thread-id>`）。链接只能由 `SessionLink` 的两个构造函数生成（id 必须是 UUID），`opener::open_session_link` 只收它。另一套配置目录下的（恢复命令里带 `CLAUDE_CONFIG_DIR`、`CODEX_HOME` 的）、id 不是 UUID 的、记录已删的拒绝。
  - 终端里起的 Claude Code 会话交给设置里选的终端（`terminal.rs`；封闭的枚举：Terminal、Warp、iTerm2、Ghostty，没选时是 Terminal）：核心往系统临时目录下自己的私有文件夹写一个会删掉自己的 `.command` 脚本，内容只来自现有的 `resume_command`，再用 `/usr/bin/open -a <探测到的应用路径> <脚本>` 交出去。不用 AppleScript，不读不写任何终端的配置目录，不用各家的 URL scheme 运行命令。选中的终端没装时拒绝，不换用别的；页面只能传枚举值，不能传应用路径或命令。目录不在、记录已删时拒绝。
  - 绝不在测试、自测或命令行里真的执行 `open claude://…`、`open codex://…` 或把脚本交给终端：离线模式（`cargo test`、自测）下 `open_session_link` 和 `terminal::launch` 什么都不运行、什么都不写，自测里命令把链接或命令原样交回供检查。样本里的会话 id 一律手写合成。生成的脚本由单测在清空的环境里直接运行（PATH 里只有假的 `claude`），不经过任何终端。
  - 自测里“装了哪些终端”是固定的合成名单（`Installed::synthetic`），否则截图里会出现这台机器上装了什么。
  - 两条链接都不是有文档承诺的稳定接口：`claude://resume` 是负责人观察到可用的，官方文档只在 “Couldn't open Claude Desktop” 那条报错示例里出现，等价做法是 `claude --desktop --resume <id>`；`codex://threads/<id>` 写在 Codex 文档 Commands 页的 Deep links 里。Warp 运行 `.command` 有文档（Files and links 页的 Scripts），其余终端的行为只在各自的源码里读到。
  - 自测在合成的 home 下跑：窗口里 Desktop 起的只有 D2（Desktop 有索引、没有 transcript）、Codex 的只有 `sessions-ui` 的 runner 写进合成 `~/.codex` 的 CX 有这一项；终端起的会话都有（恢复命令里带着配置目录）。
- **推送一个新的版本号就是发布**（`.github/workflows/release.yml`、`scripts/release/`，2026-12-08；负责人的原话：“让github增加action，main更新根据是否有版本号增加，编译mac文件可供下载”）：每次推送到 `main`，workflow 先在 Linux 上判断，版本没有对应的 `v<版本>` tag 就在 macOS 上构建、把 dmg 发布成这个仓库的 release（发布时才生成 tag），仓库 2026-12-08 起是公开的，发布包谁都能下载（公开仓库用标准 runner 不计费）。所以没有负责人同意不改版本号。
  - 版本号写在五处（`src-tauri/tauri.conf.json` 为准，`package.json`、`Cargo.toml` 的 workspace 版本、`Cargo.lock` 里两个包），只用 `node scripts/release/set-version.ts <版本>` 改，不手改；只收纯数字的 `MAJOR.MINOR.PATCH`。`tests/release.test.ts` 检查五处一致，和 workflow 里跑的是同一份代码（`scripts/release/version.ts`，不 import `node_modules` 里的东西，CI 不装依赖就能跑）。
  - workflow 的规矩由 `tests/release-workflow.test.ts` 按文本检查：action 只用 `actions/*`、一律钉到提交 SHA、行尾注释写版本（SHA 现查：`gh api repos/<o>/<r>/git/ref/tags/<tag>`，带注释的 tag 要再解一层）；顶层 `permissions: {}`，每个 job 只给要用的；`run:` 里不写 `${{ }}`，值经 `env:` 传；不用缓存；并发组在 workflow 一级（判断只看 tag，而草稿在发布前没有 tag，所以后一次运行必须等前一次发布完）。逻辑写进 `scripts/release/` 里能测的函数，workflow 只调用。
  - 只用于发布的设置放在 `src-tauri/tauri.release.conf.json`，经 `--config` 合并。不要起名叫 `tauri.macos.conf.json`：那个名字会被自动合并进每一次构建，包括 `--no-bundle`。`minimumSystemVersion`（现在 14.0）跟着 `vite.config.ts` 的 `build.target`（`safari17`）走，两处一起改。
  - 本机打包只能用 `CI=true pnpm tauri build --bundles app,dmg --config src-tauri/tauri.release.conf.json`：不带 `CI=true`，打 dmg 的脚本会用 AppleScript 驱动 Finder。打完删掉 `target/release/bundle`（否则系统里登记出第二个 gitool.app），再跑一遍 `pnpm tauri build --no-bundle` 让 `target/release/gitool` 回到平时的构建。不要用 `open` 或双击打开打出来的 `.app`；要验证它能启动，经 runner：`GITOOL_SELFTEST_APP=<.app 里的二进制> node bench/launch.mjs ping`。
  - 不要手动建名为 `v<版本>` 的草稿 release（workflow 发布前会删掉同名草稿），也不要给还没发布的版本手动打 tag（workflow 会当它已经发布而跳过）。
  - 包用 Developer ID 签名并公证（2026-12-09 起，用的是协作者的 Apple 开发者身份；`.app` 由 Tauri 公证，dmg 由 Tauri 签名、在构建那一步里另外公证和 staple），只出 Apple Silicon。六个 `APPLE_*` secret 要么全设、要么全不设：全不设（fork 的构建）就照旧 ad-hoc 签名、不公证，只设一部分时构建失败。名单见 README 的 Releases。**更新包只在 `src-tauri/tauri.release.conf.json` 里有公钥时才出**（只用 `scripts/release/enable-updates.ts` 写入，不手改；负责人 2026-12-08 生成了密钥、存了两个 secret、写入了公钥，所以**现在是开着的**，下一次发布就带更新包。这个文件开着时 `createUpdaterArtifacts` 必须是 `bundle` 里最后一项、`plugins` 是最外层最后一项，也就是命令写出来的样子：`tests/release-updates.test.ts` 逐字节比较，要加别的设置就加在它们前面。本机带打包的构建从此要私钥才能跑，私钥只在负责人手里，不要去读 `~/.tauri` 下的密钥文件）：那时构建多出 `.app.tar.gz` 和 `.sig`，发布多一个 `latest.json`，所有文件随草稿传完、核对过大小才发布。workflow 的 secret 只有这两个（`TAURI_SIGNING_PRIVATE_KEY` 和它的密码）加上面六个 `APPLE_*`，都只出现在构建那一步的 `env:`；有公钥而没有私钥时构建直接失败。触发方式只有推送到 `main` 和手动运行，不要加 `pull_request` 之类的触发（仓库是公开的）。这些由 `tests/release-workflow.test.ts` 按文本检查。
- **应用内更新只经 `update.rs`**（核心 `crates/gitool-core/src/update.rs` 管状态机、排程、资格；外壳 `src-tauri/src/update.rs` 调官方的 `tauri-plugin-updater`；2026-12-08，负责人的原话：“可以从app内进行更新，想magpie一样”）：
  - **只有满足全部条件的进程才联网、才安装**：编译时带着发布的仓库名（workflow 注入的 `GITOOL_RELEASE_REPOSITORY`，更新源的地址也由它拼，所以 fork 的构建更新的是 fork 自己）、配置里有公钥、可执行文件在 `*.app/Contents/MacOS/` 里、不是测试也不是自测。这几条在核心的 `eligibility` 一处判断，结果是 `Target`；外壳只拿着 `Target` 才去问、只拿着 `can_replace` 给的 `Replaceable` 才安装。**不要另开一条调插件的路**：从没有打包的二进制调插件的安装会把可执行文件所在的整个目录换掉。
  - 页面拿不到插件的命令：不给任何 `updater:*` 权限，不装插件的 npm 包，页面只经 `backend.ts` 调我们自己的命令。没有公钥的构建根本不注册插件。
  - 只在用户点“重启以更新”时安装并重启，退出时不装。有改仓库的操作在跑时拒绝重启并说出是哪些：改仓库的操作只经 `Machine::operations()` 运行（它们都过核心的闸门 `machine/gate.rs`），重启经 `Machine::hold_operations()` 等它们；不要在外壳里另起改仓库的调用，否则重启不会等它。安装前停文件监听，失败就恢复：停和重开只能经 `hold_operations()` 交回的 `OperationsHeld`，也就是只在挡住了新操作的时候。
  - 换不了应用包时（被系统转移、只读卷、不可写）不下载、不安装，说明原因并给发布页（地址由核心拼，页面不能传）。这道检查在下载前和重启前各做一次。
  - 失败和“换不了”由核心给原因代码，句子由页面按语言出，不要加核心产生的英文句子。发布说明是自由文本，原样显示、不翻译。
  - 自测和截图里的“检查”“下载”是走同一个状态机演一遍（`Rehearsal`），重启在安装之前就返回，永不联网、永不安装。
  - 读“自动检查”的设置在启动时不等数据库锁（`store::setting_in`）。
- **页面有内容安全策略**（CSP；负责人 2026-12-09 答“加”，后来说“继续做 CSP”）：只写在 `src-tauri/tauri.conf.json` 的 `app.security.csp`（每一种构建都带着，自测跑的就是带策略的页面），不写进 `tauri.release.conf.json`。`tests/csp.test.ts` 按文本钉住下面这些。
  - `default-src 'none'`，其余逐类只放需要的。`script-src` 只有 `'self' 'wasm-unsafe-eval'`（diff 的高亮和逐词 diff 要编译 WebAssembly）：不加 `'unsafe-inline'`、`'unsafe-eval'`、任何地址；新库要内联脚本或 eval 就换办法，不放宽。
  - `style-src` 里的 `'unsafe-inline'` 是 `@pierre/diffs`（token 的颜色写在 style 属性里、shadow root 里放 `<style>`）和 Base UI 选择框弹层的 `<style>` 逼出来的。`index.html` 里不放 `<style>`、内联 `<script>` 或 CSP 的 `<meta>`：Tauri 见到 `<style>` 会给 `style-src` 加 nonce，浏览器遇到 nonce 就不认 `'unsafe-inline'` 了。
  - 外部地址只有 `img-src` 里头像那一个域名（测试从 `avatars.rs` 读出 `AVATAR_HOST` 来比）；`img-src` 的 `data:` 是行号格对号的 CSS 遮罩和自测的合成头像要用的；`connect-src` 只有 Tauri 的 `ipc://localhost`。要加外部来源得同时改配置、`tests/csp.test.ts` 的名单（图片还要改核心的 `allowed_picture`），并在 `docs/requirements.md` 写明理由。
  - **IPC 被策略拦住时 Tauri 会悄悄退回 postMessage 加 JSON 的慢路**，功能照常、补丁流变慢。所以每份自测报告带着“这次走的是哪条路”和退回的次数，退回就算失败。
  - 违反策略的事在自测里现形：自测模式注入 `src-tauri/src/selftest-csp.js`（只记被拦的东西的协议加主机和指令，不记完整地址和内容），每份报告带 `policy`，`bench/launch.mjs` 的 `findReport` 对所有 runner 统一判：有违反、没有计数、页面没带策略、IPC 不是 custom-protocol、有退回，都算 FAIL。新的自测报告一律经 `src/selftest.ts` 的 `report`（`src/bench/policy.ts` 的 `withPolicy`）交出。`ping` 里有证明监听抓得到的对照，`branches` 里有“小 diff 由 worker 上了色、主线程能编译 WebAssembly”的检查。
  - **worker 有自己的一份策略**（`src-tauri/src/worker_policy.rs` 的 `POLICY`：`default-src 'none'; script-src 'self' 'wasm-unsafe-eval'`，文字只写在这一处）：页面那份策略不会延伸到从地址加载的 worker，Tauri 又只给 HTML 加 header，所以应用送出的每个还没有策略的响应（HTML 以外的全部）都由 webview 的 `on_web_resource_request` 加上这一份。为此窗口不再由 Tauri 按配置建，而是在 `setup` 的第一句由 `worker_policy::create_windows` 照同一份配置建：新的 webview 一律经它建，否则它送出的 worker 脚本没有策略。worker 只经 `src/lib/workers.ts` 的 `startWorker` 启动（`new Worker(` 只出现在那里），入口用 `?worker&url` 引入，每个入口的第一条 import 是 `@/lib/worker-policy-watch`（高亮的 worker 为此用我们自己的入口 `src/lib/highlight-worker.ts` 包住库的那个）。worker 的策略不比页面那份宽，不加 `connect-src`、`blob:`、`data:`、`'unsafe-eval'`、`'unsafe-inline'`。这些由 `tests/csp.test.ts` 按文本查；worker 的脚本有没有带着策略，由 `findReport` 按报告里每个 worker 的 `stamped` 判。
  - `pnpm tauri dev` 下页面直接从 Vite 的开发服务器加载，Tauri 不给它任何策略（这个版本在桌面上 `devCsp` 也不生效），所以违反策略的改动只在构建出的应用里出现，要靠自测看。
- **核心 crate 要能在 Linux 上编译、通过测试**（2026-12-09 起，给远端机器上的助手用；在 Ubuntu 24.04、git 2.43、没有 gh 的机器上验过）。负责人不让在 GitHub Actions 上跑测试，Linux 上的测试在那台 Linux 服务器上跑：只同步源码（`git ls-files -co --exclude-standard`：跟踪的加上新加的、没被忽略的文件），放在数据盘上自己的临时目录里（不放在那台机器放仓库的那一级目录下），跑完删掉。
  - 只有 macOS 才有的能力（在 Finder 里打开、打开链接和会话链接、剪贴板、开终端、应用内更新）在别的平台上明确拒绝，不悄悄什么都不做：`OpenError::Unsupported`、`ClipboardError::Unsupported`，更新的资格是 `NotInAppBundle`；参数检查和离线检查照常在前面做。新加调系统程序的地方照 `opener.rs` 的 `macos_only()`。
  - 只测 macOS 能力的测试用 `#[cfg(target_os = "macos")]` 并写明原因；两个平台都能测的逻辑不跳过。依赖 git 版本的测试用 `testing::git_at_least` 分两支，写明老版本上应当怎样，不跳过。
  - 测试里写完就要运行的程序（假 gh、假 git、hook、签名程序）一律用 `testing::write_executable`：Linux 不肯运行有进程开着写的文件（"Text file busy"），而本进程开着写的那一刻，别的测试线程起的子进程会带走一份描述符。
  - 长内容不放在命令行参数里：Linux 上单个参数最长 128 KiB，测试里的长提交说明用 `--file`。
  - 在 Linux 上跑测试时 `TMPDIR` 指向自己专用的目录（护栏把它当临时目录，不能指向装着真实仓库的上级目录）。那台服务器上是 root 在跑，权限位对 root 不生效，靠“不可写”判断的测试在那里没有意义。
  - 文件监听在 Linux 上用 inotify：逐个目录登记（被忽略的目录也算），不跟随指向目录的符号链接（`watch.rs` 里只在非 macOS 上关掉，FSEvents 本来就不跟随）。
- **远端机器上的助手**（`gitool-helper`，核心的一个可执行文件；协议在 `crates/gitool-core/src/remote`；2026-12-10，方案和理由在 `docs/requirements.md` 的“远端机器上的仓库”一节）：
  - **别的电脑能做的只有白名单里的请求**：`remote/requests.rs` 的 `Ask` 就是白名单，`dispatch` 只拿得到 `Served`。`remote/` 和 `src/bin/` 里不能出现 `.operations(`、`hold_operations(`、`with_store`、`session_opening(`、`session_folder(`、`set_tool_path(`（`tests/remote-served-only.test.ts` 按文本查）。改仓库的操作、改 git 和 gh 的路径、打开会话或目录不对远端开放；要开放哪一样，先问负责人。
  - **协议的两端都把对方当不可信的输入**：长度先查、后分配；每个字段有上限，上限只写在 `remote/limits.rs`；信封坏了断开连接，正文不认识只拒绝那一条。来自远端的字符串一个都不进本机的 shell，也不当路径去访问；头像地址在客户端再过一遍 `allowed_picture`。
  - **在服务的版本区间内只做加法**（加请求、给回答加字段）。给回答里的枚举加取值、删字段、改意思都会让旧的应用解析失败，要抬高 `MIN_SERVED`。回答的形状有指纹测试（`remote/tests.rs`），形状一变就失败：加一项新版本之前先判断这次是不是加法。协议的类型不加 `deny_unknown_fields`。
  - **标准输出只归协议**：`serve` 启动的第一件事是把标准输入输出拿走留给协议（自己的 stdin 换成 `/dev/null`，stdout 换成 stderr），之后误打的输出只会进 stderr。助手和 `remote` 里的日志只经 `remote::log` 写（以 `gitool-helper: ` 开头，写不出去也不 panic）：不用 `eprintln!` 和 `println!`，前者在 stderr 那一头已经走了的时候会 panic（`tests/remote-served-only.test.ts` 按文本查，`version` 子命令打的那一行 JSON 是唯一的例外）。日志不记仓库路径、检出的 key、分支名、备注、会话的 id 和标题、文件内容、请求的参数、环境变量；客户端给的字符串只记 `hello.app`，截到 64 个字符、转成可打印字符之后。
  - **不裸跑助手**：除了 `version`，任何时候都不在没有 `GITOOL_SELFTEST` 和临时数据目录的情况下运行 `gitool-helper` 的任何子命令（`serve`、`daemon`、`connect`、`stop`），手动试也不行：它会去问真人的登录 shell、扫真的会话目录、在可执行文件旁边建 `data/`，`connect` 还会在后台拉起一个不会自己退出的常驻进程。离线模式下数据目录不在临时目录里就以退出码 78 拒绝（`guard::check_data_dir`）。测试只经 `crates/gitool-core/tests/common/mod.rs` 的 `Place::helper` 起它（清空环境，只给 `PATH`、合成的 `HOME`、`TMPDIR`、`GITOOL_DATA_DIR`、`GITOOL_SELFTEST=1`），并以 `welcome.offline == true` 为证；`helper_process.rs`（`serve`）和 `daemon_process.rs`（常驻）里每个测试先建 `Place`，建的时候先开护栏（集成测试链接的核心不是 `cfg(test)`）。`daemon_process.rs` 的每个测试由 `Resident` 收尾：先跑 `stop`，还在就只对参数里带着本测试数据目录的进程发 SIGKILL，再等它消失；常驻进程在离线模式下最后一条连接结束 20 秒后自己退出，数据目录被删也退出。这三层加上下面的事后检查缺一不可。产品代码里不给常驻进程发任何信号（`stop` 只走协议的 `shutdown`）。测试不碰真的 ssh。
  - **跑完测试查残留**：本机和那台 Linux 服务器上，每次跑完都用 `pgrep -x gitool-helper`（按进程名精确匹配）确认一个不剩，有剩的这一轮算失败，并且先停下来说明、不要悄悄清掉。清理时只动参数里带着测试临时目录的那些，别的进程一个都不碰。
  - **数据目录只给本人**：已经存在的数据目录必须属于当前用户、别人进不去（`mode & 0o077 == 0`，跟随符号链接看最终的目录），不对就拒绝并说明，不替人改权限；自己建时只给最后一级 0700。
  - **`shutdown` 请求对所有连接开放**（升级助手时要用），但不能做成页面调得到的命令：页面只经 `backend.ts` 调我们自己的命令，到做应用一侧时不要转发它。
  - **不绕开 git 的 `safe.directory`**：git 拒绝不属于当前用户的仓库，登记远端仓库时这道拒绝照旧生效；任何地方都不设 `safe.directory`，不加 `-c safe.directory=…`。
  - 不为它加第三方依赖（现在一个没加，只给已有的 rustix 开了 `stdio`、`process`，Linux 上另开 `net`，用 `SO_PEERCRED` 验对端是同一个用户）；不处理信号（被杀也不坏：库是 WAL，别的文件都是写临时文件再改名）；助手的版本就是工作区的版本，版本号仍是那五处。
  - 负责人 2026-12-10 同意了为测试把本机编出来的 Linux 版助手放进那台 Linux 服务器 `/home` 下的临时目录、跑完连目录一起删掉。在那两台机器上安装助手、留下任何文件或后台进程，仍然要另问。
- **应用连别的机器**（核心的 `remote/ssh.rs`、`links.rs`、`listed.rs`、`page.rs`，外壳的 `machines.rs`；2026-12-10，方案在 `docs/requirements.md`）：
  - **ssh 的命令行只在 `remote/ssh.rs` 拼**：写死的 `/usr/bin/ssh`、固定的一组选项（`OPTIONS`，其中 `BatchMode=yes`：不问密码、口令和主机密钥）、`--`、目标、一条远端命令。参数是数组，不经本机的 shell。页面能定的只有目标（`SshTarget::parse`：只许 `A-Za-z0-9._-:@`，不以 `-` 开头，最多一个 `@`）和助手的目录（`HelperDir::parse`：`~/…` 或 `/…`，拒绝单引号、反斜杠、`!`、控制字符、`..`）；远端命令是单引号包住的助手路径加动词，第一个字节永远是 `'`。名单是从库里读的，所以连接前再查一遍。不加 `StrictHostKeyChecking=accept-new` 之类替人接受主机密钥的选项，不存密码，不读 `~/.ssh`。
  - **ssh 一次都不在测试、自测、命令行里运行**（`-V`、`-G` 也不）：离线模式下 `SshConnector::open` 什么都不起（单测用会留痕迹的假程序钉住）。要查 ssh 的行为只看 `man ssh`、`man ssh_config`。去那台 Linux 服务器跑核心的测试是另一回事，照旧。
  - **自测里的机器是 runner 给的**：自测模式下外壳用 `HelperConnector` 代替 ssh，它只在离线模式下能构造，程序必须是绝对路径、文件名正好是 `gitool-helper`（`GITOOL_SELFTEST_HELPER`），数据目录只能是 `GITOOL_SELFTEST_MACHINES` 里列的；页面只能挑名单里的名字，指定不了程序和参数。收尾照“远端机器上的助手”里的三层办法，跑完查残留。
  - **页面能问的远端请求只有 `remote/page.rs` 的 `MachineAsk`**（加上补丁的两种）：是协议白名单的子集，没有 `ping`、`focused`、`subscribe`、`shutdown`、`stagedLines`（核心的 `NOT_FOR_THE_PAGE`）。`tests/machine-asks.test.ts` 按文本查这份名单和协议的对得上、`machines.rs` 和 `page.rs` 里没有那几种请求、`machines.rs` 不碰本机的三个面。给页面加远端的能力就是给 `MachineAsk` 加一种，先想清楚它是不是只读或只改记录。
  - **每个远端命令带着机器的 id 和页面读数据时那个助手的身份**（`MachineAt`；身份是助手数据目录里的随机标识）：对不上就拒绝（`helperChanged`），页面要丢掉这台机器的数据重读。仓库 id 和会话 key 是每台机器各自的，同名用户的两台 Mac 连路径都会一样；不要加只带仓库 id、不带机器的远端入口。
  - **来自远端的东西是不可信的输入**：回答先解析回核心的类型、头像地址再验一遍，才交给页面；远端的恢复命令、目录只用来显示，不进脚本、不当命令复制、不交给本机的打开逻辑。
  - **不打印、不记录**连接的目标、主机名、用户名和 ssh 的 stderr；ssh 说的最后一行（去掉控制字符、截到 300 字）只随连接的状态交给页面。连接为什么断了由核心给原因代码（`LinkProblem`），句子由页面出。
  - **机器的名单是面前这台电脑的设置**：存在设置表的 `machines.list`（JSON，带版本），只经 `Machine::other_machines()`、`update_other_machines()` 读写，启动时外壳用 `store::setting_in` 自己开连接读；不进 `Served`，不加表、不加迁移。远端仓库的登记只在远端的库里，本机不缓存远端的数据。
  - 一台机器只有一条连接（重连前先挂断旧的），订阅事件、心跳都在这一条上；`machine_subscribe` 和别的订阅一样只有一个位。
- **大数据不走 JSON**：补丁这类内容用 `tauri::ipc::Response`（原始字节）或 `Channel` 流式传。
- **依赖版本现查**：`npm view <包> version`、`cargo info <crate>`。Tauri 相关包锁精确版本，其余用最新稳定版。
- **大 diff 的滚动测试默认不跑**：基准（`bench/run.mjs`）、`bench/wheel-selftest.mjs`、`bench/line-marks-selftest.mjs` 都会在侧屏开窗口滚动大 diff。负责人 2026-12-07 的原话：“后面不需要再进行大规模diff滚动测试了，不是已经过了嘛，再反复测试也没有意义，还在侧屏晃的我不舒服”。下面的具体做法是主会话据这句话定的，负责人没有逐条确认。改了 diff 的加载、渲染或滚动、认为确实可能变慢时，不要自己跑：在汇报里写明为什么想跑，由主会话去问负责人，同意了才跑一遍；没跑就在汇报里写“没有测滚动性能”。命令在 `README.md`。基准同时检查代码是否真的上了色：只看帧率会被"什么都没画"的配置骗。
- **界面信息分层展示**（`docs/requirements.md` 的"界面"一节）：默认只显示够用的那一小部分，细节放进 tooltip、hover card、drawer。路径一律不完整显示：只显示最后一段，悬停看完整路径，点击复制并给出反馈。自测不能写用户真实的剪贴板。
- **界面按 Magpie 的设计语言**（`docs/ui-magpie-reference.md`，令牌在 `src/index.css`）：行的操作放进行尾的 "…" 菜单（`src/components/row-menu.tsx`），右键打开同一个菜单，不要在行里排一排按钮；悬停才出现的控件也要在键盘焦点和其菜单打开时出现。自测只能检查"菜单打开时出现"：页面里造不出 `:hover`，也造不出键盘焦点（自测窗口不是 key window，`:focus` 和 `:focus-visible` 都不匹配），这两项要人按 Tab 看。菜单项做完的事用底部状态胶囊说（`announce`/`copyAndSay`）。
- **分支就叫分支，不叫“任务”**（负责人 2026-12-09：“我们现在把branch叫做任务，感觉已经不合适了，我们都去掉status概念了”；问到代码里的名字要不要也改，答“改”）：界面文字、核心产生的句子、代码里的名字（文件夹 `src/features/branches`、组件、类型、命令、路由 `/repos/$repoId/branch`、i18n 的键、`data-branch-*`、自测名 `branches`）都叫 branch，新代码不要再引入 task 这个叫法。意思不是分支的 task（后台任务、microtask、给子会话的“任务说明”）不在此列；样本和夹具里的分支名 `task/NN`、提交说明里的 task 是数据，没动。**数据库的表名仍是 `task_notes`**：改表名要加一条迁移、库的版本号加一，而开发构建和装着的发布版用同一个库文件，旧版本遇到版本号更高的库会拒绝打开；迁移历史也不能改。i18n 的键改名用 `node scripts/i18n/rename.ts`（只改键名，值、顺序、格式不变，`tests/i18n-rename.test.ts`），和清理多余的键一样不算手改译文。
- **`cn` 只从 `@/lib/utils` 引入**（直接从 `cn` 包引入会被 lint 拦下）：它给 tailwind-merge 登记了 `src/index.css` 里自定义的字号（`FONT_SIZES`：menu、cap、label、tiny、stat）。不登记的话 `text-cap` 这类会被当成文字颜色，和颜色类写在一起时丢掉其中一个，写在后面的字号也替换不了它。在 `index.css` 里加自定义字号时 `FONT_SIZES` 一起改，`tests/class-merge.test.ts` 会查两处一致。修好之后各处的字号和颜色回到了代码里写的样子（提示、行的第二行、抽屉副标题、哈希和 PR 标记 11.5px，菜单项、选择框选项、标签页 12.5px，小号折叠标题是 `text-ctl` 的灰色）；负责人 2026-12-09 看了改前改后的对比图，答“全部接受”。设置页 “Add a folder” 那一行因此换了排法（输入框独占一行，Choose… 和 Add 在下一行），他答“保留”，现在是写明的（`SessionSettings.tsx` 的 `basis-full`）。
- **分支页的顶部只有两行**（2026-12-09，负责人的原话：“这样顶部就简化为了两行”）：顶栏一行（返回、`仓库 / 分支`、重读、“…” 菜单），标签页一行；只有冲突时两行之间多一条提示。标签页依次是原有的 diff 标签（`planTabs` 给的）、Sessions（带数量，内容和会话抽屉是同一份实现，`src/features/sessions/TargetSessions.tsx`）、Info（备注和详情，`BranchInfo.tsx`）。没有任何 diff 标签时落在 Info。详情页不再挂分支抽屉和会话抽屉，分支列表页的照旧。不要再往顶栏和标签页之间加常驻的行。
- **分支上没有“状态”了**（负责人 2026-12-09：“我觉得这个status的建模在模型里没什么卵用”）：页面、核心、命令里都没有这个概念。`task_notes.status` 那一列和它的 CHECK 留在库里，不读、不写、不迁移，以前存的值不动：备注清空时，这一行只有在存着的状态是 NULL 时才删，否则只把备注清空（`store.rs` 的测试 `a_status_from_an_earlier_version_is_kept_through_every_change_of_the_note` 盯着）。不要“顺手清理”这一列。
- **备注是多行的**：Enter 换行，失去焦点和 ⌘↩ 保存，Escape 撤回；别处（悬停卡片）只显示第一行有字的内容，后面还有时加省略号，不把行撑高。Enter 换行、⌘↩ 保存是做多行时定的，负责人没有逐条确认。
- **有边框的盒子里不直接套有边框的输入框**（负责人 2026-12-09 看了 Info 标签页第一版：“这里显得单薄又丑，特别是一个card里只有一个note input，特别是border内+border就很难看”）：输入框自己就是那个盒子，或者放在只用分隔线分段的容器里（抽屉）。Info 现在是两栏：左边备注（文本框本身是盒子，圆角和内边距取卡片的 12px，空着也有约六行高），右边一张 360px 宽的详情卡片，放不下时靠 flex-wrap 叠成一栏，不用 JS 量宽度。
- **分支页左边一条线**（2026-12-09，负责人指出当时的第二、三行“和下方checkbox就对不齐了”）：分支页的标签页那一行、冲突提示条、Commits 标签的卡片、提交详情的头部和它的 “← Commits” 按钮、Sessions 和 Info 两个标签页的内容、“找不到分支”的卡片，左边缘都在离内容区 12px 的线上，和文件列表里的勾（`file-rows.tsx` 的 `ROW_LAYOUT`）同一条。别的页面是 16px 的一套（`PageView` 的默认值和 `TopBar` 的 `pl-4`），不要混。返回按钮也在这条线上，对的是**按钮的盒子**、不是箭头的墨迹（`DetailTopBar` 的 `pl-3`；会话页的顶栏也是 `pl-3`，那一页的内容仍是 16px）：负责人的原话是“button箭头不用对其，它对齐了，hover后的bg不就不对齐了吗？”，所以悬停的底色和下面的盒子同一条线，箭头留在盒子中间（墨迹约在 18.6px）。`staging`、`commits`、`branches`、`sessions-ui` 自测各有量这条线的检查，都带一项改回旧值必须判为没对齐的对照。
- **焦点怎么画**（2026-12-08，负责人指出提交说明的输入框一聚焦边框就没了）：
  - 键盘焦点环是 `src/index.css` 里全局的那一条（2px 强调色、偏移 1px），**只在最后一次输入是按键时画**：`<html data-input>` 由 `src/components/last-input.ts` 维护（提示用的是同一份判断，单按修饰键不算），不靠 WebKit 对 `:focus-visible` 的猜测，所以点击之后由程序移动的焦点不出环；指针状态下连 WebKit 自带的环也去掉。**要焦点环就不要写 `outline-none`**：Tailwind 4 的 `outline-none`、`outline-hidden` 把 `--tw-outline-style` 设成 `none`，同一个元素上的 `focus-visible:outline-*` 全部失效，全局的环也被盖掉。需要不同的环时只改 `focus-visible:outline-offset-*`。`tests/focus-ring.test.ts` 查写在一起的情况；查不到的是类名放在常量里到调用处才拼起来的、经 `className` 传进去的。只写 `outline-none` 的地方应当是有意不画环的（对话框、抽屉、弹层、菜单和菜单项）。
  - 文本框（`src/components/ui/input.tsx` 的 `Input`、`Textarea`，共用 `FIELD`）不画环：聚焦时边框留着、变成强调色，外面加 3px 的柔光（`shadow-field-glow`，标为无效时是错误色的那一个），照 Magpie 自己的文本框；用 `:focus` 不用 `:focus-visible`。盒子的尺寸和文字的位置聚焦前后不变。不要再写“聚焦时边框变透明”。放进带 `overflow` 的容器时四周要留出 3px（折叠面板 `.mp-collapse` 是 `overflow: hidden`，设置页的折叠为此把面板外扩了 4px）。
  - 这些在自测里都看不到（造不出键盘焦点，`:focus` 也不匹配），要人点进去、按 Tab 看。
- **提示只在悬停和键盘焦点时出现**：`src/components/ui/tooltip.tsx` 只在最后一次输入是按键时才让“获得焦点”打开提示（悬停照常），所以点击之后由程序移动的焦点不会弹提示；别在别处另写一套。抽屉、对话框打开时的初始焦点不要放在带提示的元素上（会话抽屉放在抽屉本身）。负责人 2026-12-07 指出过：打开会话抽屉，第一条会话的提示自己弹了出来。悬停卡片（HoverCard）走的是同一套焦点逻辑，还没有加这道判断。
- **提交记录的显示**（2026-12-09，负责人的原话：“提交标题 feat(scope): xxxx，可以进行解析增加样式”“提交说明增加markdown，另外末尾Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>可以解析”“提交作者+co author增加头像”）：
  - 标题按 Conventional Commits 的形状拆（`src/features/commits/conventional.ts`，纯函数）：类型做成小标签，范围用弱一些的字，`!` 是破坏性标记；形状不符的（`Merge branch …`、普通句子）原样显示，不硬拆。复制、提示用的都是原文，行高和截断方式不变。类型的配色（feat 绿、fix 红、perf 和 revert 琥珀、docs 和 refactor 强调色、style/test/build/ci/chore 灰、其余只画描边）负责人 2026-12-09 看过截图同意了。
  - 说明按 Markdown 画，但**不经 HTML**：读成 mdast 语法树，页面自己用 React 元素画（`MessageMarkdown.tsx`），不用 `innerHTML`。原始 HTML 当文字显示；图片不加载；链接只认 http、https、mailto，点了是复制地址、不打开（负责人：“复制吧”）。提交说明是不可信的输入。
  - 读 Markdown 只在 worker 里做（`message-worker.ts`，限时 3 秒；超时、出错、拿到不认识的东西都显示纯文本并停掉 worker）：micromark 对一些输入是平方级的，实测 64 KiB 的说明能卡 3 到 13 秒。不要把 `message-parse.ts` 引进页面的线程。另有三道上限：节点超过 2 万显示纯文本，链接超过 200 个后面的当文字，嵌套超过 16 层当文字。`vite.config.ts` 把 `decode-named-character-reference` 指向查表的那一版（它的浏览器版用 `innerHTML`）；换库或升级之后 grep 构建产物里的 `innerHTML`，不能比原来多。
  - trailer 由 git 解析（`commits.rs` 的 `LOG_FORMAT` 里那几段 `%(trailers…)`），核心和页面都不自己用正则认。说明的正文和列表悬停卡片里的预览都是去掉 trailer 之后的；`Co-authored-by` 的人和作者排在一起，其余 trailer 在说明下面单独一小块，键名原样、不翻译。“Copy message” 复制的仍是完整的原文。
  - **头像**（负责人：“github头像，agent应该也可以用这条路”）：每张脸先画本地的样子（`person.ts`、`People.tsx`：确知是 agent 的地址用它的标志，名单 `AGENTS` 现在只有 `noreply@anthropic.com`，不猜别家的；其余是名字首字母加按邮箱定的颜色），GitHub 认得的人的头像加载完再盖上去，加载失败就留着本地的，盒子大小不变。
    - 问 GitHub 只经 `crates/gitool-core/src/avatars.rs`：用户自己的 gh 跑 `gh api graphql`（经 `github::gh_command`），**按提交问、不按邮箱问**，请求里只有仓库和提交 id；邮箱不发给任何人，不用 Gravatar，不加别的头像来源。只问 github.com 远端的跟踪引用上有的提交；只出现在未推送提交里的人，去那个远端最新 2000 个提交里找一个署了他名字的。agent 走同一条路，GitHub 认不出才是本地的标志。只支持 github.com（和读 PR 一样）。
    - 只有 GitHub 认出账号的才有头像，用的是 `User.avatarUrl`，不用 `GitActor.avatarUrl`（后者没有账号时也有值，地址里可能带邮箱）。图片地址由核心的 `allowed_picture` 放行：https、主机正好是 `AVATAR_HOST`（`avatars.githubusercontent.com`，只写在这一处）、里面没有邮箱的痕迹；页面只画核心给的地址，不自己拼。
    - **图片由页面的 `<img>` 直接从这个域名加载**（负责人 2026-12-09 同意的，原话“都按推荐来”；另一种是核心下载后存本机，没做），带 `referrerPolicy="no-referrer"`。这是页面唯一向外部地址发的请求：GitHub 看得到 IP 和什么时候看了哪些头像，看不到邮箱和来源页。页面的 CSP 里 `img-src` 的外部来源只有这一个域名（见上面“页面有内容安全策略”）。
    - 问到的结果按小写的邮箱记在数据目录的 `avatars.json`（有账号 7 天，过期后再问失败时旧的顶用到 30 天；没有账号 1 天；最多 2000 条；坏了当空的重来），**不进数据库**。gh 没装、没登录、仓库不在 GitHub 上、请求失败，一律安静地留着本地画法，2 分钟内这个仓库不再起 gh；“没能问”不入缓存。
    - 页面按邮箱各开一个查询（`queryKeys.commitAvatar`），同一时刻出现的脸合成一次 `commit_avatars`（`src/features/commits/avatars.ts`）；不轮询，不动提交列表的分页数据。
    - 测试和自测里核心交回的是自己画的 `data:` 图（`synthetic_picture`），页面不加载任何外部图片，`commits` 自测查这一点；假 gh 按提交回答（`bench/fake-gh.mjs` 的 `writeGitHubCommits`），账号是合成的。
  - 这件事不往数据库里存东西，也不要为它加迁移（开发构建和装着的发布版共用一个库文件，见上面讲表名 `task_notes` 的那一条）。
- **多语言**（英文、简体中文；做法、术语表和写法约定在 `docs/i18n.md`）：界面文字一律写进 `src/i18n/en.ts`（英文是源头，键和参数有类型检查），组件里用 `useTranslation()` 的 `t` 或 `<Trans>`，`.tsx` 里不 import `@/i18n` 的 `t`。模块级的文字表和 `Intl` 实例要按当前语言取，不能在模块加载时定死。
  - 中文（`src/i18n/zh-Hans.json`）只经 `scripts/i18n` 交给 Codex 的 astra 模型翻译、`merge.ts` 校验后合并，再由另开的子会话验收；不手改译文，开发的子会话也不要顺手翻。负责人 2026-12-07 的原话：“使用codex 的 astra 模型（高effort）翻译，开启的子session（opus xhigh）来验收，注意专有名词应当保留”“注意翻译要复合当地语言习惯”。调 Codex 时工作目录用 `mktemp -d` 的随机目录，只发界面文字、术语表和规则。
  - 英文里删掉的键，中文里用 `node scripts/i18n/prune.ts` 去掉（`--dry` 只列不写）：它只删键，留下的条目、顺序、格式逐字节不变，不算手改译文（主会话 2026-12-09 定的，`tests/i18n-prune.test.ts`）。
  - 缺译文、占位符对不上、专有名词被翻、用了禁用词都会让 typecheck 或 `src/i18n/catalog.test.ts` 失败；`tests/i18n-hardcoded.test.ts` 查已翻译目录里写死的英文。
  - **英文下的输出必须逐字不变，自测和截图固定在英文下跑**（自测模式里默认语言写死 `en`）。中文的宽度和截断另拍一遍中文截图看。
  - 中文条目里占位符旁一律写一个空格，值以汉字开头或结尾时由 `src/i18n/spacing.ts` 在运行时去掉；`interpolation.escapeValue` 是 `true` 加自定义的 hook（不做 HTML 转义），不要改回。会话名、提交标题这类自由文本的占位符叫 `{{session}}`、`{{subject}}`，在中文里必须放在“”里或冒号后面。窄位置的条目注释以 `Narrow:` 开头，只有它们有宽度限制。
  - 状态胶囊用 `copyAndSay` 传整句。新文字写成整句加参数，不拼碎片；有分支的句子放在 `.ts` 里一个函数出一整句（`src/features/staging/sentences.ts`）。
  - 核心 crate 产生的句子（操作对话框的说明、拒绝的原因、操作后的提示、错误原文）和原生菜单栏现在仍是英文；页面把核心原话嵌进自己句子的地方列在 `docs/i18n.md` 里。系统文件夹选择框的标题跟界面语言。画进 diff 里的文字（没有行可点的文件的占位行、文件模式那一行、“暂存内容对不上”的说明行）也跟着语言走：切换时只把这几种行重做一遍，不重读 git，做法写在 `docs/i18n.md`。
- **仓库是公开的**（负责人 2026-12-08 改的）：推送的任何东西所有人都看得到，提交前照旧扫一遍个人信息（用户名、带用户名的路径、邮箱、真实的仓库名和会话 id、令牌）。Nucleo 的图标在公开的源文件里不能超过 100 个，并且要带版权声明（`docs/requirements.md` 的“界面”一节）。
- **图标只用 `src/components/icons.tsx` 里的 Nucleo micro 组件**（20px 网格、2px 描边）。不要再装 lucide 或别的图标库，不要混用 Nucleo 的其他家族，不要自己画，不要给图标传 `strokeWidth`；尺寸靠 `size-*` 或父级的 `[&_svg]` 规则。
  - 加新图标：在本机 Nucleo 安装的 micro 家族数据（`~/.nucleo/skills/micro/icons.json`）里按 label 找；组件名是 label 的 PascalCase 加 `Icon`（`code-branch` 是 `CodeBranchIcon`）；元素和属性原样搬，只把 SVG 属性名换成 JSX 写法，保留 `data-color="color-2"`。用脚本搬、用脚本逐字核对，不手敲路径；脚本放临时目录、不进仓库；仓库里的文件不出现带用户名的路径，只放用到的图标。机器上没有 Nucleo 安装时停下来问，不要换别的来源。
  - shadcn 命令行生成的组件带 `lucide-react` 引用（`components.json` 的 `iconLibrary` 仍是 lucide）。生成后把引用换成 `@/components/icons` 里对应的组件；项目里没有 lucide-react，漏换时类型检查会报错。
  - 会话来源的三个标志在 `src/components/brand-icons.tsx`，是 Anthropic 和 OpenAI 的商标，只用来标明会话出自哪个工具、或提交的 co-author 是哪个工具的 agent，不当通用图标用；Codex 的跟随正文颜色。表示“会话”这个概念的通用图标是 `ChatBotIcon`。
  - 文件类型的图标是另一个例外（负责人 2026-12-08 要的）：出自开源的 Symbols（`miguelsolorio/vscode-symbols`，MIT），固定在一个提交上，由 `scripts/file-icons/update.ts` 取回并逐字核对（`--check`），放在 `public/file-icons/`（228 个，带许可文本），对应表是 `src/features/diff/file-icons.json`，组件在 `src/components/file-type-icons.tsx`。只用来标文件是什么类型，用 `<img>` 从应用自己的文件加载（有的图标带按 id 引用的 mask，不能内联）；其中几十个画的是别家的标志，和上一条是同一类商标问题。两种配色用同一套，浅色下有些偏淡。
  - 许可上的限制见 `docs/requirements.md` 的“界面”一节：仓库公开之前要先看那一条。
- **改了界面要截图自己看，只拍、只读受影响的那几张**（负责人 2026-12-09：“我觉得截图检查可以有参数，指定目标，不然每次都完整截图解析一次，又慢又消耗token”）：
  - `node bench/shots.mjs --list` 不开窗口列出每一段的状态名（名单在 `src/bench/shots-states.ts`）。`node bench/shots.mjs <目录> --shot <名字、编号或带 * 的模式>[,…] [--scheme light|dark] [--against <上一遍的目录>]` 只启动含有目标的段（和它依赖的段）、只存目标图；只想看一眼时加 `--scheme light`（拍暗色要先走完浅色那一遍）。
  - 看图只看 `--against` 输出里 differs 的行和 `<目录>/changed/` 里“前 | 后”并排的小图，不逐张读整图。varies 那一组是时钟、当场生成的提交哈希这类每次都变的（名单里标着原因），看一眼小图确认只是那一处在变。两个现成的目录用 `node bench/shots-compare.mjs <前> <后>` 比，不开窗口。
  - 整套（7 次启动、每种语言 274 张）只在动了全局的东西（令牌、共用组件、`cn`）或要重做对照目录时拍，拍完同样只看差异。派子会话时写明拍哪些状态，不要写“截图各拍一遍、逐张看”。
  - 拍到了才替换旧图：没启动、作废、中途停下时，没重拍到的旧图和 `index.json` 里的记录原样留着，输出里有一行 `not taken again`。名单里已经没有的旧名字只在一次完整的整套正常跑完时清掉。
  - 截图用 WebView 自己的快照（`selftest_snapshot`），不要用 `screencapture` 或任何要屏幕录制权限的东西，也不要用系统级的鼠标键盘注入（cliclick、AppleScript、CGEvent 之类）。
  - 新的页面状态加进 `src/bench/shots-check.ts` 的同时，按顺序加进 `src/bench/shots-states.ts`，并改 `tests/shots-states.test.ts` 里钉住的每段张数：名单和走法对不上时，走法会停下、单测会失败。
  - 对照的两遍要在同样的条件下拍：只有一块屏时自测窗口是被激活的（行尾的 “…”、焦点环、输入框的光晕会画出来），没接外接鼠标时 diff 右边那条常显的滚动条变成浮层的，这些都会算作差异（2026-12-09 那一遍 274 张里有 12 张只差在这上面）。
- **页面不乱动**（Magpie 的滚动规则，`src/features/scroll`）：会滚动的页面用 `PageView`（`src/components/page.tsx`），列表的行带 `data-scroll-key`，这样点击、打字、数据刷新都不会让读者正在看的那一行移位。`[data-page-view]` 上关掉了浏览器自带的滚动锚定（`overflow-anchor: none`），位置只由 `keeper.ts` 管，不要再加第二套。不要在 `wheel`、`scroll` 这类每帧都来的事件里读布局（`scrollHeight`、`getComputedStyle` 等）：diff 滚动时每帧都在换行，读一次就强制排版一次；`holds.ts` 的做法是每个滚轮手势量一次，并等这一帧画完再量。滚轮路径和外壳里的全局监听由 `node bench/wheel-selftest.mjs <基准样本目录>` 测（在分支页里用滚轮事件滚大 diff，只报告帧时间），基准测不到这条路径；它也是上面说的滚动测试，先问再跑。 `PageView` 的滚动容器用 `overflow-y: scroll`，始终留着那条 8px 的自定义滚动条的位置（轨道透明、不溢出时不画滑块）；不要换回 `scrollbar-gutter: stable`：WebKit 在不溢出时按系统滚动条的宽度留 17px，溢出后只占 8px，内容会宽 9px。 **diff 顶部的文件名是我们自己画的一条固定的栏**（`src/features/diff/TopFileBar.tsx`），不是 `@pierre/diffs` 的吸顶标题：库的标题跟着它那一段内容一起重画，滚动比渲染快时会缺席或错位（负责人 2026-12-08 指出“顶部固定的文件名消失”“又有点闪，又有点残影”）。库的标题因此改成不吸顶（注入的样式盖掉 `position: sticky`，但 `stickyHeaders` 选项留着，库靠它在定位到某一行时给标题留出高度），栏放在 CodeView 的头部插槽里、用 CSS 吸顶且高度为 0。栏里显示哪个文件由滚动位置和库算的条目位置二分得出（`top-file.ts` 的 `fileAtTop`，挂在库自己的滚动回调上，文件变了才更新状态），不看 DOM 里画了什么；下一个文件的标题顶边到达顶边时才换名字，不做把上一个顶走的动画。第一个文件上方不留空（`options.ts` 的 `DIFF_LAYOUT`，`paddingTop: 0`），否则没滚动时标题比栏低 8px。不要把顶部文件名改回靠库的吸顶，也不要在滚动里给这条栏加每帧的工作。
- **弹出来的东西打开之后也不乱动**：对话框一律顶边固定（`src/components/ui/dialog.tsx` 的 `DIALOG_PLACE`，距离是 `src/index.css` 的 `--mp-dialog-top`），不要垂直居中，内容变多只往下长。要等数据的对话框先画和结果同形的占位（`OperationDialog` 的 `readingShape`）。菜单里随异步答案变化的文字要定宽、定高；菜单里有哪些项在打开那一刻定下，开着的时候不增不减（菜单关上就卸载，下次打开重新读）。
  - 合成样本上答案几乎立刻回来，“等待中”的状态在自测里一闪而过，这类毛病就是这样漏掉的。要检查等待中的状态，用 `src/bench/hold-still.ts` 的 `holdPreviews()` 把答案扣住再放行，不要在产品代码里加延迟。
- **弹出层的触发器在鼠标松开时打开和关闭**（菜单的按钮、选择框；Magpie 也是这样）。按下就打开的话，按钮按下时缩小，弹出层按缩小了的按钮定位，松开时跟着挪一下，负责人 2026-12-07 指出过。
  - 做法在 `src/components/ui/press.ts` 的 `OPEN_ON_RELEASE`：鼠标和触控笔的 pointerdown、mousedown 上调 `preventBaseUIHandler()`，让 Base UI 不在按下时打开，由随后的 click 开关。键盘、触摸、右键菜单不变。
  - **占满一行的、或者要给弹出层定位的控件，按下时盒子不动、里面的内容缩**（折叠标题、选择框）：触发器直接用 `mp-press-inside`（规则在 `src/index.css`：底色、边框那一层不缩，直接子元素缩到 0.96，文字朝起始边、图标绕自己的中心），不多包一层。负责人 2026-12-07 的原话：“commands作为一个button整体收缩，这不好幅度太大，应该参考tabs，select，文字收缩，整体不变”，以及“为什么不直接改触发器样式”。只有看得见的底色本身要缩、而定位用的盒子不能缩的（菜单按钮，行尾 “…” 的那颗药丸）才用 `data-press-anchor` 加里面的 `data-press-face`。按内容定宽的普通按钮照旧整体缩小。
  - 新加的选择框照 `src/components/ui/select.tsx`，菜单触发器照 `dropdown-menu.tsx`，不要直接用 Base UI 的触发器。折叠区块一律用 `src/components/ui/collapsible.tsx`（`Collapsible`、`CollapsibleTrigger`、`CollapsiblePanel`；尺寸和位置用参数，不传类名），不要再直接用 Base UI 的折叠触发器。检查在 `src/bench/press-check.tsx`（`ui` 自测里），里面有“按下就开、整体缩放”的对照，用来证明检查抓得到问题。
  - `preventBaseUIHandler()` 的标记会随事件冒泡，触发器外层元素上同一事件的 Base UI 处理也会被跳过。在触发器外面再套 Base UI 组件时要想到这一点。
  - 自测造不出真的 `:active`：它把样式表里的 `:active` 规则搬到元素上来演，真实鼠标按住时的样子要人看。
- **unsafe**：工作区禁止 unsafe，`src-tauri` 改成 deny，只有 `selftest.rs` 里调 WebKit 截图的 `snapshot` 模块用 `#[allow(unsafe_code)]`。新的 unsafe 同样限定在一个模块里并写明理由。
- **代码和注释用英文，文档用中文。** 注释写"为什么"和不明显的约束，不复述代码。
- 给纯逻辑写测试。Rust 测试可以用真实的 git 建临时仓库（见 `diff.rs` 的测试）。

## 不要做

- 不要执行任何 git 写操作（`add`、`commit`、`reset`、`checkout`、`stash` 等），除非任务说明明确要求。
- 不要运行 `pnpm tauri dev`：它不会退出，而且占用固定端口。验证用 `pnpm tauri build --no-bundle` 加自测模式。
- 不要改 `bench/run.mjs` 里的达标线，也不要为了达标缩小样本、挪动计时起点或把某段耗时移到计时之外。不达标就报原始数字，并去找变慢的原因。
- 不要为了通过 lint 关规则或加大范围的忽略。个别误报用带理由的单行 `oxlint-disable-next-line`。项目级只关了一条：`react/incompatible-library`。它是给 React Compiler 用的，会把 `@tanstack/react-virtual` 的 `useVirtualizer` 判为错误，而本项目没有启用 React Compiler；哪天启用了要把它打开。
- 不要把任何人的真实会话记录、仓库路径或其他个人数据写进仓库（包括测试夹具），夹具一律手写合成。
- 不要动任务说明划定范围之外的文件；确实需要时，停下来在汇报里说明。

## 完成的标准

```sh
pnpm check                              # 格式、lint、类型、前端测试、Rust fmt/clippy/测试
pnpm tauri build --no-bundle
node bench/launch.mjs ping
```

三条都通过才算完成。

验证不要一遍遍重复跑。负责人 2026-12-06 的原话是“后续不需要再一遍遍测这些了吧”；下面的具体做法是主会话据此定的，负责人没有逐条确认：

- 改动之后，相关的自测各跑**一遍**。重复跑只用于追一个偶发失败或定位性能差异，查清就停，汇报里写明跑了几遍、为什么。
- 基准、wheel、line-marks 这三个滚动大 diff 的测试默认不跑，见上面“大 diff 的滚动测试默认不跑”。负责人同意跑的时候：跑一遍；没达标、要判断是不是变慢了，再问一次能不能用两个构建交替着比，不要拿单独的一遍下结论（同一个构建在忙的机器上 p95 会在 18 到 22 ms 之间摆动）。
- 其他自测也会在侧屏开窗口：只跑和改动有关的，各一遍。
- 每次运行的原始输出连同时间、负载、对应的构建留在临时目录里并在汇报中列出，主会话读日志验收，不再整套重跑。
- 整套自测现在包括：`ping`、`operations`、`branches`、`ui`、`tools`、`sessions`、`sessions-ui`、`watch`、`commits`、`staging`、`update`（各自的 runner 在 `bench/`），加上截图。`line-marks` 不在其中：它是按行标记的测量，评估按行提交、改 diff 的行渲染或升级 `@pierre/diffs` 时才用，而且属于先问再跑的滚动测试。 截图那一个 runner 自己要启动应用 7 次（每套样本一次），算次数时要算进去；`--only` 可以只拍其中几段（main、states、git-missing 依次依赖，选后面的会带上前面的），`--shot` 只拍点名的状态（见上面“改了界面要截图自己看”），`--language zh-Hans` 拍中文的一遍并报告被截断的元素和残留的英文。
- `watch` 自测里那 30 秒空闲期间，窗口要是从外面得到了焦点（有人点了它或切到它），TanStack 会重取查询，`idleRefreshesNothing` 就失败。这种失败先看结果里的 `idle.focusAt` 和 `watchEvents`：有焦点记录而文件事件是 0，就是这个原因，重跑那一遍。
- 改了界面时先跑截图、自己看过、修完看得见的毛病，再跑那一遍整套自测。做会话页面时是整套跑完才看截图，看出三处毛病后整套又跑了一遍。
- 自测的结论有四种：PASS、FAIL、VOID、INCOMPLETE。VOID 是窗口没被绘制或机器睡过，什么都没法判断（runner 退出码 3，直接启动应用时是 4）；它不算通过也不算失败，条件恢复后重跑那一遍。VOID 之前已经失败的检查仍算 FAIL。`bench/run.mjs` 在产品视图没达标时退出码是 1。
- 只有一块屏幕时不要启动任何自测窗口（包括 `ping`），除非负责人明确说可以：那时窗口会置顶并抢走键盘焦点（下一段说的是应用在单屏时的行为，不是说可以随时这么跑）。`bench/launch.mjs` 在每一次启动前自己查：开着盖且至少两块屏幕在线才启动，查不出来也不启动，这时 runner 打印 `NOT LAUNCHED` 并以退出码 5 结束，不算通过也不算失败。所以自测一律经 runner 或 `node bench/launch.mjs <模式>` 启动，不要直接运行二进制（那样绕过了这道检查）。`GITOOL_SELFTEST_ONE_DISPLAY_OK=1` 只有负责人说了一块屏幕也行时才能设。没启动就交回主会话，不要空等。

自测窗口必须被绘制，被遮挡的窗口拿不到动画帧：MacBook 同时接着别的显示器时，窗口放在自带屏幕上并置顶，不激活应用、不抢键盘焦点；只有一块屏幕时置顶到最前并获得焦点。`GITOOL_SELFTEST_DISPLAY` 可以改选显示器（见 `README.md`），每个自测结果里都带 `display`。页面里的报错通过 `backend.selftestLog` 打到 stderr。

汇报时写清：改了哪些文件、做了什么、哪些没做及原因、跑了哪些验证及结果、需要负责人决定的事。

## 已知未解的问题

- 约 3 MB 以上的超大文件，在加载并上色之后**第一次滚过它**时会有一帧 350 到 500 ms 的卡顿（不是高亮结果落地的那一刻）。原因未找到：把 `@pierre/diffs` 各类的方法都计时后，最长的单次调用只有 45 ms，剩下的时间在样式、布局、绘制或 GC 里。目前的缓解是默认不主动加载超过 1 MB 的文件（`DEFAULT_MAX_FILE_BYTES`），点开才取。
- `@pierre/diffs` 会把单边超过 10 万行的文件直接按纯文本显示（它的 `tokenizeMaxLength`），和上面的大小上限无关。
- 基准对机器状态很敏感：先跑 `GITOOL_SELFTEST=frames`，2 秒内约 120 帧才是 60 Hz（低电量模式下只有约 60 帧，帧时间达标线没有意义）；其他程序占满 CPU 时 p95 会从 18 到 19 ms 升到 21 ms；窗口被别的桌面或全屏应用盖住、显示器熄灭或机器睡眠时，自测会报 VOID，基准会报 "no animation frame"，那一遍作废重跑。正式视图在 60 Hz 下已验收：不设上限 5 遍里 4 遍达标，未达标的那遍系统负载约 14。自测窗口改到自带屏幕（Retina 2x、不在前台）后又测了 3 遍：默认上限 3 遍都达标，不设上限和对照各 2 遍达标，未达标的那遍 p95 是 22 到 23 ms，当时有别的 agent 在同一台机器上干活。
- 2026-12-06 用界面第一段和第二段的构建交替各跑 5 遍基准（负载 4.6 到 10.5）：两个构建的 p95 都在 18 到 22 ms 之间，第一段的构建在默认上限视图上也有 2 遍超线，没有看出第二段变慢。在分支页里用滚轮事件滚同一份大 diff（`bench/wheel-selftest.mjs`），p95 是 18 到 20 ms，只报告、不判定。
- 列表在上方删掉一行后，正在看的那一行偶发移动 4 像素（ui 自测 9 遍里出现 1 遍）。查到的是：当时视图的位置实际由 WebKit 自带的滚动锚定决定，keeper 没有出手；关掉页面视图上的锚定后由 keeper 自己纠正，之后 3 遍没有再出现。4 像素本身没能复现，原因没有完全确定；ui 自测的 `liveRefresh` 报告里带着 keeper 的全部动作，再出现时先看它。
- 前端不能中止后端的补丁流：切换来源后旧的流会跑完，结果被丢弃。
- 基准只测过单栏视图、1280×768。
- 登录 shell 只在启动时问一次。之后改了 shell 配置里的 PATH，或新装了 git/gh，要重启应用，或在设置里手动指定路径。启动时先用上次记住的 PATH（存在本机数据库里），shell 的回答不同才换上并整页重读一次；`tools::settle` 和设置页改路径共用一把写锁，不要绕开它直接 `tools::install`。
- 会话索引：Codex 由别的线程启动的子线程（subagent、guardian_review，本机约占 Codex 记录的 94%）入库但不在查询里出现，以后要显示只需改查询，不用重扫。归不到任何已登记仓库的会话目前没有命令能列出来，所以手动改绑只能从某个仓库的会话列表里发起。Claude Code 的恢复目录取"项目文件夹名与之对应的那个 cwd"，没有用真实的 `claude --resume` 验证过。首次扫描在开发机上约 30 s（读 6.6 GB，CPU 约 5.5 s，限速一半），之后每次约 60 ms。
- 对话框和菜单的位置（2026-12-07）：
  - 只在合成样本、1280×768 的窗口、预览被扣住 450 ms 的情况下检查过。没有测过的：真实仓库上预览要多久、预览在进场动画中途（0.24 秒内）就回来、更大的窗口和外接屏上遮罩的模糊会不会掉帧、“减少动效”打开时的实际表现。
  - 预览回来时仍然会变的：对话框的标题文字；开 PR 的表单底部往下长约 40px（分支名长、说明多时更多），因为占位的行数是按样本估的。
  - 打开菜单时仓库的 PR 还没读到的话，“Open pull request…” 会一直显示到下次打开；点它时预览会说明为什么不能开。
  - 合并冲突的对话框正文顶上多出约 12px 空白（说明为空时仍画了一个空列表），是原有的小毛病，没改。
- 按压、提交记录、按行提交（2026-12-07）：
  - 按压：没有人看过的有真实鼠标按住时的 `:active` 缩放、Tab 移动时的焦点环（"…" 按钮、Commits 行里的标题链接、短哈希、行菜单）、“减少动效”打开时的表现。按住、拖到菜单项上再松开来选的手势没有了。折叠标题和选择框改成“盒子不动、内容缩”之后（2026-12-07）同样只在自测里演过；设置页的折叠和 “Details” 的焦点环改成了显式的写法，没人用 Tab 看过。短页面始终留着滚动条的位置之后，用触控板滑有没有橡皮筋回弹也没人看过。抽屉、对话框的正文和侧栏的仓库列表在滚动条出现时会窄 8px。
  - 提交记录：只在合成样本上看过。列表没有虚拟化，每页 50 条，重取时最多 500 条。只有标题链接和菜单能打开一条提交，不是整行可点。“Copy message” 要先读一次详情。一条提交的 diff 不会自动重载。只有一行标题的提交也显示 “Message” 折叠（为了顶部高度不变）。基线自己的历史那一节标题后面没有数量。
  - 提交记录的列表键在概览每次更新时都重问一次，包括改文件之后（一次 `for-each-ref`，不重取分页）。
  - 没有检出、又没有 “Committed vs base” 标签的分支（没检出的基线本地分支、没有基线的仓库里的分支、和基线没有共同历史的分支）现在直接落在 Commits 标签，以前显示一句 “Not checked out anywhere…”。
  - 按行暂存和提交的核心只被 `cargo test` 和例子程序执行过，页面上还没有入口。没有被任何测试覆盖的：提交在 300 秒时限处被停掉、`git add -N` 留下的条目、SHA-256 的仓库、真实仓库上的耗时。一处改动里有内容相同的行时，显示为已暂存的可能不是点的那一行（内容一样）。一次暂存多个文件时，新版本会短暂写进系统临时目录下自己的文件夹，用完即删。
  - 行标记的测量（`line-marks`，1 遍）：每隔一行标一个、共 3.6 万个标记，开关一次约两帧画完、不重新分词，滚动 p95 关 18 ms、开 19 ms。用的是 `@pierre/diffs` 1.7.2 没写进文档的行装饰钩子（`DiffHunksRenderer.getUnifiedLineDecoration` / `getSplitLineDecoration`），测量代码是给原型打补丁；正式用之前要负责人决定是否锁住这个库的版本。
  - diff 的条目现在带高亮缓存键（`src/features/diff/patch.ts` 的 `highlightKey`），只给 `index` 行两边都是完整对象 id 的文件设（也就是 Uncommitted），键里有两边的 id、路径、模式、块数行数和占位行的文字；别的视图的文件滚出视口再滚回来仍要重新分词。缓存是库自带的最近最少使用缓存，上限 100 个结果，没有另设内存上限。
- 提交界面（2026-12-08）：
  - **应用自己读 diff 时可能写暂存区**（原有的毛病，这时才查出来）：有文件只是 stat 变了、内容没变时，带 `--no-optional-locks` 的 `git diff`、`git diff HEAD` 照样会刷新并写 index（git 2.54.0 上实测），只有 `git status` 遵守这个参数。所以上面“读操作不能写仓库”“不抢 `index.lock`”在这种情况下并不成立。复现：`cargo test -p gitool-core -- --ignored reads_never_write`；`staging` 自测里“只读时没写暂存区”一项因此只报告、不判定。试过给读操作加 `-c diff.autoRefreshIndex=false`（不能加在所有命令上，它会传给 hook）：代价是只改了 stat 的文件要由核心自己滤掉、每次读都重算哈希。怎么修等负责人定。
  - 现在这一版交互（行号格当开关、拖动、窄条）只进过截图那一遍窗口，`staging` 自测里为它写的检查一次都没跑过：负责人 2026-12-08 叫停了那一轮（“这波不用再测试了”），靠的是他自己两个小时的试用。同一轮里没跑的还有 `ui`（含语言切换那一项）、`operations`、`branches`、`commits`。2026-12-08 夜里两块屏幕在线时这几项连同 `staging`、`update` 各跑了一遍，都通过（`staging` 头一遍有两项检查自己写错了，改了检查；见下面“应用内更新”里记的那次偶发）；没跑的是 `tools`、`sessions`、`sessions-ui`、`watch` 和截图里 main 以外的几段。 之后加的文件列表（树形、图标、文件夹和表头的勾）、顶部的文件名栏、一次只读一次列表，同样没有跑过自测；staging 的样本里没有文件夹，折叠和文件夹的勾只有截图流程走得到。
  - 勾或取消一个未跟踪的整文件不再让整份 diff 重读（2026-12-08：Uncommitted 的指纹把“未跟踪”和“已加入暂存区的新文件”记成同一条，`diff.rs`）。代价是刚勾上的新文件在右侧 diff 里仍排在末尾，到下一次重读才回到按路径的位置；Shift 区间因此按屏幕上 diff 的顺序走。左侧列表按路径排序，不受影响。
  - 2026-12-08 按截图里看到的问题又改了四处，改完**没有在窗口里看过**（当时只有一块屏幕在线）：不能暂存的时候（合并、rebase 进行中，有冲突）右侧不画行号格底色和窄条、按了什么也不发，有冲突的文件在列表里显示警告标记、不计入已暂存的数；窄条按行着色（已暂存强调色、未暂存灰色，12px 宽，右边留 2px 细缝），上面不再有对号和减号；暂存内容对不上任何一行的文件在第一行之前有一行说明；diff 第一个文件标题上方的 8px（`@pierre/diffs` 的 CodeView 默认 `paddingTop`）去掉了，`src/features/diff/options.ts` 的 `DIFF_LAYOUT`。没有行可点的文件的占位行和权限行负责人看过截图、确认了。还留着的：文件第一块改动不从第 1 行开始时，“N unmodified lines” 那条横栏会排在权限行和说明行上面（库不允许在它前面插东西）；说明行是一句不换行的长句，窄窗口里会让代码那一栏横向滚动；找不到行装饰钩子时占位行、权限行都不加，只能在左侧列表里整文件勾。拖动中的预览和真的勾上了一个样子，是负责人要的“按下就切换”，不改。默认视图带着行号格的底色、窄条和点击，没有测过滚动性能。
  - 顶部那条固定的文件名栏（2026-12-08）做完没有在窗口里看过，也没有测过滚动性能：栏里的标题是用库的单文件组件对一份去掉了行的文件画出来的，第一次出现时会不会有一瞬间没有样式、切换文件时会不会晚一帧，都要人看。超大文件的 “Load diff” 按钮在栏里也有一份，能点，但栏对读屏隐藏。滚得极快时内容本身仍可能有一帧停在旧位置（库的做法），栏不受影响。
  - “只勾一行”时暂存区里的行序照核心的规则：没选的删除行在前，选中的新增行接在后面（和 `git add -p` 手动编辑一致）。
  - 打勾的耗时（2026-12-08，合成样本 300 个未提交文件，`bench/tick-selftest.mjs`，属于“先问再跑”的窗口测量）：一次打勾核心预览加执行各读一遍，起 20 到 26 个 git 进程；之后列表读两次（控制器自己读一次，文件监听报暂存区变了又读一次，内容相同、页面不重画）；从按下到平息约 0.4 秒，其中约 0.3 秒是在等文件监听的报告。全选 300 个文件核心约 250 ms，1000 个约 640 ms。合成样本上改之前改之后都没有超过 50 ms 的帧间隔，所以它复现不了负责人在真实仓库里看到的主线程卡顿，真实代码的上色更重。之后把那两次列表读取合成了一次（见上面“一次打勾之后列表只读一次”），每次打勾少起约十个 git 进程；报告先于控制器的重读到达时仍会读两次。没做的：核心读列表时按文件缓存（能省的只有十几毫秒，键缺一样就会暂存错内容）。监听范围之外、变了也不会重读的：全局的 git 配置和忽略规则、`.git/info/attributes`、`config.worktree`、`refs/replace/`、子模块自己的 git 目录。
- 多语言（2026-12-08）：
  - 中文截图拍过一遍（2026-12-08，那时提交界面还没翻）：只有会话抽屉里没有标题的会话名被截掉几个像素。之后翻的提交界面、文件列表的切换按钮都没有拍过中文截图；在真窗口里切换语言整页是否都跟着变、diff 里的占位行和文件模式那一行是否跟着变，没人看过（`ui` 的那一项没跑），WKWebView 里的 `navigator.languages` 准不准也没验证。
  - `spacing.ts` 管不到的：`<path/>` 这类标签渲染出中文名字时两边的空格；值的边缘是全角标点时。
  - 翻译的高 effort（2026-12-08 查的，Codex CLI 0.174.0 的源码和帮助）：`scripts/i18n/translate.sh` 里 `-c model_reasoning_effort='"high"'` 的写法是对的，`--ignore-user-config` 不影响它，`high` 在 astra 支持的档位里（low、medium、high、xhigh、max、ultra；默认是 low，所以这个参数不能丢；不支持的档位会被悄悄换成较低的一档）。客户端的输出里没有任何字段回报服务端实际用的档位：不带 `--json` 时开头摘要里的 `reasoning effort` 读的是客户端自己的配置，`--json` 的事件里没有这个值；`reasoning_output_tokens` 为 0 不说明没生效。所以能证明的只到“CLI 照 high 发了请求”。查的过程中一个子会话跑过不带 `--ignore-user-config` 的 `codex debug models`，读到了本机的 Codex 配置（没有写进任何文件），已告知负责人；以后查 Codex 的问题只看 `--help`、文档和源码，不读本机配置。
  - 清点时为确认模型名试跑过一次 Codex，工作目录用了带用户名和项目名的路径，应当当作这两样已经发给了 OpenAI；已告知负责人。
  - 从中文语言环境的终端启动应用、又用 Homebrew 的 git 时，git 的报错是中文，核心识别“需要登录”“推送被拒”的关键词会失效；固定 git 的消息语言（`LANGUAGE=en`）等负责人定。
- 图标（2026-12-07 换成 Nucleo micro）：
  - 换完后基准跑了 2 遍，两遍都以退出码 1 结束：第 1 遍默认上限视图 p95 22 ms，第 2 遍不设上限视图 p95 22 ms，其余视图和对照都是 19 ms，负载约 6，负责人自己开着的一个 gitool 也在运行。和上一个构建没有交替比过，所以没有结论。diff 相关的改动只有 `DiffStatus` 里“加载中”和“没有改动”两个图标，有文件显示出来后它们就不在页面里了。
  - 没有在应用里看过的：草稿 PR 的标记（操作样本里没有草稿 PR）、diff 加载时的转圈。它们只在图标总览图里看过。
  - `chat-bot` 在 12px 下偏糊，`id-badge` 在 14px 下和它有点像；`circle-info`、`gear`、`folder-open` 是实心的，比原来重。
- 焦点、⌘↩、首行计数（2026-12-08）：`staging` 自测里为 ⌘↩ 和首行计数加的检查跑过、通过了；焦点的样子自测看不到。要人看的：文本框聚焦时两种配色下的样子；现在会画出来的那些焦点环（两行的链接下沿会压到下一行约 2px、对话框里折叠标题的环离裁剪边只剩 1px、侧栏和文件列表里画在里面的环会不会被高亮层盖住）；按 Escape 关掉对话框或抽屉后焦点回到原来的按钮或链接，那里现在会出现环；真实键盘上的 ⌘↩、输入法组字时按 ⌘↩；设置页的折叠外扩之后展开收起的动画。
- 发布（2026-12-08）：
  - workflow 在 GitHub 上跑过一次（2026-12-08 夜，提交 `71d7a85`，发布了 v0.1.0）：三个 job 都通过，macOS 构建约 11 分半，整个运行约 12 分钟。发布后从外面核对过：tag 指向那个提交；公开的 `releases/latest/download/latest.json` 写的是 0.1.0；不登录能下载更新包和 dmg；更新包的签名用配置里的公钥验得过、签名里记的版本是 0.1.0。没走过的：“Re-run failed jobs”、有上一个 tag 时的发布说明、跳过（版本已发布）的那条路在 GitHub 上的表现。
  - 打包出来的 `.app`（带 hardened runtime、最低系统 14.0、跑在 bundle 里）2026-12-08 经 runner 过了一遍 `ping`，能启动；那个包是界面改动之前打的。本机带打包的构建只跑过一遍（增量，73 秒），签名、Info.plist、dmg 的内容检查过。
  - 负责人 2026-12-09 用浏览器下载了 v0.1.0 的 dmg（macOS 27.2.1）：第一次打开被拦，“隐私与安全性”里出现“仍要打开”，没有出现“已损坏”。他点了之后弹出的是 Touch ID 的框，选了 “Use Password”，密码系统验过了（coreautha 的日志里两次 `Passcode verification request did finish: 1`）但对话框不结束，只好取消，之后这个包每次启动都卡住：进程停在 `_dyld_start`、一条指令都没执行，syspolicyd 的日志停在 `waiting on another evaluation`。这个状态是按路径记的：去掉 `com.apple.quarantine` 之后直接运行同一路径仍然卡，换一个路径的副本经 runner 跑 `ping` 通过，所以发布出来的二进制本身能启动。卡住的是系统的批准流程，不是我们的代码。去掉隔离标记、再由负责人运行 `sudo killall syspolicyd` 之后，已装的包 `ping` 通过，双击也打开了。只有这一台机器、这一个系统版本的观察：直接用 Touch ID 批准、没有 Touch ID 的机器、别的系统版本上“仍要打开”是否正常都不知道，重启电脑是否同样能解开也没试。README 的“第一次打开”因此改成先去掉下载标记再打开，“仍要打开”作为另一条路并写了这次的情况。发布页的说明从此在改动列表后面带一节安装步骤（`scripts/release/version.ts` 的 `INSTALL_STEPS`，文字只写在这一处；负责人 2026-12-09 同意的），应用内更新对话框显示的 `latest.json` 的说明不带这一节（`changesOnly` 在 `## Installing` 那一行切开，切在写 `latest.json` 的函数里）；带着这一节的 workflow 还没有在 GitHub 上跑过。
  - 先后推了两个新版本号、前一个还没开始构建时，前一个不会发布（并发组只留一个排队的运行）。
  - 应用内更新（2026-12-08 做完，只在自测的演练里走过）：
    - 没有验证的：应用自己从 GitHub 下载、真的安装并重启、更新后第一次打开时 Gatekeeper 的表现、隐私授权会不会重问。v0.1.0 已经带着更新能力发布了，这些要等发了第二个版本、在装着 0.1.0 的真机上才知道。窗口里没走过的：操作进行中拒绝重启、开着别的对话框时要按两次、点版本号复制、“未配置”和“不在应用包内”两句状态。
    - **插件有一条关不掉的退路**：替换应用包失败时，它在 macOS 上会改用带管理员权限的 AppleScript 再试（弹密码框）。我们用 `can_replace` 在前面拦（被转移、只读卷、`access` 不可写、真的建一个探测目录），拦不住的有 App Management 权限、immutable 标志、检查和替换之间的竞争。要彻底去掉得给插件打补丁或向上游提，等负责人定。
    - 签名的私钥在构建那一步的环境里，构建时运行的依赖（vite 插件、cargo 构建脚本）都读得到。
    - 换密钥没有自动化：换了之后每个人要手动装一次新版；私钥或密码丢了也是。
    - 侧栏的“Update”药丸从发现新版本一直显示到安装中，下载失败但知道版本、或这个副本换不了自己时也显示（点开对话框说明怎么办）。
    - `update` 自测里“位置不动”那一项是从卡片左上角量按钮和状态行的，看不出整页有没有移动。
    - 2026-12-08 那一轮 `staging` 自测头一遍挂了 `firstFileTitleIsAtTheTopUnscrolled`（量的那一刻第一个文件的标题还没画出来），第二遍过了，原因没查到；那一轮页面根组件多挂了更新对话框和一个订阅。再出现时先看是不是量早了。2026-12-09 又出现一次（两遍里的头一遍，报告里标题缺失，也就是量早了），第二遍过了；出现了两次之后这一项改成先等标题画出来（最多 5 秒）、再过两帧才量，判定没有放宽；改完的那一遍等了 51 ms，说明以前就是量早了。
- 操作（拉取、推送、合并、开 PR）：
  - 没有被任何测试执行过的：真的推送、真的 `gh pr create`、解析真的 `gh pr list` 输出（字段取自 `--help`，假 gh 和解析代码出自同一个作者）、真的凭证失败时的提示（关键词按 git 和 ssh 的常见输出写的）、在真实的联网步骤上点取消。第一次要在可以丢弃的仓库上试。
  - 保留更改并拉取（2026-12-08）：operations 自测里为它加的检查跑过、通过了（含已暂存内容带警告的那一项），截图里的那几张没拍；git 的行为只在 2.54.0 上试过（2.38 到 2.53 没试）；没试过的还有 `submodule.recurse=true`、`core.fileMode=false`、Git LFS、真实仓库上预测要多久。第一次要在可以丢弃的仓库上用。核心给的说明、不提供的原因、三种结局的话都是英文。
  - 合并不能取消，运行中对话框也不能关。hook 挂住时，对话框会停在那里直到 300 秒的时限。
  - 钥匙串、1Password、pinentry 这类图形授权窗口仍然可能弹出，最多等到时限。
  - “已合并”的局限：快进合并、而本机没有这个分支的 reflog 时（过期了，或分支是取来的）显示未合并；从别的分支的 tip 新建的分支，在那个分支经合并提交进了基线之后会显示已合并；PR 只查最近 200 个。400 个分支都是快进合入时，这项判断让总览多花约 70 ms。
  - 跟随本地分支的分支，第一次推送后改为跟随远端的同名分支，原来的跟随关系就没有了。
  - 行菜单打开时一次取回几个操作的预览，要多久没有测过。
  - `operations` 自测的 `rightClickMenuKeepsItsEdgesWhenTheAnswersCome` 偶发失败过一次（2026-12-09，单屏，两遍里的头一遍）：右键菜单打开的那一刻预览的答案已经到了，检查没等到“Checking…”的状态；菜单的边缘前后完全一样，没有移动，所以是检查没赶上、不是菜单动了。再出现时先看报告里等到了几个 “Checking…”。
  - TanStack Query 的 `invalidateQueries` 在这个查询的第一次读取还没结束时不会再读一遍，刚做完操作的状态因此可能显示不出来；`src/features/operations/queries.ts` 的 `readOverviewAgain` 先等正在进行的读取结束再重读，别处遇到同样情况照这样做。
- 会话页面：
  - “Open session”（和点会话名）没有被任何测试真的打开过，三种去向都是：`claude://` 和 `codex://` 的链接在本机能不能打开那条会话、没有应用认这个链接时的判断（`open` 的 stderr 里有 `-10814`，依据只有文档那条示例）、其他失败时 `open` 的原话，都要负责人亲手点才知道。在 Desktop 里删除了的会话、Desktop 记录还在而 transcript 已经没了的会话仍然显示这一项，点了会怎样没试过。
  - 开终端（2026-12-07）：写脚本加 `open -a` 这一步从没被执行过，各个终端真的运行脚本的效果没人试过。Warp 在脚本所在的目录开会话，`claude` 退出后提示符停在那个临时目录里；它的 issue #9020（`.command` 在编辑器里打开而不运行）仍是 open，本机的版本晚于修复。iTerm2、Ghostty 会先弹自己的确认框，只在源码里读到。只看 `/Applications` 和系统自带的位置，不看 `~/Applications`，不认 Warp Preview；kitty、WezTerm、Alacritty 需要另一套启动方式，没做。`$SHELL` 是 nushell 这类非 POSIX shell 时恢复命令跑不起来。没运行的脚本留到下次打开、超过 1 小时才清。备选办法（Warp 的 Tab Config）要往 `~/.warp/tab_configs` 写文件，得负责人同意。
  - `sessions-ui` 自测和截图里“没有应用认这个链接”的失败文案是照 `opener.rs` 抄的一份（`sessions-ui-check.ts`、`shots-check.ts`），不是核心产生的；改核心的文案时两处要一起改。
  - 记录已删的会话上 “Open session” 置灰但文字不变（“Open folder” 置灰时换了文字）。状态胶囊在窗口底部居中，会盖住会话抽屉底部的 “All sessions of …” 按钮，是原有的布局。
  - 一个仓库的完整会话列表一次用 JSON 传回，2,000 条约 1.5 MB（合成样本上首屏 77 ms），列表开着时每次扫描结束都会重取。变慢时改成按组取或传原始字节。
  - 打开目录时，一组已知的包扩展名（`.app`、`.xcodeproj` 等）和带 `Contents/Info.plist` 的目录改成在 Finder 里选中；不在这个名单里的包仍会被 `open` 交给对应的应用。
  - 没有人见过的：真的在 Finder 里打开目录、“Choose…” 选择器、扫描进行中的进度（样本扫描只要 2 到 3 ms）。2,000 条列表只测了首屏时间和 DOM 大小，滚动的帧时间没有测。
- 分支页顶部改版（2026-12-09）：
  - 只能人来看、还没人看过的：大备注框聚焦时的样子；真键盘上的 ⌘↩，输入法组字中按 Enter、Escape；真把窗口拉窄或侧栏展开时 Info 叠成一栏的样子（截图里那张窄的是把面板限制到 620px 拍的，标签栏下面的线因此只画到 620px，真窗口不会）。
  - 窗口里没走过的：长到要滚动的 Sessions 标签页（分支页里的虚拟列表和滚动胶囊）；会话数读到之前标签上不显示数字的那一刻；停在 Sessions 或 Info 上按“重新读取”（它重取概览、提交和 PR，不重取会话列表，会话列表跟着扫描更新）。
  - 分支列表里“不在任何分支上的检出”那几行去掉了行首的文件夹图标，名字和上面的分支名在同一条线上；负责人没有专门看过这一处。
  - 截图流程里 states 那一段的旧图编号和 main 的新编号有重号（文件名不同，不互相覆盖）；`216-staging-detached-info` 是旧版式，以 `29-detail-info-detached` 为准，下次整套重拍时会对上。
- 提交记录的显示（2026-12-09，第一段）：
  - 窗口里跑过一轮（只有一块屏）：`commits` 自测 54 项通过；读不完的说明等了约 3 秒后改成纯文本，其间最长的帧间隔 18 ms。只在合成样本上看过。
  - 没人看过的：Tab 走到头像和说明里的链接时的焦点；说明还没读完时的骨架；真实仓库里长说明的样子；中文界面下只拍了新加的三个状态。
  - 列表行里人物卡片中的复制按钮键盘到不了（悬停卡片的老问题）；详情头部每个人是按钮，键盘能复制邮箱。
  - 16px 的头像里汉字首字很难认；等接上 GitHub 的头像之后再定要不要放大。
  - 硬换行的几行会合成一段，这是 Markdown 的标准规则；本来就想一行一句、中间没有空行的说明因此会连成一段。负责人 2026-12-09 知道这个代价，选了保留标准规则（多数提交说明是按 72 字硬换行的，连起来才随窗口宽度重排），不要改成“单个换行就断行”。
  - 说明区有最大高度，超出的在框里滚动。展开后的标题来自列表数据，超过 300 字符会被截断（完整的在 “Copy message” 里）。trailer 块里 `#` 开头的行 git 自己就丢掉了，页面上不显示。co-author 最多列 20 个，其余 trailer 最多 50 条。
  - 列表的 git 输出每 51 条提交从约 12 KB 涨到约 16.5 KB，第一页的耗时没有量出差别（约 4.6 ms）。
- 提交记录的头像（2026-12-09，第二段）：
  - 窗口里跑过一轮（只有一块屏）：`commits` 自测 68 项通过（先画本地的脸、再换成图片；一屏的人合成一次去问；页面没有从外部加载任何东西；假 gh 只收到仓库名和提交 id）；提交那一段的截图里只有脸从首字母换成了图片，行高和盒子没变。自测和截图里的头像是核心自己画的合成图，深色下比首字母的脸亮不少，真头像是什么样只有真仓库上看得到。卡片里的 `@login` 是浅灰色，偏淡。
  - **没有对着真的 GitHub 跑过**，查询是照文档写的（`Commit.authors`、`GitActor.user`、`User.avatarUrl`），假 gh 和解析代码出自同一个作者。第一次在真仓库上要看的：`gh api graphql --hostname=github.com --method=POST --input=-` 是否把 JSON 原样发出去；GraphQL 出错时 gh 是否仍把回答打在 stdout、没登录时退出码是不是 4；`authors` 里是否真的有 `Co-authored-by` 的人、邮箱是不是提交里写的样子；`avatarUrl` 的主机是不是 `avatars.githubusercontent.com`（文档里没有写主机名，换了主机的话所有人都只剩首字母）；`noreply@anthropic.com` 对不对得上某个账号（机器人账号不是 `User`，很可能仍是本地的标志）；私有仓库和强制 SSO 的组织；大仓库上的限流；WKWebView 里图片能否加载、来源页是否真的不带；从列表出来到头像出现要多久。
  - 缓存文件由两个进程同时写（开发构建和装着的发布版）只测过同一进程里的两个实例；断电没有实测。
  - 页面每个邮箱只带最先挂载的那张脸的提交给核心（查询按邮箱去重），那个提交没推送时靠“去远端最新 2000 个提交里找”兜底。
  - 头像的查询挂在仓库的键下面，改工具路径、环境变化时会整片重取一次；核心从缓存回答，新鲜的不起 gh。
- 内容安全策略（2026-12-09）：
  - 整套自测带着策略各跑了一遍（两块屏，窗口不激活），11 项都通过，每一项违反 0 次、IPC 没有退回；浅色的截图流程走了一遍（140 张），违反 0 次。没有测滚动性能。
  - worker 的策略（2026-12-09，同一天补上的）：拒绝确实出自那份 header，不是页面的策略。关掉它构建一次、跑了一遍 `ping`：worker 里 `eval`、`new Function`、取自己的脚本三样都放行了，带着时都被拒（那一遍 `ping` 也如预期判了 FAIL）。带着策略的最终构建上 `ping` 通过；`branches`、`commits`、`staging`、`ui` 在加注释之前的同一份页面代码上各过了一遍，其余自测没有在“窗口由代码建”之后跑过。**还留着的缺口**：这台机器（macOS 27.2）的 WebKit 不把 worker 里的违反交给脚本，也不报给页面，`ReportingObserver` 同样收不到；所以真的 worker 出了违反，自测只能从它弄坏的东西看出来（`branches` 的上色、`commits` 的 Markdown）。`ping` 里有一个探针证明我们自己的监听和通道是好的；判定只在“探针到了页面而真事件一条没有”时放行，并在 `[policy]` 那一行写明。原因没查到，WebKit 的源码读起来是会派发的。
  - 开发模式没有策略（见上面的规矩）。给 Vite 的开发服务器加 header 的做法有一份草稿，从没运行过；负责人 2026-12-09 答“按建议来”，先不加。
  - 只有源码依据、没有用一次故意失败的运行证实的：`style-src` 的 `'unsafe-inline'` 确实去不掉；IPC 走哪条路的判别法（看请求头里有没有 `Tauri-Invoke-Key`）。
  - `ping` 里的对照证明了违反被记录、是强制执行的、那张图立刻失败，但“请求没有发出去”没有被直接证明：这个 WebKit 不给 `tauri://` 的资源记 resource timing，所以“没有条目”这一项在这里不可能失败。
  - 头像域名在策略下没有真的加载过（自测里是 `data:` 的合成图）；头像地址要是重定向到别的主机会被拦，那时留着本地画法。
  - 判定在 runner 一侧：不经 runner 直接运行二进制时，有违反也照样以 0 退出。
  - Tauri 给每个脚本文件算一个哈希加进 `script-src`，实际发出的 header 约 27 KB（五百多个哈希），只有 HTML 的响应带。可以用 Tauri 标着 dangerous 的选项关掉，没关。
- 核心在 Linux 上（2026-12-09）：
  - 那台 Linux 服务器上 441 项通过、0 项失败（另有 4 项只在 macOS 上编译：两项真的运行恢复脚本，两项是“应用包能不能被替换”，后两项本身只是路径和权限的逻辑，在 Linux 上不跑是个代价）。ts-rs 生成的类型文件和本机的逐字节相同。没有做的：例子程序在 Linux 上只编译、没运行；没试 musl 的静态构建和别的发行版；没用非 root 身份跑；没在大仓库上试。
  - **`merge-tree -X` 要 git 2.43**：仓库配置了 `diff.algorithm` 时，“保留更改并拉取”的预测给 `merge-tree` 传 `-Xdiff-algorithm=…`，git 2.38 到 2.42 不认这个参数（macOS 自带的 git 常在这个区间）。这时照旧不提供这个选项，原因现在如实说（这个仓库设了 `diff.algorithm`，带着它预测要 git 2.43，现在的 git 是几；版本读不到时另有一句）。只查了发行说明、用假 git 模拟过，没有在真的 2.38 到 2.42 上跑过。
  - Linux 上的文件监听只跑过核心的测试（22 项都过）。读代码看出来、没有测过的：大仓库逐目录登记要多久、会不会撞 `max_user_watches`；队列溢出时只来一个不带路径的事件，会当成所有仓库都丢了事件、整体刷新一次；新建的目录在登记上之前里面发生的事可能漏掉。
  - Linux 上没设 `$SHELL` 时默认的 `/bin/zsh` 多半不存在；默认的扫描根里有 macOS 上 Desktop 的那个目录（在 Linux 上不存在，无害）；终端在 Linux 上先报的是“没装”而不是“不支持”（探测不到任何终端，走不到 `launch` 的拒绝）。这几样等做助手时一起定。
- 一台机器的核心（2026-12-09，分两轮做完：核心里的 `Machine`、外壳换上它；再把只碰库的命令、按路径的读、`tools_info` 和 `ping` 搬进三个面）：
  - 两轮的验证各一遍都通过：`pnpm check`，构建，核心在那台 Linux 服务器上的测试（第二轮 468 项）和 clippy；自测第一轮跑了 `ping`、`staging`、`tools`、`watch`、`update`、`operations`、`sessions`，第二轮跑了 `ping`、`branches`、`commits`、`sessions`、`sessions-ui`、`ui`、`operations`、`staging`、`tools`（窗口在自带屏幕、不激活）。第二轮之后没跑的是 `watch` 和 `update`（那一轮没动它们走的路）。60 个命令的名字、页面传的参数、同步还是异步，以及生成的类型文件、英文输出都没变。没有测滚动性能，没有拍截图。
  - 时序变了的地方（持锁的范围和锁序没变）：环境线程在 `Machine::start` 里起，比以前早一点；进闸门、增删和归档仓库之后同步监听名单、改工具路径之后的重读、操作的查路径和执行、会话的计数和列表，都从异步线程或分开的几个任务合进了同一个阻塞任务；`operation_run` 登记“可取消”也在阻塞任务里，所以任务被调度之前到的取消会晚一小段才起作用；`session_open` 分两次持锁（先读去向、再读终端的选择）；会话用到的 home 在 `Machine::start` 时取一次，不再每次请求都取。
  - 只有源码依据、窗口里没走过的：有操作在跑时重启答“忙”；安装失败之后重开监听；拒绝同一进程里第二个问登录 shell 的 `Machine`（只测了那个标记）；按路径的读给出的错误文字和以前逐字相同（两边是同一个 `to_string()`，没有逐条比）。`set_tool_path` 在同一进程里做不了单测（会把环境装进进程级的全局量），只靠 `tools` 自测。
  - 页面要是在 `manage(machine)` 之前就调到命令会 panic；第二轮起所有命令都是这样（`ping`、`tools_info` 和按路径的读以前不依赖托管的状态）。窗口仍然先于它建（`create_windows` 是 `setup` 的第一句）。读源码看，IPC 在主线程上收，而 `setup` 运行期间占着主线程，多半到不了；没见过，也没有证明。
  - 本机的按路径的读仍然接受任意文件夹（和以前的命令一样）；交给远端的是 `Served`，按（仓库 id，检出的 key）寻址。
- 协议和助手（远端仓库的第四步，2026-12-09 到 12-10，分 A、B 两轮）：
  - A 轮（核心的准备）：`Served` 和按 key 找检出、通用的碰库口子收成三个方法、协议要传的 60 个回答类型加了 `Deserialize`（只动了 derive，生成的类型文件和 JSON 一字不变）。验证各一遍都通过：`pnpm check`、构建、`ping`、`ui`、`sessions-ui`、`update` 四项自测、核心在那台 Linux 服务器上的测试（472 项）和 clippy。
  - B 轮（协议和助手）：`remote` 模块约 3,200 行、测试约 2,100 行，那时是 35 种请求。验证：`pnpm check` 通过（头一遍有一项测试自己的毛病，见下）；应用的构建通过，它不会顺带构建助手；核心在那台 Linux 服务器上的测试（494 项，加子进程测试 6 项）和 clippy 通过；本机的 release 助手过了子进程测试 5 项；`ping` 通过。本机应用这一轮没有改，别的自测没有在这个构建上跑过。
  - Linux 的静态助手（musl，本机用 zig 交叉编译，约 4.6 MB）在那台 Linux 服务器上跑过了（2026-12-10，第四步那一版）：确认是静态的，`version` 正常，子进程测试 6 项通过；把路径指向不存在的文件时 6 项全部失败（对照）。临时目录跑完已删，没有残留进程。macOS 的 release 助手约 4.0 MB，最低系统 11.0。第五步的版本（约 4.9 MB）同样跑过：两组进程测试 11 项加 6 项通过，对照全部失败。
  - **发布的助手里会带着构建机器的路径**：两个产物里各有二十几处带用户目录的字符串，全是依赖的 panic 位置（cargo registry 下的路径）。发布里带上助手之前（第九步）要去掉（路径重映射）。
  - 只有源码依据、没有被任何测试执行过的：10 秒的握手看门狗；`Machine` 起不来时的退出码；回答时 panic 被接住后回 `internal`；单块超过 256 MiB 时拒绝；**助手不在离线模式时问登录 shell 那条路**（所有测试都是离线的，第一次真的执行是在真机上）；客户端连接没有时限；写端断了而读端还阻塞时要等 stdin 结束才退出；macOS 上接管标准输入输出（Linux 上有 `/proc` 的检查）。真的 ssh 一次没碰过：远端 shell 配置文件往前面打字的情况只用合成的杂质测过。
  - 只有补丁流真的停得下来；别的读被取消后照样跑完，只是不要回答，占着一个 worker（靠在途 32 个的上限兜底）。同一份数据同一时刻只有一个助手进程用：多个客户端经常驻进程共用它；在标准输入输出上服务一个客户端的 `serve` 和常驻进程互斥。
  - B 轮头一遍 `pnpm check` 失败过一项：放开数据目录的锁之后立刻再加锁没拿到。推断是别的测试线程起子进程的那一瞬间带走了锁文件的描述符，没有证实；测试改成等它空出来，判定没有放宽。两条“流被额度挡住”的测试原来靠“一段时间没来帧”判断，改成了数满字节再确认。
  - **核心的 `serde_json` 开了 `float_roundtrip`**（读回来的小数和写出去的逐位相同；不开的话计时字段的最后一位可能变）。feature 在整个工作区合并，所以应用的二进制也带着它：解析小数慢一些、更准，输出不变。会话扫描跳过不认识的字段时不解析数字，推断不受影响；**没有量过首次扫描的时间**，哪天觉得扫描变慢先看这里（`examples/sessions.rs scan`）。
  - “写出去、读回来、再写出去不变”的测试用的是合成仓库上真实的回答加手列的枚举取值。没有经过往返的形状：有手动绑定的会话、带图片的头像、非空的 PR、`HiddenChange`、扫描进行中的进度、有冲突的状态条目、Desktop 和 Codex 起的会话。
  - 时序（A 轮）：`terminal_info` 先读选择、放开锁，再探测装了哪些终端（以前是持着锁探测）；`terminal_set` 分两次持锁（写、读）。
  - 检出的 key 逐字匹配：worktree 被移动或 `repair` 之后旧 key 被拒，要重读概览；每个按检出的读多起一次 `git worktree list`，没有量过。
  - 页面一侧还没有任何远端的东西；到做界面那一步（第六步）最要当心的是仓库 id 和会话 key 是每台机器各自的，路由错了就是拿远端的 id 操作本机的仓库。
- 常驻和多客户端（远端仓库的第五步，2026-12-10 起；方案在 `docs/requirements.md`）：
  - A 轮（都在进程内，还没有真的常驻进程）做完：管连接的部分（`remote/daemon.rs`）、全机共用的许可、让位和上限、道别（`goodbye` 带原因）、`shutdown` 请求、“记录变了”的主题、数据目录的检查、不 panic 的日志。验证各一遍：`pnpm check` 通过（最终那一遍；前两遍一遍挂在 README 的格式上，一遍之后又改了代码）；核心在那台 Linux 服务器上的测试（510 项加子进程测试 6 项）和 clippy 通过；两边跑完都没有残留的助手进程。这一轮没有开窗口、没有构建应用。
  - 请求现在是 36 种、主题 3 个，协议版本仍是 1；形状指纹变了（全是加法，另外事件的形状这一次才纳入指纹）。第四步留下的两处一起改了：数据目录别人能进时拒绝；服务端先清额度再发终结消息。
  - 测试强度有限的：写队列按字节的上限没有测试；“属主是别人时拒绝”只在以 root 跑的服务器上测到；“同一个 id 用完立刻重用”只是回归守卫，没有证明它抓得到旧的先后；退出码 78 没有在进程一级断言；各项时限和上限的真值（握手 30 秒、8 条连接、让位前 2 分钟、空闲 20 秒、写超时 60 秒）没在测试里跑过，测试用的是缩小的值。
  - **有三项测试的余量只有 300 到 400 ms**（让位之前先被拒、空闲自退、握手超时后再连）：机器忙时可能偶发失败，再出现时先看这里。
  - B 轮（真的进程）做完：`daemon`、`connect`、`stop` 三个子命令，日志文件和轮转，socket 和 pid 文件，Linux 上验对端用户，等许可的请求能放手。验证：`pnpm check` 通过（最终那一遍；前两遍之后各改过代码）；应用的构建和 `ping` 通过（本机应用没有改）；核心在那台 Linux 服务器上通过（518 项，真起常驻进程的 11 项，`serve` 的 6 项；头一遍编译失败，是测试文件里一行只在 Linux 上编译的代码少了引用）；本机编的两种 release 助手各过了两组进程测试，静态的那个是放到服务器的临时目录里跑的，对照全部失败。**两台机器上跑完都没有残留的助手进程**，服务器上的临时目录已删。协议这一轮没动。
  - 常驻进程的环境比方案多带两个变量：`GITOOL_SELFTEST` 有就照传（离线模式靠它）；离线时还传测试用的 `GITOOL_HELPER_IDLE_EXIT_MS`（缩短空闲自退，非离线时不读）。
  - 退出码：`connect` 拉不起来或等不到时是 69，常驻进程以 78 拒绝（数据目录不安全、socket 路径过长、位置被别的东西占着）时照传 78；`stop` 在没有助手在跑时是 0，助手不答或答了之后 10 秒内没走是 75（什么都不对它做），被拒是 69。
  - 已知的边角：客户端不读数据时，请它走要等到写超时（60 秒）才生效；常驻进程退出时最多等 6 秒，到时照样退出，那个客户端看到的是没有道别的“连接没了”。被请走的连接在有慢请求正在跑时也可能收不到道别（客户端最多等 2 秒）。
  - 还没定、留到做应用一侧和安装时再定的三处：8 条连接都在用、又没有 2 分钟以上没动静的那条时，`stop` 自己也连不进去（被拒，69），忙的助手停不下来；常驻进程中途死掉时 `connect` 以 0 退出；助手已经持锁但还没开始听的那一瞬间，`stop` 会说“没有助手在跑”并以 0 结束。卡死（活着、拿着锁、不回答）的常驻进程现在没有办法从应用里恢复。
  - 只有源码依据、没有被测试执行过的：**不在离线模式的常驻进程一次没跑过**（会问登录 shell、不会空闲自退）；锁被一个正在退出的助手占着时 `connect` 重新拉起的那条路；真的常驻进程轮转日志之后标准输出跟到新文件；退出时 6 秒的上限（没有“卡住的客户端”的进程级测试）；Linux 上关掉别的用户的连接（服务器上是 root 在跑）；macOS 上常驻进程的描述符和环境（Linux 上有 `/proc` 的检查）；等许可时“正在道别”这个条件没有被单独证明。**macOS 上从 ssh 会话里起的常驻进程在会话结束之后活不活、隐私授权和钥匙串怎么算，都没有验证过**，要在 Mac mini 上试（要负责人同意）。
  - 进日志文件的不只是我们自己写的行：panic 的文字和继承了标准错误的子进程的输出也会进去，不受“不记路径”管；核心里子进程的标准错误读下来都是管道、空设备或被收走的，没有逐个核实。启动被拒时的原因写在标准错误里（由 `connect` 转出来），里面带着数据目录的路径，不进日志文件。
- 应用连别的机器（远端仓库的第六步，2026-12-10 起）：
  - A 轮（连接和命令，页面不变）做完：ssh 的命令行、机器的名单、连接的状态机和重连、页面能问的 31 种请求、外壳的 9 个命令。验证各一遍都通过：`pnpm check`（最终那一遍；前两遍之后各加过东西）；核心在那台 Linux 服务器上的测试（557 项，另有真起助手的几组）和 clippy；应用构建；`ping`（多了一项：机器的名单是空的）。协议没动，形状指纹不变。两台机器上跑完都没有残留的助手和 ssh 进程。没有测滚动性能，没有拍截图。
  - **真的 ssh 一次都没运行过**：起 ssh、那组选项的实际效果、按 ssh 的英文原话和退出码归类（主机密钥、登录失败、助手不在），都只在单测里用合成的数据测过。和负责人的 ssh 配置合不合（复用的主连接、配置里的 `RemoteCommand` 和端口转发、跳板）要到真机试用才知道。
  - **外壳的 `machines.rs` 除了 `machine_list` 都没被任何运行执行过**（其余 8 个命令、自测用的 `HelperConnector` 起进程那条路、退出时的收尾、窗口获得焦点时通知各台机器），要到做界面那一轮的自测才第一次跑。
  - 引号的测试在本机跑过 sh、bash、zsh、csh、tcsh，服务器上是 sh、bash；fish 两台机器上都没有，一次没测到。远端登录 shell 不是这几种（比如 nushell）时单引号可能失效，会被报成“助手不在”。
  - 家目录下的助手路径是相对路径（`./…`），靠的是 sshd 在家目录里执行命令；远端 shell 的启动文件要是 `cd` 走了就找不到助手。默认目录是暂定的，做安装那一步一起定。
  - ssh 继承应用进程的环境，只另外换上登录 shell 的 PATH。在 shell 配置里设 `SSH_AUTH_SOCK` 的人（比如 1Password 的 agent）从 Finder 启动应用时 ssh 拿不到它，会报登录失败；在 ssh 配置里写 `IdentityAgent` 的不受影响。负责人这台 Mac 上 shell 里的和系统给应用的是同一个（2026-12-10 查的，只比了是不是同一个、没有读配置），所以没有改。
  - 应用一启动就连名单里的机器；用每次都要人点确认的密钥 agent 时会一启动就弹框（负责人知道，选的是启动时连）。
  - 连接没有请求级的时限：半死的连接要等心跳（60 秒一次、限 15 秒）才被收掉，这期间读一直转圈。时间来自远端的时钟，两边时钟不一致时相对时间不准。
  - 名单里读不出的条目在下一次改名单时被丢掉；比现在更新的版本写的名单拒绝修改，这时的说明还是核心的英文句子，做界面时改成原因代码。两台机器连到同一个助手时，后连上的那台不自动重试。
  - `bindSession` 在真助手上只走到核心拒绝为止（合成的机器上没有会话）。
- 截图工具、单屏和锁屏（2026-12-09）：
  - 指定目标的拍摄在窗口里验证过一轮（只有一块屏）：`--shot` 拍的设置页三张、`git-missing` 一张和整套里的同名图逐像素相同（只被依赖的段只做交接，结果等价），同样的目标拍两次逐字节相同，不带新参数的 `--only main` 文件名和张数不变。实测：只拍一张约 5 秒，设置页那三张 27 秒，`--only main` 57 秒，整套约 195 秒；时间花在走到目标之前的步骤和每张拍前的等待上（约 0.27 秒一张），拍照本身约 50 ms 一张。
  - 没在窗口里验证的：中途没启动、作废时的收尾（只有单测和不开窗口的注入）；`--shot` 加 `--language zh-Hans`；整套正常跑完时清掉旧名字。小毛病：输出里 “1 pictures” 单复数不对；没有差异时不生成 `changed/`。
  - 名单里 17 个状态标着“每次都变”（会话和 fetch 的绝对时间、扫描耗时、commits 和 staging 那两段当场生成的提交哈希、状态胶囊淡出的时机、两组会话时间相同时的先后）。把样本做成确定的（commits 样本固定提交时间、sessions 样本固定 mtime、FETCH_HEAD 固定 mtime）能去掉其中 12 个，但这些样本还被 `commits`、`sessions`、`sessions-ui`、`operations`、`staging` 自测用着，改了要各重跑一遍，没做。
  - 只有一块屏时自测窗口是被激活的，和两块屏时不一样：同一个构建拍两遍，浅色下有 2 张图只差在焦点画在哪（备注框的光晕、“…” 的焦点环）；`staging` 自测两遍里有一遍，一次按行号拖动被取消，连带 3 项失败（`aDragIsDrawnAsItWillBeAndShrinksBack`、`aDragTicksTheLinesBetweenInOneOperation`、`listFollowsTheCommit`），同样条件重跑通过。原因没查到，能让拖动取消的是窗口失焦、页面被遮挡、收到一次没按着键的真实指针事件；两块屏、窗口不激活时没见过。
  - 屏幕锁着时窗口不被绘制，除 `ping` 以外的自测全部 VOID（`ping` 不需要画帧，照样通过，所以它通过不说明窗口能画）。这台机器 2 分钟无操作就熄屏并锁定：开窗口之前查 `ioreg -n Root -d1` 里的 `CGSSessionScreenIsLocked`，锁着就不要跑；阻止熄屏（`caffeinate -d`）每次都要负责人同意，并且只包住那一次运行。
  - 只有 `bench/launch.mjs` 自己的入口（`ping` 这一类）读 `GITOOL_SELFTEST_APP`；截图和各个自测的 runner 启动的是所在那棵树的 `target/release/gitool`。要拿另一棵树、另一个二进制跑自测（比如工作区里别人正在改 `bench/`），把整棵树解到别处、二进制放进它的 `target/release/`，从那里起 runner。
- FSEvents 在极大量写入时可能丢事件（rescan）。丢在工作区里时按所在目录整体判断（被忽略的目录照样不刷新）；丢在仓库之外的上级目录时，相关仓库整体刷新一次。watch 自测里 2 万个被忽略文件的写入有时会触发 rescan，原因多为 "user dropped"（应用这边消费事件跟不上，不是内核丢的），每次上报刷新一次，一次突发里最多见过 2 次；消费端为什么跟不上还没查。

## 参考资料

本机可能有临时克隆，但随时会被清理，以上游为准：

- Magpie（UI/UX 参考）：https://github.com/yetone/magpie ，UI 规则在 `docs/subsystems/gui-shell.md` 的 "Shared UI rules"，样式在 `internal/gui/assets/app.css`。
- GitButler（Tauri 架构与 React 组件约定参考）：https://github.com/gitbutlerapp/gitbutler ，看 `packages/but-ui-react`。
- `@pierre/diffs` 文档全文：https://diffs.com/llms-full.txt
- Tauri 3 alpha 的变更：https://github.com/tauri-apps/tauri/blob/v3/crates/tauri/CHANGELOG.md
