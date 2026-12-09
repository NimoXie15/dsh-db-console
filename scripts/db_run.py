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
import os
import re
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
ROW_LIMIT = 5000
# thick 模式要认的客户端库文件名（Windows / Linux / macOS）
CLIENT_LIB_NAMES = ("oci.dll",) if os.name == "nt" else ("libclntsh.so", "libclntsh.dylib")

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


# ---------------------------------------------------------------- 查询通道的硬闸
#
# 宿主那层已经做过 classify()，这里是**独立的第二道**：数据库账号未必有只读权限，
# 所以查询通道要做到「即使宿主判错，也写不进去」。

_SIDE_EFFECT_RE = re.compile(
    r"\bINTO\s+(?:OUTFILE|DUMPFILE)\b|\bLOAD_FILE\s*\(|"
    r"\bpg_(?:read|write)_(?:file|binary)_?\w*\s*\(|\blo_(?:import|export)\s*\(|"
    r"\bCOPY\b[\s\S]{0,200}?\bPROGRAM\b",
    re.IGNORECASE,
)

_READ_ONLY_SQL = {
    "oracle": "SET TRANSACTION READ ONLY",
    "dm": "SET TRANSACTION READ ONLY",
    "postgres": "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY",
    "mysql": "SET SESSION TRANSACTION READ ONLY",
}


def _mask(sql):
    """把字符串字面量与注释抹成空格，只留语句结构（长度不变）。"""
    chars = list(sql)
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        if ch in ("'", '"', "`"):
            quote = ch
            j = i + 1
            while j < n:
                if sql[j] == quote:
                    if j + 1 < n and sql[j + 1] == quote:
                        j += 2
                        continue
                    j += 1
                    break
                j += 1
            for k in range(i + 1, max(i + 1, j - 1)):
                if chars[k] != "\n":
                    chars[k] = " "
            i = j
            continue
        if ch == "-" and i + 1 < n and sql[i + 1] == "-":
            j = i
            while j < n and sql[j] != "\n":
                j += 1
            for k in range(i, j):
                chars[k] = " "
            i = j
            continue
        if ch == "/" and i + 1 < n and sql[i + 1] == "*":
            end = sql.find("*/", i + 2)
            j = n if end == -1 else end + 2
            for k in range(i, j):
                if chars[k] != "\n":
                    chars[k] = " "
            i = j
            continue
        i += 1
    return "".join(chars)


def _count_statements(sql):
    masked = _mask(sql)
    parts = masked.split(";")
    count = 0
    for index, part in enumerate(parts):
        if index == len(parts) - 1 and part.strip() == "":
            continue
        count += 1
    return count


def assert_query_only(sql):
    """查询通道的入口检查：多语句 / 可执行注释 / 带副作用的读，一律拒绝。"""
    text = sql or ""
    if "/*!" in text:
        raise ValueError("查询通道拒绝 MySQL 可执行注释（/*! ... */）：注释里的内容会被真的执行")
    if _SIDE_EFFECT_RE.search(text):
        raise ValueError("查询通道拒绝带副作用的语句（写文件 / 读服务器文件 / COPY ... PROGRAM）")
    if _count_statements(text) > 1:
        raise ValueError("查询通道一次只允许一条语句：检测到分号分隔的多条语句")
    first = text.strip().lstrip("(").split()
    word = first[0].lower() if first else ""
    if word in WRITE_PREFIXES:
        raise ValueError("拒绝执行写操作: " + word + "... 查询通道只读")


def apply_read_only(connection, kind):
    """给当前会话加只读约束：即使 SQL 判错，数据库也会拒绝写入。"""
    statement = _READ_ONLY_SQL.get(kind)
    if not statement:
        return
    try:
        cursor = connection.cursor()
        try:
            cursor.execute(statement)
        finally:
            try:
                cursor.close()
            except Exception:
                pass
    except Exception as error:  # noqa: BLE001 - 老版本不支持就退化成「只有前置检查」
        print("[read-only] 无法开启只读事务：%s" % error, file=sys.stderr)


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


def _oracle_dsn(config):
    """拼 Oracle DSN：显式 DSN 优先；否则必须有 主机 + 服务名（缺服务名会拼出 SERVICE_NAME=None）。"""
    dsn = config.get("dsn")
    if dsn:
        return dsn
    if not config.get("host"):
        raise ValueError("Oracle 连接缺主机（host）")
    if not config.get("service"):
        raise ValueError("Oracle 连接缺服务名（service）；也可以填 DSN 或用 TNS 别名")
    return "(DESCRIPTION=(ADDRESS_LIST=(ADDRESS=(PROTOCOL=TCP)(HOST=%s)(PORT=%s)))(CONNECT_DATA=(SERVICE_NAME=%s)))" % (
        config.get("host"),
        config.get("port") or 1521,
        config.get("service"),
    )


def _oracle_client_dir(config):
    """thick 模式要的 Instant Client 目录；找不到返回空串。

    顺序：连接里的 thick_lib → DSH_DB_CONSOLE_ORACLE_CLIENT → PATH 里带 oci.dll / libclntsh 的目录。
    """
    for raw in (config.get("thick_lib"), os.environ.get("DSH_DB_CONSOLE_ORACLE_CLIENT")):
        text = str(raw or "").strip()
        if text:
            return text
    for part in str(os.environ.get("PATH") or "").split(os.pathsep):
        text = part.strip()
        if text and any(os.path.exists(os.path.join(text, name)) for name in CLIENT_LIB_NAMES):
            return text
    return ""


def _has_non_ascii(text):
    try:
        str(text or "").encode("ascii")
        return False
    except UnicodeEncodeError:
        return True


def _ascii_client_dir(lib_dir):
    """给含中文的 Instant Client 目录建一个纯 ASCII 的目录联接（junction）。

    为什么需要：python-oracledb 在 Windows 的 C 层按 ANSI 代码页取路径，
    lib_dir 里有中文时加载 oci.dll 会直接失败，报 DPI-1047（看起来像「没装 64 位客户端」，
    其实客户端是好的）。junction 只是目录映射，不动用户的文件。
    建不出来就原样返回，由 _oracle_init_client 给出可读提示。
    """
    if os.name != "nt" or not lib_dir or not _has_non_ascii(lib_dir):
        return lib_dir
    import hashlib
    import subprocess
    import tempfile

    # 联接本身也不能在中文路径下：按顺序挑一个 ASCII 的父目录
    bases = [os.environ.get("LOCALAPPDATA"), os.environ.get("PUBLIC"), tempfile.gettempdir()]
    base = next((b for b in bases if b and not _has_non_ascii(b) and os.path.isdir(b)), "")
    if not base:
        return lib_dir
    tag = hashlib.sha1(str(lib_dir).encode("utf-8", "replace")).hexdigest()[:10]
    link = os.path.join(base, "dsh-db-console-oci", tag)
    lib_name = CLIENT_LIB_NAMES[0]
    try:
        if not (os.path.isdir(link) and os.path.exists(os.path.join(link, lib_name))):
            os.makedirs(os.path.dirname(link), exist_ok=True)
            subprocess.run(
                ["cmd", "/c", "mklink", "/J", link, str(lib_dir)],
                capture_output=True,
                text=True,
                timeout=20,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        if os.path.isdir(link) and os.path.exists(os.path.join(link, lib_name)):
            return link
    except Exception:  # noqa: BLE001 - 建不出联接就退回原路径
        pass
    return lib_dir


def _oracle_init_client(lib_dir):
    """初始化 thick 模式；DPI-1047 换成能指导下一步的话。"""
    import oracledb

    target = _ascii_client_dir(lib_dir)
    try:
        oracledb.init_oracle_client(lib_dir=target)
    except Exception as error:  # noqa: BLE001 - 统一转成可读提示
        if "DPI-1047" not in str(error):
            raise
        raise ValueError(
            "加载不了 Oracle 客户端库（DPI-1047）。当前填的是：" + str(lib_dir) + "。"
            "逐条检查：① 目录里要有 64 位的 oci.dll —— 要选 Instant Client Basic 包解压后的根目录，"
            "不是它的上级目录；② 路径尽量用纯英文：含中文时 Windows 上 python-oracledb 会加载失败，"
            "这条最容易被忽略；③ 缺 Visual C++ 运行库就补装对应版本。"
            "最省事：装 Instant Client Basic 19.x（64 位），解压到 C:\\oracle\\instantclient_19_25，再在表单里选它。"
        ) from error


def _thin_hint(found=""):
    """DPY-3010 的人话：thin 模式不支持 11.2 及更早，给出去哪填什么。"""
    head = (
        "这个库版本太老：python-oracledb 的 thin 模式只支持 Oracle 12.1 及以上，"
        "11.2 及更早的库必须用 thick 模式（加载 Oracle Instant Client）。"
    )
    if found:
        return head + "已找到 Instant Client：" + found + "，把它填进连接表单「自定义」页的「Instant Client 路径」后重试。"
    return (
        head
        + "修法：下载 Oracle Instant Client（Basic 包，解压即用），把解压目录填进连接表单「自定义」页的"
        + "「Instant Client 路径」，或设环境变量 DSH_DB_CONSOLE_ORACLE_CLIENT 指向该目录。"
    )


def _oracle_connect(config, password):
    """Oracle 连接：按需切 thick 模式；旧库报 DPY-3010 时自动找一次 Instant Client 再重连。"""
    import oracledb

    dsn = _oracle_dsn(config)
    lib_dir = _oracle_client_dir(config)
    if lib_dir:
        _oracle_init_client(lib_dir)
    try:
        return oracledb.connect(
            user=config.get("user"), password=password, dsn=dsn, tcp_connect_timeout=20
        )
    except oracledb.Error as error:
        if "DPY-3010" not in str(error):
            raise
        # 没配路径，但本机 PATH 里可能有 Instant Client：找到就切 thick 重连一次
        found = "" if lib_dir else _oracle_client_dir({})
        if found:
            try:
                _oracle_init_client(found)
            except ValueError:
                raise
            try:
                return oracledb.connect(
                    user=config.get("user"), password=password, dsn=dsn, tcp_connect_timeout=20
                )
            except Exception:  # noqa: BLE001 - 重连失败就退回人话提示
                pass
        raise ValueError(_thin_hint(lib_dir or found or ""))


def query_oracle(sql, config, password, read_only=True):
    connection = _oracle_connect(config, password)
    try:
        if read_only:
            apply_read_only(connection, "oracle")
        cursor = connection.cursor()
        cursor.execute(sql)
        columns, rows, truncated = _rows_from_cursor(cursor)
        return {"ok": True, "columns": columns, "rows": rows, "rowCount": len(rows), "truncated": truncated}
    finally:
        connection.close()


def query_postgres(sql, config, password, read_only=True):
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
        if read_only:
            apply_read_only(connection, "postgres")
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


def query_mysql(sql, config, password, read_only=True):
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
        if read_only:
            apply_read_only(connection, "mysql")
        with connection.cursor() as cursor:
            cursor.execute(sql)
            columns, rows, truncated = _rows_from_cursor(cursor)
            return {"ok": True, "columns": columns, "rows": rows, "rowCount": len(rows), "truncated": truncated}
    finally:
        connection.close()


def query_dm(sql, config, password, read_only=True):
    import dmPython

    connection = dmPython.connect(
        user=config.get("user"),
        password=password,
        server=config.get("host"),
        port=int(config.get("port") or 5236),
    )
    try:
        if read_only:
            apply_read_only(connection, "dm")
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
        connection = _oracle_connect(config, password)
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


def query(config, sql, password, read_only=True):
    """供连接脚本 import 用：只读查询。"""
    impl = QUERY_IMPL.get(str(config.get("kind") or "oracle").lower())
    if impl is None:
        fail("暂不支持的库种：" + str(config.get("kind")))
    return impl(sql, config, password, read_only)


def execute(config, sql, password, confirm=None):
    """供连接脚本 import 用：写入（要求 confirm 非空）。"""
    if not confirm or not str(confirm).strip():
        fail("拒绝执行：写操作必须用户明确审批。")
    return execute_generic(sql, config, password)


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
        assert_query_only(sql)
        return query(config, sql, password, read_only=True), []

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


def _read_stdin_utf8():
    """stdin 一律按 UTF-8 读。

    Windows 上 Python 默认按 ANSI 代码页（简中＝GBK）解码：GBK 的尾字节可以是 0x5C，
    中文路径里的半个字符会把反斜杠吃掉，JSON 随之变成非法转义（Invalid \\escape）。
    宿主也设了 PYTHONIOENCODING，这里是第二道保险。
    """
    stream = getattr(sys, "stdin", None)
    buffer = getattr(stream, "buffer", None)
    if buffer is not None:
        return buffer.read().decode("utf-8", "replace")
    return stream.read() if stream is not None else ""


def main(argv):
    raw = _read_stdin_utf8()
    if not raw.strip():
        fail("执行器需要从 stdin 读取 JSON 请求")
    try:
        payload = json.loads(raw)
    except Exception as error:  # noqa: BLE001
        fail("请求 JSON 解析失败: " + str(error) + "（stdin 必须是 UTF-8）")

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
