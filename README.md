# @nimoxie/dsh-db-console

在 DSH 右侧栏里放一个数据库控制台：**连接目录树 + 数据浏览 + SQL 控制台**，同时给模型一个 `DbConsole` 工具。
所有写库动作按连接分三档（只读 / 需审批 / 可写），每次执行落审计。

## 它解决什么问题

DSH 里让模型查库，通常是临时写一段 Python 贴到会话里跑：连接参数散落在聊天记录、密码跟着代码走、写完没人记得改过什么。
这个插件把这件事固定下来——**一条连接 = 一个脚本文件**，参数只有一处真相；面板里能点，模型也能调，走同一套权限与审计。

## 功能

### 连接管理
- 左侧分组树：分组可嵌套、可拖动排序；连接可拖到任意分组
- 每条连接一个独立脚本 `<连接id>.py`，存 `$DSH_HOME/db-console/connections/`
- **连接 id** 就是脚本文件名，同时也是全局唯一键（模型工具里的 `conn_id`、权限覆盖、密码键都按它索引）。留空会按连接名自动生成，建好之后不可改（改了等于换一条连接）
- **Oracle 的 TNS 文件**：高级区点「选择 tnsnames.ora」→ 系统文件框里挑文件（内容只在浏览器里解析，不上传）→ 从下拉里选别名，整段 `DESCRIPTION` 写进 DSN 字段（之后连接不再依赖 `TNS_ADMIN`）
- 表单填 host / port / 服务名 / 用户 / 密码，保存即生成脚本；脚本解析失败会单独显示成「无法解析」条目，不会静默消失
- 密码**不进脚本、不进审计、不返回浏览器**，单独存 `secrets.json`
- 删除分组可选「连接退回未分组」或「连脚本一起删」

### 数据浏览
- 表清单 + 表结构（列名 / 类型 / 可空 / 注释）+ 数据预览，上下、左右分隔条都可拖
- 筛选/排序构造器会真的拼 SQL 重新查库，并在审计里留一条 `query`
- 分页按方言下推（`ROWNUM` 区间 / `LIMIT OFFSET`），行数档位 50/100/500/1000
- 表清单 / 表结构 / 数据预览各自成卡片、常驻占位；切换连接会立刻清空旧库内容，不会串
- 每连接的 schema 与上次看的表会被记住；表清单超过 400 条只渲染前 400 条，用筛选缩小
- 列头可拖换位、右键选显隐；「在 SQL 控制台打开」把 `SELECT * ...` 填进编辑器

### SQL 控制台
- **选中即只跑选中段**；执行按钮在编辑器右上角
- 结果按段缓存，翻页不重新查库，翻到底才「加载更多」
- 语法高亮（关键字 / 注释 / 字符串 / 数字 / 符号 / 自定义词，颜色可在「设置」里改）、智能提示（关键字 / 函数 / 表 / 列，`别名.` 出列）
- 执行报错在编辑器里画红色波浪线，认不出的错误不标
- 缩写替换（打缩写按空格展开）、美化（PL/SQL Developer 风格的十条规则）
- 编辑器底色跟随 DSH 主题（深色/浅色自动切换）
- 结果区常驻、吃满剩余高度；列宽可拖并记住，列菜单「初始化列布局」一键还原
- 单元格右键复制（单元格 / 整行 Tab 分隔 / 列名）；结果可导出 CSV / JSON

### 界面设置
- SQL 页工具栏最左的齿轮打开设置浮层：缩写替换、语法高亮配色，Esc 关闭
- 「插件」页 → 已安装插件 → 数据库控制台 → 配置区里改「界面记忆」：持久化、按会话隔离
- 界面状态（页签 / 连接 / 列宽 / 窗口列表 / 分隔条尺寸）存在浏览器 localStorage，键前缀 `dsh-db-console.`

### 权限：每条连接一个 Agent 权限（默认只读）

新建连接时表单里就有「**Agent：只读 / 写需审批 / 允许写入**」这一项，默认**只读**；
已经建好的连接点 ✎ 进去能随时改。它和连接行上的 `ro/confirm/rw` 小标签是同一份数据。

> 另有应急总闸 `settings.writePolicy`（`settings.json`，默认 `write` = 跟随连接）：
> 设成 `read` 会无视所有连接权限、一律只查。日常用表单里的那个就够了。


| 模式 | 只读语句 | 写入（DML / DDL 同权） |
|---|---|---|
| `ro` | 直接执行 | **直接拒绝**（返回 `READ_ONLY`，没有审批入口） |
| `confirm` | 直接执行 | **弹出审批框**，在对话里点「允许 / 拒绝」 |
| `rw` | 直接执行 | 直接执行 |

- 连接行后的标签点一下循环切换：**只读 → 需审批 → 读写**（对应内部 `ro / confirm / rw`）
- SQL 控制台自己有只读/读写开关，与连接模式互不影响（控制台管你自己手写的语句，连接模式管模型发的写入）
- `confirm` 的审批走 DSH 原生 `tools/pre-execute` 事件：审批框在工具体之前弹出，**模型拿不到任何凭据**；闸门自身出错时 fail-closed（宁可多问一次）

### 模型工具 `DbConsole`

`list_connections` / `test` / `query` / `execute` / `schema` / `preview`。
`query`/`execute` 与面板共用同一套模式闸门与审计，模型无法绕过。

## 支持的库种

| 库种 | 驱动 | 连接参数 |
|---|---|---|
| Oracle | `oracledb` | host / port(1521) / 服务名 / user / password（可选 DSN、Instant Client 路径） |
| PostgreSQL | `psycopg` | host / port(5432) / 数据库名 / user / password |
| MySQL | `pymysql` | host / port(3306) / 数据库名 / user / password |
| MariaDB | `pymysql` | 同 MySQL |
| 达梦 DM | `dmPython` | host / port(5236) / user / password（无服务名） |
| HTTP SQL 网关 | 无（纯 HTTP） | 接口地址（必填）/ 可选 serverId |

## 安装

### 1. 装驱动

插件本身是纯 JS，**每条连接都靠本机 Python 去连库**。先确定要用哪个解释器，再装对应驱动：

```powershell
python -m pip install oracledb            # Oracle
python -m pip install pymysql             # MySQL / MariaDB
python -m pip install "psycopg[binary]"   # PostgreSQL
python -m pip install dmPython            # 达梦 DM
```

### 2. 指定解释器（可选）

插件按这个顺序找 Python，找到第一个能真跑起来的就用：

`settings.pythonPath` → `DSH_DB_CONSOLE_PYTHON` → `DSH_PYTHON` → `PATH` 里的 `python` / `python3` → Windows 的 `py` 启动器

候选会真跑一次 `-c "import sys;print(sys.version)"` 验证（WindowsApps 下的 `python.exe` 只是应用商店别名，会被跳过）。
**一般留空即可**；要固定解释器就写 `$DSH_HOME/db-console/settings.json` 的 `pythonPath`，或设环境变量。

### 3. 挂到 profile

以桌面版、profile 名 `desktop` 为例。

```powershell
# 3.1 插件源码放在任意目录，用 junction 挂进 profile
$src  = "<你的插件目录>\dsh-db-console"
$prof = "$env:USERPROFILE\.dsh\profiles\desktop"
cmd /c mklink /J "$prof\node_modules\@nimoxie\dsh-db-console" $src

# 3.2 编辑 $prof\package.json 两处
#   dependencies:        "@nimoxie/dsh-db-console": "link:<你的插件目录>/dsh-db-console"
#   dsh.profile.bundles: [ ..., "@nimoxie/dsh-db-console" ]
```

> `$DSH_HOME` 不一定是 `~/.dsh`：桌面版由启动器决定。用 `echo $env:DSH_HOME` 确认，或直接看 `profiles/` 在哪个目录下。

### 4. 重启

完全退出 DSH（不是刷新页面）再启动。浏览器半区首次加载后，右侧栏「开始」页会出现「**数据库控制台**」卡片，点开即是面板。

## 数据落在哪

| 位置 | 内容 |
|---|---|
| `$DSH_HOME/db-console/connections/<连接id>.py` | 连接脚本（含参数，不含密码） |
| `$DSH_HOME/db-console/tree.json` | 分组树与排序 |
| `$DSH_HOME/db-console/secrets.json` | 密码（键为 `db-console/<连接id>`） |
| `$DSH_HOME/db-console/modes.json` | 每条连接的 `ro/confirm/rw` 覆盖层 |
| `$DSH_HOME/db-console/settings.json` | `pythonPath`、`scriptsDir` |
| 浏览器 localStorage `dsh-db-console.*` | 界面记忆：页签 / 连接 / 列宽 / 窗口列表 / 分隔条尺寸 |
| `$DSH_HOME/db-console/scripts/` | `db_run.py` + `dsh_conn.py` 运行副本 |
| `$DSH_HOME/db-console/audit.jsonl` | 每次 test / query / execute / 增删改连接与分组 |

## 常见问题

**右侧栏没有「数据库控制台」卡片**
先确认 profile 的 `bundles` 里有 `@nimoxie/dsh-db-console` 且 node_modules 的 junction 指向真实目录；再完全重启 DSH。客户端注入的服务名是 `slots` / `sidebarRightTabs`，任一不存在整段不 apply。

**连接测试失败，提示找不到 Python**
把解释器加进 `PATH`，或写 `settings.json` 的 `pythonPath`。也可以设 `DSH_DB_CONSOLE_PYTHON`。

**提示缺少 Python 驱动**
按提示 `pip install` 到**同一个解释器**。`GET /dsh-db-console/api/status` 的 `pythonDrivers` / `pythonDriversMissing` 能直接看出装了哪些。

**改了代码不生效**
`client/` 刷新页面即可；`lib/` 与 `scripts/` 必须完全退出 DSH 再启动。

## 安全说明

- 面板与模型共用 `/dsh-db-console/api` 这个本地 HTTP 前缀，由 DSH 自己的 Web 服务托管；插件**没有再叠一层鉴权**，请按「本机可信」使用。
- 密码以明文存在 `secrets.json`（`chmod 0600`，Windows 上等价物很弱）。生产库请用只读账号。
- 连接脚本是**工作区里的 Python 文件**，执行查询等于执行该文件；不要在工作区里打开不可信仓库的 `.dsh-db-console/` 目录。
- 默认 `只读`。要写就临时切到 `需审批`，写完点标签切回 `只读`。

## 开发

见 [DEVELOPMENT.md](./DEVELOPMENT.md)。

## License

MIT
