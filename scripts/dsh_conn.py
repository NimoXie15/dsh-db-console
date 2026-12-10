# -*- coding: utf-8 -*-
"""连接脚本的共享外壳。

连接脚本（<工作区>/.dsh-db-console/connections/<连接id>.py）只保留参数与 CONFIG，
末尾一行 `serve(CONFIG)`。协议、命令行、执行器定位都在这里 —— 改一次所有连接生效。

两个入口：
  - 宿主协议：stdin 收 JSON 请求、stdout 出 JSON 结果（面板与模型工具走这条）；
  - 独立使用：python <连接id>.py --sql "select 1 from dual" [--json] / --test。

闸门（只读拒绝写语句、写入要 confirm）都在 db_run.run_request 里，这一层不重复实现。
"""
import json
import os
import sys
from pathlib import Path


def runner_dir():
    """db_run.py 所在目录：宿主用 DBC_RUNNER_DIR 告知，独立运行按常见位置找。"""
    candidates = []
    env_dir = os.environ.get("DBC_RUNNER_DIR", "")
    if env_dir:
        candidates.append(Path(env_dir))
    dsh_home = os.environ.get("DSH_HOME", "") or str(Path.home() / ".dsh")
    candidates.append(Path(dsh_home) / "db-console" / "scripts")
    candidates.append(Path.home() / ".dsh" / "db-console" / "scripts")
    candidates.append(Path(__file__).resolve().parent)
    for path in candidates:
        if (path / "db_run.py").exists():
            return path
    return candidates[0]


def _db_run():
    directory = runner_dir()
    if str(directory) not in sys.path:
        sys.path.insert(0, str(directory))
    import db_run

    return db_run


def _password(password):
    """脚本里不存密码：独立运行时从 DBC_PASSWORD 取。"""
    return password if password is not None else os.environ.get("DBC_PASSWORD", "")


def _request(config, sql, mode, password, confirm=None):
    payload = {"sql": sql, "mode": mode, "password": _password(password), "config": config}
    if confirm is not None:
        payload["confirm"] = confirm
    return _db_run().run_request(payload)


def query(config, sql, password=None):
    """只读查询：返回 {columns, rows, rowCount}。写语句会被执行器拒绝。"""
    result, _logs = _request(config, sql, "query", password)
    return result


def execute(config, sql, password=None, confirm=None):
    """受控写入：缺 confirm 会被执行器拒绝。"""
    result, _logs = _request(config, sql, "execute", password, confirm)
    return result


def _read_stdin_utf8():
    """stdin 一律按 UTF-8 读（Windows 默认按 GBK 解码会把中文路径里的反斜杠吃掉）。"""
    stream = getattr(sys, "stdin", None)
    buffer = getattr(stream, "buffer", None)
    if buffer is not None:
        return buffer.read().decode("utf-8", "replace")
    return stream.read() if stream is not None else ""


def _serve(config, label):
    """宿主协议：请求从 stdin 进，结果以 JSON 从 stdout 出（失败也输出 JSON，不抛裸栈）。"""
    raw = _read_stdin_utf8()
    if raw.strip() == "":
        return False
    try:
        request = json.loads(raw)
    except Exception:
        return False
    # 透传请求里的所有字段：query/execute/script 各自要用的 statements / readonly /
    # lock_timeout_seconds / host_pid 都在这里。只挑 sql/mode/password 会把新字段静默丢掉
    # （曾经导致事务执行被当成写脚本、锁超时永远不生效）。
    payload = dict(request)
    payload["config"] = config
    payload["password"] = _password(request.get("password"))
    try:
        result, logs = _db_run().run_request(payload)
    except SystemExit:
        raise
    except Exception as error:  # noqa: BLE001 - 任何异常都要转成协议里的可读错误
        print(json.dumps({"ok": False, "error": str(error), "label": label}, ensure_ascii=False))
        return True
    for line in logs:
        print("[" + label + "] " + line)
    result["label"] = label
    print(json.dumps(result, ensure_ascii=False, default=str))
    return True


def _cli(config, label, argv):
    """独立使用：python <连接id>.py --sql "..." [--json] / --test。"""
    import argparse

    parser = argparse.ArgumentParser(description=label + "（" + str(config.get("kind") or "oracle") + "）")
    parser.add_argument("--sql", help="要执行的 SQL（只读）")
    parser.add_argument("--test", action="store_true", help="连通性测试")
    parser.add_argument("--json", action="store_true", help="以 JSON 输出")
    args = parser.parse_args(argv)
    if not args.sql and not args.test:
        parser.error("请提供 --sql 或 --test")
    try:
        result = query(config, args.sql or "SELECT 1 AS OK FROM DUAL")
    except SystemExit:
        raise
    except Exception as error:  # noqa: BLE001
        sys.exit("连接失败：" + str(error))
    if args.json:
        print(json.dumps(result, ensure_ascii=False, default=str))
        return
    print("[" + label + "] 返回行数: " + str(result.get("rowCount", 0)))
    columns = result.get("columns") or []
    if columns:
        print(" | ".join(columns))
        for row in result.get("rows", []):
            print(" | ".join("" if v is None else str(v) for v in row))


def serve(config, name=None):
    """统一入口：stdin 有请求就走宿主协议，否则按命令行用。

    `DBC_WORKER=1` 时进入常驻 worker 模式（stdin 逐行请求，连接复用，只服务只读查询）。
    `isatty()` 判断是为了交互式终端里跑 `--sql` 时不被 stdin.read() 卡住。
    """
    label = name or config.get("name") or config.get("id") or "?"
    if os.environ.get("DBC_WORKER") == "1" and not sys.stdin.isatty():
        _db_run().serve_worker(config)
        return
    if not sys.stdin.isatty():
        if _serve(config, label):
            return
    _cli(config, label, sys.argv[1:])
