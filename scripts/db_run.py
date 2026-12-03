# -*- coding: utf-8 -*-
"""dsh-db-console 统一执行器：一条连接的查询/写入都经这里跑。

调用方式（stdin 进 JSON、stdout 出 JSON）：

    {"sql": "select 1 from dual", "mode": "query", "config": {...}, "password": "..."}
    {"sql": "update ...", "mode": "execute", "config": {...}, "password": "...", "confirm": "..."}

入口是每个连接自己的脚本（projects/<项目>/<连接id>.py）：它把自身 CONFIG 与密码喂进来，
因此连接的参数只有一处真相（脚本），这里只负责执行。

约定：
  - 只读通道拒绝一切写语句（与技能脚本同一套前缀判定）；
  - 写入通道要求 confirm 非空，并在执行前打印目标库与 SQL 摘要（留痕）；
  - 结果行数上限 5000，超出置 truncated。
    （原为 500，但数据字典查询会超过：库里 742 个对象时被砍到 500，
      排在字母序后面的视图就查不到 —— SQL 补全的词源因此缺对象。）
"""
import json
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
ROW_LIMIT = 5000

WRITE_PREFIXES = (
    "insert",
    "update",
    "delete",
    "drop",
    "alter",
    "create",
    "truncate",
    "merge",
    "grant",
    "revoke",
    "rename",
    "comment",
)


def fail(message):
    """失败也按协议输出，让宿主直接拿到可读原因。"""
    print(json.dumps({"ok": False, "error": str(message)}, ensure_ascii=False))
    sys.exit(0)


# ---------------------------------------------------------------- 各库种实现


def _rows_from_cursor(cursor):
    columns = [d[0] for d in cursor.description] if cursor.description else []
    # 多取一行用来判断「还有没有更多」。
    # 用 fetchmany 而不是 fetchall()：fetchall 会先把整张表拉进内存、再切片丢掉，
    # 一条没加条件的 SELECT * 打到千万行表上就会把进程撑爆（AI 直接调 query 时没有分页下推）。
    rows = cursor.fetchmany(ROW_LIMIT + 1)
    truncated = len(rows) > ROW_LIMIT
    if truncated:
        rows = rows[:ROW_LIMIT]
    return columns, [[None if v is None else str(v) for v in row] for row in rows], truncated


def query_oracle(sql, config, password):
    import oracledb

    dsn = config.get("dsn") or "(DESCRIPTION=(ADDRESS_LIST=(ADDRESS=(PROTOCOL=TCP)(HOST=%s)(PORT=%s)))(CONNECT_DATA=(SERVICE_NAME=%s)))" % (
        config.get("host"),
        config.get("port") or 1521,
        config.get("service"),
    )
    if config.get("thick_lib"):
        oracledb.init_oracle_client(lib_dir=config["thick_lib"])
    connection = oracledb.connect(
        user=config.get("user"), password=password, dsn=dsn, tcp_connect_timeout=20
    )
    try:
        cursor = connection.cursor()
        cursor.execute(sql)
        columns, rows, truncated = _rows_from_cursor(cursor)
        return {"ok": True, "columns": columns, "rows": rows, "rowCount": len(rows), "truncated": truncated}
    finally:
        connection.close()


def query_postgres(sql, config, password):
    import psycopg

    connection = psycopg.connect(
        host=config.get("host"),
        port=config.get("port") or 5432,
        dbname=config.get("service") or config.get("database"),
        user=config.get("user"),
        password=password,
        connect_timeout=20,
    )
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql)
            columns = [d[0] for d in cursor.description] if cursor.description else []
            # 同 _rows_from_cursor：不要 fetchall 整表，只多取一行判断是否还有更多
            rows = cursor.fetchmany(ROW_LIMIT + 1)
            truncated = len(rows) > ROW_LIMIT
            rows = rows[:ROW_LIMIT] if truncated else rows
            return {
                "ok": True,
                "columns": columns,
                "rows": [[None if v is None else str(v) for v in row] for row in rows],
                "rowCount": len(rows),
                "truncated": truncated,
            }
    finally:
        connection.close()


def query_mysql(sql, config, password):
    """MySQL 与 MariaDB 共用这个实现（pymysql 同时支持两边）；两个库种在插件里是独立选项。"""
    import pymysql

    connection = pymysql.connect(
        host=config.get("host"),
        port=int(config.get("port") or 3306),
        database=config.get("service") or config.get("database"),
        user=config.get("user"),
        password=password,
        connect_timeout=20,
        charset="utf8mb4",
        cursorclass=pymysql.cursors.Cursor,
    )
    try:
        with connection.cursor() as cursor:
            cursor.execute(sql)
            columns, rows, truncated = _rows_from_cursor(cursor)
            return {"ok": True, "columns": columns, "rows": rows, "rowCount": len(rows), "truncated": truncated}
    finally:
        connection.close()


def query_dm(sql, config, password):
    import dmPython

    connection = dmPython.connect(
        user=config.get("user"),
        password=password,
        server=config.get("host"),
        port=int(config.get("port") or 5236),
    )
    try:
        cursor = connection.cursor()
        cursor.execute(sql)
        columns, rows, truncated = _rows_from_cursor(cursor)
        return {"ok": True, "columns": columns, "rows": rows, "rowCount": len(rows), "truncated": truncated}
    finally:
        connection.close()


QUERY_IMPL = {
    "oracle": query_oracle,
    "postgres": query_postgres,
    "postgresql": query_postgres,
    "mysql": query_mysql,
    "mariadb": query_mysql,
    "dm": query_dm,
    "dameng": query_dm,
}

WRITE_IMPL = {"oracle": query_oracle}  # 写入复用同一套连接，只是事务处理不同


def execute_generic(sql, config, password):
    """通用写入：按库种连接，执行后 COMMIT，返回影响行数。"""
    kind = config.get("kind") or "oracle"
    if kind == "oracle":
        import oracledb

        dsn = config.get("dsn") or "(DESCRIPTION=(ADDRESS_LIST=(ADDRESS=(PROTOCOL=TCP)(HOST=%s)(PORT=%s)))(CONNECT_DATA=(SERVICE_NAME=%s)))" % (
            config.get("host"),
            config.get("port") or 1521,
            config.get("service"),
        )
        if config.get("thick_lib"):
            oracledb.init_oracle_client(lib_dir=config["thick_lib"])
        connection = oracledb.connect(
            user=config.get("user"), password=password, dsn=dsn, tcp_connect_timeout=20
        )
        try:
            cursor = connection.cursor()
            cursor.execute(sql)
            if cursor.description:
                connection.rollback()
                fail("检测到返回结果集的语句（非写入），已回滚，未提交。")
            affected = cursor.rowcount
            connection.commit()
            return {"ok": True, "message": "已提交，受影响行数: " + str(affected if affected is not None else "N/A"), "affectedRows": affected}
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()
    if kind in ("postgres", "postgresql"):
        import psycopg

        connection = psycopg.connect(
            host=config.get("host"),
            port=config.get("port") or 5432,
            dbname=config.get("service") or config.get("database"),
            user=config.get("user"),
            password=password,
            connect_timeout=20,
        )
        try:
            with connection.cursor() as cursor:
                cursor.execute(sql)
                affected = cursor.rowcount
            connection.commit()
            return {"ok": True, "message": "已提交，受影响行数: " + str(affected), "affectedRows": affected}
        finally:
            connection.close()
    if kind in ("mysql", "mariadb"):
        import pymysql

        connection = pymysql.connect(
            host=config.get("host"),
            port=int(config.get("port") or 3306),
            database=config.get("service") or config.get("database"),
            user=config.get("user"),
            password=password,
            connect_timeout=20,
            charset="utf8mb4",
        )
        try:
            with connection.cursor() as cursor:
                cursor.execute(sql)
                affected = cursor.rowcount
            connection.commit()
            return {"ok": True, "message": "已提交，受影响行数: " + str(affected), "affectedRows": affected}
        finally:
            connection.close()
    if kind in ("dm", "dameng"):
        # 达梦：dmPython 默认不自动提交，写入必须显式 commit；出错要 rollback，
        # 否则连接关闭时的行为取决于服务器配置，可能留下悬空事务。
        import dmPython

        connection = dmPython.connect(
            user=config.get("user"),
            password=password,
            server=config.get("host"),
            port=int(config.get("port") or 5236),
        )
        try:
            cursor = connection.cursor()
            cursor.execute(sql)
            # 与 Oracle 分支同口径：返回结果集的语句说明不是写入，回滚后报错。
            if cursor.description:
                connection.rollback()
                fail("检测到返回结果集的语句（非写入），已回滚，未提交。")
            affected = cursor.rowcount
            connection.commit()
            return {
                "ok": True,
                "message": "已提交，受影响行数: " + str(affected if affected is not None else "N/A"),
                "affectedRows": affected,
            }
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()
    fail("写入暂不支持的库种：" + kind)


# ---------------------------------------------------------------- 对外接口


def _prepare(payload):
    return dict(payload.get("config") or {})


def _password(payload, config):
    # 密码只从宿主传入；脚本里始终只有 secret_ref，没有明文
    return payload.get("password") or ""


def query(config, sql, password):
    """供连接脚本 import 用：只读查询。"""
    impl = QUERY_IMPL.get(str(config.get("kind") or "oracle").lower())
    if impl is None:
        fail("暂不支持的库种：" + str(config.get("kind")))
    return impl(sql, config, password)


def execute(config, sql, password, confirm=None):
    """供连接脚本 import 用：写入（要求 confirm 非空）。"""
    if not confirm or not str(confirm).strip():
        fail("拒绝执行：写操作必须用户明确审批。")
    return execute_generic(sql, config, password)


def _first_word(sql):
    stripped = sql.strip().lstrip("(")
    return stripped.split()[0].lower() if stripped else ""


def run_request(payload):
    """统一入口：连接脚本与宿主都调它，闸门只有这一处。

    query   —— 只读通道，写语句直接拒绝；
    execute —— 必须有非空 confirm（宿主面板的写闸门在这里落到执行层）。
    返回 (result_dict, log_lines)；失败时抛出异常（含 SystemExit 形式的拒绝）。
    """
    sql = payload.get("sql") or ""
    mode = payload.get("mode") or "query"
    config = _prepare(payload)
    password = _password(payload, config)

    if mode == "query":
        first = _first_word(sql)
        if first in WRITE_PREFIXES:
            fail("拒绝执行写操作: " + first + "... 查询通道只读；写操作请走受控写入路径（需用户明确审批）")
        return query(config, sql, password), []

    if mode == "execute":
        confirm = payload.get("confirm") or ""
        if not str(confirm).strip():
            fail("拒绝执行：写操作必须用户明确审批（缺少 confirm）。")
        preview = " ".join(sql.strip().split())
        logs = [
            "执行写入，审批说明: " + str(confirm).strip(),
            "SQL 摘要: " + preview[:300] + ("..." if len(preview) > 300 else ""),
        ]
        return execute_generic(sql, config, password), logs

    fail("未知 mode：" + str(mode))


def main(argv):
    raw = sys.stdin.read()
    if not raw.strip():
        fail("执行器需要从 stdin 读取 JSON 请求")
    try:
        payload = json.loads(raw)
    except Exception as error:  # noqa: BLE001
        fail("请求 JSON 解析失败: " + str(error))

    config = _prepare(payload)
    label = config.get("name") or config.get("id") or "?"
    try:
        result, logs = run_request(payload)
    except SystemExit:
        raise
    except Exception as error:  # noqa: BLE001
        fail(str(error))
    for line in logs:
        print("[%s] %s" % (label, line))
    result["label"] = label
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv[1:])
