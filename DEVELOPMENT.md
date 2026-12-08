# 开发笔记

面向改这个插件的人。用户文档在 [README.md](./README.md)。
仓库里没有构建步骤：`lib/` 与 `client/` 都是可直接运行的 JavaScript，改完按下面的循环生效。

## 文件职责

| 文件 | 职责 |
|---|---|
| `package.json` | `main` 指 `lib/index.js`；`dsh.bundle.patch` 指 `cordis.patch.yml`；`dsh.client` 声明浏览器半区 |
| `cordis.patch.yml` | 以 bundle 方式把 `db-console` 这一行插进 host 插件表（`insert:` 段） |
| `lib/index.js` | host 半区：连接/分组存储、驱动注册表、同源 HTTP API、写闸门、审计、`DbConsole` 工具 |
| `client/client.js` | 浏览器半区：单文件无构建 IIFE，向 DSH 内置右侧栏注册页签 |
| `scripts/db_run.py` | 各库种的真正连接与执行实现（被连接脚本 import） |
| `scripts/dsh_conn.py` | 连接脚本的共享外壳：宿主协议（stdin/stdout JSON）与独立 CLI |

## 两半区与加载方式

- **host 半区**由 profile 的 `dsh.profile.bundles` 触发加载，`apply(ctx)` 里注册 HTTP 路由、`DbConsole` 工具、`tools/pre-execute` 闸门。
- **浏览器半区**由 `package.json` 的 `dsh.client` 声明，DSH 把它服务到 `/plugins/<包名>/client.js`，模块 id 必须等于包名（`window.__ModuleLoader__.load({ id })`）。
- 两边都导出 `{ name, inject, apply }`；`name` 与包名一致。

## 右侧栏接入（不再依赖第三方侧边栏底座）

DSH 内置右侧栏自己就是插件化的，服务名可以照抄它自家 `dsh-client-ui-sidebar-*` 包：

```js
const inject = ['slots', 'sidebarRightTabs']

// 1) 声明页签类型；definition.guide 会自动在右侧栏「开始」页生成入口卡
ctx.sidebarRightTabs.register({
  id: 'dsh-db-console', kind: 'dsh-db-console', priority: 'builtin',
  title: () => '数据库',
  guide: [{ id: 'db-console', order: 120, title: () => '数据库控制台', description: () => '...', icon }],
})

// 2) 页签正文 + 标题（key 必须等于 definition.id）
ctx.slots.inject('sidebar.right.pane.tab', () =>
  ctx.slots.register({ name: 'sidebar.right.pane.tab', key: 'dsh-db-console' }, Body))
ctx.slots.inject('sidebar.right.pane.tab.title', () =>
  ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: 'dsh-db-console' }, Title))
```

**踩过的坑**

- 页签正文拿到的 props 里**没有 `scope.cwd`**。当前实现把 `props.scope` 原样传下去，缺失时 host 端会回落到「上次用过的那个工作区」。要精确绑定当前会话，得另找 `ctx.uiSession` 一类服务取 cwd。
- 标题组件如果是裸 `<span>` 套 `<svg>`，SVG 走 inline 基线对齐会下沉、且和文字没间距。必须 `display:inline-flex; align-items:center; gap`，并 `svg{display:block}`。
- `sidebarRightTabs.register` 对 `id` / `kind` 有唯一性校验，撞了会抛错（抛错 = 页签类型没注册上，界面无感）。

## 主题跟随

**DSH 没有把界面颜色暴露成 CSS 变量。** 扫遍 `app.asar` 的 175 个 `--dsh-*`，全是尺寸、滚动条、启动屏、菜单定位这类东西，没有 accent / text / border。所以：

- 颜色用 `color: inherit` + `opacity`，直接继承宿主文字色（这是 DSH 自己表达次级文字的手法）；
- 深浅由 `useHostTheme()` 判定：读侧边栏容器**实际背景色**算亮度，拿不到不透明背景才退回 `prefers-color-scheme`；结果写到 `.dbc-root` 的 `data-dbc-theme`；
- 用 `MutationObserver` 监听 `<html>` 的 class/style，宿主切主题时同步；
- `data-dbc-theme` 同时设置 `color-scheme`，让原生控件（`<select>` 展开项、滚动条）跟着走——**不要给 select 写死白底黑字**，那是最初的坑。

## 界面记忆（插件页配置）

- 开关挂在 DSH「插件」页的组合包详情里，**不是**插件自己的齿轮浮层：浏览器半区向 `plugins.bundle.config` 注册，key 必须是包名 `@nimoxie/dsh-db-console`（改包名要同步改），页面只在组合包详情渲染 `view: 'page'`。
- 值存 `localStorage['dsh-db-console.uiPrefs']`（`persist` / `perSession`）。面板挂载时读一次，用它算存储键：持久化开 → `dsh-db-console.<名>[:<sessionId>]`；关 → `dsh-db-console.volatile.<本次挂载 id>.<名>`（读不到旧值、也不污染真实键）。
- 改完开关要重新挂载面板（切会话或重开客户端）才按新键读写；浮层里不再放这组开关，避免两处入口。
- 记忆写入有闸：`memoAttachRef` 记录「表清单 / schema 按哪个连接装载完」。切连接那次提交里旧状态还没清，闸不放行，避免把上一个连接的 owner / 表名写进新连接的键。

## 写闸门（四层）

0. **应急总闸**：`settings.writePolicy`（`read` | `confirm` | `write`，**默认 `write` = 跟随连接**）。`effectiveMode()` 把它和连接模式取交集——只收紧不放宽；`read` 时 `executeRequest` 返回 `WRITE_DISABLED` 并记 `execute-blocked` 审计。给「临时全站锁死」用，日常权限由每条连接自己的 `mode` 决定（新建默认 `ro`）。

1. `classify(sql)`（`lib/index.js`）把语句分 `read / ddl / dml / other`。**数据库账号不一定有只读权限兜底，所以这里宁可误判成写**：先剥前导注释，再拦多语句（`SELECT 1; DELETE ...`，psycopg 会一次执行完）、MySQL 可执行注释（`/*!`）、带副作用的读（`INTO OUTFILE` / `LOAD_FILE` / `pg_read_file` / `COPY ... PROGRAM`），最后处理 PG 可写 CTE、`SELECT ... FOR UPDATE`、`EXPLAIN ANALYZE`。内部函数通过 `export const __sqlGuard` 暴露，配套自测用例。
2. `executeRequest` 按连接模式放行：`ro` 直接拒绝；`confirm` 依赖 `tools/pre-execute` 闸门（在对话里问用户，模型拿不到凭据，闸门自身出错时 fail-closed）。
3. `scripts/db_run.py` 是**独立第二道**（不依赖宿主判对）：`assert_query_only()` 重做一遍多语句 / 可执行注释 / 副作用读 / 写前缀检查；连上库之后再用 `apply_read_only()` 给会话加只读事务（Oracle/达梦 `SET TRANSACTION READ ONLY`、PG `SET SESSION CHARACTERISTICS ...`、MySQL `SET SESSION TRANSACTION READ ONLY`）——**即使 SQL 判错，数据库也会拒绝写入**。写入通道要求非空 `confirm`。

**残余风险**：`rw` 档是「直接执行、不弹审批」，误用就是真写——写完记得收回 `ro`。只读事务那条在老版本数据库上可能不支持（`apply_read_only` 会往 stderr 打一行然后继续），这时只剩前置检查。另外插件只约束「经它发起的语句」：直接 `python connections/<id>.py --sql` 虽然也走同一套 `assert_query_only`，但连接脚本本身可被任意本机进程调用。要补就补在 `_first_word` 的注释剥离上。

## 新增一个库种

三处都要改，少一处就会出现「面板能建连接、一执行就报不支持的库类型」：

1. `scripts/db_run.py`：`QUERY_IMPL` 加查询实现，`execute_generic` 加写入分支；
2. `lib/index.js` 的 `KIND_SPECS`：下拉选项与表单字段；
3. `lib/index.js` 的 `drivers`：执行器注册表（脚本类库种一行 `SCRIPT_DRIVER(id, label, port)`）。

数据浏览方言另在 `client/client.js` 的 `BROWSE_DIALECTS` 里加。

## Python 执行器

- 每个连接脚本只保留参数与 `CONFIG`，末尾一行 `serve(CONFIG)`；协议、命令行、执行器定位都在 `dsh_conn.py`。
- host 半区通过 `spawn(python, [script])` 执行，stdin 送 JSON 请求，stdout 取最后一行 JSON。
- 解释器探测在 `resolvePython()`：`settings.pythonPath` → 环境变量 → `PATH` 扫描 → `py` 启动器，候选必须真跑一次才采用；命中后缓存，避免每次请求起进程。
- 缺驱动时的错误由 `scriptFailure()` 翻译成人话（`ModuleNotFoundError` → 告诉用户装什么）。

## 开发循环

```powershell
# 源码目录直接用 junction 挂进 profile 的 node_modules，改完不用拷贝
cmd /c mklink /J "<profile>\node_modules\@nimoxie\dsh-db-console" "<repo>\dsh-db-console"
```

| 改了什么 | 怎么生效 |
|---|---|
| `client/client.js` | 浏览器 `Ctrl+Shift+R` |
| `lib/*`、`scripts/*` | 完全退出 DSH 再启动 |
| `package.json` / `cordis.patch.yml` | 完全退出 DSH 再启动 |

## 提交前自检

```sh
node --check lib/index.js
node --check client/client.js
node -e "JSON.parse(require('fs').readFileSync('package.json','utf8'))"
```

安全自查：`grep -rn "10\.\|192\.168\.\|\.internal\|/[Uu]sers/" .` —— 仓库里不应出现内网地址、本机绝对路径、真实账号。

## 已知限制

- 每次执行起一个 Python 进程（1–2 秒），无连接池。
- 结果行数上限 5000；超出置 `truncated`。
- 审计 `audit.jsonl` 只追加，没有轮转。
- 写入只对 Oracle / PostgreSQL / MySQL / MariaDB / 达梦 有分支实现；HTTP 网关通道只读。
- 智能提示对 `FROM t1, t2` 只认第一个表。
