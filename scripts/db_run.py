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

# worker 模式按行读 stdin：Windows 默认 ANSI 代码页会在中文 + 反斜杠时吃掉 JSON 转义
try:
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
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
    for part in parts:
        if part.strip() == "":
            continue
        count += 1
    return count


def _ast_verdict(sql, kind):
    """用 sqlglot 做 AST 判定：'read' / 'write' / None（未安装）。

    解析失败返回 'write'（保守：宁可误判成写）；未安装返回 None，调用方退回正则。
    """
    # FOR UPDATE/SHARE 在 AST 里仍是 Select，但它会加锁，单独判掉
    if re.search(r"\bFOR\s+(?:UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b", sql or "", re.IGNORECASE):
        return "write"
    try:
        import sqlglot
    except Exception:  # noqa: BLE001 - 没装就降级
        return None
    dialect = {
        "oracle": "oracle",
        "dm": "oracle",
        "dameng": "oracle",
        "postgres": "postgres",
        "postgresql": "postgres",
        "mysql": "mysql",
        "mariadb": "mysql",
    }.get(str(kind or "").lower())
    try:
        expressions = sqlglot.parse(sql, read=dialect) if dialect else sqlglot.parse(sql)
    except Exception:  # noqa: BLE001 - 解析失败按写处理
        return "write"
    if not expressions:
        return "write"
    write_names = (
        "Insert", "Update", "Delete", "Merge", "Create", "Drop", "Alter",
        "TruncateTable", "Grant", "Revoke", "Comment", "Rename",
    )
    write_types = tuple(getattr(sqlglot.exp, name) for name in write_names if hasattr(sqlglot.exp, name))
    # 白名单：只有这些顶层类型才算「读」。CALL / EXEC / LOCK TABLE / BEGIN ... END
    # 以及 sqlglot 以后新增的节点都会落到「不认识」分支，按写处理，避免黑名单漏判。
    read_names = ("Select", "Union", "Intersect", "Except", "Subquery", "With", "Describe", "Show", "Explain")
    read_types = tuple(getattr(sqlglot.exp, name) for name in read_names if hasattr(sqlglot.exp, name))
    into_type = getattr(sqlglot.exp, "Into", None)
    for expression in expressions:
        if expression is None:
            continue
        # 顶层是写语句，或 CTE / 子查询里藏了写（WITH x AS (INSERT ...) SELECT ...）
        if isinstance(expression, write_types):
            return "write"
        if not isinstance(expression, read_types):
            return "write"
        for _ in expression.find_all(*write_types):
            return "write"
        # PG 的 SELECT ... INTO 新表（CTAS）在 AST 里仍是 Select，单独判掉
        if into_type is not None and expression.find(into_type) is not None:
            return "write"
    return "read"


def sqlglot_available():
    """宿主 /status 用：装了 sqlglot 才走 AST 判定。"""
    try:
        import sqlglot  # noqa: F401
        return True
    except Exception:  # noqa: BLE001
        return False


def assert_query_only(sql, kind=None):
    """查询通道入口检查：先 AST（装了 sqlglot 时），再正则兜底。

    AST 把「看着像读、实际会写/锁」的语句也拦住；正则继续负责多语句、
    可执行注释、带副作用的读（sqlglot 不一定覆盖）。
    """
    text = sql or ""
    verdict = _ast_verdict(text, kind)
    if verdict == "write":
        raise ValueError("查询通道拒绝执行写语句（AST 判定；解析失败也按写处理）")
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


# 锁等待超时（秒）：0 表示不设，等价于数据库默认（可能无限等）。
# 由 run_request 从 payload 的 lock_timeout_seconds 注入，连接建立后立刻应用。
_LOCK_TIMEOUT_SECONDS = 0


def apply_lock_timeout(connection, kind):
    """给会话设锁等待超时，避免 DDL / 写操作无限期排队。

    - Oracle：ddl_lock_timeout（11g+，只影响 DDL；DML 行锁不受它控制）
    - 达梦：LOCK_TIMEOUT
    - PostgreSQL：lock_timeout（只影响等锁，不影响语句本身的执行时长）
    - MySQL / MariaDB：lock_wait_timeout（MDL）+ innodb_lock_wait_timeout（行锁）

    设置失败只记日志、不中断：老版本或权限不足时退回数据库默认行为。
    """
    seconds = _LOCK_TIMEOUT_SECONDS
    if not seconds or seconds <= 0:
        return
    statements = []
    if kind == "oracle":
        statements.append("ALTER SESSION SET ddl_lock_timeout = %d" % seconds)
    elif kind in ("postgres", "postgresql"):
        statements.append("SET lock_timeout = '%dms'" % (seconds * 1000))
    elif kind in ("mysql", "mariadb"):
        statements.append("SET SESSION lock_wait_timeout = %d" % seconds)
        statements.append("SET SESSION innodb_lock_wait_timeout = %d" % seconds)
    # 达梦没有会话级 LOCK_TIMEOUT 语法（实测 SET/ALTER SESSION 都报语法错误）：
    # 它的 LOCK_TIMEOUT 是 dm.ini 的库级参数（默认有上限），由 DBA 配置，这里不设。
    for statement in statements:
        try:
            cursor = connection.cursor()
            try:
                cursor.execute(statement)
            finally:
                try:
                    cursor.close()
                except Exception:
                    pass
        except Exception as error:  # noqa: BLE001 - 不支持就退回默认
            print("[lock-timeout] 设置失败（%s）：%s" % (statement, error), file=sys.stderr)


# 取当前会话 id（审计与排查用）。达梦按 Oracle 兼容写法试，取不到就跳过。
_SESSION_SQL = {
    "oracle": "SELECT SYS_CONTEXT('USERENV','SID') FROM DUAL",
    "dm": "SELECT SYS_CONTEXT('USERENV','SID') FROM DUAL",
    "dameng": "SELECT SYS_CONTEXT('USERENV','SID') FROM DUAL",
    "postgres": "SELECT pg_backend_pid()",
    "postgresql": "SELECT pg_backend_pid()",
    "mysql": "SELECT CONNECTION_ID()",
    "mariadb": "SELECT CONNECTION_ID()",
}


def fetch_session_id(connection, kind):
    """当前会话 id；取不到返回 None（不中断执行）。

    必须在 apply_read_only 之后调用：只读事务要求「事务开始时」设置，
    这里自己发一条 SELECT 不会影响它，但顺序上放后面更稳。
    """
    sql = _SESSION_SQL.get(kind)
    if not sql:
        return None
    try:
        cursor = connection.cursor()
        try:
            cursor.execute(sql)
            row = cursor.fetchone()
            return None if row is None else str(row[0])
        finally:
            try:
                cursor.close()
            except Exception:
                pass
    except Exception:  # noqa: BLE001 - 取不到就不记
        return None


def fail(message):
    """失败也按协议输出，让宿主直接拿到可读原因。"""
    print(json.dumps({"ok": False, "error": str(message)}, ensure_ascii=False))
    sys.exit(0)


# ---------------------------------------------------------------- 驱动加载与达梦运行前准备


# import 失败统一提示：模块名 → pip 安装名（psycopg 的二进制包要写 extras）
_DRIVER_PIP_NAMES = {
    "oracledb": "oracledb",
    "pymysql": "pymysql",
    "psycopg": "psycopg[binary]",
    "dmPython": "dmPython",
    "sqlglot": "sqlglot",
}


def _require(module, pip_name=None, kind=None):
    """导入第三方驱动；缺库时抛中文可读提示（宿主/用户照提示安装）。

    只包 ModuleNotFoundError：驱动内部其它错误（连接失败、DLL 加载失败等）原样抛出。
    """
    import importlib

    try:
        return importlib.import_module(module)
    except ModuleNotFoundError as error:
        pip_name = pip_name or _DRIVER_PIP_NAMES.get(module, module)
        kind = kind or module
        raise RuntimeError(
            "缺少数据库驱动：%s（对应 %s 连接）。在插件「设置」里点「安装驱动」，或手动执行：%s -m pip install %s"
            % (module, kind, sys.executable, pip_name)
        ) from error


# 达梦 dmPython（delvewheel 打包）把依赖 DLL 平铺在 site-packages，OpenSSL 相关 DLL 在
# site-packages/dmssl。达梦官方解法就是把这些目录放进 DLL 搜索路径，所以在 import /
# connect dmPython 之前注册目录、prepend PATH 并按依赖顺序预载 DLL。
_DM_DLLS = ("libeay32.dll", "ssleay32.dll", "msvcr100.dll", "msvcp100.dll")
_DM_CRYPTO_ERROR_RE = re.compile(r"-70089|加密模块|encrypt", re.IGNORECASE)
_DM_RUNTIME_DIAG = None
_DM_DLL_DIR_HANDLES = []  # os.add_dll_directory 的 cookie 必须保住，否则目录会被移除


def _dm_site_dirs():
    """定位 dmPython 所在 site-packages 与同级 dmssl 目录，并补外部达梦客户端目录。"""
    import importlib.util

    try:
        spec = importlib.util.find_spec("dmPython")
    except Exception:  # noqa: BLE001 - 包损坏时按未找到处理，交由 _require 报缺驱动
        spec = None
    dirs = []
    if spec is not None:
        locations = list(getattr(spec, "submodule_search_locations", None) or [])
        origin = getattr(spec, "origin", None)
        site_dir = None
        if locations:
            # dmPython 是包：包目录的父目录就是 site-packages
            site_dir = os.path.dirname(os.path.abspath(locations[0]))
        elif origin and origin not in ("built-in", "frozen"):
            # Windows wheel 实际是单文件扩展模块：site-packages/dmPython.cp38-win_amd64.pyd
            site_dir = os.path.dirname(os.path.abspath(origin))
        dmssl_dir = os.path.join(site_dir, "dmssl") if site_dir else ""
        if site_dir and os.path.exists(site_dir):
            dirs.append(site_dir)
        if dmssl_dir and os.path.exists(dmssl_dir):
            dirs.append(dmssl_dir)

    # 外部达梦客户端目录：只在含 dmdpi.dll 时收录，排在 wheel 自身目录之后（只补缺）
    try:
        roots = [
            str(os.environ.get("DSH_DB_CONSOLE_DM_CLIENT") or "").strip(),
            str(os.environ.get("DM_HOME") or "").strip(),
            str(os.environ.get("DAMENG_HOME") or "").strip(),
        ]
        candidates = []
        for root in roots:
            if not root:
                continue
            candidates.extend([
                root,
                os.path.join(root, "bin"),
                os.path.join(root, "drivers"),
                os.path.join(root, "drivers", "dpi"),
                os.path.join(root, "dmclient"),
                os.path.join(root, "client"),
                os.path.join(root, "client", "bin"),
            ])
        seen = {os.path.normcase(os.path.normpath(d)) for d in dirs}
        for candidate in candidates:
            try:
                key = os.path.normcase(os.path.normpath(candidate))
                if key in seen or not os.path.isdir(candidate):
                    continue
                if not any(name.lower() == "dmdpi.dll" for name in os.listdir(candidate)):
                    continue
            except Exception:  # noqa: BLE001 - 单个目录读失败跳过
                continue
            seen.add(key)
            dirs.append(candidate)
    except Exception:  # noqa: BLE001 - 诊断辅助，读目录失败不影响主流程
        pass
    return dirs


def _prepare_dm_runtime(force=False):
    """达梦运行前准备：注册 DLL 目录、prepend PATH、按顺序预载 OpenSSL/CRT DLL。

    幂等：默认只执行一次并返回缓存的诊断；force=True 强制重新注册并预载（-70089 重试用）。
    非 Windows 直接返回空诊断（达梦在 Linux 上另有机制）。
    返回 {"dirs": [...], "preloaded": [...], "failed": [...], "missing": [...], "sources": {...}}。
    """
    global _DM_RUNTIME_DIAG
    if os.name != "nt":
        return {"dirs": [], "preloaded": [], "failed": [], "missing": [], "sources": {}}
    if _DM_RUNTIME_DIAG is not None and not force:
        return _DM_RUNTIME_DIAG

    dirs = _dm_site_dirs()
    diag = {"dirs": [], "preloaded": [], "failed": []}

    add_dll_directory = getattr(os, "add_dll_directory", None)
    current_parts = [p for p in str(os.environ.get("PATH") or "").split(os.pathsep) if p]
    seen = {os.path.normcase(os.path.normpath(p)) for p in current_parts}
    prepend = []
    for directory in dirs:
        if add_dll_directory is not None:
            try:
                _DM_DLL_DIR_HANDLES.append(add_dll_directory(directory))
            except (AttributeError, OSError):
                pass
        if directory not in diag["dirs"]:
            diag["dirs"].append(directory)
        key = os.path.normcase(os.path.normpath(directory))
        if key not in seen:
            prepend.append(directory)
            seen.add(key)
    if prepend:
        os.environ["PATH"] = os.pathsep.join(prepend + current_parts)

    # 按顺序预载：libeay32 必须先于 ssleay32（否则后者报 ERROR_PROC_NOT_FOUND=127）
    import ctypes

    for name in _DM_DLLS:
        candidate = name
        for directory in dirs:
            path = os.path.join(directory, name)
            if os.path.exists(path):
                candidate = path
                break
        try:
            ctypes.WinDLL(candidate)
            diag["preloaded"].append(name)
        except Exception as error:  # noqa: BLE001 - 32/64 位不匹配/缺文件/缺导出：记录但不中断
            diag["failed"].append("%s: %s" % (name, error))

    # 补缺诊断：失败的 DLL 可能只是当时搜索路径没生效，再找一遍重试一次
    missing = [name for name in _DM_DLLS if name not in diag["preloaded"]]
    located = {}
    for name in missing:
        for directory in dirs:
            path = os.path.join(directory, name)
            if not os.path.exists(path):
                continue
            located.setdefault(name, directory)
            try:
                ctypes.WinDLL(path)
            except Exception:  # noqa: BLE001 - 仍然失败：留在 failed/missing 里
                continue
            if name not in diag["preloaded"]:
                diag["preloaded"].append(name)
            diag["failed"] = [item for item in diag["failed"] if not str(item).startswith(name + ":")]
            break
    diag["missing"] = [name for name in _DM_DLLS if name not in diag["preloaded"]]
    # 只记录最终仍缺的 DLL 是在哪个目录里找到的（找不到不记）
    diag["sources"] = {name: located[name] for name in diag["missing"] if name in located}

    _DM_RUNTIME_DIAG = diag
    return diag


def _is_dm_crypto_error(error):
    """达梦 -70089 加密模块加载失败（含英文 encrypt 变体）。"""
    return bool(_DM_CRYPTO_ERROR_RE.search(str(error or "")))


def _dm_crypto_message(error, diag, original=None):
    """-70089 重试仍失败时的人话提示：原始错误 + 安装建议 + DLL 诊断。"""
    text = str(error or "")
    original_text = str(original) if original is not None else text
    lines = [
        "达梦驱动缺少依赖 DLL（-70089 加密模块加载失败）。",
        "请确认 dmPython 已正确安装（pip install --force-reinstall dmPython）。",
        "原始错误：" + original_text,
    ]
    if original is not None and text != original_text:
        lines.append("重试错误：" + text)
    lines.append("DLL 诊断（已注册目录）：" + ("；".join(diag.get("dirs") or []) or "（无）"))
    lines.append("已预载 DLL：" + ("、".join(diag.get("preloaded") or []) or "（无）"))
    lines.append("预载失败的 DLL：" + ("；".join(diag.get("failed") or []) or "（无）"))
    if "missing" in diag:
        lines.append("仍缺的 DLL：" + ("、".join(diag.get("missing") or []) or "无"))
    if diag.get("sources"):
        lines.append("DLL 来源：" + "；".join("%s=%s" % (name, directory) for name, directory in diag["sources"].items()))
    return "\n".join(lines)


def _dm_connect(config, password):
    """达梦建连：先做 DLL 准备；-70089 失败时强制重载并只重试 connect 一次。

    重试只包住 connect：已经发出的 SQL 不会重放，写操作不会因重试重复执行。
    """
    _prepare_dm_runtime()
    dmPython = _require("dmPython", "dmPython", str(config.get("kind") or "dm"))
    kwargs = {
        "user": config.get("user"),
        "password": password,
        "server": config.get("host"),
        "port": int(config.get("port") or 5236),
    }
    try:
        return dmPython.connect(**kwargs)
    except Exception as error:  # noqa: BLE001 - 只对加密模块错误做一次重试
        if not _is_dm_crypto_error(error):
            raise
        first_error = error
    diag = _prepare_dm_runtime(force=True)
    try:
        return dmPython.connect(**kwargs)
    except Exception as retry_error:  # noqa: BLE001 - 统一转成人话提示
        raise RuntimeError(_dm_crypto_message(retry_error, diag, original=first_error)) from retry_error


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

    顺序：连接里的 thick_lib → DSH_DB_CONSOLE_ORACLE_CLIENT → PATH 里带 oci.dll / libclntsh 的目录
    → 插件自己建过的 ASCII junction 缓存（中文路径用过一次之后就能自动复用）。
    """
    for raw in (config.get("thick_lib"), os.environ.get("DSH_DB_CONSOLE_ORACLE_CLIENT")):
        text = str(raw or "").strip()
        if text:
            return text
    for part in str(os.environ.get("PATH") or "").split(os.pathsep):
        text = part.strip()
        if text and any(os.path.exists(os.path.join(text, name)) for name in CLIENT_LIB_NAMES):
            return text
    cached = _cached_client_dirs()
    if cached:
        return cached[0]
    return ""


def _has_non_ascii(text):
    try:
        str(text or "").encode("ascii")
        return False
    except UnicodeEncodeError:
        return True


def _cached_client_dirs():
    """插件自己建过的 ASCII junction 缓存目录（%LOCALAPPDATA%/dsh-db-console-oci/*）。"""
    if os.name != "nt":
        return []
    import tempfile

    found = []
    bases = [os.environ.get("LOCALAPPDATA"), os.environ.get("PUBLIC"), tempfile.gettempdir()]
    for base in bases:
        if not base or _has_non_ascii(base):
            continue
        root = os.path.join(base, "dsh-db-console-oci")
        try:
            names = os.listdir(root)
        except OSError:
            continue
        for name in names:
            path = os.path.join(root, name)
            if not os.path.isdir(path):
                continue
            if any(os.path.exists(os.path.join(path, lib)) for lib in CLIENT_LIB_NAMES) and path not in found:
                found.append(path)
    return found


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
    oracledb = _require("oracledb", "oracledb", "oracle")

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
        return head + "已找到 Instant Client：" + found + "，并已自动用 thick 模式重试，但仍失败；请检查客户端版本/位数，或把该路径填进连接表单「自定义」页的「Instant Client 路径」。"
    return (
        head
        + "本机自动检测（连接、环境变量、PATH、插件缓存）没有找到 Instant Client。"
        + "修法：下载 Oracle Instant Client（Basic 包，解压即用），把解压目录填进连接表单「自定义」页的"
        + "「Instant Client 路径」或插件「设置」里的 Oracle Client，或设环境变量 DSH_DB_CONSOLE_ORACLE_CLIENT 指向该目录。"
    )


def _oracle_connect(config, password):
    """Oracle 连接：按需切 thick 模式；旧库报 DPY-3010 时自动找一次 Instant Client 再重连。"""
    oracledb = _require("oracledb", "oracledb", "oracle")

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
        apply_lock_timeout(connection, "oracle")
        session_id = fetch_session_id(connection, "oracle")
        cursor = connection.cursor()
        cursor.execute(sql)
        columns, rows, truncated = _rows_from_cursor(cursor)
        return {"ok": True, "columns": columns, "rows": rows, "rowCount": len(rows), "truncated": truncated, "sessionId": session_id}
    finally:
        connection.close()


def query_postgres(sql, config, password, read_only=True):
    psycopg = _require("psycopg", "psycopg[binary]", "postgres")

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
        apply_lock_timeout(connection, "postgres")
        session_id = fetch_session_id(connection, "postgres")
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
                "sessionId": session_id,
            }
    finally:
        connection.close()


def query_mysql(sql, config, password, read_only=True):
    """MySQL 与 MariaDB 共用这个实现（pymysql 同时支持两边）；两个库种在插件里是独立选项。"""
    pymysql = _require("pymysql", "pymysql", "mysql")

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
        apply_lock_timeout(connection, "mysql")
        session_id = fetch_session_id(connection, "mysql")
        with connection.cursor() as cursor:
            cursor.execute(sql)
            columns, rows, truncated = _rows_from_cursor(cursor)
            return {"ok": True, "columns": columns, "rows": rows, "rowCount": len(rows), "truncated": truncated, "sessionId": session_id}
    finally:
        connection.close()


def query_dm(sql, config, password, read_only=True):
    connection = _dm_connect(config, password)
    try:
        if read_only:
            apply_read_only(connection, "dm")
        apply_lock_timeout(connection, "dm")
        session_id = fetch_session_id(connection, "dm")
        cursor = connection.cursor()
        cursor.execute(sql)
        columns, rows, truncated = _rows_from_cursor(cursor)
        return {"ok": True, "columns": columns, "rows": rows, "rowCount": len(rows), "truncated": truncated, "sessionId": session_id}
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
            apply_lock_timeout(connection, "oracle")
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
        psycopg = _require("psycopg", "psycopg[binary]", "postgres")

        connection = psycopg.connect(
            host=config.get("host"),
            port=config.get("port") or 5432,
            dbname=config.get("service") or config.get("database"),
            user=config.get("user"),
            password=password,
            connect_timeout=20,
        )
        try:
            apply_lock_timeout(connection, "postgres")
            with connection.cursor() as cursor:
                cursor.execute(sql)
                affected = cursor.rowcount
            connection.commit()
            return {"ok": True, "message": "已提交，受影响行数: " + str(affected), "affectedRows": affected}
        finally:
            connection.close()
    if kind in ("mysql", "mariadb"):
        pymysql = _require("pymysql", "pymysql", "mysql")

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
            apply_lock_timeout(connection, "mysql")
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
        connection = _dm_connect(config, password)
        try:
            apply_lock_timeout(connection, "dm")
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


def _parent_alive(pid):
    """父进程（DSH host）是否还活着。父进程没了就回滚，避免孤儿进程把半套事务提交掉。"""
    if not pid:
        return True
    try:
        if os.name == "nt":
            import ctypes

            # PROCESS_QUERY_LIMITED_INFORMATION；GetExitCodeProcess 返回 259 表示 STILL_ACTIVE
            handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, int(pid))
            if not handle:
                return False
            try:
                code = ctypes.c_ulong()
                ok = ctypes.windll.kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
                return bool(ok) and code.value == 259
            finally:
                ctypes.windll.kernel32.CloseHandle(handle)
        os.kill(int(pid), 0)
        return True
    except Exception:  # noqa: BLE001 - 查不到就当没了，宁可回滚
        return False


def _connect(kind, config, password):
    """按库种建连接（script 模式用；单条通道各自保留原实现）。"""
    if kind == "oracle":
        return _oracle_connect(config, password)
    if kind in ("postgres", "postgresql"):
        psycopg = _require("psycopg", "psycopg[binary]", "postgres")

        return psycopg.connect(
            host=config.get("host"),
            port=config.get("port") or 5432,
            dbname=config.get("service") or config.get("database"),
            user=config.get("user"),
            password=password,
            connect_timeout=20,
        )
    if kind in ("mysql", "mariadb"):
        pymysql = _require("pymysql", "pymysql", "mysql")

        return pymysql.connect(
            host=config.get("host"),
            port=int(config.get("port") or 3306),
            database=config.get("service") or config.get("database"),
            user=config.get("user"),
            password=password,
            connect_timeout=20,
            charset="utf8mb4",
        )
    if kind in ("dm", "dameng"):
        return _dm_connect(config, password)
    raise ValueError("暂不支持的库种：" + str(kind))


def execute_script(payload):
    """多语句事务执行：同一连接里逐条跑，全部成功才 COMMIT，任何一条失败整体 ROLLBACK。

    readonly=True：先 assert_query_only，并给会话加只读事务（只读脚本拿一致性快照）。
    host 中途退出：立即 ROLLBACK，绝不留下「半套已提交」的数据。
    """
    statements = payload.get("statements") or []
    if not isinstance(statements, list) or len(statements) == 0:
        raise ValueError("script 模式需要非空 statements 数组")
    config = _prepare(payload)
    password = _password(payload, config)
    readonly = payload.get("readonly") is True
    host_pid = _non_negative_int(payload.get("host_pid"), 0)
    kind = str(config.get("kind") or "oracle").lower()
    if kind == "postgresql":
        kind = "postgres"
    if kind == "dameng":
        kind = "dm"

    connection = _connect(kind, config, password)
    results = []
    try:
        apply_lock_timeout(connection, kind)
        if readonly:
            apply_read_only(connection, kind)
        for index, statement in enumerate(statements):
            text = str(statement or "").strip()
            if text == "":
                continue
            if not _parent_alive(host_pid):
                connection.rollback()
                raise RuntimeError("父进程已退出，事务已回滚（第 " + str(index + 1) + " 条之前）")
            if readonly:
                assert_query_only(text, kind)
            cursor = connection.cursor()
            try:
                cursor.execute(text)
                if cursor.description:
                    columns, rows, truncated = _rows_from_cursor(cursor)
                    results.append(
                        {
                            "ok": True,
                            "index": index,
                            "statement": text,
                            "kind": "query",
                            "columns": columns,
                            "rows": rows,
                            "rowCount": len(rows),
                            "truncated": truncated,
                        }
                    )
                else:
                    results.append(
                        {
                            "ok": True,
                            "index": index,
                            "statement": text,
                            "kind": "write",
                            "affectedRows": cursor.rowcount,
                        }
                    )
            finally:
                try:
                    cursor.close()
                except Exception:
                    pass
        connection.commit()
        return {"ok": True, "readonly": readonly, "results": results}
    except Exception:
        try:
            connection.rollback()
        except Exception:
            pass
        raise
    finally:
        try:
            connection.close()
        except Exception:
            pass


# ---------------------------------------------------------------- 对外接口


def _looks_like_connection_error(error):
    """连接类错误（断开/句柄失效）：worker 下次请求重建连接。"""
    name = type(error).__name__.lower()
    text = str(error).lower()
    return (
        "interface" in name
        or "operational" in name
        or "connection" in text
        or "断开" in text
        or "已关闭" in text
    )


def serve_worker(config):
    """常驻 worker：stdin 每行一个请求、stdout 每行一个响应，复用同一条数据库连接。

    只服务只读查询（`op=query`）：写 / DDL / 事务执行仍走短命进程，保持隔离。
    - 父进程（host）消失 / 收到 `op=close` 就退出；
    - 连接断了自动重建一次（下次请求时）；
    - 每次查询用独立只读事务，查完 rollback，避免长时间持有 UNDO。
    """
    global _LOCK_TIMEOUT_SECONDS
    kind = str(config.get("kind") or "oracle").lower()
    if kind == "postgresql":
        kind = "postgres"
    if kind == "dameng":
        kind = "dm"
    if kind not in ("oracle", "postgres", "mysql", "dm"):
        return  # HTTP 网关等不使用 worker

    connection = None
    session_id = None
    # 上次建连用的密码、已应用的锁超时：变了就重建 / 重设，别让 worker 一直用旧值
    applied = {"password": None, "lock": None}

    def emit(payload, req_id):
        """worker 响应：把请求 id 原样带回，宿主按 id 配对（见 lib/index.js 的 workerRequest）。"""
        if req_id is not None:
            payload["id"] = req_id
        print(json.dumps(payload, ensure_ascii=False, default=str))
        sys.stdout.flush()

    def ensure_connection(password):
        nonlocal connection, session_id
        if connection is not None and applied["password"] != password:
            try:
                connection.close()
            except Exception:  # noqa: BLE001 - 关不掉就丢弃引用，重建
                pass
            connection = None
            session_id = None
        if connection is None:
            connection = _connect(kind, config, password)
            apply_lock_timeout(connection, kind)
            applied["password"] = password
            applied["lock"] = _LOCK_TIMEOUT_SECONDS
            # PG/MySQL 的只读是会话级：连接建立时设一次，事务里不能再设
            if kind in ("postgres", "mysql"):
                apply_read_only(connection, kind)
            session_id = fetch_session_id(connection, kind)
        return connection

    while True:
        line = sys.stdin.readline()
        if not line:
            break
        try:
            request = json.loads(line)
        except Exception:  # noqa: BLE001
            emit({"ok": False, "error": "请求 JSON 解析失败"}, None)
            continue
        if request.get("op") == "close":
            break
        host_pid = _non_negative_int(request.get("host_pid"), 0)
        if not _parent_alive(host_pid):
            break
        _LOCK_TIMEOUT_SECONDS = _non_negative_int(request.get("lock_timeout_seconds"), 0)
        sql = request.get("sql") or ""
        password = request.get("password") or ""
        try:
            conn = ensure_connection(password)
            if applied["lock"] != _LOCK_TIMEOUT_SECONDS:
                apply_lock_timeout(conn, kind)
                applied["lock"] = _LOCK_TIMEOUT_SECONDS
            # 第二道：和短命进程一样先过 AST/正则检查，再执行
            assert_query_only(sql, kind)
            # Oracle/达梦的只读是事务级：每次查询前设一次，查完 rollback 结束事务
            if kind in ("oracle", "dm"):
                apply_read_only(conn, kind)
            cursor = conn.cursor()
            try:
                cursor.execute(sql)
                columns, rows, truncated = _rows_from_cursor(cursor)
            finally:
                try:
                    cursor.close()
                except Exception:
                    pass
            conn.rollback()
            emit(
                {
                    "ok": True,
                    "columns": columns,
                    "rows": rows,
                    "rowCount": len(rows),
                    "truncated": truncated,
                    "sessionId": session_id,
                },
                request.get("id"),
            )
        except Exception as error:  # noqa: BLE001 - 错误按协议返回，不打断 worker
            try:
                if connection is not None:
                    connection.rollback()
            except Exception:
                pass
            if _looks_like_connection_error(error):
                try:
                    connection.close()
                except Exception:
                    pass
                connection = None
                session_id = None
            emit({"ok": False, "error": str(error)}, request.get("id"))
        sys.stdout.flush()


def _prepare(payload):
    return dict(payload.get("config") or {})


def _password(payload, config):
    # 密码只从宿主传入；脚本里始终只有 secret_ref，没有明文
    return payload.get("password") or ""


def _non_negative_int(value, default=0):
    """payload 里的数值参数：非法或负数一律回落默认值。"""
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return number if number >= 0 else default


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
    global _LOCK_TIMEOUT_SECONDS
    _LOCK_TIMEOUT_SECONDS = _non_negative_int(payload.get("lock_timeout_seconds"), 0)
    sql = payload.get("sql") or ""
    mode = payload.get("mode") or "query"
    config = _prepare(payload)
    password = _password(payload, config)

    if mode == "query":
        assert_query_only(sql, config.get("kind"))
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

    if mode == "script":
        readonly = payload.get("readonly") is True
        if not readonly:
            confirm = payload.get("confirm") or ""
            if not str(confirm).strip():
                fail("拒绝执行：写脚本必须用户明确审批（缺少 confirm）。")
        return execute_script(payload), []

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
