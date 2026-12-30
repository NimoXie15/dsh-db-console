# @nimoxie/dsh-db-console

在 DSH 右侧栏里放一个数据库控制台：**连接目录树 + 数据浏览 + SQL 控制台**，同时给模型一个 `DbConsole` 工具。
所有写库动作按连接分三档（只读 / 需审批 / 可写），每次执行落审计。

## 功能

### 连接管理
- 分组树可嵌套、可拖动排序；连接可拖到任意分组
- 一条连接 = 一个脚本 `<连接id>.py`，参数只有一处真相；连接 id 建好后不可改
- Oracle 可导入 `tnsnames.ora` 选别名（有 `dsh-ui-tweaks` 时用应用内选择器；没装则退回原生文件框。内容都在浏览器解析、不上传、不需要绝对路径）
- Instant Client 目录的图形选择用 `@nimoxie/dsh-ui-tweaks` ≥0.4.0；没装时可直接粘贴路径，或用表单里自动检测到的目录下拉
- 密码**不进脚本、不进审计、不返回浏览器**，单独存 `secrets.json`
- 删除分组可选「连接退回未分组」或「连脚本一起删」

### 数据浏览
- 表清单 / 表结构（列名、类型、可空、注释）/ 数据预览三块常驻，上下、左右分隔条都可拖
- 筛选、排序会真的拼 SQL 重查，并在审计里留一条 `query`
- 分页按方言下推（`ROWNUM` 区间 / `LIMIT OFFSET`），行数档位 50/100/500/1000
- 切换连接会立刻清空旧库内容，不会串；每条连接的 schema 与上次看的表会被记住
- 表清单超过 400 条只渲染前 400 条，用筛选缩小范围
- 列头可拖换位、右键选显隐；可「在 SQL 控制台打开」

### SQL 控制台
- **选中即只跑选中段**；执行按钮在编辑器右上角
- 结果按段缓存，翻页不重查库，翻到底才「加载更多」
- 语法高亮、智能提示（关键字 / 函数 / 表 / 列，`别名.` 出列）
- 执行报错在编辑器里画红色波浪线，认不出的错误不标
- 缩写替换（打缩写按空格展开）、美化（PL/SQL Developer 风格）
- 结果区常驻：列宽可拖并记住（列菜单可「初始化列布局」），单元格右键复制，结果可导出 CSV / JSON
- 编辑器与结果区高度可拖；配色跟随 DSH 深/浅主题

### 界面设置
- SQL 页工具栏最左的齿轮打开设置浮层：缩写替换、语法高亮配色、常驻连接开关（Esc 关闭）
- 「常驻连接」开启后，5 分钟内同一连接 ≥5 次只读查询会复用同一个 Python 进程（10 分钟空闲退出、最多 3 个）；每条连接可单独设 always / never / auto
- 「插件」页 → 已安装插件 → 数据库控制台 → 配置区里改**界面记忆**：持久化、按会话隔离
- 界面状态（页签 / 连接 / 列宽 / 窗口列表 / 分隔条尺寸 / 填到一半的表单草稿）存在浏览器 localStorage，键前缀 `dsh-db-console.`
- 切走会话再回来，面板会重开上次那张表单并恢复草稿（密码不进草稿，仍只存 `secrets.json`）

### 权限：每条连接一个 Agent 权限（默认只读）

新建连接时表单里就有「**Agent：只读 / 写需审批 / 允许写入**」，默认**只读**；已建好的连接点 ✎ 可随时改。

| 模式 | 只读语句 | 写入（DML / DDL 同权） |
|---|---|---|
| `ro` | 直接执行 | **直接拒绝**（`READ_ONLY`，没有审批入口） |
| `confirm` | 直接执行 | **弹出审批框**，在对话里点「允许 / 拒绝」 |
| `rw` | 直接执行 | 直接执行 |

- 连接行后的标签点一下循环切换：**只读 → 需审批 → 读写**
- SQL 控制台自己有只读/读写开关，与连接模式互不影响
- `confirm` 在审批策略为 `ask` 时走 DSH 原生 `tools/pre-execute` 审批；会话是「完全权限」（`danger-full-access`，`approval: never`）时原生会直接拒绝，插件改用 `userQuestions` 的 `approval` intent 在该会话里弹确认。两条路都只有用户明确「允许」才执行，**模型拿不到任何凭据**；闸门出错 fail-closed。
- 子 agent、无头会话或没有回答者时 `userQuestions` 会失败 → 按拒绝处理；想用回 DSH 原生确认，把该会话的访问模式切到「工作区内修改」（`workspace-write`）。
- 在确认框里选「其他回答」时不会执行写操作，但用户的原话会带回给模型（不是只返回一句「拒绝」）；想批准就选「允许执行」。

> 应急总闸 `settings.writePolicy`（`settings.json`，默认 `write` = 跟随连接）：设成 `read` 会无视所有连接权限、一律只查。

### 模型工具 `DbConsole`

`list_connections` / `test` / `query` / `execute` / `run_script` / `schema` / `preview`。
与面板共用同一套模式闸门与审计，模型无法绕过。
`query` 支持 `offset/limit` 方言分页并返回 `hasMore`；`run_script` 在同一个连接里执行多条语句，
全部成功才提交、任一失败整体回滚。

### 锁等待与事务

- 每条连接执行前按库种设置锁等待超时（`settings.lockTimeoutSeconds`，默认 5 秒）：
  Oracle `ddl_lock_timeout`、PG `lock_timeout`、MySQL `lock_wait_timeout`；达梦没有会话级语法，
  用 dm.ini 的库级 `LOCK_TIMEOUT`（默认有上限）。
  等锁超时直接报错，不再无限排队。
- 面板「事务执行」与工具 `run_script`：多条语句同一连接、全部成功才 COMMIT，任一失败整体 ROLLBACK。
- 执行器会检测 host 进程是否存活：host 中途退出时立即回滚，避免孤儿进程提交半套事务。
- 装了 `sqlglot` 时对查询通道做 AST 判定（可识别可写 CTE、FOR UPDATE），解析失败按写处理；
  未安装则退回原来的正则判定。

### 给模型的说明

`docs/model-guide.md` 是模型可读的操作手册（动作、权限、分页、事务、锁超时、错误码）；
工具的 `TOOL_DESCRIPTION` 是它的精简版。

## 支持的库种

| 库种 | 驱动 | 连接参数（示例值一律用占位符） |
|---|---|---|
| Oracle | `oracledb` | `<host>` / `<port:1521>` / `<服务名>` / `<user>` / `<password>`（可选 DSN、Instant Client 路径） |
| PostgreSQL | `psycopg` | `<host>` / `<port:5432>` / `<数据库名>` / `<user>` / `<password>` |
| MySQL | `pymysql` | `<host>` / `<port:3306>` / `<数据库名>` / `<user>` / `<password>` |
| MariaDB | `pymysql` | 同 MySQL |
| 达梦 DM | `dmPython` | `<host>` / `<port:5236>` / `<user>` / `<password>`（无服务名） |
| HTTP SQL 网关 | 无（纯 HTTP） | `<接口地址>`（必填）/ 可选 `<serverId>` |

## 安装

### 0. 装插件（npm）

```powershell
# Web / dsh web
dsh plugin --profile web add @nimoxie/dsh-db-console

# 桌面客户端：用客户端自带的 CLI（PATH 上的 dsh 会被拒）
& "<安装目录>\resources\runtime\cli\bin\dsh.cmd" plugin --profile desktop add @nimoxie/dsh-db-console

# 可选：应用内路径选择器（选目录、记上次位置）
dsh plugin --profile web add @nimoxie/dsh-ui-tweaks@0.4.2
```

装完完全退出 DSH 再启动。源码 / 本地联调方式见第 3 步。

### 1. 装驱动

插件本身是纯 JS，**每条连接都靠一个 Python 解释器去连库**。**没装 Python 也能用**：插件会自动找 DSH 自带的 CPython（`$DSH_HOME/dsh-runtimes/*/dependencies/python`），首次连接时自动把驱动装进插件自己的 `$DSH_HOME/db-console/pylib`（不污染 DSH 运行时，升级不会被覆盖）。装驱动时需联网，约 1-2 分钟；面板顶部会显示进度。

自动安装失败、或想自己装时，用面板「设置 → Python」里显示的那个解释器执行：

```powershell
python -m pip install oracledb            # Oracle
python -m pip install pymysql             # MySQL / MariaDB
python -m pip install "psycopg[binary]"   # PostgreSQL
python -m pip install dmPython            # 达梦 DM
```

```powershell
# 装到插件自己的 pylib（等价于插件自动安装的方式）
python -m pip install --target "$env:DSH_HOME\db-console\pylib" oracledb pymysql "psycopg[binary]" dmPython sqlglot
```

### 2. 指定解释器（可选）

插件按这个顺序找 Python，找到第一个能真跑起来的就用：

`settings.pythonPath` → `DSH_DB_CONSOLE_PYTHON` → `DSH_PYTHON` → `PATH` 里的 `python` / `python3` → Windows 的 `py` 启动器 → **DSH 自带运行时**

候选会真跑一次验证（WindowsApps 下的 `python.exe` 只是应用商店别名，会被跳过）。**一般留空即可**；要固定就写 `$DSH_HOME/db-console/settings.json` 的 `pythonPath`，或设环境变量。`/dsh-db-console/api/status` 的 `pythonSource` 会告诉你当前用的是哪一档（`configured` / `env` / `path` / `bundled`）。

### 3. 挂到 profile

以桌面版、profile 名 `desktop` 为例（`<...>` 都是占位符，换成自己的路径）：

```powershell
# 3.1 插件源码放在任意目录，用 junction 挂进 profile
$src  = "<插件目录>\dsh-db-console"
$prof = "$env:DSH_HOME\profiles\desktop"
cmd /c mklink /J "$prof\node_modules\@nimoxie\dsh-db-console" $src

# 3.2 编辑 $prof\package.json 两处
#   dependencies:        "@nimoxie/dsh-db-console": "link:<插件目录>/dsh-db-console"
#   dsh.profile.bundles: [ ..., "@nimoxie/dsh-db-console" ]
```

> `$DSH_HOME` 不一定是 `~/.dsh`：桌面版由启动器决定。用 `echo $env:DSH_HOME` 确认。

### 4. 重启

完全退出 DSH（不是刷新页面）再启动。右侧栏「开始」页会出现「**数据库控制台**」卡片，点开即是面板。

## 数据落在哪

| 位置 | 内容 |
|---|---|
| `$DSH_HOME/db-console/connections/<连接id>.py` | 连接脚本（含参数，不含密码） |
| `$DSH_HOME/db-console/tree.json` | 分组树与排序 |
| `$DSH_HOME/db-console/secrets.json` | 密码（键为 `db-console/<连接id>`） |
| `$DSH_HOME/db-console/modes.json` | 每条连接的 `ro/confirm/rw` 覆盖层 |
| `$DSH_HOME/db-console/settings.json` | `pythonPath`、`scriptsDir`、`writePolicy`、`lockTimeoutSeconds`、`keepAliveEnabled`、`autoInstallDrivers` |
| `$DSH_HOME/db-console/keepalive.json` | 每条连接的常驻覆盖：`always` / `never` / `auto` |
| `$DSH_HOME/db-console/scripts/` | `db_run.py` + `dsh_conn.py` 运行副本 |
| `$DSH_HOME/db-console/pylib/` | 插件自己的 Python 驱动目录（`pip --target` 装在这里，通过 `PYTHONPATH` 生效） |
| `$DSH_HOME/db-console/audit-YYYY-MM-DD.jsonl` | 每次 test / query / execute / 事务执行 / 连接与分组变更；按天切分、保留 90 天。旧版单文件 `audit.jsonl` 仍可读 |
| 浏览器 localStorage `dsh-db-console.*` | 界面记忆：页签 / 连接 / 列宽 / 窗口列表 / 分隔条尺寸 / 表单草稿与上次打开的表单（24 小时后草稿失效） |

## 常见问题

**右侧栏没有「数据库控制台」卡片**
确认 profile 的 `bundles` 里有 `@nimoxie/dsh-db-console`，且 `node_modules` 的 junction 指向真实目录；再完全重启 DSH。

**连接测试失败，提示找不到 Python**
把解释器加进 `PATH`，或写 `settings.json` 的 `pythonPath`，或设 `DSH_DB_CONSOLE_PYTHON`。

**提示缺少 Python 驱动**
插件会**自动后台安装**（首次连接触发一次，需联网）；安装期间查询会被拒并提示「正在安装」。面板顶部「安装驱动」按钮可随时重装，设置里「缺驱动时自动安装」可关掉自动行为。
驱动装在 `$DSH_HOME/db-console/pylib`（通过 `PYTHONPATH` 生效）。`/dsh-db-console/api/status` 的 `pythonDrivers` / `pythonDriversMissing` / `driverLibDir` / `driversInstalling` 能看出装了哪些、装在哪、是否在装。

**达梦连接报 `[CODE:-70089] 加密模块加载失败`**
dmPython 的 wheel 把 OpenSSL 依赖放在 `site-packages/dmssl`，达梦客户端还要 `libeay32.dll` 先于 `ssleay32.dll` 就位。插件在 import / 连接达梦前会自动注册这些目录、把它们加进 `PATH` 并按顺序预载 DLL；仍是这个错时，按提示 `pip install --force-reinstall dmPython` 重装驱动（版本与 Python 位数必须匹配）。

如果这台机器**本来就装了达梦客户端**（DM8 安装包里的 Client 组件）：插件设置里「达梦客户端」一行会只读扫描出这些目录（显示路径、位数、是否含 SSL 库），可用（位数与当前 Python 一致）的条目可以点「导入」——只把该目录里的 `.dll` **复制**到 `$DSH_HOME/db-console/pylib/dmclient`，原目录一个字节都不改、不写注册表。没扫到就按提示自己处理，插件不会去下载或安装任何东西。

**连接报 `DPY-3010`（或 `DPY-6005`）**
库太老：`python-oracledb` 的 thin 模式只支持 Oracle 12.1 及以上，11.2 及更早必须用 thick 模式。
先看本机是否已有 Instant Client：插件会自动复用「连接自己的 Instant Client 路径」「面板设置里的 Oracle Client」、
环境变量 `DSH_DB_CONSOLE_ORACLE_CLIENT`、已配置过的连接、`PATH` / 常见目录 / 插件缓存里的 ASCII junction；
表单只有一个候选时也会自动填入。都没有时，再装
[Oracle Instant Client](https://www.oracle.com/database/technologies/instant-client.html)（Basic 包，解压即用，无需安装程序），
在连接表单「自定义」页选解压目录，或在面板「设置」里的 Oracle Client 填全局默认路径，再点「测试连接」。
验证方式：该目录里应有 `oci.dll`（Windows）/ `libclntsh.so`（Linux）。

**改了代码不生效**
`client/`：Web 端硬刷新；桌面端完全重启客户端。`lib/`、`scripts/`：完全退出 DSH 再启动。

## 安全提示

- 面板与模型共用本地 HTTP 前缀 `/dsh-db-console/api`，插件没有再加鉴权，按「本机可信」使用。
- 密码明文存在 `secrets.json`（`0600`；Windows 上等价物很弱）。生产库请用只读账号。
- 连接脚本是工作区里的可执行文件；不要在工作区打开不可信仓库的 `.dsh-db-console/` 目录。
- 默认只读；要写就临时切到「需审批」，写完切回「只读」。

## 开发

见 [DEVELOPMENT.md](./DEVELOPMENT.md)。

## License

MIT
