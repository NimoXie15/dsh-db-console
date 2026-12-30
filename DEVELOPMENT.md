# 开发笔记

面向改这个插件的人；用户文档在 [README.md](./README.md)。没有构建步骤：`lib/` 与 `client/` 都是可直接运行的 JavaScript。

## 文件职责

| 文件 | 职责 |
|---|---|
| `package.json` | `main` 指 `lib/index.js`；`dsh.bundle.patch` 指 `cordis.patch.yml`；`dsh.client` 声明浏览器半区 |
| `cordis.patch.yml` | 以 bundle 方式把 `db-console` 这一行插进 host 插件表 |
| `lib/index.js` | host 半区：连接/分组存储、驱动注册表、同源 HTTP API、写闸门、审计、`DbConsole` 工具 |
| `client/client.js` | 浏览器半区：单文件无构建 IIFE，注册页签与插件页配置 |
| `scripts/db_run.py` | 各库种的连接与执行实现（被连接脚本 import） |
| `scripts/dsh_conn.py` | 连接脚本的共享外壳：宿主协议（stdin/stdout JSON）与独立 CLI |

## Windows 编码（必看）

Python 的 stdin/stdout 一律按 UTF-8：宿主 `spawn` 时设 `PYTHONIOENCODING=utf-8` + `PYTHONUTF8=1`，
两个脚本也改用 `sys.stdin.buffer.read().decode("utf-8")`。原因：Windows 上文本模式 stdin 默认按 ANSI
代码页（简中＝GBK）解码，GBK 尾字节可以是 `0x5C`，中文路径会把 JSON 里的 `\\` 吃掉一个，
执行器就报 `Invalid \escape`。两层都要有——只靠环境变量，用户手工 `python xxx.py` 时仍会踩。

## Oracle thick 模式与中文路径

Instant Client 目录含中文时，python-oracledb 在 Windows 的 C 层按 ANSI 代码页取路径，加载 `oci.dll`
直接失败并报 **DPI-1047**（字面像「没装 64 位客户端」，实际客户端是好的）。`_oracle_init_client`
会先给该目录建一个纯 ASCII 的目录联接（`%LOCALAPPDATA%\dsh-db-console-oci\<hash>`，只是映射、
不动文件），再交给 `init_oracle_client`；联接建不出来才报错并提示换纯英文路径。
建过的 junction 缓存会被宿主 `oracleClientCandidates()` 和 Python `_oracle_client_dir()` 扫到，
所以中文路径用过一次之后，`DPY-3010` 会自动切 thick 重试，不需要再手选。面板「设置」里的
`settings.oracleClient` 是所有 Oracle 连接共用的默认路径；连接自己的 `thickLib` 优先。

## 面板重挂与草稿

切会话会卸载整个面板，所有组件内 state 都没了。已经落到 localStorage 的有：页签、选中连接、列宽、折叠、分隔条、**连接表单草稿**（键 `dsh-db-console.draft:<连接id|new>`，去抖 400ms，卸载前补写）与**上次打开的表单**（键 `dsh-db-console.editing`，回来时按 connId 重新找到连接再重开）。草稿不含密码字段。

连接表单的初始页签：草稿的 `tns` / `custom` 优先；已保存连接 `dsn` 非空时进 `custom`（TNS 的路径/别名不落盘，保存后只留 DSN）；旧版默认落 `basic` 的草稿若 host/service 都空，也回 `custom`——否则看起来像配置丢了。

## 依赖：路径选择

- **主路径**：装了 `@nimoxie/dsh-ui-tweaks`（≥0.4.0）就用它的 `window.__DSHUIW_PICK__`
  ——选文件按扩展名过滤、记上次目录；选目录同样走它（宿主路由 `/api/ui-tweaks/list-dir`）。
- **兜底（没装 tweaks）**：选文件退回浏览器原生文件框 `<input type=file accept=".ora,.txt">` + `file.text()`，
  内容在浏览器解析，不需要绝对路径、不经过宿主；选目录没有等价的原生能力（`webkitdirectory` 只给相对路径），
  提示粘贴路径或用表单里自动检测到的目录下拉。
- 本插件不注册 `/list-dir`，也不再自带目录弹窗。

## 两半区与加载

- **host 半区**由 profile 的 `dsh.profile.bundles` 触发，`apply(ctx)` 注册 HTTP 路由、`DbConsole` 工具、`tools/pre-execute` 闸门。
- **浏览器半区**由 `package.json` 的 `dsh.client` 声明，DSH 服务到 `/plugins/<包名>/client.js`，模块 id 必须等于包名。
- 两边都导出 `{ name, inject, apply }`，`name` 与包名一致。

## 右侧栏接入

```js
const inject = ['slots', 'sidebarRightTabs']

ctx.sidebarRightTabs.register({
  id: 'dsh-db-console', kind: 'dsh-db-console', priority: 'builtin',
  title: () => '数据库',
  guide: [{ id: 'db-console', order: 120, title: () => '数据库控制台', description: () => '...', icon }],
})
ctx.slots.inject('sidebar.right.pane.tab', () =>
  ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'dsh-db-console' }, Body))
ctx.slots.inject('sidebar.right.pane.tab.title', () =>
  ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'dsh-db-console' }, Title))
```

- `id` / `kind` 有唯一性校验，撞了会抛错（抛错 = 页签类型没注册上，界面无感）。
- 页签正文的 props **没有 `scope.cwd`**，缺失时 host 回落到「上次用过的工作区」；本实现原样传 `scope`。
- 标题组件用 `display:inline-flex; align-items:center; gap` + `svg{display:block}`，否则 SVG 基线会下沉。

## 主题与原生控件

- DSH **没有**把界面颜色暴露成 CSS 变量（`--dsh-*` 只有尺寸/滚动条等）。颜色用 `color: inherit` + `opacity`，或按深/浅两套自定义。
- 深浅由 `useHostTheme()` 读侧边栏实际背景色判定，结果写到 `.dbc-root` 的 `data-dbc-theme`，并用 `MutationObserver` 跟随宿主切换。
- `<select>` 的下拉弹层在 Electron/Windows 上按系统主题渲染，**不跟** `color-scheme`：新增任何 select 类名都要补进深浅两组 `option`/`optgroup` 规则（规则条数与类名数量对得上）。日期/文件选择器等原生控件同理。
- **字号分层**在 `UNIFY_CSS`（样式末尾追加）：正文/控件 13、次要 12（表头/行号/`.dbc-muted`/空态/菜单标题等）、徽标 11、结构符号 9–10。徽标有三个类（`.dbc-badge` / `.dbc-tmode` / `.dbc-tbadge`），改之前先在 JSX 搜类名，别按名字猜——踩过：只改 `.dbc-badge`，树行用的 `.dbc-tmode` 纹丝没动。

## 界面记忆（插件页配置）

- 开关挂在 DSH「插件」页的组合包详情里，**不是**插件自己的齿轮浮层：向 `plugins.bundle.config` 注册，key 必须是包名 `@nimoxie/dsh-db-console`（改包名要同步改），页面只在组合包详情渲染 `view: 'page'`。
- 值存 `localStorage['dsh-db-console.uiPrefs']`（`persist` / `perSession`）。面板挂载时读一次算存储键：开 → `dsh-db-console.<名>[:<sessionId>]`；关 → `dsh-db-console.volatile.<本次挂载 id>.<名>`。
- 改完开关要重新挂载面板（切会话或重开客户端）才按新键读写；浮层里不再放这组开关，避免两处入口。
- 记忆写入有闸：`memoAttachRef` 记录「表清单 / schema 按哪个连接装载完」，切连接那次提交里旧状态还没清，闸不放行。

## 写闸门（四层）

0. **应急总闸**：`settings.writePolicy`（`read` | `confirm` | `write`，默认 `write` = 跟随连接）。`effectiveMode()` 与连接模式取交集，只收紧不放宽。
1. `classify(sql)`（`lib/index.js`）把语句分 `read / ddl / dml / other`。数据库账号不一定有只读权限兜底，所以**宁可误判成写**：剥前导注释、拦多语句、MySQL 可执行注释（`/*!`）、副作用读（`INTO OUTFILE` / `LOAD_FILE` / `pg_read_file` / `COPY ... PROGRAM`），再处理 PG 可写 CTE、`SELECT ... FOR UPDATE`、`EXPLAIN ANALYZE`。`__sqlGuard` 暴露内部函数供自测。
2. `executeRequest` 按连接模式放行：`ro` 直接拒绝；`confirm` 依赖 `tools/pre-execute` 闸门。会话审批策略为 `ask` 时返回 `{kind:'ask'}` 走 DSH 原生审批；为 `never`（`danger-full-access` / 完全权限预设）时原生会在分发前直接拒绝，闸门改调 `ctx.get('userQuestions').ask()` 的 approval intent 做插件级确认（`exec.agent` + `exec.signal`）：只有明确选「允许执行」才 `next()`，拒绝/取消/无应答一律 deny。选「其他回答」时同样不执行，但 `item.custom` 原文会拼进 deny reason 给模型（单选时 `selected` 为空，不能只看选项）。仅当 userQuestions 服务和 agent 可用才启用，否则退回原生 ask；模型拿不到凭据，闸门出错 fail-closed。
3. `scripts/db_run.py` 是独立第二道：`assert_query_only()` 先做 AST 判定（装了 `sqlglot` 时：`_ast_verdict()` 会遍历整棵语法树，可写 CTE、`FOR UPDATE` 都判写；未安装或解析失败按写处理/退回正则），再重做多语句/可执行注释/副作用读/写前缀检查；连上后再 `apply_read_only()` 给会话加只读事务（Oracle/达梦 `SET TRANSACTION READ ONLY`、PG `SET SESSION CHARACTERISTICS`、MySQL `SET SESSION TRANSACTION READ ONLY`）。写入通道要求非空 `confirm`。

**锁等待超时**：连接建立后 `apply_lock_timeout()` 按库种设会话级超时（Oracle `ddl_lock_timeout`、PG `lock_timeout`、MySQL `lock_wait_timeout` + `innodb_lock_wait_timeout`），值来自 `settings.lockTimeoutSeconds`（默认 5，0 = 不设）。设置失败只打 stderr，不中断执行。**达梦没有会话级 LOCK_TIMEOUT 语法**（实测 `SET LOCK_TIMEOUT` / `ALTER SESSION SET` 均报语法错误），它的 `LOCK_TIMEOUT` 是 dm.ini 的库级参数（默认有上限），由 DBA 配置，插件不设。

**事务执行（run_script）**：`execute_script()` 在同一个连接里逐条执行 `statements`，全部成功才 `commit()`，任何异常先 `rollback()` 再抛出；`readonly=true` 时额外走 `assert_query_only` + 只读事务。`_parent_alive()` 每执行一条前检查 host PID，父进程消失立即回滚（防孤儿进程提交半套事务）。面板入口 `/execute-script` 与工具 `run_script` 共用 `executeScriptRequest()`：全部语句是 read → 只读事务（ro 连接也允许）；否则按连接模式判定，`confirm` 由闸门审批。

**残余风险**：`rw` 档直接执行、不弹审批；老版本数据库可能不支持只读事务（`apply_read_only` 打一行 stderr 后继续）。插件只约束「经它发起的语句」，连接脚本本身可被本机任意进程调用。`sqlglot` 是可选的，没装时只靠正则。

## 新增一个库种

四处都要改，少一处就会出现「能建连接、一执行就报不支持的库类型」或「事务执行连不上」：

1. `scripts/db_run.py`：`QUERY_IMPL` 加查询实现，`execute_generic` 加写入分支，`_connect()` 加事务执行用的连接分支；
2. `lib/index.js` 的 `KIND_SPECS`：下拉选项与表单字段；
3. `lib/index.js` 的 `drivers`：执行器注册表（脚本类库种一行 `SCRIPT_DRIVER(id, label, port)`）；
4. `scripts/db_run.py` 的 `_SESSION_SQL` 与 `_READ_ONLY_SQL` / 锁超时语句（审计取会话 id、只读约束、锁等待超时）。

数据浏览方言另在 `client/client.js` 的 `BROWSE_DIALECTS` 里加。

## Python 执行器

- 每个连接脚本只保留参数与 `CONFIG`，末尾一行 `serve(CONFIG)`；协议、命令行、执行器定位都在 `dsh_conn.py`。
- host 通过 `spawn(python, [script])` 执行，stdin 送 JSON，stdout 取最后一行 JSON。
- 解释器探测在 `resolvePython()`：`settings.pythonPath` → 环境变量 → `PATH` → `py` 启动器 → **DSH 自带运行时**（`bundledPythonCandidates()` 扫 `$DSH_HOME/dsh-runtimes/*` 与安装目录 `resources/runtime/*`、`runtime/*`）；候选必须真跑一次，命中后缓存（缓存 key 含相关 env，换 PATH 不会命中旧值）。`source` 标 `configured/env/path/bundled`，`/status` 会报。
- 缺驱动的闸门在 `driverGateFor(kind, connId)`：`executeRequest` / `runOnConnection` / `runScriptOnConnection` / `executeScriptRequest` 四条入口都在最前面过它，缺当前库种驱动就直接返回 `code:-3`，**不 spawn python**；`ensureDrivers()` 首次会后台触发一次 `startInstallDrivers()`（`autoInstallTried` 保证进程内只一次）。
- 驱动装到插件自己的 `driverLibDir()`（`$DSH_HOME/db-console/pylib`，`pip install --target`），通过 `pythonPathWith()` 拼 `PYTHONPATH` 传给短命进程、worker 和驱动探测；绝不写 DSH 自带运行时的 site-packages（升级会被覆盖）。目录建不出来才退回解释器默认位置。
- `db_run.py` 里所有第三方 import 都走 `_require(module, pip_name, kind)`，缺库时抛中文提示（模块名、对应库种、`sys.executable -m pip install ...`）。
- **达梦 DLL**：`_prepare_dm_runtime()` 在 import/connect dmPython 前注册 `site-packages` 与 `dmssl`（`os.add_dll_directory` + prepend `PATH`）并按 `libeay32 → ssleay32 → msvcr100 → msvcp100` 预载；`_dm_connect()` 遇到 `-70089/加密模块/encrypt` 会强制重跑一次准备并**只重试 connect 一次**（不重放已发出的 SQL），仍失败抛带 DLL 诊断的中文提示。新增达梦入口时别绕过 `_dm_connect()`。
- **达梦客户端扫描是只读的**：`dmClientCandidates()` 只扫 `DSH_DB_CONSOLE_DM_CLIENT`、`settings.dmClientDir`、`DM_HOME`/`DAMENG_HOME` 及其 `bin`/`drivers`/`drivers/dpi`/`dmclient`/`client`/`client/bin`、常见安装根与 `PATH`，判据是目录里有 `dmdpi.dll`；位数用 `peBits()` 读 PE 头（只读前 1KB），再与 `pythonBits()` 比对给 `usable`。**唯一允许写盘的是 `importDmClientDlls()`**，且只在用户点击后、只写 `driverLibDir()/dmclient`、只复制目标里不存在的 `.dll`、绝不改源目录。不要再加自动下载或自动安装——达梦与 Oracle 的客户端都受许可约束。
- 缺驱动的错误由 `scriptFailure()` 翻译成「装什么」的人话。
- **Oracle thick 模式**：`python-oracledb` 的 thin 只支持 12.1 及以上，11.2 及更早只能在连上之前调 `init_oracle_client(lib_dir)`。`db_run.py` 的 `_oracle_connect()` 统一处理：连接 `thick_lib`（宿主会回退到 `settings.oracleClient`）→ `DSH_DB_CONSOLE_ORACLE_CLIENT` → PATH 里带 `oci.dll` / `libclntsh` 的目录 → 插件 ASCII junction 缓存；thin 报 `DPY-3010` 时自动切 thick 重连一次，仍失败就抛人话提示。宿主 `oracleClientCandidates()` 还会扫已配置连接、全局设置和 junction 缓存给表单/自动填入；worker 用环境变量继承全局设置。新增 Oracle 连接入口时别绕过它。

## 开发循环

```powershell
# 源码目录直接用 junction 挂进 profile，改完不用拷贝
cmd /c mklink /J "<profile>\node_modules\@nimoxie\dsh-db-console" "<插件目录>\dsh-db-console"
```

| 改了什么 | 怎么生效 |
|---|---|
| `client/client.js` | Web 端硬刷新；桌面端完全重启客户端 |
| `lib/*`、`scripts/*` | 完全退出 DSH 再启动 |
| `package.json` / `cordis.patch.yml` | 完全退出 DSH 再启动 |

## 提交前自检

```sh
node --check lib/index.js
node --check client/client.js
python -m py_compile scripts/*.py
```

安全自查：仓库里不应出现内网地址、本机绝对路径、真实账号/密码；示例值一律写占位符（`<host>` / `<user>` / `<password>` / `<插件目录>`）。

## 已知限制

- 每次执行起一个 Python 进程（1–2 秒）。设置里可开「常驻连接」复用只读连接（默认关；5 分钟内同一连接 ≥5 次读才自动起，10 分钟空闲退出，最多 3 个）。worker 只跑只读查询，请求带 `id`、stdin/stdout 都是 UTF-8；写与事务仍走短命进程。
- 结果行数上限 5000；超出置 `truncated`。模型侧可用 `offset/limit` 分页，面板在已取回的行里切页。
- 审计按天切分（`audit-YYYY-MM-DD.jsonl`，保留 90 天）；不做数据库侧审计，也不做 hash 链。
- `sqlglot` 是可选依赖：装了走 AST 白名单（只有 Select/Union/.../Explain 算读，CALL、EXEC、BEGIN...END、SELECT ... INTO 等按写处理）；没装时 `assert_query_only()` 退回正则判定。
- 写入只对 Oracle / PostgreSQL / MySQL / MariaDB / 达梦 有分支实现；HTTP 网关通道只读。
- 智能提示对 `FROM t1, t2` 只认第一个表。
- 取消执行只杀本地 Python 进程；数据库端会话可能残留（普通账号也杀不了别人的会话）。
