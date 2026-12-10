# DbConsole 模型操作手册

> 给模型（AI）看的速查。用户向文档见 `README.md`，实现细节见 `DEVELOPMENT.md`。
> 本文件随插件发布在安装源的 `docs/` 下；`TOOL_DESCRIPTION` 是它的精简版。

## 1. 定位

`DbConsole` 是本机查库的主入口：连接清单是全局的（不随工作区分叉），
每条连接对应一个 Python 脚本，面板（SQL 控制台）和模型共用同一套执行内核、权限闸门与审计。

## 2. 先取连接清单

```
DbConsole { action: "list_connections" }
```

返回 `{ ok, workspace, groups: [{ path, connections }], connections: [...] }`。
每条连接带 `id / name / mode (ro|confirm|rw) / host / driver / hasPassword`。
`conn_id` 就是连接 `id`；也可以写「分组/连接id」，取最后一段。

## 3. 权限（按连接，三档）

| 模式 | 读 | 写（DML / DDL） |
|---|---|---|
| `ro` | 直接执行 | 直接返回 `READ_ONLY`，没有审批入口 |
| `confirm` | 直接执行 | 对话里弹审批框，用户点允许才执行 |
| `rw` | 直接执行 | 直接执行（不弹框） |

- 写审批是 DSH 原生 `tools/pre-execute` 机制：模型拿不到凭据，**不要**传 `challenge_id` 之类参数。
- 用户点拒绝就到此为止：**不要重试、不要改写语句、不要换连接绕过**。
- `READ_ONLY` / `WRITE_DISABLED` 是用户刻意设的权限，同样不要重试。
- 即使是 `rw` 连接，动生产数据前也要先把目标、SQL、影响范围讲给用户，得到明确同意再执行。

## 4. 动作

### help —— 取本手册

```
DbConsole { action: "help" }
```

返回本文件的全文（`{ ok, guide }`）。不确定某个用法时先调它——不需要知道文件路径，也不用先读文件。

### query —— 一条只读 SQL

```
DbConsole { action: "query", conn_id: "fyr_prod", sql: "SELECT ...", offset: 0, limit: 1000 }
```

- `offset` 默认 0，`limit` 默认 1000、最大 5000；只对读语句生效。
- 返回 `{ ok, kind, columns, rows, rowCount, hasMore, offset, sessionId }`。
- `hasMore: true` 表示还有下一页，用 `offset += rowCount` 继续取；不要一次拉全表。

### execute —— 一条写入

```
DbConsole { action: "execute", conn_id: "fyr_prod", sql: "UPDATE ..." }
```

- DML / DDL 同权；单条语句独立事务，执行完立即提交。
- 返回 `{ ok, kind, confirmed, affectedRows, message }`。

### run_script —— 多语句事务

```
DbConsole { action: "run_script", conn_id: "fyr_prod",
             statements: ["UPDATE a SET ...", "INSERT INTO b ..."] }
```

- 同一连接内按顺序执行，**全部成功才 COMMIT，任何一条失败整体 ROLLBACK**。
- 语句全部是 read 时走只读事务（同一快照），`ro` 连接也能用。
- 含写语句时按连接模式判定；`confirm` 连接会先弹一次审批（覆盖整个脚本）。
- 返回 `{ ok, readonly, affectedRows, results: [{ index, statement, kind, columns?, rows?, affectedRows? }] }`。
- 适合「DELETE + INSERT」「批量 UPDATE 必须一起生效」这类场景；不要用它跑互相独立、允许部分成功的语句。

### schema / preview / test

```
DbConsole { action: "schema", conn_id, table: "HME_ITEM" }
DbConsole { action: "preview", conn_id, table: "HME_ITEM", limit: 50 }
DbConsole { action: "test", conn_id }
```

- `schema` 走数据字典查询（列名/类型/可空），三种模式都能用；不传 `table` 返回表清单。
- `preview` 按方言取前 N 行（默认 50，最大 200）。
- `test` 测连通性，返回 `user / ms / runner`。

## 5. 锁与超时

- 执行器连库后会按库种设置锁等待超时（默认 5 秒，用户在面板「设置」里可改）：
  Oracle `ddl_lock_timeout`、PG `lock_timeout`、MySQL `lock_wait_timeout`。
  达梦没有会话级语法，用 dm.ini 的库级 `LOCK_TIMEOUT`（默认有上限）。
- 等锁超时会直接报错（例如 `ORA-00054`、`lock wait timeout`），不会无限排队。
- 遇到锁超时：先查锁/确认对方事务，不要反复重试同一语句；DDL 尤其要先确认没有长事务持有表锁。
- 单次执行 120 秒超时（host 侧杀本地进程）；库端会话可能残留，见「已知边界」。

## 6. 错误码

| 码 | 含义 | 该怎么做 |
|---|---|---|
| `READ_ONLY` | 连接是 ro，写入被拒 | 停；告诉用户需要时切权限 |
| `WRITE_DISABLED` | 插件总闸是只读 | 停；告诉用户去设置里改写入权限 |
| `NEEDS_CONFIRMATION` | 审批闸门不可用（DSH 版本/注册失败） | 把语句与影响讲给用户，停下等回复 |
| `NOT_FOUND` | conn_id 不存在 | 先 `list_connections` |
| `INVALID_ARGUMENT` | 参数缺失/非法 | 补参数重试一次 |
| `DRIVER_ERROR` | 驱动/连接/数据库报错 | 读错误原文；连接问题先 `test` |

## 7. 安全约定（硬规则）

1. 写数据前必须让用户明确同意（即使在 `rw` 连接上）；`DDL` 需要更明确的确认。
2. 不构造、不请求、不复用任何审批凭据。
3. 不通过改连接模式、换连接、拆语句等方式绕过 `READ_ONLY`。
4. 不在脚本里做用户没要求的数据变更；`run_script` 的语句要有对应关系。
5. 敏感数据（密码、令牌）不写进 SQL、日志或回答。

## 8. 常见场景

- **看表结构**：`schema`，必要时加 `table`。
- **翻页查大表**：`query` + `offset/limit`，按 `hasMore` 继续。
- **成对改数**：`run_script`（DELETE+INSERT、批量 UPDATE）。
- **改表结构**：`execute` 一条 DDL；先确认锁与备份，注意 Oracle/MySQL 的 DDL 隐式提交。
- **排查锁**：`query` 查 `v$session` / `v$lock`（需要 DBA 权限，普通账号可能看不到全量）。

## 9. 已知边界

- 每次执行是一个短命 Python 进程：没有连接池、没有会话管理，`sessionId` 只在本次执行内有效。
- 单条查询结果上限 5000 行（超出 `truncated`）；模型侧没有导出能力，大结果让用户从面板导出 CSV。
- 120 秒超时会杀掉本地进程，但数据库端会话可能残留一段时间（Oracle 等 PMON 回收）。
- `classify()` 对多语句保守判写（防 `SELECT 1; DELETE ...`）；要原子执行多条语句用 `run_script`。
- 只读账号兜底仍然是最后一道防线：插件层的判定不替代数据库权限。
