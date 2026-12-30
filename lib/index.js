/**
 * dsh-db-console · host 半区
 *
 * 一个可扩展的数据库控制台插件（先实现 Oracle）：连接管理、执行、写控制与审计，
 * 并向浏览器半区暴露同源 HTTP API。
 *
 * 设计要点：
 *  - 连接的唯一真相是「一个连接一个独立 Python 脚本」：
 *      <工作区>/.dsh-db-console/connections/<连接id>.py
 *    脚本内联该连接的全部参数，脚本自带宿主协议（stdin JSON）与独立 CLI 入口；
 *    面板的「编辑」直接在侧边栏编辑器里打开这个文件（所以脚本放在工作区内）。
 *  - 分组/排序是纯元数据，存在同目录 tree.json：分组可嵌套、可拖动、可增删，动的是 tree.json 不是脚本。
 *  - 不再有 databases.json「公共池」；旧位置的脚本/旧 databases.json 只在首次加载时被一次性导入。
 *  - 数据分两处：
 *      $DSH_HOME/db-console/connections/*.py + tree.json                —— 连接与目录结构（全局一份）
 *      $DSH_HOME/db-console/{secrets,modes,settings,audit,scripts}      —— 凭据/权限/执行器
 *  - 驱动用注册表组织：脚本类库种统一走 scripts/db_run.py（逻辑只有一份），
 *    HTTP 类通道（http）保留内建实现。
 *  - 权限只有一档：连接级 ro/rw —— rw 上的写语句直接执行，ro 上直接拒绝；
 *    执行层另有兜底（db_run 拒绝只读通道的写语句、写入通道要求 confirm）。
 *  - 每次执行落 audit.jsonl；密码不进连接脚本、不进审计、不返回浏览器。
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

/** Cordis 插件名（也是 Loader 行与客户端 bundle 的 id）。 */
export const name = '@nimoxie/dsh-db-console'

/**
 * 声明依赖：Cordis 会等服务就绪后再调用 apply。
 *
 * `tools` 必须在这里 —— 少了它，apply 时读 `ctx.tools` 会抛
 * `cannot get property "tools" without inject`，而异常又被每一段的 try 兜住，
 * 结果就是「插件明明 active，模型工具表里却没有 DbConsole」这种静默故障。
 */
export const inject = ['webServer', 'tools']

/** 路由前缀（浏览器半区按同源前缀调用）。 */
const ROUTE_PREFIX = '/dsh-db-console'
/** 首次播种缩写表时，从 PL/SQL Developer 这份复制（之后以插件自己那份为准）。 */
/** 可选的缩写表播种来源（本机已装的 PL/SQL Developer 等工具），未设置则不播种。 */
const PLSQL_SHORTCUTS = typeof process.env.DSH_DB_CONSOLE_SHORTCUTS === 'string' ? process.env.DSH_DB_CONSOLE_SHORTCUTS.trim() : ''
const API_PREFIX = ROUTE_PREFIX + '/api'

/** 需要用户审批的写入（ro 连接上的写、以及任何 DDL）的确认凭据有效期。 */

/** 单条语句的执行超时。 */
const EXEC_TIMEOUT_MS = 120000

/**
 * 系统 Python 探测。
 *
 * 顺序：settings.pythonPath → DSH_DB_CONSOLE_PYTHON → DSH_PYTHON → PATH 里的
 * python / python3 → Windows 的 py 启动器 → DSH 自带运行时（白纸机器兜底）。
 * 候选必须真跑一次 `-c` 才算数：
 * WindowsApps 下的 python.exe 只是应用商店别名，执行会弹商店。
 */
let pythonCache = { key: null, hit: null }

/** DSH 安装根：从 env / 可执行文件路径往上找含 resources 的那一级。读不到就跳过，绝不抛异常。 */
function dshInstallRoots() {
  const roots = []
  const seen = new Set()
  const add = (value) => {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text === '') return
    let dir = ''
    try {
      dir = path.resolve(text)
      if (fs.existsSync(dir) && fs.statSync(dir).isFile()) dir = path.dirname(dir)
    } catch {
      return
    }
    for (let i = 0; i < 64; i++) {
      const base = path.basename(dir).toLowerCase()
      if (base === 'resources') {
        const root = path.dirname(dir)
        if (!seen.has(root)) {
          seen.add(root)
          roots.push(root)
        }
        return
      }
      try {
        const resources = path.join(dir, 'resources')
        if (fs.existsSync(resources) && fs.statSync(resources).isDirectory()) {
          if (!seen.has(dir)) {
            seen.add(dir)
            roots.push(dir)
          }
          return
        }
      } catch {
        // 读不到就继续往上找
      }
      const parent = path.dirname(dir)
      if (parent === dir) return
      dir = parent
    }
  }
  add(process.env.DSH_INSTALL_DIR)
  add(process.env.DSH_NODE_EXECUTABLE)
  add(process.execPath)
  return roots
}

/** DSH 自带 CPython：$DSH_HOME/dsh-runtimes/* 与安装目录 resources/runtime、runtime 下的副本。 */
function bundledPythonCandidates() {
  const found = []
  const seen = new Set()
  const tail = process.platform === 'win32' ? ['python.exe'] : ['bin', 'python3']
  const scan = (runtimeDir) => {
    let entries = []
    try {
      entries = fs.readdirSync(runtimeDir, { withFileTypes: true })
    } catch {
      return
    }
    const names = entries
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort()
    for (const name of names) {
      const exe = path.join(runtimeDir, name, 'dependencies', 'python', ...tail)
      let key = exe
      try {
        key = path.resolve(exe)
        if (!fs.existsSync(exe)) continue
      } catch {
        continue
      }
      if (seen.has(key)) continue
      seen.add(key)
      found.push(exe)
    }
  }
  try {
    scan(path.join(dshHome(), 'dsh-runtimes'))
  } catch {
    // 读不到就跳过
  }
  for (const root of dshInstallRoots()) {
    scan(path.join(root, 'resources', 'runtime'))
    scan(path.join(root, 'runtime'))
  }
  return found
}

/** 候选 + 来源（resolvePython 用它报告 source）。 */
function pythonCandidateEntries() {
  const list = []
  const seen = new Set()
  const push = (value, source) => {
    const text = typeof value === 'string' ? value.trim() : ''
    if (text === '') return
    let key = text
    if (text !== 'py') {
      try {
        key = path.resolve(text)
      } catch {
        key = text
      }
    }
    if (seen.has(key)) return
    seen.add(key)
    list.push({ path: text, source })
  }
  push(process.env.DSH_DB_CONSOLE_PYTHON, 'env')
  push(process.env.DSH_PYTHON, 'env')
  const dirs = String(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)
  const names = process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python']
  for (const dir of dirs) {
    const text = dir.trim()
    if (text === '') continue
    // WindowsApps 里的 python.exe 只是应用商店别名，跑起来会弹商店，直接跳过。
    if (/[\\/]WindowsApps$/i.test(text)) continue
    for (const name of names) push(path.join(text, name), 'path')
  }
  if (process.platform === 'win32') push('py', 'path')
  for (const candidate of bundledPythonCandidates()) push(candidate, 'bundled')
  return list
}

function pythonCandidates() {
  return pythonCandidateEntries().map((entry) => entry.path)
}

function probePython(candidate) {
  try {
    const out = execFileSync(candidate, ['-c', 'import sys;print(sys.version.split()[0])'], {
      windowsHide: true,
      timeout: 8000,
      encoding: 'utf8',
    })
    const version = String(out).trim().split(/\s+/).pop() ?? ''
    if (!/^\d+\.\d+/.test(version)) return null
    return { path: candidate, version }
  } catch {
    return null
  }
}

/**
 * 本机可能装了哪些 Oracle Instant Client（thick 模式用）：显式设置、环境变量、
 * 已配置过的连接、PATH、常见安装目录、插件自己的 ASCII junction 缓存。
 * 找到带 oci.dll / libclntsh 的目录就返回，供表单下拉/自动填入。
 */
function oracleClientCandidates() {
  const found = []
  const seen = new Set()
  const add = (dir) => {
    const text = typeof dir === 'string' ? dir.trim() : ''
    if (text === '') return
    let full = ''
    try {
      full = path.resolve(text)
      if (!fs.statSync(full).isDirectory()) return
      const hit = fs.readdirSync(full).some((name) => /^oci\.dll$/i.test(name) || /^libclntsh/i.test(name))
      if (!hit) return
      // junction 解析后指向同一个 client：按真实路径去重，form 里不出现一份中文路径 + 一份 ASCII 别名
      let key = full
      try {
        key = fs.realpathSync(full)
      } catch {
        // 解析不了就按原路径去重
      }
      if (seen.has(key)) return
      seen.add(key)
      found.push(full)
    } catch {
      // 不存在 / 没权限：跳过
    }
  }
  // 显式配置优先：全局设置 → 环境变量 → 已经配置过的连接
  try {
    add(loadSettings().oracleClient)
  } catch {
    // 设置读不出来就继续自动探测
  }
  add(process.env.DSH_DB_CONSOLE_ORACLE_CLIENT)
  try {
    for (const conn of loadConnections(undefined)) add(conn.fields?.thickLib)
  } catch {
    // 连接读不出来就继续自动探测
  }
  add(process.env.ORACLE_HOME)
  for (const dir of String(process.env.PATH ?? '').split(path.delimiter)) add(dir)
  // 插件自己建过的 ASCII junction 缓存（中文路径用过的 client 也在这里）
  if (process.platform === 'win32') {
    for (const base of [process.env.LOCALAPPDATA, process.env.PUBLIC, os.tmpdir()]) {
      if (!base) continue
      const root = path.join(base, 'dsh-db-console-oci')
      let entries = []
      try {
        entries = fs.readdirSync(root, { withFileTypes: true })
      } catch {
        continue
      }
      for (const entry of entries) {
        if (entry.isDirectory()) add(path.join(root, entry.name))
      }
    }
  }
  // 常见解压位置再扫一层子目录（instantclient_19_25 这种）
  const roots =
    process.platform === 'win32'
      ? ['C:\\oracle', 'C:\\instantclient', 'D:\\oracle', 'D:\\instantclient']
      : ['/opt/oracle', '/usr/lib/oracle']
  for (const root of roots) {
    let entries = []
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = path.join(root, entry.name)
      add(dir)
      for (const sub of ['client64/lib', 'bin', 'lib']) add(path.join(dir, sub))
    }
  }
  return found
}

/** 连接自己的 Instant Client 路径优先；没填就回退到插件级全局默认（settings.oracleClient）。 */
function resolvedOracleThickLib(thickLib, settings) {
  const own = typeof thickLib === 'string' ? thickLib.trim() : ''
  if (own !== '') return own
  const shared = typeof settings?.oracleClient === 'string' ? settings.oracleClient.trim() : ''
  return shared !== '' ? shared : null
}

/** 当前该用哪个 python：设置优先，其次自动探测；都没有返回 null。 */
function resolvePython(settings) {
  const configured = typeof settings?.pythonPath === 'string' ? settings.pythonPath.trim() : ''
  const candidates = pythonCandidateEntries()
  // env 变化也要让缓存失效：key 覆盖 configured、相关 env 值与候选数量
  const envKey = [
    process.env.DSH_DB_CONSOLE_PYTHON,
    process.env.DSH_PYTHON,
    process.env.DSH_HOME,
    process.env.DSH_INSTALL_DIR,
    process.env.DSH_NODE_EXECUTABLE,
    process.env.PATH ?? process.env.Path,
  ]
    .map((value) => String(value ?? '').trim())
    .sort()
    .join('\n')
  const key = [configured, envKey, String(candidates.length)].join('\n---\n')
  if (pythonCache.key === key) return pythonCache.hit
  let hit = null
  if (configured !== '') {
    const probed = probePython(configured)
    if (probed) hit = { ...probed, source: 'configured' }
  }
  if (!hit) {
    for (const candidate of candidates) {
      const probed = probePython(candidate.path)
      if (probed) {
        hit = { ...probed, source: candidate.source }
        break
      }
    }
  }
  pythonCache = { key, hit }
  return hit
}

let bundledCache = { key: null, hit: null }

/** DSH 自带运行时里的那个 python（独立于当前选中解释器），没有就返回 null。 */
function bundledPython() {
  const candidates = bundledPythonCandidates()
  const key = candidates.join('\n')
  if (bundledCache.key === key) return bundledCache.hit
  let hit = null
  for (const candidate of candidates) {
    const probed = probePython(candidate)
    if (probed) {
      hit = { path: probed.path, version: probed.version }
      break
    }
  }
  bundledCache = { key, hit }
  return hit
}

/** 这个解释器里装了哪些驱动（缺哪个由 /status 报给面板）。 */
const DRIVER_MODULES = ['oracledb', 'pymysql', 'psycopg', 'dmPython', 'sqlglot']
let driverCache = { path: '', list: [] }

/** 插件自己的驱动目录（不写 DSH 自带运行时的 site-packages）；目录建不出来返回 null。 */
function driverLibDir() {
  const dir = path.join(dataDir(), 'pylib')
  try {
    fs.mkdirSync(dir, { recursive: true })
    return dir
  } catch {
    return null
  }
}

/** 拼 PYTHONPATH 用的驱动目录环境；目录不可用时给空串。 */
function driverEnv() {
  return { PYTHONPATH: driverLibDir() ?? '' }
}

/** PYTHONPATH：插件驱动目录 → 执行器目录 → 原有 PYTHONPATH（去空项）。 */
function pythonPathWith(runners) {
  const parts = []
  const extra = driverEnv().PYTHONPATH
  if (extra) parts.push(extra)
  if (runners) parts.push(runners)
  if (process.env.PYTHONPATH) parts.push(process.env.PYTHONPATH)
  return parts.join(path.delimiter)
}

function pythonDrivers(pythonPath) {
  if (pythonPath === '') return []
  // key 带上 PYTHONPATH：装完驱动后目录不变但内容变了，不能命中旧探测结果
  const extraPath = pythonPathWith('')
  const cacheKey = pythonPath + '\n---\n' + extraPath
  if (driverCache.path === cacheKey) return driverCache.list
  const names = DRIVER_MODULES.map((m) => "'" + m + "'").join(',')
  const probe = 'import importlib.util as u;print(",".join(m for m in [' + names + '] if u.find_spec(m)))'
  let list = []
  try {
    const out = execFileSync(pythonPath, ['-c', probe], {
      windowsHide: true,
      timeout: 8000,
      encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: extraPath },
    })
    list = String(out).trim().split(',').map((item) => item.trim()).filter(Boolean)
  } catch {
    list = []
  }
  driverCache = { path: cacheKey, list }
  return list
}

// ---------------------------------------------------------------- 达梦客户端

/** 解释器位数（32 / 64），探不到返回 null；按解释器路径缓存（像 pythonDrivers）。 */
const pythonBitsCache = new Map()

function pythonBits(pythonPath) {
  const target = typeof pythonPath === 'string' ? pythonPath.trim() : ''
  if (target === '') return null
  if (pythonBitsCache.has(target)) return pythonBitsCache.get(target)
  let bits = null
  try {
    const out = execFileSync(target, ['-c', "import struct;print(struct.calcsize('P')*8)"], {
      windowsHide: true,
      timeout: 8000,
      encoding: 'utf8',
    })
    const value = Number(String(out).trim())
    if (value === 32 || value === 64) bits = value
  } catch {
    bits = null
  }
  pythonBitsCache.set(target, bits)
  return bits
}

/** 只读前 0x400 字节解 PE 头得位数（32 / 64）；非 PE 或读不出返回 0。 */
function peBits(file) {
  let fd = null
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(0x400)
    const n = fs.readSync(fd, buf, 0, 0x400, 0)
    if (n < 0x40 || buf[0] !== 0x4d || buf[1] !== 0x5a) return 0
    const pe = buf.readUInt32LE(0x3c)
    if (pe + 6 > n || buf.readUInt32LE(pe) !== 0x00004550) return 0
    const machine = buf.readUInt16LE(pe + 4)
    if (machine === 0x8664 || machine === 0xaa64) return 64
    if (machine === 0x14c) return 32
    return 0
  } catch {
    return 0
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // 关不掉也没办法
      }
    }
  }
}

/**
 * 只读扫描本机可能的达梦客户端目录（含 dmdpi.dll 的目录）：
 * 显式环境变量 / 设置 → DM_HOME、DAMENG_HOME 及其子目录 → 常见安装根 → PATH。
 * 全程只 stat/readdir/读 1KB PE 头，零写操作；读不到就跳过，绝不抛异常。
 */
function dmClientCandidates() {
  const found = []
  const seen = new Set()
  // 当前解释器位数；拿不到（null）时 usable 只按 PE 位数判
  let currentBits = null
  try {
    const python = resolvePython(loadSettings())
    if (python) currentBits = pythonBits(python.path)
  } catch {
    currentBits = null
  }
  const add = (dir) => {
    const text = typeof dir === 'string' ? dir.trim() : ''
    if (text === '') return
    try {
      const full = path.resolve(text)
      if (!fs.statSync(full).isDirectory()) return
      const names = fs
        .readdirSync(full, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
      const dpi = names.find((name) => /^dmdpi\.dll$/i.test(name))
      if (!dpi) return
      // junction / 短路径解析后指向同一目录：按真实路径去重
      let key = full
      try {
        key = fs.realpathSync(full)
      } catch {
        // 解析不了就按原路径去重
      }
      if (seen.has(key)) return
      seen.add(key)
      const bits = peBits(path.join(full, dpi))
      found.push({
        path: full,
        bits,
        hasDpi: true,
        hasSsl: names.some((name) => /^(libeay32|ssleay32)\.dll$/i.test(name)),
        usable: bits !== 0 && (currentBits === null || currentBits === bits),
      })
    } catch {
      // 不存在 / 没权限：跳过
    }
  }
  const addTree = (root) => {
    const text = typeof root === 'string' ? root.trim() : ''
    if (text === '') return
    add(text)
    for (const sub of ['bin', 'drivers', path.join('drivers', 'dpi'), 'dmclient', 'client', path.join('client', 'bin')]) {
      add(path.join(text, sub))
    }
  }
  // 显式指定优先级最高（测试也走这里）
  add(process.env.DSH_DB_CONSOLE_DM_CLIENT)
  try {
    add(loadSettings().dmClientDir)
  } catch {
    // 设置读不出来就继续自动探测
  }
  addTree(process.env.DM_HOME)
  addTree(process.env.DAMENG_HOME)
  if (process.platform === 'win32') {
    const roots = ['C:\\dmdbms', 'D:\\dmdbms']
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
      if (typeof base === 'string' && base.trim() !== '') {
        roots.push(path.join(base, 'Dameng'), path.join(base, 'dm'))
      }
    }
    for (const root of roots) addTree(root)
  }
  for (const dir of String(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter)) add(dir)
  return found
}

/**
 * 把用户选中的达梦客户端目录里的 DLL 复制进插件驱动目录。
 * 只在用户点击「导入」后执行；只写 targetDir（默认 dataDir()/pylib/dmclient），
 * 绝不碰源目录；目标已存在的 DLL 跳过，单个失败不中断其余复制。
 */
function importDmClientDlls(srcDir, targetDir) {
  const source = typeof srcDir === 'string' ? srcDir.trim() : ''
  if (source === '') return { ok: false, error: '缺少达梦客户端目录' }
  let src = ''
  let names = []
  try {
    src = path.resolve(source)
    if (!fs.statSync(src).isDirectory()) return { ok: false, error: '这不是目录：' + src }
    names = fs
      .readdirSync(src, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
  } catch (error) {
    return { ok: false, error: '读不到达梦客户端目录：' + (error?.message ?? error) }
  }
  if (!names.some((name) => /^dmdpi\.dll$/i.test(name))) {
    return { ok: false, error: '目录里没有 dmdpi.dll：' + src }
  }
  let target = ''
  try {
    const custom = typeof targetDir === 'string' ? targetDir.trim() : ''
    if (custom !== '') {
      target = path.resolve(custom)
    } else {
      const lib = driverLibDir()
      if (!lib) return { ok: false, error: '插件驱动目录不可用' }
      target = path.join(lib, 'dmclient')
    }
  } catch (error) {
    return { ok: false, error: '目标目录不可用：' + (error?.message ?? error) }
  }
  try {
    fs.mkdirSync(target, { recursive: true })
  } catch (error) {
    return { ok: false, error: '建不了目标目录：' + (error?.message ?? error) }
  }
  const existing = new Set()
  try {
    for (const name of fs.readdirSync(target)) existing.add(name.toLowerCase())
  } catch {
    // 目标是新目录：当作空
  }
  const copied = []
  const skipped = []
  const failed = []
  for (const name of names) {
    if (!/\.dll$/i.test(name)) continue
    if (existing.has(name.toLowerCase())) {
      skipped.push(name)
      continue
    }
    try {
      fs.copyFileSync(path.join(src, name), path.join(target, name))
      copied.push(name)
    } catch (error) {
      failed.push({ name, error: error instanceof Error ? error.message : String(error) })
    }
  }
  // 新 DLL 到位后驱动探测要重跑
  driverCache = { path: '', list: [] }
  return { ok: true, copied, skipped, failed, target }
}

/** 传给 Python 执行器的达梦客户端目录：设置优先、其次环境变量；都没有就不设这个键。 */
function dmClientEnv(settings) {
  let current = settings
  if (!current) {
    try {
      current = loadSettings()
    } catch {
      current = {}
    }
  }
  const configured = typeof current?.dmClientDir === 'string' ? current.dmClientDir.trim() : ''
  const chosen = configured || String(process.env.DSH_DB_CONSOLE_DM_CLIENT ?? '').trim()
  return chosen ? { DSH_DB_CONSOLE_DM_CLIENT: chosen } : {}
}

// ---------------------------------------------------------------- 安装驱动

const INSTALL_LOG_LIMIT = 64 * 1024
const INSTALL_TAIL_LIMIT = 8 * 1024
const INSTALL_PACKAGES = ['oracledb', 'pymysql', 'psycopg[binary]', 'dmPython', 'sqlglot']
let installTask = null

function installJobView(task) {
  if (!task) return null
  return {
    running: task.running,
    exitCode: task.exitCode,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
    python: task.python,
    tail: task.log.slice(-INSTALL_TAIL_LIMIT),
  }
}

function appendInstallLog(task, chunk) {
  task.log += chunk
  if (task.log.length > INSTALL_LOG_LIMIT) task.log = task.log.slice(task.log.length - INSTALL_LOG_LIMIT)
}

/** 启动后台 pip 安装；返回 { ok, error?, job? }。同一时刻只允许一个任务。 */
function startInstallDrivers(pythonPath) {
  if (installTask?.running) return { ok: false, error: '已有安装任务在跑' }
  if (!pythonPath) return { ok: false, error: '没有可用的 Python 解释器' }
  let child = null
  const task = {
    running: true,
    exitCode: null,
    startedAt: Date.now(),
    finishedAt: null,
    python: pythonPath,
    log: '',
    proc: null,
  }
  try {
    // 参数数组形式传给 spawn，不走 shell；psycopg[binary] 里的方括号无需转义
    // 装到插件自己的 pylib（--target），避免污染 DSH 自带运行时、升级被覆盖
    const target = driverLibDir()
    const args = ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', '--upgrade']
    if (target) {
      args.push('--target', target)
    } else {
      appendInstallLog(task, '[提示] 插件数据目录不可写，驱动将装进解释器自己的 site-packages\n')
    }
    args.push(...INSTALL_PACKAGES)
    child = spawn(pythonPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    return { ok: false, error: '启动安装进程失败：' + (error?.message ?? error) }
  }
  task.proc = child
  installTask = task
  child.stdout?.setEncoding?.('utf8')
  child.stderr?.setEncoding?.('utf8')
  child.stdout?.on('data', (chunk) => appendInstallLog(task, String(chunk)))
  child.stderr?.on('data', (chunk) => appendInstallLog(task, String(chunk)))
  child.on('error', (error) => {
    appendInstallLog(task, '\n[启动失败] ' + (error?.message ?? error) + '\n')
    task.running = false
    task.exitCode = task.exitCode ?? -1
    task.finishedAt = Date.now()
    task.proc = null
  })
  child.on('close', (code, signal) => {
    if (signal) appendInstallLog(task, '\n[进程被信号终止] ' + signal + '\n')
    task.running = false
    task.exitCode = typeof code === 'number' ? code : task.exitCode
    task.finishedAt = Date.now()
    task.proc = null
    if (task.exitCode === 0) driverCache = { path: '', list: [] }
  })
  return { ok: true, job: installJobView(task) }
}

/** 自动安装只触发一次（进程内）；返回当前缺驱动与安装状态。 */
let autoInstallTried = false

function ensureDrivers(settings) {
  const python = resolvePython(settings)
  if (!python) return null
  const drivers = pythonDrivers(python.path)
  const missing = DRIVER_MODULES.filter((m) => !drivers.includes(m))
  // sqlglot 只影响 AST 分类，缺了不阻塞执行
  const blocking = missing.filter((m) => m !== 'sqlglot')
  if (blocking.length === 0) return { installing: false, missing: [] }
  if (settings?.autoInstallDrivers !== false && !autoInstallTried) {
    autoInstallTried = true
    if (!installTask?.running) startInstallDrivers(python.path)
    return { installing: true, missing }
  }
  return { installing: installTask?.running === true, missing }
}

/** HTTP 网关通道没有内置默认地址：连接里必须显式填写，避免把某个内网地址写死进仓库。 */

/** Python 执行器脚本目录（插件数据目录内，写入失败时改用工作区内的副本）。 */
function defaultScriptsDir() {
  return path.join(dataDir(), 'scripts')
}

/** 工作区内的执行器副本：插件数据目录不可写时放这里。 */
function workspaceScriptsDir(workspace) {
  return path.join(wsRoot(workspace), 'scripts')
}

/** 执行器脚本所在目录：优先插件数据目录，其次工作区内副本。 */
function runnerDir(workspace) {
  const home = path.join(defaultScriptsDir(), 'db_run.py')
  if (fs.existsSync(home)) return defaultScriptsDir()
  const local = workspaceScriptsDir(workspace)
  if (fs.existsSync(path.join(local, 'db_run.py'))) return local
  return defaultScriptsDir()
}

// ---------------------------------------------------------------- 路径与存储

function dshHome() {
  const env = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  return env || path.join(os.homedir(), '.dsh')
}

function dataDir() {
  return path.join(dshHome(), 'db-console')
}

function fileOf(fileName) {
  return path.join(dataDir(), fileName)
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** 修正被当作 latin1 读入的 UTF-8 文本（历史遗留数据里的中文标签乱码）。 */
function fixMojibake(text) {
  if (typeof text !== 'string' || text === '') return text
  if (!/[\u00c0-\u00ff]/.test(text)) return text
  try {
    const repaired = Buffer.from(text, 'latin1').toString('utf8')
    return repaired.includes('\ufffd') ? text : repaired
  } catch {
    return text
  }
}

/** 原子写：先写同目录临时文件再 rename，避免半截文件。 */
function writeJsonAtomic(file, value, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), mode === undefined ? undefined : { mode })
  fs.renameSync(tmp, file)
}

function defaultSettings() {
  return {
    pythonPath: '',
    /** Oracle Instant Client 默认目录：所有 Oracle 连接共用；留空 = 自动检测/复用已用过的 client。 */
    oracleClient: '',
    /** 达梦客户端目录（含 dmdpi.dll）；留空 = 自动扫描。 */
    dmClientDir: '',
    scriptsDir: defaultScriptsDir(),
    /**
     * 插件级写入总闸（应急开关，默认跟随每条连接自己的权限）：
     * read 一律只查 / confirm 一律要审批 / write 跟随连接模式。
     */
    writePolicy: 'write',
    /**
     * 锁等待超时（秒）：连接后立刻按库种设到会话上，0 = 不设（数据库默认）。
     * 目的是让 DDL / 写入在等锁时「N 秒后报错」，而不是无限期排队。
     */
    lockTimeoutSeconds: 5,
    /** 缺驱动时是否自动后台 pip 安装（首次使用需联网）。 */
    autoInstallDrivers: true,
    /**
     * 常驻 worker（连接复用）总开关：默认关闭，开启后按热点自动起/停。
     * 只服务只读查询；写 / DDL / 事务执行始终走短命进程。
     */
    keepAliveEnabled: false,
  }
}

function loadSettings() {
  return { ...defaultSettings(), ...readJson(fileOf('settings.json'), {}) }
}

function saveSettings(patch) {
  const merged = { ...loadSettings(), ...patch }
  writeJsonAtomic(fileOf('settings.json'), merged, 0o600)
  return merged
}

/**
 * 旧的 databases.json 只用于「一次性导入」：导入成一条连接一个脚本之后即废弃，
 * 运行期不再读它（连接的唯一真相是 projects/<项目>/<连接id>.py）。
 */
function legacyDatabasesPath() {
  const candidates = [
    path.join(dataDir(), 'scripts', 'databases.json'),
    path.join(dataDir(), 'databases.json'),
    path.join(dshHome(), 'skills', 'oracle-db-connect', 'scripts', 'databases.json'),
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return ''
}

/** 从 Oracle DSN 描述串里取 host / port / service。 */
function parseDsn(dsn) {
  const text = typeof dsn === 'string' ? dsn : ''
  return {
    host: /HOST\s*=\s*([^)\s]+)/i.exec(text)?.[1] ?? null,
    port: Number(/PORT\s*=\s*(\d+)/i.exec(text)?.[1] ?? 1521),
    service: /SERVICE_NAME\s*=\s*([^)]+)/i.exec(text)?.[1] ?? null,
  }
}

/**
 * 连接权限模式（三档）：
 *   ro      只读：写入直接拒绝（连审批入口都没有）
 *   confirm 写需确认：读直接执行，写入要逐次审批
 *   rw      可写：读与写都直接执行
 */
const MODES = ['ro', 'confirm', 'rw']

/** 归一化模式取值：不认识的一律回落到最严格的 ro。 */
function modeOf(value) {
  return MODES.includes(value) ? value : 'ro'
}

/** 插件侧的模式覆盖层：权限模式由面板控制，与连接脚本分开存。 */
function loadModeOverrides() {
  const data = readJson(fileOf('modes.json'), { modes: {} })
  return data.modes && typeof data.modes === 'object' ? data.modes : {}
}

function saveModeOverride(id, mode) {
  const modes = { ...loadModeOverrides(), [id]: modeOf(mode) }
  writeJsonAtomic(fileOf('modes.json'), { modes }, 0o600)
  return modes
}

function loadSecrets() {
  const data = readJson(fileOf('secrets.json'), { secrets: {} })
  return data.secrets && typeof data.secrets === 'object' ? data.secrets : {}
}

/**
 * 写密码文件。写失败只记审计、不抛：
 * 某些环境不允许写这个目录，一次失败不能中断导入或执行（历史故障正是这么来的）。
 */
function saveSecrets(secrets) {
  try {
    writeJsonAtomic(fileOf('secrets.json'), { secrets }, 0o600)
    return true
  } catch (error) {
    audit({ event: 'secrets-write-failed', error: error instanceof Error ? error.message : String(error) })
    return false
  }
}

/**
 * 旧 databases.json 里的 `连接 id → 密码`，只作密码查找的最后兜底。
 * 按文件 mtime 缓存，避免列出连接时反复读盘。
 */
let legacyPasswordCache = { file: '', mtime: 0, map: {} }

function legacyPasswords() {
  const file = legacyDatabasesPath()
  if (file === '') return {}
  let mtime = 0
  try {
    mtime = fs.statSync(file).mtimeMs
  } catch {
    return {}
  }
  if (legacyPasswordCache.file === file && legacyPasswordCache.mtime === mtime) return legacyPasswordCache.map
  const entries = readJson(file, null)
  const map = {}
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      if (!entry || typeof entry.key !== 'string') continue
      if (typeof entry.password === 'string' && entry.password !== '') map[entry.key.trim()] = entry.password
    }
  }
  legacyPasswordCache = { file, mtime, map }
  return map
}

// ---------------------------------------------------------------- 连接目录（工作区内，一个连接一个脚本）
//
// 连接的唯一真相：每个连接 = 一个独立的 Python 脚本
//   <工作区>/.dsh-db-console/connections/<连接id>.py
//  - 脚本里内联该连接的全部参数（KIND / NAME / HOST / PORT / SERVICE / USER / DSN ...）
//  - 密码不写进脚本（避免明文凭证进代码），脚本里只记 SECRET_REF，密码在 600 权限的 secrets.json
//  - 脚本自带可执行入口，单独打开能看、单独拷走能跑：python <连接id>.py --sql "select 1 from dual"
//  - 查询实现只有一份（scripts/db_run.py），脚本的查询入口把自身配置喂给它，逻辑不复制
//  - 分组/排序是纯元数据，存在同目录的 tree.json：分组可嵌套、可拖动，增删分组不动脚本文件
//
// 为什么放在工作区内：面板的「编辑」要直接把脚本丢进侧边栏编辑器打开，
// 而编辑器只接受工作区范围内的文件；顺带让连接配置随工作区一起走。

/** 工作区内数据根：<工作区>/.dsh-db-console */
const WORKSPACE_DATA_DIR = '.dsh-db-console'

/** 当前请求/调用所针对的工作区（HTTP 请求开始时由 query 参数设定）。 */
let activeWorkspace = ''

/** 没有显式工作区时使用：最近一次被使用过的工作区，保证工具与面板看同一份目录。 */
function lastWorkspace() {
  const data = readJson(fileOf('workspaces.json'), { last: '' })
  return typeof data.last === 'string' ? data.last : ''
}

function rememberWorkspace(dir) {
  if (typeof dir !== 'string' || dir.trim() === '') return
  try {
    writeJsonAtomic(fileOf('workspaces.json'), { last: dir }, 0o600)
  } catch {
    // 记不住只是退化回默认目录，不影响功能
  }
}

/** 解析要操作哪个工作区：显式传入 > 本次请求 > 上次使用 > 环境变量 > 进程 cwd。 */
function workspaceOf(explicit) {
  if (typeof explicit === 'string' && explicit.trim() !== '') return path.resolve(explicit.trim())
  if (activeWorkspace !== '') return activeWorkspace
  const remembered = lastWorkspace()
  if (remembered !== '') return remembered
  const fromEnv = typeof process.env.DSH_WORKSPACE === 'string' ? process.env.DSH_WORKSPACE.trim() : ''
  if (fromEnv !== '') return path.resolve(fromEnv)
  return process.cwd()
}

/** 工作区内的连接目录根。 */
function wsRoot(workspace) {
  return path.join(workspaceOf(workspace), WORKSPACE_DATA_DIR)
}

function wsConnectionsDir(workspace) {
  return path.join(wsRoot(workspace), 'connections')
}

function wsTreeFile(workspace) {
  return path.join(wsRoot(workspace), 'tree.json')
}

/**
 * 连接与分组树的存放根：**全局一份**（插件数据目录），所有工作区共享。
 *
 * 连接是「这台机器上的数据库清单」，不该跟着项目走 —— 否则换个项目就要重录一遍。
 * 工作区里因此只剩执行器回退目录（`.dsh-db-console/scripts/`）。
 * 参数保留只为兼容旧调用点，不再参与路径计算。
 */
function connRoot() {
  const root = dataDir()
  fs.mkdirSync(path.join(root, 'connections'), { recursive: true })
  return root
}

function connDirOf(workspace) {
  return path.join(connRoot(workspace), 'connections')
}

/** 连接 id → 脚本文件名（id 已经过白名单校验，这里只兜底）。 */
function fileSafe(id) {
  const safe = String(id ?? '').replace(/[\\/:*?"<>|]/g, '_').trim()
  return safe === '' ? 'unnamed' : safe
}

function scriptPathOf(workspace, id) {
  return path.join(connDirOf(workspace), fileSafe(id) + '.py')
}

// ---------------------------------------------------------------- 分组树（tree.json）

function treePathOf(workspace) {
  return path.join(connRoot(workspace), 'tree.json')
}

function newGroupId() {
  return 'g_' + crypto.randomBytes(5).toString('hex')
}

/** 目录树默认值：根下 一个「未分组」容器 + 空分组列表。 */
function defaultTree() {
  return { version: 1, groups: [], order: [] }
}

/**
 * 读目录树。`order` 是「分组 id 与 'c:<连接id>' 的混排序列」，决定渲染顺序。
 *
 * 关键：order 里必须覆盖到所有实际存在的分组与连接脚本，
 * 否则第一次拖动（此时 tree.json 还不存在）会把没被列到的项全部漏掉、顺序丢失。
 * 这里做一次补全：文件里没记到的项按原有顺序追加，不存在于文件的连接排在其后。
 */
function loadTree(workspace) {
  const raw = readJson(treePathOf(workspace), null)
  const groups = raw && Array.isArray(raw.groups) ? raw.groups.filter((g) => g && typeof g.id === 'string') : []
  const saved = raw && Array.isArray(raw.order) ? raw.order : []
  const groupIds = new Set(groups.map((g) => g.id))
  const connKeys = new Set(scanConnections(workspace).map((conn) => 'c:' + conn.id))

  const order = saved.filter((item) => item === 'conn' || groupIds.has(item) || connKeys.has(item))
  const seen = new Set(order)
  for (const group of groups) {
    if (!seen.has(group.id)) {
      order.push(group.id)
      seen.add(group.id)
    }
  }
  for (const key of connKeys) {
    if (!seen.has(key)) order.push(key)
  }
  if (!order.includes('conn')) order.push('conn')
  return { version: 1, groups, order }
}

function saveTree(workspace, tree) {
  writeJsonAtomic(treePathOf(workspace), { version: 1, groups: tree.groups ?? [], order: tree.order ?? [] })
}

function findGroup(tree, id) {
  return (tree.groups ?? []).find((group) => group.id === id) ?? null
}

/** 新建分组（可指定父分组 → 支持组里还有组）。 */
function addGroup(tree, name, parentId) {
  const label = String(name ?? '').trim()
  if (label === '') throw new Error('分组名不能为空')
  const id = newGroupId()
  const group = { id, name: label.slice(0, 60), parentId: parentId && findGroup(tree, parentId) ? parentId : null }
  tree.groups = [group, ...(tree.groups ?? [])]
  if (!tree.order.includes(id)) tree.order = [id, ...(tree.order ?? [])]
  if (!tree.order.includes('conn')) tree.order.push('conn')
  return group
}

/** 分组改名。 */
function renameGroup(tree, id, name) {
  const group = findGroup(tree, id)
  if (!group) throw new Error('分组不存在：' + id)
  const label = String(name ?? '').trim()
  if (label === '') throw new Error('分组名不能为空')
  group.name = label.slice(0, 60)
  return group
}

/** 收集某分组的全部后代（用于禁止把分组拖进自己的子树）。 */
function descendantsOf(tree, id) {
  const out = []
  const walk = (parent) => {
    for (const group of tree.groups ?? []) {
      if (group.parentId !== parent) continue
      out.push(group.id)
      walk(group.id)
    }
  }
  walk(id)
  return out
}

/** 移动分组：换父级并插到目标位置（目标为空表示移动到根层末尾）。 */
function moveGroup(tree, id, parentId, beforeId) {
  const group = findGroup(tree, id)
  if (!group) throw new Error('分组不存在：' + id)
  const parent = parentId && parentId !== 'root' && parentId !== 'conn' ? parentId : null
  if (parent !== null) {
    if (!findGroup(tree, parent)) throw new Error('目标分组不存在：' + parent)
    if (parent === id || descendantsOf(tree, id).includes(parent)) throw new Error('不能把分组拖进它自己的子分组')
  }
  group.parentId = parent
  const order = (tree.order ?? []).filter((item) => item !== id)
  const at = beforeId ? order.indexOf(beforeId) : -1
  if (at >= 0) order.splice(at, 0, id)
  else if (parent === null) order.push(id)
  else {
    // 插到该父分组现有子分组之后
    const siblings = order.filter((item) => item !== 'conn' && findGroup(tree, item)?.parentId === parent)
    const last = siblings.length > 0 ? order.lastIndexOf(siblings[siblings.length - 1]) : -1
    if (last >= 0) order.splice(last + 1, 0, id)
    else order.push(id)
  }
  tree.order = order
  return group
}

/** 删除分组：子分组一并删除，组内连接按选择删除脚本或退回「未分组」。 */
function removeGroup(tree, id, deleteConnections) {
  const group = findGroup(tree, id)
  if (!group) throw new Error('分组不存在：' + id)
  const doomed = [id, ...descendantsOf(tree, id)]
  tree.groups = (tree.groups ?? []).filter((item) => !doomed.includes(item.id))
  tree.order = (tree.order ?? []).filter((item) => !doomed.includes(item))
  const orphaned = [id, ...descendantsOf({ groups: tree.groups }, id)]
  return orphaned
}

/**
 * 把连接挂到某个分组（null / 'conn' = 未分组），并可插到 beforeRef 指定的连接之前。
 *
 * 组内顺序由 `group.conns` 决定、根层顺序由 `order` 里的 `c:` 键决定，
 * 两处都要按落点插入 —— 否则拖到组中间也会跑到最底下。
 */
function moveConnection(tree, connId, groupId, beforeRef) {
  const target = groupId && groupId !== 'root' && groupId !== 'conn' ? groupId : null
  if (target !== null && !findGroup(tree, target)) throw new Error('目标分组不存在：' + target)
  const key = 'c:' + connId
  const beforeId = typeof beforeRef === 'string' && beforeRef.startsWith('c:') ? beforeRef.slice(2) : ''

  // 根层顺序：只有不属于任何分组的连接才需要占 order 的位置
  let order = (tree.order ?? []).filter((item) => item !== key)
  if (target === null) {
    const at = beforeId === '' ? -1 : order.indexOf('c:' + beforeId)
    if (at >= 0) order.splice(at, 0, key)
    else order.push(key)
  }
  tree.order = order

  const groups = tree.groups ?? []
  for (const group of groups) {
    group.conns = (group.conns ?? []).filter((id) => id !== connId)
  }
  const owner = groups.find((group) => group.id === target)
  if (owner) {
    const conns = owner.conns ?? []
    const at = beforeId === '' ? -1 : conns.indexOf(beforeId)
    if (at >= 0) conns.splice(at, 0, connId)
    else conns.push(connId)
    owner.conns = conns
  }
  return key
}

/** 目录树 + 实际脚本合并成前端要的树：树里列出的连接按顺序，未列出的追加到未分组。 */
function buildTreeView(workspace) {
  const tree = loadTree(workspace)
  const conns = scanConnections(workspace)
  const byId = new Map(conns.map((conn) => [conn.id, conn]))
  const placed = new Set()
  const groups = new Map((tree.groups ?? []).map((group) => [group.id, { ...group, children: [], connections: [] }]))
  const rootConnections = []
  const order = tree.order ?? []
  /** order 里各分组的先后（渲染嵌套树时按它排序，否则拖动排序不生效）。 */
  const groupRank = new Map()

  // 先按 order 收分组：分组归属优先于 order 里的 c: 键，
  // 否则「已拖进分组的连接」会被 order 里的残留键抢到根层
  for (const item of order) {
    if (item === 'conn' || (typeof item === 'string' && item.startsWith('c:'))) continue
    const group = groups.get(item)
    if (!group) continue
    groupRank.set(item, groupRank.size)
    for (const id of group.conns ?? []) {
      const conn = byId.get(id)
      if (!conn || placed.has(id)) continue
      placed.add(id)
      group.connections.push(publicConnection(conn))
    }
  }
  // 再收根层连接（按 order 里的出现顺序）
  for (const item of order) {
    if (typeof item !== 'string' || !item.startsWith('c:')) continue
    const id = item.slice(2)
    const conn = byId.get(id)
    if (!conn || placed.has(id)) continue
    placed.add(id)
    rootConnections.push(publicConnection(conn))
  }
  // 树里没写到的连接：全部塞进未分组，保证脚本存在就一定可见
  for (const conn of conns) {
    if (!placed.has(conn.id)) {
      placed.add(conn.id)
      rootConnections.push(publicConnection(conn))
    }
  }
  const roots = []
  for (const group of groups.values()) {
    if (group.parentId === null || !groups.has(group.parentId)) roots.push(group)
    else groups.get(group.parentId).children.push(group)
  }
  // 同级之间按 order 的先后排序 —— 拖动排序、插入线落位都靠这一步生效
  const rankOf = (group) => {
    const rank = groupRank.get(group.id)
    return rank === undefined ? Number.MAX_SAFE_INTEGER : rank
  }
  const sortSiblings = (list) => {
    list.sort((a, b) => rankOf(a) - rankOf(b))
    for (const group of list) sortSiblings(group.children)
    return list
  }
  sortSiblings(roots)
  return {
    workspace: workspaceOf(workspace),
    root: path.dirname(connDirOf(workspace)),
    connectionsDir: connDirOf(workspace),
    treeFile: treePathOf(workspace),
    groups: roots,
    connections: rootConnections,
    ungrouped: rootConnections.length,
  }
}

// ---------------------------------------------------------------- 连接脚本读写

/** 连接参数 → Python 字面量。 */
function pyLiteral(value) {
  if (value === null || value === undefined || value === '') return 'None'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return value ? 'True' : 'False'
  return JSON.stringify(String(value))
}

/**
 * 生成一个连接的独立脚本。
 * `password` 绝不写入脚本：脚本只记 SECRET_REF，执行时由宿主从 secrets.json 取。
 */
function connectionScript(conn) {
  const f = conn.fields ?? {}
  const driver = conn.driver ?? 'oracle'
  const secretRef = 'db-console/' + (conn.workspaceKey ?? 'ws') + '/' + conn.id
  const lines = [
    '#!/usr/bin/env python',
    '# -*- coding: utf-8 -*-',
    '"""' + (conn.name ?? conn.id) + ' · ' + driver + ' 连接脚本',
    '',
    '只有参数；执行外壳在 scripts/dsh_conn.py，密码在插件 secrets.json（SECRET_REF）。',
    '单独使用：python ' + conn.id + '.py --sql "select 1 from dual" [--json] / --test',
    '"""',
    '',
    'KIND = ' + pyLiteral(driver),
    'NAME = ' + pyLiteral(conn.name ?? conn.id),
    'HOST = ' + pyLiteral(f.host ?? null),
    'PORT = ' + (f.port === null || f.port === undefined ? 'None' : pyLiteral(Number(f.port) || null)),
    'SERVICE = ' + pyLiteral(f.service ?? f.database ?? null),
    'USER = ' + pyLiteral(f.user ?? null),
    'DSN = ' + pyLiteral(f.dsn ?? null),
    'THICK_LIB = ' + pyLiteral(f.thickLib ?? null),
    'URL = ' + pyLiteral(f.url ?? null),
    'SERVER_ID = ' + pyLiteral(f.serverId ?? null),
    'SECRET_REF = ' + pyLiteral(secretRef),
    '',
    'CONFIG = {',
    "    'id': " + pyLiteral(conn.id) + ',',
    "    'kind': KIND,",
    "    'name': NAME,",
    "    'host': HOST,",
    "    'port': PORT,",
    "    'service': SERVICE,",
    "    'user': USER,",
    "    'dsn': DSN,",
    "    'thick_lib': THICK_LIB,",
    "    'url': URL,",
    "    'server_id': SERVER_ID,",
    "    'secret_ref': SECRET_REF,",
    '}',
    '',
    'if __name__ == "__main__":',
    '    import os',
    '    import sys',
    '    from pathlib import Path',
    '',
    '    # 共享外壳目录：宿主经 DBC_RUNNER_DIR 告知，独立运行按常见位置找',
    '    _dirs = [os.environ.get("DBC_RUNNER_DIR", ""),',
    '             Path(os.environ.get("DSH_HOME", "") or Path.home() / ".dsh") / "db-console" / "scripts",',
    '             Path(__file__).resolve().parent.parent / "scripts"]',
    '    for _d in _dirs:',
    '        if _d and (Path(_d) / "dsh_conn.py").exists():',
    '            sys.path.insert(0, str(_d))',
    '            break',
    '    from dsh_conn import serve',
    '',
    '    serve(CONFIG)',
    '',
  ]
  return lines.join('\n')
}

/** 从连接脚本里读回参数（脚本即真相；解析失败就跳过该文件）。 */
function parseConnectionScript(text, file) {
  const raw = typeof text === 'string' ? text : ''
  // 字段在 CONFIG 字典里是缩进的，因此一律允许行首空白
  const id = /^\s*'id':\s*(.+?),?\s*$/m.exec(raw)?.[1]
  const pick = (key) => {
    const m = new RegExp('^\\s*' + key + '\\s*=\\s*(.+?)\\s*$', 'm').exec(raw)
    if (!m) return null
    const token = m[1].trim().replace(/,$/, '')
    if (token === 'None') return null
    if (token === 'True') return true
    if (token === 'False') return false
    if (/^-?\d+(\.\d+)?$/.test(token)) return Number(token)
    try {
      return JSON.parse(token)
    } catch {
      return token.replace(/^['"]|['"]$/g, '')
    }
  }
  const unquote = (value) => {
    if (typeof value !== 'string') return value
    try {
      return JSON.parse(value)
    } catch {
      return value
    }
  }
  const idValue = id === undefined ? null : unquote(id)
  if (idValue === null || idValue === '') return null
  return {
    id: String(idValue),
    driver: String(pick('KIND') ?? 'oracle'),
    name: String(pick('NAME') ?? idValue),
    source: 'workspace',
    file,
    fields: {
      host: pick('HOST'),
      port: pick('PORT'),
      service: pick('SERVICE'),
      user: pick('USER'),
      dsn: pick('DSN'),
      thickLib: pick('THICK_LIB'),
      url: pick('URL'),
      serverId: pick('SERVER_ID'),
    },
  }
}

/** 扫描工作区内 connections/ 下的全部连接脚本（脚本即真相）。 */
function scanConnections(workspace) {
  const dir = connDirOf(workspace)
  let files = []
  try {
    files = fs.readdirSync(dir).filter((file) => file.endsWith('.py') && !file.startsWith('_'))
  } catch {
    return []
  }
  const modes = loadModeOverrides()
  const owner = workspaceOf(workspace)
  const out = []
  for (const file of files) {
    const full = path.join(dir, file)
    try {
      const parsed = parseConnectionScript(fs.readFileSync(full, 'utf8'), full)
      if (!parsed) {
        // 脚本存在但读不出 id：仍然列出来（标记 broken），否则手改坏了会「静默消失」
        const id = file.replace(/\.py$/i, '')
        out.push({
          id,
          driver: 'oracle',
          name: id + '（无法解析）',
          source: 'workspace',
          file: full,
          broken: true,
          fields: {},
          workspace: owner,
          workspaceKey: workspaceKey(workspace),
          mode: modeOf(modes[id]),
        })
        continue
      }
      parsed.workspace = owner
      parsed.workspaceKey = workspaceKey(workspace)
      parsed.mode = modeOf(modes[parsed.id])
      out.push(parsed)
    } catch {
      // 单个脚本坏掉不影响整个目录
    }
  }
  return out
}

/** 工作区 → 稳定短键（密码键与展示用，不含路径分隔符）。 */
function workspaceKey(workspace) {
  const dir = workspaceOf(workspace)
  return crypto.createHash('sha1').update(dir.toLowerCase()).digest('hex').slice(0, 10)
}

/** 写一条连接脚本（id 决定文件名，重复保存即覆盖）。 */
function writeConnectionScript(workspace, conn) {
  const dir = connDirOf(workspace)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, fileSafe(conn.id) + '.py')
  fs.writeFileSync(file, connectionScript({ ...conn, workspaceKey: workspaceKey(workspace) }), 'utf8')
  return file
}

function deleteConnectionScript(workspace, id) {
  const file = scriptPathOf(workspace, id)
  if (!fs.existsSync(file)) return false
  fs.unlinkSync(file)
  return true
}

function scriptPathIfAny(workspace, id) {
  const file = scriptPathOf(workspace, id)
  return fs.existsSync(file) ? file : ''
}

function findConnection(workspace, id) {
  return scanConnections(workspace).find((conn) => conn.id === id) ?? null
}

/** 当前工作区里所有连接（工具与 SQL 页用；连接名用 <id> 唯一）。 */
function loadConnections(workspace) {
  return scanConnections(workspace)
}


/**
 * 密码补齐：旧 databases.json 里有密码、而新格式键还缺失的连接，补写一份新键。
 *
 * 幂等，可反复调用。连接脚本已存在时**也要跑** —— 否则「首次写入失败」之后
 * 导入会被「已有脚本」短路，密码永远补不上（历史故障就是这样）。
 */
function backfillLegacySecrets(workspace) {
  const map = legacyPasswords()
  const ids = Object.keys(map)
  if (ids.length === 0) return 0
  const owner = workspaceOf(workspace)
  const secrets = loadSecrets()
  let filled = 0
  for (const id of ids) {
    const key = secretKeyFor({ id, workspace: owner })
    if (secrets[key] && typeof secrets[key].password === 'string' && secrets[key].password !== '') continue
    secrets[key] = { password: map[id] }
    filled += 1
  }
  if (filled > 0 && saveSecrets(secrets)) {
    audit({ event: 'secrets-backfill', workspace: owner, count: filled })
  }
  return filled
}

/**
 * 把旧版存在工作区里的连接与分组树搬到全局目录（一次性、幂等）。
 *
 * 早期版本把连接放在 `<工作区>/.dsh-db-console/` 下，于是换个项目就换一份连接。
 * 现在连接是全局的；这里把碰到的旧工作区数据合并进来 —— 同名连接以全局已有的为准，
 * 不覆盖你在面板里改过的那份。工作区里的旧目录不删，留作回退。
 */
function migrateWorkspaceDataToGlobal(workspace) {
  const from = wsRoot(workspace)
  const to = connRoot()
  if (path.resolve(from) === path.resolve(to)) return 0
  let moved = 0

  // 1) 连接脚本：全局没有同名文件才搬
  let files = []
  try {
    files = fs.readdirSync(wsConnectionsDir(workspace)).filter((file) => file.endsWith('.py'))
  } catch {
    files = []
  }
  for (const file of files) {
    const dest = path.join(to, 'connections', file)
    if (fs.existsSync(dest)) continue
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(path.join(wsConnectionsDir(workspace), file), dest)
      moved += 1
    } catch {
      // 单个失败不影响其余
    }
  }

  // 2) 分组树：全局还没有时才搬
  if (!fs.existsSync(treePathOf()) && fs.existsSync(wsTreeFile(workspace))) {
    try {
      fs.copyFileSync(wsTreeFile(workspace), treePathOf())
      moved += 1
    } catch {
      // 忽略
    }
  }

  // 3) 密码：`db-console/<工作区键>/<连接id>` → `db-console/<连接id>`
  const secrets = loadSecrets()
  let rekeyed = 0
  for (const [key, value] of Object.entries(secrets)) {
    if (!key.startsWith('db-console/')) continue
    const rest = key.slice('db-console/'.length)
    if (!rest.includes('/')) continue
    const globalKey = 'db-console/' + rest.slice(rest.lastIndexOf('/') + 1)
    if (secrets[globalKey]) continue
    secrets[globalKey] = value
    rekeyed += 1
  }
  if (rekeyed > 0) saveSecrets(secrets)

  const total = moved + rekeyed
  if (total > 0) {
    audit({ event: 'migrate-global', workspace: workspaceOf(workspace), connections: moved, secrets: rekeyed })
  }
  return total
}

/** 老模板的连接脚本（外壳内联、约 153 行）需要升级成「参数 + 共享外壳」。 */
function needsScriptUpgrade(text) {
  return typeof text === 'string' && text !== '' && !text.includes('from dsh_conn import serve')
}

/**
 * 把旧模板的连接脚本重写成瘦身版。
 *
 * 参数从**旧脚本本身**读回（用户可能手改过），不重新从 databases.json 生成；
 * 覆盖前留一份 `<连接id>.py.bak`。幂等：已是新模板的直接跳过。
 */
function upgradeConnectionScripts(workspace) {
  const dir = connDirOf(workspace)
  let files = []
  try {
    files = fs.readdirSync(dir).filter((file) => file.endsWith('.py') && !file.startsWith('_'))
  } catch {
    return 0
  }
  const owner = workspaceOf(workspace)
  let upgraded = 0
  for (const file of files) {
    const full = path.join(dir, file)
    let text = ''
    try {
      text = fs.readFileSync(full, 'utf8')
    } catch {
      continue
    }
    if (!needsScriptUpgrade(text)) continue
    const parsed = parseConnectionScript(text, full)
    if (!parsed) continue
    try {
      const backup = full + '.bak'
      if (!fs.existsSync(backup)) fs.copyFileSync(full, backup)
      writeConnectionScript(owner, { ...parsed, workspace: owner, workspaceKey: workspaceKey(owner) })
      upgraded += 1
    } catch {
      // 单个脚本升级失败不影响其他连接
    }
  }
  if (upgraded > 0) audit({ event: 'script-upgrade', workspace: owner, count: upgraded })
  return upgraded
}

/**
 * 一次性导入：把旧的连接数据搬成「一个连接一个脚本」，放到当前工作区。
 *
 * 两个来源，按优先级：
 *   1) 旧位置 $DSH_HOME/db-console/projects/ 下任意项目的脚本（直接复制过来）；
 *   2) 旧的 databases.json（技能那份或插件目录副本）——运行时已经不再读它，只在这里用一次。
 *
 * 工作区里已经有连接脚本就不再导入脚本（避免覆盖用户后续的编辑），
 * 但密码补齐每轮都做。
 */
function importLegacyConnectionsIfNeeded(workspace) {
  const dir = connDirOf(workspace)
  let existing = []
  try {
    existing = fs.readdirSync(dir).filter((file) => file.endsWith('.py'))
  } catch {
    existing = []
  }
  if (existing.length > 0) {
    // 脚本已存在的路径也要做事：升级旧模板 + 补齐缺失的密码
    return upgradeConnectionScripts(workspace) + backfillLegacySecrets(workspace)
  }

  let imported = 0
  // 1) 旧位置已有的脚本：照搬（它们就是配置本身）
  const legacyProjects = path.join(dataDir(), 'projects')
  let projectDirs = []
  try {
    projectDirs = fs
      .readdirSync(legacyProjects, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(legacyProjects, entry.name))
  } catch {
    projectDirs = []
  }
  for (const projectDir of projectDirs) {
    let files = []
    try {
      files = fs.readdirSync(projectDir).filter((file) => file.endsWith('.py') && !file.startsWith('_'))
    } catch {
      files = []
    }
    for (const file of files) {
      const target = path.join(dir, file)
      if (fs.existsSync(target)) continue
      fs.mkdirSync(dir, { recursive: true })
      fs.copyFileSync(path.join(projectDir, file), target)
      imported += 1
    }
  }
  if (imported > 0) {
    audit({ event: 'import', source: legacyProjects, workspace: workspaceOf(workspace), count: imported })
    upgradeConnectionScripts(workspace)
    backfillLegacySecrets(workspace)
    return imported
  }

  // 2) 旧的 databases.json
  const legacyFile = legacyDatabasesPath()
  if (legacyFile === '') return 0
  const entries = readJson(legacyFile, null)
  if (!Array.isArray(entries) || entries.length === 0) return 0
  const secrets = loadSecrets()
  for (const entry of entries) {
    if (!entry || typeof entry.key !== 'string' || entry.key.trim() === '') continue
    const id = entry.key.trim()
    const name = fixMojibake(typeof entry.label === 'string' ? entry.label : id)
    const isHttp = entry.driver === 'http'
    const parsed = isHttp ? null : parseDsn(entry.dsn)
    const conn = {
      id,
      driver: isHttp ? 'http' : 'oracle',
      name,
      mode: 'ro',
      workspace: workspaceOf(workspace),
      source: 'workspace',
      fields: isHttp
        ? {
            url: typeof entry.url === 'string' && entry.url !== '' ? entry.url : FYR_DEFAULT_URL,
            serverId: String(entry.server_id ?? '25'),
            user: null,
          }
        : {
            host: parsed?.host ?? null,
            port: parsed?.port ?? null,
            service: parsed?.service ?? null,
            user: typeof entry.user === 'string' ? entry.user : null,
            dsn: typeof entry.dsn === 'string' ? entry.dsn : null,
            thickLib: typeof entry.thick_lib === 'string' ? entry.thick_lib : null,
          },
    }
    writeConnectionScript(workspace, conn)
    if (typeof entry.password === 'string' && entry.password !== '') {
      secrets[secretKeyFor(conn)] = { password: entry.password }
    }
    imported += 1
  }
  if (imported > 0) {
    saveSecrets(secrets)
    audit({ event: 'import', source: legacyFile, workspace: workspaceOf(workspace), count: imported })
  }
  // 上面没写成功的（例如目录不可写）在这里再补一次，保证密码最终落盘
  backfillLegacySecrets(workspace)
  return imported
}

/**
 * 把要用到的 Python 执行器放好（此后插件自持，技能可以关掉）。
 *
 * 两个文件：db_run.py（各库种实现）与 dsh_conn.py（连接脚本的共享外壳）。
 * 先写插件数据目录；那里不可写（沙箱只放行工作区写入）时退到工作区内的
 * `.dsh-db-console/scripts/`，连接脚本通过 DBC_RUNNER_DIR 一样能找到。
 * 按内容比对，插件升级后自动跟上。
 */
function migrateSkillScriptsIfNeeded(workspace) {
  let copied = 0

  let bundledSource = ''
  const writeScript = (name, file) => {
    const bundled = bundledScriptPath(name)
    const bundledText = bundled === '' ? '' : fs.readFileSync(bundled, 'utf8')
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
    if (bundledText !== '' && current === bundledText) return false
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (bundledText !== '') {
      fs.writeFileSync(file, bundledText, 'utf8')
      bundledSource = bundled
    } else if (name === 'db_run.py') {
      writeFallbackRunner(file)
      bundledSource = 'fallback'
    } else {
      return false
    }
    return true
  }

  for (const name of ['db_run.py', 'dsh_conn.py']) {
    try {
      if (writeScript(name, path.join(defaultScriptsDir(), name))) copied += 1
    } catch (error) {
      // 插件数据目录不可写：退到工作区内，保证执行器一定有一份
      try {
        if (writeScript(name, path.join(workspaceScriptsDir(workspace), name))) copied += 1
      } catch {
        // 两个位置都写不了：下次请求再试，不阻断本次
      }
    }
  }

  // 技能里的两个 Python 执行器：只作为参考保留，插件自身不再读取 databases.json
  const skillDir = path.join(dshHome(), 'skills', 'oracle-db-connect', 'scripts')
  for (const name of ['query_oracle.py', 'write_oracle.py']) {
    const target = path.join(defaultScriptsDir(), name)
    const from = path.join(skillDir, name)
    try {
      if (!fs.existsSync(target) && fs.existsSync(from)) {
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.copyFileSync(from, target)
        copied += 1
      }
    } catch {
      // 参考文件复制失败不影响运行
    }
  }
  if (copied > 0) audit({ event: 'pack', source: bundledSource === '' ? 'fallback' : bundledSource, count: copied })
  return copied
}

/** 执行器文件版本号（面板可显示，便于判断执行器是否已同步）。 */
function runnerVersion(workspace) {
  const file = path.join(runnerDir(workspace), 'db_run.py')
  try {
    const text = fs.readFileSync(file, 'utf8')
    return crypto.createHash('sha256').update(text).digest('hex').slice(0, 8)
  } catch {
    return null
  }
}

/** 随插件发布的脚本位置（lib/index.js 的上一级 scripts/）。 */
function bundledScriptPath(name) {
  const candidates = [
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', name),
    path.join(process.cwd(), 'scripts', name),
  ]
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate
    } catch {
      // 继续找下一个
    }
  }
  return ''
}

/** 插件目录里没有随包脚本时的兜底（保证首次运行不因缺文件而整体不可用）。 */
function writeFallbackRunner(target) {
  const body = [
    '# -*- coding: utf-8 -*-',
    '"""db_run.py 兜底副本：插件随包脚本缺失时生成，功能与随包版本一致。"""',
    'import json',
    'import sys',
    'from pathlib import Path',
    '',
    'ROW_LIMIT = 500',
    '',
    '',
    'def fail(message):',
    '    print(json.dumps({"ok": False, "error": str(message)}, ensure_ascii=False))',
    '    sys.exit(0)',
    '',
    '',
    'def query(config, sql, password):',
    '    kind = str(config.get("kind") or "oracle").lower()',
    '    if kind != "oracle":',
    '        fail("兜底执行器只支持 Oracle，请重新安装插件以取得完整 db_run.py")',
    '    import oracledb',
    '',
    '    if config.get("thick_lib"):',
    '        oracledb.init_oracle_client(lib_dir=config["thick_lib"])',
    '    dsn = config.get("dsn") or (',
    '        "(DESCRIPTION=(ADDRESS_LIST=(ADDRESS=(PROTOCOL=TCP)(HOST=%s)(PORT=%s)))"',
    '        "(CONNECT_DATA=(SERVICE_NAME=%s)))"',
    '    ) % (config.get("host"), config.get("port") or 1521, config.get("service"))',
    '    connection = oracledb.connect(user=config.get("user"), password=password, dsn=dsn, tcp_connect_timeout=20)',
    '    try:',
    '        cursor = connection.cursor()',
    '        cursor.execute(sql)',
    '        columns = [d[0] for d in cursor.description] if cursor.description else []',
    '        rows = cursor.fetchall()',
    '        truncated = len(rows) > ROW_LIMIT',
    '        rows = rows[:ROW_LIMIT] if truncated else rows',
    '        return {',
    '            "ok": True,',
    '            "columns": columns,',
    '            "rows": [[None if v is None else str(v) for v in row] for row in rows],',
    '            "rowCount": len(rows),',
    '            "truncated": truncated,',
    '        }',
    '    finally:',
    '        connection.close()',
    '',
    '',
    'def execute(config, sql, password, confirm=None):',
    '    if not confirm or not str(confirm).strip():',
    '        fail("拒绝执行：写操作必须用户明确审批。")',
    '    kind = str(config.get("kind") or "oracle").lower()',
    '    if kind != "oracle":',
    '        fail("兜底执行器只支持 Oracle，请重新安装插件以取得完整 db_run.py")',
    '    import oracledb',
    '',
    '    if config.get("thick_lib"):',
    '        oracledb.init_oracle_client(lib_dir=config["thick_lib"])',
    '    dsn = config.get("dsn") or (',
    '        "(DESCRIPTION=(ADDRESS_LIST=(ADDRESS=(PROTOCOL=TCP)(HOST=%s)(PORT=%s)))"',
    '        "(CONNECT_DATA=(SERVICE_NAME=%s)))"',
    '    ) % (config.get("host"), config.get("port") or 1521, config.get("service"))',
    '    connection = oracledb.connect(user=config.get("user"), password=password, dsn=dsn, tcp_connect_timeout=20)',
    '    try:',
    '        cursor = connection.cursor()',
    '        cursor.execute(sql)',
    '        if cursor.description:',
    '            connection.rollback()',
    '            fail("检测到返回结果集的语句（非写入），已回滚，未提交。")',
    '        affected = cursor.rowcount',
    '        connection.commit()',
    '        return {"ok": True, "message": "已提交，受影响行数: " + str(affected), "affectedRows": affected}',
    '    except Exception:',
    '        connection.rollback()',
    '        raise',
    '    finally:',
    '        connection.close()',
    '',
    '',
    'def main():',
    '    raw = sys.stdin.read()',
    '    if not raw.strip():',
    '        fail("执行器需要从 stdin 读取 JSON 请求")',
    '    payload = json.loads(raw)',
    '    config = dict(payload.get("config") or {})',
    '    password = payload.get("password") or ""',
    '    if payload.get("mode") == "execute":',
    '        confirm = payload.get("confirm") or ""',
    '        if not confirm.strip():',
    '            fail("拒绝执行：写操作必须用户明确审批。")',
    '        result = execute(config, payload.get("sql") or "", password, confirm)',
    '    else:',
    '        result = query(config, payload.get("sql") or "", password)',
    '    result["label"] = config.get("name") or config.get("id") or "?"',
    '    print(json.dumps(result, ensure_ascii=False))',
    '',
    '',
    'if __name__ == "__main__":',
    '    main()',
    '',
  ].join('\n')
  fs.writeFileSync(target, body, 'utf8')
}

/** 审计按天切分后的保留天数；更早的 audit-YYYY-MM-DD.jsonl 会被清理。 */
const AUDIT_RETAIN_DAYS = 90

/** 当天的审计文件。旧版单文件 audit.jsonl 不再写入，但仍可读（当作最旧的一批）。 */
function auditFileFor(date) {
  return fileOf('audit-' + date.toISOString().slice(0, 10) + '.jsonl')
}

let auditPrunedDay = ''

/** 每天最多清一次过期的审计文件，避免每次写审计都扫目录。 */
function pruneAuditFiles(now) {
  const day = now.toISOString().slice(0, 10)
  if (auditPrunedDay === day) return
  try {
    const cutoff = now.getTime() - AUDIT_RETAIN_DAYS * 86400000
    for (const name of fs.readdirSync(dataDir())) {
      const match = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)
      if (!match) continue
      const stamp = Date.parse(match[1] + 'T00:00:00Z')
      if (Number.isFinite(stamp) && stamp < cutoff) {
        try {
          fs.unlinkSync(fileOf(name))
        } catch {
          // 删不掉就留着，下次再试
        }
      }
    }
  } catch {
    // 目录不可读时不记「今天清过」，下次写审计再试
    return
  }
  auditPrunedDay = day
}

function audit(entry) {
  const now = new Date()
  try {
    fs.mkdirSync(dataDir(), { recursive: true })
    fs.appendFileSync(auditFileFor(now), JSON.stringify({ at: now.toISOString(), ...entry }) + '\n')
  } catch {
    // 审计写失败不影响主流程
    return
  }
  pruneAuditFiles(now)
}

/** 审计文件从新到旧：audit-YYYY-MM-DD.jsonl 按日期倒序，旧的 audit.jsonl 排最后。 */
function auditFilesNewestFirst() {
  const out = []
  for (const name of fs.readdirSync(dataDir())) {
    const daily = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)
    if (daily) out.push({ name, key: daily[1] })
    else if (name === 'audit.jsonl') out.push({ name, key: '0000-00-00' })
  }
  out.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0))
  return out.map((item) => fileOf(item.name))
}

function readAudit(limit) {
  // 从新到旧读文件，把每个文件的「尾部 need 条」拼到已收集内容的前面，
  // 拼完是「旧 → 新」的时间顺序，最后整体 reverse 得到新的在前。
  let merged = []
  try {
    for (const file of auditFilesNewestFirst()) {
      if (merged.length >= limit) break
      let lines = []
      try {
        lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter((line) => line !== '')
      } catch {
        continue
      }
      const need = limit - merged.length
      merged = lines.slice(Math.max(0, lines.length - need)).concat(merged)
    }
  } catch {
    return []
  }
  return merged
    .map((line) => {
      try {
        return JSON.parse(line)
      } catch {
        return { raw: line }
      }
    })
    .reverse()
}

// ---------------------------------------------------------------- Python 执行器

/** 执行器脚本目录：插件数据目录优先，工作区内副本兜底（沙箱只放行工作区写入时）。 */
function scriptsDirOf(workspace) {
  return runnerDir(workspace)
}

/**
 * 跑一次连接脚本的 JSON 协议：请求从 stdin 进，结果以 JSON 从 stdout 出。
 * 协议：{"sql": "...", "mode": "query"|"execute", "password": "...", "confirm": "..."}
 */
function runConnectionScript(script, payload, workspace) {
  const settings = loadSettings()
  // 连接脚本与执行器不在同一目录：执行器目录同时作为 DBC_RUNNER_DIR 与 PYTHONPATH 传过去
  const python = resolvePython(settings)
  if (!python) {
    return Promise.resolve({
      code: -2,
      out: '',
      err:
        '没有找到可用的 Python：请安装 Python 3.9+ 后把 python 加进 PATH，' +
        '或设置 DSH_DB_CONSOLE_PYTHON（或 settings.json 的 pythonPath）指向解释器',
    })
  }
  const runners = runnerDir(workspace)
  const env = {
    ...process.env,
    ...dmClientEnv(settings),
    DBC_RUNNER_DIR: runners,
    PYTHONPATH: pythonPathWith(runners),
    // Windows 上 Python 默认按 ANSI 代码页（简中＝GBK）编解码 stdin/stdout：
    // GBK 尾字节可以是 0x5C，中文路径会把 JSON 里的 \\ 吃掉一个，变成 Invalid \escape。
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
  }
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(python.path, [script], { windowsHide: true, env })
    } catch (error) {
      resolve({ code: -2, out: '', err: error instanceof Error ? error.message : String(error) })
      return
    }
    let out = ''
    let err = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 进程可能已退出
      }
      finish({ code: -1, out, err: err + '\n(执行超时 ' + EXEC_TIMEOUT_MS + 'ms)' })
    }, EXEC_TIMEOUT_MS)
    child.stdout?.on('data', (chunk) => {
      out += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk) => {
      err += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      finish({ code: -2, out, err: err + '\n' + (error instanceof Error ? error.message : String(error)) })
    })
    child.on('close', (code) => {
      finish({ code: code ?? -3, out, err })
    })
    try {
      child.stdin?.end(JSON.stringify(payload))
    } catch {
      // stdin 写失败会被 close/error 捕获
    }
  })
}

/** 解析脚本的 JSON 协议输出。 */
function parseScriptOutput(out) {
  const text = String(out ?? '').trim()
  if (text === '') return null
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim()
    if (!line.startsWith('{')) continue
    try {
      return JSON.parse(line)
    } catch {
      // 继续往前找
    }
  }
  return null
}

/** 把项目脚本的失败输出整理成一句可读原因。 */
/** 端口不通时给一句可操作的提示（最常见的错就是库种/端口选错）。 */
function connectionHint(text) {
  if (!/10061|ECONNREFUSED|connection refused|积极拒绝/i.test(text)) return ''
  return '；端口不通：确认 VPN/内网、主机地址与端口（Oracle 默认 1521、达梦 5236、MySQL 3306、PG 5432），并确认库种选对了'
}

function scriptFailure(result) {
  const payload = parseScriptOutput(result.out)
  if (payload && typeof payload.error === 'string' && payload.error !== '') return payload.error
  const text = (result.err || '') + '\n' + (result.out || '')
  const missingModule = /ModuleNotFoundError:\s*No module named '([^']+)'/.exec(text)
  if (missingModule) {
    const name = missingModule[1]
    const pipName = name === 'psycopg' ? 'psycopg[binary]' : name
    return '缺少 Python 驱动 ' + name + '：在插件设置的解释器里执行 python -m pip install ' + pipName
  }
  // Oracle 11.2 及更早：thin 模式根本连不上（DPY-3010），只给可操作的提示
  if (/DPY-3010/.test(text)) {
    return (
      '这个库版本太老：python-oracledb 的 thin 模式只支持 Oracle 12.1 及以上，11.2 及更早必须用 thick 模式（加载 Oracle Instant Client）。' +
      '在连接表单「自定义」页的「Instant Client 路径」填解压目录后重试，或设环境变量 DSH_DB_CONSOLE_ORACLE_CLIENT。'
    )
  }
  const ora = /ORA-\d{5}[^\n]*/.exec(text)
  if (ora) return ora[0] + connectionHint(text)
  return (text.trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 400) || '连接脚本执行失败') + connectionHint(text)
}

// ---------------------------------------------------------------- 统一执行入口
//
// 每条连接都跑「它自己的脚本」：<工作区>/.dsh-db-console/connections/<连接id>.py。
// 脚本的 CONFIG 就是真相，这里只负责喂入 SQL 与密码（密码来自 secrets.json，不入脚本）。

function projectScriptFor(conn) {
  if (conn.workspace) return scriptPathIfAny(conn.workspace, conn.id)
  return scriptPathIfAny(undefined, conn.id)
}

/** 这条连接执行时用的脚本（脚本不存在时由调用方报错）。 */
function runnerOf(conn) {
  const script = projectScriptFor(conn)
  return {
    script,
    label: script === '' ? '（缺少连接脚本）' : path.basename(script),
  }
}

/** 密码的写入键：全局键，连接本身就是全局的，不再按工作区拆分。 */
function secretKeyFor(conn) {
  return 'db-console/' + conn.id
}

/** 早期版本的键：`db-console/<工作区键>/<连接id>`（迁移时还要认）。 */
function legacyScopedSecretKey(conn) {
  return 'db-console/' + (conn.workspaceKey ?? workspaceKey(conn.workspace)) + '/' + conn.id
}

/** 把密码补写成新格式键（懒迁移）；写失败只记审计。 */
function rememberPassword(conn, password) {
  if (typeof password !== 'string' || password === '') return
  const key = secretKeyFor(conn)
  const secrets = loadSecrets()
  if (secrets[key] && secrets[key].password === password) return
  secrets[key] = { password }
  saveSecrets(secrets)
}

/**
 * 连接的密码查找顺序：全局键 → 带工作区键的旧键 → 裸连接 id 的旧键 → 旧 databases.json。
 * 命中旧来源会把密码迁移成全局键，下一次直接命中。
 * `migrate: false` 供只读场景使用（列连接时的 hasPassword），避免刷新面板就写盘。
 */
function passwordFor(conn, options) {
  const migrate = options?.migrate !== false
  const secrets = loadSecrets()

  const own = secrets[secretKeyFor(conn)]
  if (own && typeof own.password === 'string' && own.password !== '') return own.password

  const scoped = secrets[legacyScopedSecretKey(conn)]
  if (scoped && typeof scoped.password === 'string' && scoped.password !== '') {
    if (migrate) rememberPassword(conn, scoped.password)
    return scoped.password
  }

  const legacy = secrets[conn.id]
  if (legacy && typeof legacy.password === 'string' && legacy.password !== '') {
    if (migrate) rememberPassword(conn, legacy.password)
    return legacy.password
  }

  const fallback = legacyPasswords()[conn.id] ?? ''
  if (fallback !== '') {
    if (migrate) rememberPassword(conn, fallback)
    return fallback
  }
  return ''
}

async function runOnConnection(conn, sql, mode) {
  if (conn.broken) {
    throw new Error(
      '这条连接的脚本读不出配置（' +
        path.basename(conn.file ?? fileSafe(conn.id) + '.py') +
        '）：请修好该脚本后刷新面板，或删掉它重新新建。',
    )
  }
  const runner = runnerOf(conn)
  if (runner.script === '' || !fs.existsSync(runner.script)) {
    throw new Error(
      '这条连接还没有自己的脚本：请在「连接管理」里新建一条，或在 ' +
        connDirOf(conn.workspace) +
        ' 补上 ' +
        fileSafe(conn.id) +
        '.py',
    )
  }
  // 缺驱动直接拦下，不 spawn python
  const blocked = driverGateFor(conn.driver ?? 'oracle', conn.id)
  if (blocked) return blocked
  const settings = loadSettings()
  const payload = {
    sql,
    mode,
    password: passwordFor(conn),
    // 锁等待超时（秒）：0 = 不设；执行器在连接建立后按库种设到会话上
    lock_timeout_seconds: settings.lockTimeoutSeconds,
    config: {
      id: conn.id,
      kind: conn.driver ?? 'oracle',
      name: conn.name ?? conn.id,
      host: conn.fields?.host ?? null,
      port: conn.fields?.port ?? null,
      service: conn.fields?.service ?? null,
      user: conn.fields?.user ?? null,
      dsn: conn.fields?.dsn ?? null,
      thick_lib: resolvedOracleThickLib(conn.fields?.thickLib, settings),
      url: conn.fields?.url ?? null,
      server_id: conn.fields?.serverId ?? null,
    },
  }
  if (mode === 'execute') {
    // 执行器有独立兜底：写入必须带非空 confirm。授权级别已在 executeRequest 判定过，
    // 这里把来源写进 confirm，执行器与审计都能看出这次写入是按哪一档放行的。
    payload.confirm = 'rw:' + conn.id
  }
  const result = await runConnectionScript(runner.script, payload)
  if (result.code !== 0) throw new Error(scriptFailure(result))
  const parsed = parseScriptOutput(result.out)
  if (!parsed) throw new Error('执行脚本没有返回可解析的结果：' + String(result.out).slice(0, 200))
  if (parsed.error) throw new Error(String(parsed.error))
  return parsed
}

function projectConnectionQuery(conn, sql) {
  return runOnConnection(conn, sql, 'query')
}

function projectConnectionExecute(conn, sql) {
  return runOnConnection(conn, sql, 'execute')
}

async function projectConnectionTest(conn) {
  const started = Date.now()
  const tryKind = conn.driver ?? 'oracle'
  // 达梦是 Oracle 兼容的，DUAL 更稳；MySQL/PG 用常量查询
  const trySql =
    tryKind === 'oracle'
      ? 'SELECT USER AS DB_USER FROM DUAL'
      : tryKind === 'dm'
        ? 'SELECT 1 AS OK FROM DUAL'
        : 'SELECT 1 AS OK'
  const result = await projectConnectionQuery(conn, trySql)
  return { ok: true, user: result.rows?.[0]?.[0] ?? null, ms: Date.now() - started, runner: runnerOf(conn).label }
}

/** 事务执行（run_script）的请求体：statements 数组 + readonly + hostPid。 */
function scriptPayload(conn, statements, readonly) {
  const settings = loadSettings()
  return {
    mode: 'script',
    statements: statements.map((item) => String(item ?? '')),
    readonly,
    // 父进程 PID：host 中途退出时执行器会立即 ROLLBACK，避免孤儿进程提交半套事务
    host_pid: process.pid,
    lock_timeout_seconds: settings.lockTimeoutSeconds,
    password: passwordFor(conn),
    config: {
      id: conn.id,
      kind: conn.driver ?? 'oracle',
      name: conn.name ?? conn.id,
      host: conn.fields?.host ?? null,
      port: conn.fields?.port ?? null,
      service: conn.fields?.service ?? null,
      user: conn.fields?.user ?? null,
      dsn: conn.fields?.dsn ?? null,
      thick_lib: resolvedOracleThickLib(conn.fields?.thickLib, settings),
      url: conn.fields?.url ?? null,
      server_id: conn.fields?.serverId ?? null,
    },
  }
}

/** 同一连接内跑整个脚本：全部成功才 COMMIT，任何一条失败由执行器整体 ROLLBACK。 */
async function runScriptOnConnection(conn, statements, readonly) {
  // 缺驱动直接拦下，不 spawn python
  const blocked = driverGateFor(conn.driver ?? 'oracle', conn.id)
  if (blocked) return blocked
  if (conn.broken) {
    throw new Error(
      '这条连接的脚本读不出配置（' +
        path.basename(conn.file ?? fileSafe(conn.id) + '.py') +
        '）：请修好该脚本后刷新面板',
    )
  }
  const runner = runnerOf(conn)
  if (runner.script === '' || !fs.existsSync(runner.script)) {
    throw new Error('这条连接还没有自己的脚本：请在「连接管理」里新建一条')
  }
  const payload = scriptPayload(conn, statements, readonly)
  if (!readonly) payload.confirm = 'script:' + conn.id
  const result = await runConnectionScript(runner.script, payload)
  if (result.code !== 0) throw new Error(scriptFailure(result))
  const parsed = parseScriptOutput(result.out)
  if (!parsed) throw new Error('执行脚本没有返回可解析的结果：' + String(result.out).slice(0, 200))
  if (parsed.error) throw new Error(String(parsed.error))
  return parsed
}

/**
 * 事务执行入口（面板 /execute-script 与工具 run_script 共用）。
 *
 * 全部语句都是 read → 只读事务（ro 连接也允许）；
 * 否则按写处理：ro 直接拒，confirm 由 tools/pre-execute 闸门问用户。
 */
async function executeScriptRequest(conn, statements, opts) {
  // 缺驱动直接拦下，不 spawn python
  const blocked = driverGateFor(conn.driver ?? 'oracle', conn.id)
  if (blocked) return blocked
  const list = Array.isArray(statements)
    ? statements.map((item) => String(item ?? '')).filter((item) => item.trim() !== '')
    : []
  if (list.length === 0) return fail('INVALID_ARGUMENT', 'statements 不能为空')
  const readonly = list.every((sql) => classify(sql) === 'read')
  const started = Date.now()
  if (!readonly) {
    const policy = writePolicyOf(loadSettings().writePolicy)
    const mode = effectiveMode(opts?.mode ?? conn.mode, policy)
    if (policy === 'read') {
      audit({ event: 'script-blocked', connId: conn.id, reason: 'write-policy-read', durationMs: Date.now() - started, statements: list.length })
      return fail('WRITE_DISABLED', '插件的写入总闸是「只读」：事务执行被拒绝')
    }
    if (mode === 'ro') {
      return fail('READ_ONLY', '当前是只读(ro)：写脚本被拒绝。要写请把权限切成 rw 或 confirm（不确定用法时可用 DbConsole action=help）')
    }
    if (opts?.forTool && mode === 'confirm' && !approvalGateActive) {
      return fail('NEEDS_CONFIRMATION', '这条连接的写脚本需要用户确认', {
        kind: 'script',
        statement: list.join(';\n'),
        mode,
        reason: '审批闸门不可用。请把脚本、目标连接与影响范围讲给用户听，然后停下等回复。',
      })
    }
  }
  try {
    const result = await runScriptOnConnection(conn, list, readonly)
    const affectedRows = (result.results ?? []).reduce((sum, item) => sum + (Number(item.affectedRows) || 0), 0)
    audit({
      event: 'script',
      connId: conn.id,
      driver: conn.driver ?? 'oracle',
      readonly,
      statements: list.length,
      affectedRows,
      durationMs: Date.now() - started,
      sql: brief(list.join('; ')),
    })
    return { ok: true, readonly, affectedRows, ...result }
  } catch (error) {
    audit({
      event: 'script-failed',
      connId: conn.id,
      driver: conn.driver ?? 'oracle',
      readonly,
      statements: list.length,
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
      sql: brief(list.join('; ')),
    })
    throw error
  }
}

// ---------------------------------------------------------------- 常驻 worker（读连接复用）
//
// 只服务只读查询：5 分钟内同一连接 ≥5 次读 → 自动起 worker；10 分钟无请求退出；
// 上限 3 个，超出淘汰最久未用的；连接上可手动「强制常驻 / 禁止常驻」覆盖自动判断。
// 写 / DDL / 事务执行仍然走短命进程，保持隔离。

const WORKER_AUTO_WINDOW_MS = 5 * 60 * 1000
const WORKER_AUTO_HITS = 5
const WORKER_IDLE_MS = 10 * 60 * 1000
const WORKER_MAX = 3

/** 每条连接最近的读命中时间戳（自动检测用）。 */
const workerHits = new Map()
/** connId -> { child, pending, buffer, lastUsed } */
const workers = new Map()

function keepAliveOverrides() {
  const data = readJson(fileOf('keepalive.json'), {}) ?? {}
  return data && typeof data === 'object' ? data : {}
}

/** 连接级覆盖：always / never / auto（默认）。 */
function keepAliveMode(conn) {
  const value = keepAliveOverrides()[conn.id]
  return value === 'always' || value === 'never' ? value : 'auto'
}

function recordWorkerHit(conn) {
  const now = Date.now()
  const list = (workerHits.get(conn.id) ?? []).filter((stamp) => now - stamp < WORKER_AUTO_WINDOW_MS)
  list.push(now)
  workerHits.set(conn.id, list)
}

function hitsInWindow(conn) {
  const now = Date.now()
  return (workerHits.get(conn.id) ?? []).filter((stamp) => now - stamp < WORKER_AUTO_WINDOW_MS).length
}

function shouldUseWorker(conn) {
  if (!loadSettings().keepAliveEnabled) return false
  if (conn.driver === 'http') return false
  if (conn.broken) return false
  const mode = keepAliveMode(conn)
  if (mode === 'never') return false
  if (mode === 'always') return true
  return hitsInWindow(conn) >= WORKER_AUTO_HITS
}

function stopWorker(connId) {
  const entry = workers.get(connId)
  if (!entry) return
  workers.delete(connId)
  try {
    entry.child.stdin.write(JSON.stringify({ op: 'close' }) + '\n')
  } catch {
    // 进程可能已退出
  }
  setTimeout(() => {
    try {
      entry.child.kill()
    } catch {
      // 已退出
    }
  }, 1000)
}

function spawnWorker(conn) {
  const settings = loadSettings()
  const python = resolvePython(settings)
  if (!python) return null
  const sharedOracleClient = typeof settings.oracleClient === 'string' ? settings.oracleClient.trim() : ''
  const workerOracleClient = sharedOracleClient || String(process.env.DSH_DB_CONSOLE_ORACLE_CLIENT ?? '').trim()
  const runners = runnerDir(conn.workspace)
  const runner = runnerOf(conn)
  if (runner.script === '' || !fs.existsSync(runner.script)) return null
  const env = {
    ...process.env,
    ...(workerOracleClient ? { DSH_DB_CONSOLE_ORACLE_CLIENT: workerOracleClient } : {}),
    ...dmClientEnv(settings),
    DBC_WORKER: '1',
    DBC_RUNNER_DIR: runners,
    PYTHONPATH: pythonPathWith(runners),
    // 和短命进程保持一致：stdin 也按 UTF-8 读，否则 GBK 尾字节 0x5C 会吃掉 JSON 里的反斜杠
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
  }
  let child
  try {
    child = spawn(python.path, [runner.script], { windowsHide: true, env })
  } catch {
    return null
  }
  // pending 用 Map 而不是数组：协议带 id，超时后迟到的响应按 id 丢弃，不会被下一个请求吃掉
  const entry = { child, pending: new Map(), buffer: '', lastUsed: Date.now(), seq: 0 }
  const failPending = (message) => {
    for (const waiter of entry.pending.values()) waiter({ ok: false, error: message })
    entry.pending.clear()
  }
  child.stdout?.on('data', (chunk) => {
    entry.buffer += chunk.toString('utf8')
    let index = entry.buffer.indexOf('\n')
    while (index >= 0) {
      const line = entry.buffer.slice(0, index).trim()
      entry.buffer = entry.buffer.slice(index + 1)
      if (line !== '') {
        let message = null
        try {
          message = JSON.parse(line)
        } catch {
          message = null
        }
        if (message === null) {
          // 整行都解析不了说明协议坏了：让所有等待者失败，由调用方回退短命进程
          failPending('worker 返回无法解析')
        } else {
          const id = message.id
          const waiter = id !== undefined && entry.pending.has(id) ? entry.pending.get(id) : null
          if (waiter) {
            entry.pending.delete(id)
            waiter(message)
          }
          // 没有等待者的响应（多半是超时后迟到的）直接丢弃
        }
      }
      index = entry.buffer.indexOf('\n')
    }
  })
  child.stderr?.on('data', () => {
    // 执行器按协议输出结果，stderr 只留作诊断
  })
  child.on('error', () => failPending('worker 启动失败'))
  child.on('exit', () => {
    failPending('worker 已退出')
    if (workers.get(conn.id) === entry) workers.delete(conn.id)
  })
  workers.set(conn.id, entry)
  return entry
}

/** 上限控制：worker 数量到顶时淘汰最久未用的。 */
function trimWorkers() {
  while (workers.size >= WORKER_MAX) {
    let oldestId = null
    let oldest = Infinity
    for (const [id, entry] of workers) {
      if (entry.lastUsed < oldest) {
        oldest = entry.lastUsed
        oldestId = id
      }
    }
    if (!oldestId) break
    stopWorker(oldestId)
  }
}

/** 发一个请求到 worker，按行匹配响应；失败由调用方回退短命进程。 */
function workerRequest(conn, payload, timeoutMs) {
  let entry = workers.get(conn.id)
  if (!entry) {
    trimWorkers()
    entry = spawnWorker(conn)
    if (!entry) return Promise.resolve({ ok: false, error: 'worker 启动失败' })
  }
  entry.lastUsed = Date.now()
  return new Promise((resolve) => {
    entry.seq += 1
    const id = entry.seq
    let settled = false
    const settle = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      entry.pending.delete(id)
      settle({ ok: false, error: 'worker 请求超时' })
    }, timeoutMs ?? EXEC_TIMEOUT_MS)
    entry.pending.set(id, settle)
    try {
      entry.child.stdin.write(JSON.stringify({ ...payload, id }) + '\n')
    } catch {
      entry.pending.delete(id)
      settle({ ok: false, error: 'worker 写入失败' })
    }
  })
}

/** 空闲回收：每分钟扫一次，超过空闲期就停。 */
const workerSweeper = setInterval(() => {
  const now = Date.now()
  for (const [id, entry] of workers) {
    if (now - entry.lastUsed > WORKER_IDLE_MS) stopWorker(id)
  }
}, 60 * 1000)
if (typeof workerSweeper.unref === 'function') workerSweeper.unref()

/** DSH 退出时尽量带走子进程，避免留下孤儿 worker。 */
process.on('exit', () => {
  for (const entry of workers.values()) {
    try {
      entry.child.kill()
    } catch {
      // 忽略
    }
  }
})

// ---------------------------------------------------------------- HTTP SQL 网关（只读接口）

/**
 * 通过 HTTP 把原始 SQL POST 给外部网关（如统一的 SQL 代理 / Druid 网关）执行。
 * 这条通道不直连数据库、不需要数据库账号密码，但要求网关可达；
 * 返回体约定：{ code: 0, data: [ { 列名: 值 } ] }，code 非 0 视为失败。
 */
async function httpRequest(conn, sql) {
  const fields = conn.fields ?? {}
  const base = typeof fields.url === 'string' ? fields.url.trim() : ''
  if (base === '') throw new Error('这条 HTTP 网关连接还没有填接口地址')
  const serverId = String(fields.serverId ?? '')
  const url = serverId === '' ? base : base + (base.includes('?') ? '&' : '?') + 'serverId=' + encodeURIComponent(serverId)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), EXEC_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: sql,
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) throw new Error('HTTP ' + response.status + '：' + text.slice(0, 200))
    let payload
    try {
      payload = JSON.parse(text)
    } catch {
      throw new Error('接口返回不是 JSON：' + text.slice(0, 200))
    }
    if (payload.code !== 0) throw new Error('查询失败：' + String(payload.message ?? ''))
    return payload
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw new Error('请求超时（' + Math.round(EXEC_TIMEOUT_MS / 1000) + 's）：网关是否可达？')
    }
    const message = error instanceof Error ? error.message : String(error)
    if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|network|socket/i.test(message)) {
      throw new Error('连不上网关接口（' + base + '）：' + message)
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** executeSql 返回的 data 是对象数组（列名即 key），这里转成列/行结构。 */
function httpRowsFromPayload(payload) {
  const data = Array.isArray(payload.data) ? payload.data : []
  if (data.length === 0) return { columns: [], rows: [], rowCount: 0 }
  const first = data[0]
  if (first === null || typeof first !== 'object') {
    return { columns: ['value'], rows: data.map((v) => [v === null ? null : String(v)]), rowCount: data.length }
  }
  const columns = Object.keys(first)
  const rows = data.map((row) => columns.map((c) => (row && typeof row === 'object' && c in row ? row[c] : null)))
  return { columns, rows, rowCount: rows.length }
}

async function httpQuery(conn, sql) {
  const head = stripLeadingComments(sql).trim().toUpperCase()
  if (!head.startsWith('SELECT') && !head.startsWith('WITH')) {
    throw new Error('HTTP 网关通道只读：仅允许 SELECT / WITH 开头的语句')
  }
  const payload = await httpRequest(conn, sql)
  const parsed = httpRowsFromPayload(payload)
  // 行数上限与 Python 执行层保持一致（db_run.py 的 ROW_LIMIT = 5000）。
  // 原来的 500 会把「数据字典类查询」截断：HMCS 库有 4817 个对象，
  // 前 500 个按字母序只到 BK_ 开头，HCM_ITEM 这种排在后面的表就"消失"了 ——
  // 表现成"漏表"，而且不会有任何报错，极难发现。接口本身不截断（实测 4340 行照返）。
  const limit = 5000
  const truncated = parsed.rowCount > limit
  const rows = truncated ? parsed.rows.slice(0, limit) : parsed.rows
  return { columns: parsed.columns, rows, rowCount: rows.length, truncated }
}

async function httpTest(conn) {
  const started = Date.now()
  const result = await httpQuery(conn, 'SELECT 1 AS OK FROM DUAL')
  return { ok: true, user: 'HTTP 网关', ms: Date.now() - started, probe: result.rows[0]?.[0] ?? null }
}

/** 从 URL 里取主机名（面板展示用）。 */
function urlHost(url) {
  if (typeof url !== 'string' || url === '') return null
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

/**
 * 驱动注册表：新增库种只需在这里加一项。
 * 有自己脚本的库种（oracle / postgres / mysql / dm）统一走「连接脚本 → db_run.py」；
 * http 这类没有 Python 驱动的 HTTP 通道保留内建实现。
 */
/**
 * 执行器表：每个库种在这里必须有条目，否则 driverOf 会抛「不支持的库类型」。
 *
 * oracle / postgres / mysql / dm 都走同一条路：runOnConnection 把请求交给连接脚本，
 * 脚本里的 KIND 交给 scripts/db_run.py 按库种分发（pymysql / psycopg / dmPython / oracledb）。
 * 所以这里给它们的是同一套实现，差别只在默认端口与标签。
 *
 * 注意：KIND_SPECS（面板的库种下拉）与这张表必须一一对应 ——
 * 曾经只加了 KIND_SPECS 没加这里，结果面板能建 MySQL 连接、一执行就报「不支持的库类型」。
 */
const SCRIPT_DRIVER = (id, label, defaultPort) => ({
  id,
  label,
  defaultPort,
  test: (conn) => projectConnectionTest(conn),
  query: (conn, sql) => projectConnectionQuery(conn, sql),
  execute: (conn, sql) => projectConnectionExecute(conn, sql),
})

const drivers = {
  oracle: SCRIPT_DRIVER('oracle', 'Oracle', 1521),
  postgres: SCRIPT_DRIVER('postgres', 'PostgreSQL', 5432),
  mysql: SCRIPT_DRIVER('mysql', 'MySQL', 3306),
  mariadb: SCRIPT_DRIVER('mariadb', 'MariaDB', 3306),
  dm: SCRIPT_DRIVER('dm', '达梦 DM', 5236),
  http: {
    id: 'http',
    label: 'HTTP SQL 网关（只读）',
    defaultPort: 0,
    test: httpTest,
    query: (conn, sql) => httpQuery(conn, sql),
    execute: async () => {
      throw new Error('HTTP 网关通道只支持只读查询：写入请用直连数据库的连接')
    },
  },
}

/**
 * 库种表：既是下拉选项，也描述「这个库种需要填哪些字段」。
 *
 * fields 决定表单显示什么、保存时写什么 —— 两边同一份真相，
 * 所以 PG / MySQL 的连接里不会再写进只有 Oracle 才用的 DSN、Instant Client。
 * http 是 HTTP 通道（由内建实现处理，连接脚本只作为配置记录）。
 */
const KIND_SPECS = [
  {
    id: 'oracle',
    label: 'Oracle',
    defaultPort: 1521,
    serviceLabel: '服务名',
    fields: ['host', 'port', 'service', 'user', 'password', 'dsn', 'thickLib'],
  },
  {
    id: 'postgres',
    label: 'PostgreSQL',
    defaultPort: 5432,
    serviceLabel: '数据库名',
    fields: ['host', 'port', 'service', 'user', 'password'],
  },
  {
    id: 'mysql',
    label: 'MySQL',
    defaultPort: 3306,
    serviceLabel: '数据库名',
    fields: ['host', 'port', 'service', 'user', 'password'],
  },
  {
    id: 'mariadb',
    label: 'MariaDB',
    defaultPort: 3306,
    serviceLabel: '数据库名',
    fields: ['host', 'port', 'service', 'user', 'password'],
  },
  {
    id: 'dm',
    label: '达梦 DM',
    defaultPort: 5236,
    serviceLabel: null,
    fields: ['host', 'port', 'user', 'password'],
  },
  {
    id: 'http',
    label: 'HTTP SQL 网关（只读）',
    defaultPort: 0,
    serviceLabel: null,
    fields: ['url', 'serverId'],
  },
]

/** 某个库种支持的字段集合（未知库种按「全都允许」处理，避免把用户的输入丢掉）。 */
function kindFields(kind) {
  const spec = KIND_SPECS.find((item) => item.id === kind)
  return spec ? spec.fields : ['host', 'port', 'service', 'user', 'password', 'dsn', 'thickLib', 'url', 'serverId']
}

function driverOf(conn) {
  const driver = drivers[conn.driver ?? 'oracle']
  if (!driver) throw new Error('不支持的库类型：' + String(conn.driver) + '；可用：' + Object.keys(drivers).join('、'))
  return driver
}

// ---------------------------------------------------------------- SQL 分类与写控制

const READ_RE = /^\s*(?:\(|SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN)\b/i
const DDL_RE =
  /^\s*(?:CREATE|ALTER|DROP|TRUNCATE|RENAME|COMMENT|GRANT|REVOKE|PURGE|FLASHBACK|ANALYZE|AUDIT|NOAUDIT)\b/i
const DML_RE =
  /^\s*(?:INSERT|UPDATE|DELETE|MERGE|CALL|BEGIN|DECLARE|LOCK|COMMIT|ROLLBACK|SAVEPOINT|SET)\b/i

function stripLeadingComments(sql) {
  return sql.replace(/^\s*(?:(?:--[^\n]*\n)|(?:\/\*[\s\S]*?\*\/))*/g, '')
}

/**
 * 把字符串字面量与注释替换成空格（长度不变），只留语句结构。
 * 用来数「到底有几条语句」以及找结构性的关键字，避免被引号里的分号骗到。
 */
function maskSql(sql) {
  const text = String(sql ?? '')
  const out = text.split('')
  let i = 0
  const blank = (from, to) => {
    for (let k = from; k < to && k < out.length; k += 1) if (out[k] !== '\n') out[k] = ' '
  }
  while (i < text.length) {
    const ch = text[i]
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      let j = i + 1
      while (j < text.length) {
        if (text[j] === quote) {
          if (text[j + 1] === quote) { j += 2; continue }
          j += 1
          break
        }
        j += 1
      }
      blank(i + 1, j - 1)
      i = j
      continue
    }
    if (ch === '-' && text[i + 1] === '-') {
      let j = i
      while (j < text.length && text[j] !== '\n') j += 1
      blank(i, j)
      i = j
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      const j = end === -1 ? text.length : end + 2
      blank(i, j)
      i = j
      continue
    }
    i += 1
  }
  return out.join('')
}

/** 语句条数：掩掉字面量/注释后数分号，末尾的空分号不算。 */
function countStatements(sql) {
  const masked = maskSql(sql)
  const parts = masked.split(';')
  let count = 0
  for (let i = 0; i < parts.length; i += 1) {
    const rest = i === parts.length - 1 ? parts[i] : parts[i]
    if (i === parts.length - 1 && rest.trim() === '') continue
    count += 1
  }
  return count
}

/**
 * 「读」的语义但带副作用：写文件、读服务器文件、跨库直连。
 * 这些即使有只读事务也挡不住（写的是文件而不是库），所以在查询通道直接拒绝。
 */
const SIDE_EFFECT_READ_RE =
  /\bINTO\s+(?:OUTFILE|DUMPFILE)\b|\bLOAD_FILE\s*\(|\bpg_(?:read|write)_(?:file|binary)_?\w*\s*\(|\blo_(?:import|export)\s*\(|\bCOPY\b[\s\S]{0,200}?\bPROGRAM\b/i

/**
 * 语句分类：read（只读）/ ddl / dml / other（无法识别，按写处理，保守）。
 *
 * 这是**唯一**的读写分界线（数据库账号可能没有只读权限可以兜底），所以宁可误判成写：
 *   - 多语句（`SELECT 1; DELETE ...`）：psycopg 这类驱动会一次执行完，一律按写处理；
 *   - MySQL 可执行注释（以 `/*!` 开头的那类）：里面的内容会被真的执行；
 *   - 带副作用的「读」：写文件 / 读服务器文件 / COPY ... PROGRAM；
 *   - 再叠加原来的可写 CTE / FOR UPDATE / EXPLAIN ANALYZE。
 */
function classify(sql) {
  const text = String(sql ?? '')
  if (text.includes('/*!')) return 'other'
  if (SIDE_EFFECT_READ_RE.test(text)) return 'other'
  if (countStatements(text) > 1) return 'other'
  const head = stripLeadingComments(text)
  if (DDL_RE.test(head)) return 'ddl'
  if (DML_RE.test(head)) return 'dml'
  if (!READ_RE.test(head)) return 'other'
  // --- 以下是「看着像读、实际会写/锁」的写法，必须归到写 ---
  // 只按开头判会漏掉它们，后果是 confirm 连接上的写**绕过了审批**：
  //   1) PG 可写 CTE：WITH t AS (INSERT/UPDATE/DELETE ...) SELECT ...
  //   2) SELECT ... FOR UPDATE / FOR SHARE：会加行锁
  //   3) EXPLAIN ANALYZE：会真的执行（不含 ANALYZE 的 EXPLAIN 才是纯计划）
  const upper = head.toUpperCase()
  if (/^\s*WITH\b/.test(upper) && /\b(INSERT|UPDATE|DELETE|MERGE)\b/.test(upper)) return 'dml'
  if (/\bFOR\s+(UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b/.test(upper)) return 'dml'
  if (/^\s*EXPLAIN\b/.test(upper) && /\bANALYZE\b/.test(upper)) return 'other'
  return 'read'
}

/** 导出内部判定函数，供自测脚本使用（不参与运行时逻辑）。 */
export const __sqlGuard = { classify, maskSql, countStatements, schemaSql, previewSql, pagedSql, shapePagedResult, audit, readAudit, scriptFailure, oracleClientCandidates }

/** 测试钩子：审批策略读取与 userQuestions 强制确认。 */
export const __approvalGate = { approvalPolicyOf, confirmWriteViaUserQuestions }

/** 测试钩子：Python 候选解析与驱动探测。 */
export const __py = {
  pythonCandidates,
  resolvePython,
  pythonDrivers,
  driverLibDir,
  driverEnv,
  pythonPathWith,
  ensureDrivers,
  dmClientCandidates,
  pythonBits,
  dmClientEnv,
  importDmClientDlls,
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function fail(code, error, extra) {
  return { ok: false, code, error, ...(extra ?? {}) }
}

/**
 * 连接对外形状。表单编辑需要原始字段（DSN / Instant Client 路径等）才能回填，
 * 所以这里把连接参数一并给出；broken 表示脚本存在但解析失败（只能删，不能执行）。
 */
function publicConnection(conn) {
  const fields = conn.fields ?? {}
  const scriptPath = conn.file ?? scriptPathIfAny(conn.workspace, conn.id)
  return {
    id: conn.id,
    driver: conn.driver ?? 'oracle',
    name: conn.name ?? conn.id,
    mode: modeOf(conn.mode),
    host: fields.host ?? urlHost(fields.url) ?? null,
    port: fields.port ?? null,
    service: fields.service ?? fields.database ?? (fields.serverId ? 'serverId=' + fields.serverId : null),
    user: fields.user ?? null,
    /** 表单回填用的原始字段。 */
    dsn: fields.dsn ?? null,
    thickLib: fields.thickLib ?? null,
    url: fields.url ?? null,
    serverId: fields.serverId ?? null,
    hasPassword: passwordFor(conn, { migrate: false }) !== '',
    broken: conn.broken === true,
    /** 连接脚本：名字与绝对路径（脚本不存在时为 null）。 */
    scriptFile: scriptPath === '' ? null : path.basename(scriptPath),
    scriptPath: scriptPath === '' ? null : scriptPath,
    /** 可选的库种（新建连接时的下拉）。 */
    kinds: KIND_SPECS,
  }
}

/**
 * 执行一条语句。
 *
 * 权限规则（两档模式 + 一条与模式无关的 DDL 闸）：
 *   - 只读语句：两种模式都直接执行；
 *   - rw 连接上的 DML：直接执行（切成 rw 就是用户给出的写授权）；
 *   - ro 连接上的任何写入：要用户审批，审批通过后允许执行这一次；
 *   - 任何 DDL：不分模式都要用户审批（DDL 不可回滚，只能靠备份恢复）。
 * confirm 连接的写审批由 tools/pre-execute 闸门完成（在对话框里问用户），走到这里就是已经批准了。
 * 执行层另有独立兜底（见 scripts/db_run.py）。
 */
/** 插件级写入总闸的合法取值。 */
const WRITE_POLICIES = ['read', 'confirm', 'write']

function writePolicyOf(value) {
  return WRITE_POLICIES.includes(value) ? value : 'read'
}

/** 总闸与连接模式取交集：总闸只会收紧，不会放宽。 */
function effectiveMode(connMode, policy) {
  const mode = modeOf(connMode)
  if (policy === 'read') return 'ro'
  if (policy === 'confirm' && mode === 'rw') return 'confirm'
  return mode
}

/** 库种 → 所需 Python 驱动模块；http 通道不需要。 */
const KIND_DRIVER_MODULE = {
  oracle: 'oracledb',
  postgres: 'psycopg',
  postgresql: 'psycopg',
  mysql: 'pymysql',
  mariadb: 'pymysql',
  dm: 'dmPython',
  dameng: 'dmPython',
}

/** 模块名 → pip 包名（手动安装提示用）。 */
const DRIVER_PACKAGES = {
  oracledb: 'oracledb',
  pymysql: 'pymysql',
  psycopg: 'psycopg[binary]',
  dmPython: 'dmPython',
  sqlglot: 'sqlglot',
}

/** 执行前的缺驱动闸门：缺当前库种要的驱动就拒绝（不 spawn python），否则返回 null。 */
function driverGateFor(kind, connId) {
  const needed = KIND_DRIVER_MODULE[kind ?? 'oracle']
  if (!needed) return null
  const settings = loadSettings()
  const state = ensureDrivers(settings)
  if (!state) return null
  const installing = state.installing === true
  const moduleMissing = Array.isArray(state.missing) && state.missing.includes(needed)
  if (!installing && !moduleMissing) return null
  const python = resolvePython(settings)
  const missing = state.missing.length > 0 ? state.missing : [needed]
  const missingText = missing.join('、')
  let message
  if (installing) {
    message = '缺少数据库驱动：' + missingText + '，正在后台安装中（进度见面板提示），完成后请重试。'
  } else {
    const pkgs = missing.map((m) => DRIVER_PACKAGES[m] ?? m).join(' ')
    message =
      '缺少数据库驱动：' + missingText + '。插件正在后台自动安装（首次使用需联网，约 1-2 分钟）；' +
      '安装完成后请重试。可在「设置」里查看进度，或手动执行：' +
      (python?.path ?? 'python') + ' -m pip install ' + pkgs
  }
  audit({ event: 'driver-missing', connId, driver: kind ?? 'oracle', missing, installing })
  return { ok: false, code: -3, error: message, err: message, missing }
}

/** 按连接封装的缺驱动闸门。 */
function driverGate(conn) {
  return driverGateFor(conn.driver ?? 'oracle', conn.id)
}

async function executeRequest(conn, sql, opts) {
  // 最前面拦缺驱动：自动装过一次仍缺或正在装时直接拒绝，不 spawn python
  const blocked = driverGate(conn)
  if (blocked) return blocked
  const driver = driverOf(conn)
  const kind = classify(sql)
  const started = Date.now()

  if (kind === 'read') {
    try {
      // 命中统计用于自动决定是否起常驻 worker（只读查询才计入）
      recordWorkerHit(conn)
      let result
      if (shouldUseWorker(conn)) {
        const workerResult = await workerRequest(conn, {
          op: 'query',
          sql,
          password: passwordFor(conn),
          lock_timeout_seconds: loadSettings().lockTimeoutSeconds,
          host_pid: process.pid,
        })
        if (workerResult && workerResult.ok) {
          result = workerResult
        } else {
          // worker 连接陈旧 / 进程退出：停掉它，回退短命进程，保证这次查询不受影响
          stopWorker(conn.id)
          result = await driver.query(conn, sql)
        }
      } else {
        result = await driver.query(conn, sql)
      }
      audit({
        event: 'query',
        connId: conn.id,
        driver: driver.id,
        rows: result.rowCount,
        durationMs: Date.now() - started,
        sessionId: result.sessionId ?? null,
        sql: brief(sql),
      })
      return { ok: true, kind, ...result }
    } catch (error) {
      audit({
        event: 'query-failed',
        connId: conn.id,
        driver: driver.id,
        durationMs: Date.now() - started,
        error: error instanceof Error ? error.message : String(error),
        sql: brief(sql),
      })
      throw error
    }
  }

  // 写操作：模式决定待遇。DDL 与 DML 同权。
  //
  // 两个来源要分清：
  //   - `opts.mode`（面板传的）：**SQL 控制台自己的**权限，用户在写 SQL，只有 ro / rw；
  //   - 没传时用 `conn.mode`：那是**给 AI 的**权限，模型工具调用走这条。
  const policy = writePolicyOf(loadSettings().writePolicy)
  const mode = effectiveMode(opts?.mode ?? conn.mode, policy)
  if (policy === 'read') {
    audit({ event: 'execute-blocked', connId: conn.id, driver: driver.id, kind, reason: 'write-policy-read', sql: brief(sql) })
    return fail(
      'WRITE_DISABLED',
      '插件的写入总闸是「只读」：写入被拒绝。在设置的「写入权限」里改成「写需审批」或「允许写入」再试',
    )
  }
  if (mode === 'ro') {
    return fail(
      'READ_ONLY',
      '当前是只读(ro)：写入被拒绝。要写请把权限切成 rw（不确定用法时可用 DbConsole action=help）',
    )
  }

  const needsApproval = mode === 'confirm'
  if (needsApproval) {
    // 正常路径：审批闸门（tools/pre-execute）已经在**对话框里**问过用户了，
    // 用户点了允许才会走到这里，所以直接执行。
    // 只有闸门没挂上时才兜底 —— 那时退回「让模型问用户」，但依然不给任何凭据。
    if (opts?.forTool && !approvalGateActive) {
      return fail('NEEDS_CONFIRMATION', '这条连接的写入需要用户确认', {
        kind,
        statement: sql,
        mode,
        reason: '审批闸门不可用。请把这条语句、目标连接与影响范围讲给用户听，然后停下等回复；你没有任何可用凭据，重试也不会执行。',
      })
    }
    // 面板通道同理：面板上的执行是用户自己点的，不需要再问一次。
  }

  try {
    const result = await driver.execute(conn, sql)
    audit({
      event: 'execute',
      connId: conn.id,
      driver: driver.id,
      kind,
      mode,
      confirmed: needsApproval,
      durationMs: Date.now() - started,
      affectedRows: result.affectedRows ?? null,
      sessionId: result.sessionId ?? null,
      sql: brief(sql),
    })
    return { ok: true, kind, confirmed: needsApproval, ...result }
  } catch (error) {
    audit({
      event: 'execute-failed',
      connId: conn.id,
      driver: driver.id,
      kind,
      mode,
      confirmed: needsApproval,
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
      sql: brief(sql),
    })
    throw error
  }
}

function brief(sql) {
  const one = sql.replace(/\s+/g, ' ').trim()
  return one.length > 300 ? one.slice(0, 300) + '…' : one
}

// ---------------------------------------------------------------- HTTP 层

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

async function readBody(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (chunks.length === 0) return undefined
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

/** 连接目录树（分组 + 连接 + 脚本路径）。 */
function connectionTree(workspace) {
  return buildTreeView(workspace)
}

/** 收集某个分组（含其子分组）里的全部连接 id。 */
function collectGroupConnections(groups, groupId) {
  const out = []
  const walk = (list) => {
    for (const group of list ?? []) {
      if (group.id === groupId) {
        const gather = (node) => {
          for (const conn of node.connections ?? []) out.push(conn.id)
          for (const child of node.children ?? []) gather(child)
        }
        gather(group)
        return true
      }
      if (walk(group.children ?? [])) return true
    }
    return false
  }
  walk(groups)
  return out
}

/** 按「工作区 + 连接 id」定位连接；没有这条脚本就是不存在。 */
function resolveConnection(workspace, id) {
  if (!id) return null
  return findConnection(workspace, id)
}

/** 新建/编辑一条连接：写脚本文件，未填字段沿用旧值。 */
function saveConnectionFromBody(workspace, body) {
  const id = String(body?.id ?? '').trim()
  if (id === '') throw new Error('连接 id 不能为空')
  if (!/^[A-Za-z0-9_.\-\u4e00-\u9fa5]{1,80}$/.test(id)) {
    throw new Error('连接 id 只能用字母、数字、下划线、点、短横线或中文（1-80 字符）')
  }
  const kind = typeof body?.driver === 'string' && body.driver !== '' ? body.driver : 'oracle'
  const before = findConnection(workspace, id)
  const keep = (value, previous) => (value === null || value === undefined || value === '' ? previous ?? null : value)
  // 只保留这个库种真正会用到的字段：换库种时旧库种的字段会被清掉，不留死配置
  const allowed = new Set(kindFields(kind))
  const maybe = (name, value, previous) => (allowed.has(name) ? keep(value, previous) : null)
  const fields = {
    host: maybe('host', body?.host, before?.fields?.host),
    port: maybe('port', body?.port, before?.fields?.port),
    service: maybe('service', body?.service, before?.fields?.service),
    user: maybe('user', body?.user, before?.fields?.user),
    dsn: maybe('dsn', body?.dsn, before?.fields?.dsn),
    thickLib: maybe('thickLib', body?.thickLib, before?.fields?.thickLib),
    url: maybe('url', body?.url, before?.fields?.url),
    serverId: maybe('serverId', body?.serverId, before?.fields?.serverId),
  }
  if (typeof fields.port === 'string' && /^\d+$/.test(fields.port)) fields.port = Number(fields.port)
  const conn = {
    id,
    driver: kind,
    name: keep(body?.name, before?.name) ?? id,
    mode: modeOf(before?.mode),
    workspace: workspaceOf(workspace),
    workspaceKey: workspaceKey(workspace),
    source: 'workspace',
    fields,
  }
  const file = writeConnectionScript(workspace, conn)
  // 密码：显式给了就落盘；留空 = 保持原密码（脚本里本来就不存密码）
  const key = secretKeyFor(conn)
  const password = typeof body?.password === 'string' ? body.password : ''
  if (password !== '') {
    const secrets = loadSecrets()
    secrets[key] = { password }
    saveSecrets(secrets)
  }
  // 新连接按需入树：默认落在「未分组」或调用方指定的分组
  const tree = loadTree(workspace)
  const groupId = typeof body?.groupId === 'string' ? body.groupId : ''
  if (!before) {
    if (groupId && groupId !== 'conn' && groupId !== 'root') moveConnection(tree, id, groupId, null)
    else if (!tree.order.includes('c:' + id)) tree.order = [...(tree.order ?? []), 'c:' + id]
    saveTree(workspace, tree)
  } else if (groupId && groupId !== 'conn' && groupId !== 'root' && findGroup(tree, groupId)) {
    moveConnection(tree, id, groupId, null)
    saveTree(workspace, tree)
  }
  audit({ event: 'save-connection', workspace: workspaceOf(workspace), connId: id, driver: kind, file: path.basename(file) })
  return { conn: findConnection(workspace, id) ?? conn, file }
}

/** 删除一条连接：删脚本 + 清除密码 + 从树里摘掉。 */
function removeConnection(workspace, id) {
  const removed = deleteConnectionScript(workspace, id)
  if (!removed) return false
  const tree = loadTree(workspace)
  tree.order = (tree.order ?? []).filter((item) => item !== 'c:' + id)
  for (const group of tree.groups ?? []) group.conns = (group.conns ?? []).filter((cid) => cid !== id)
  saveTree(workspace, tree)
  const conn = { id, workspace: workspaceOf(workspace), workspaceKey: workspaceKey(workspace) }
  const key = secretKeyFor(conn)
  const secrets = loadSecrets()
  if (secrets[key]) {
    delete secrets[key]
    saveSecrets(secrets)
  }
  audit({ event: 'delete-connection', workspace: workspaceOf(workspace), connId: id })
  return true
}

async function route(req, res, body) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const routePath = url.pathname.slice(API_PREFIX.length) || '/'
  const method = (req.method ?? 'GET').toUpperCase()
  const settings = loadSettings()
  // 面板每次请求都带上工作区（scope.cwd），保证读到的是同一个目录
  activeWorkspace = workspaceOf(url.searchParams.get('workspace') ?? body?.workspace ?? '')
  const workspace = activeWorkspace
  // 记住本次工作区：下次请求若没带 scope.cwd（例如工具调用），也能落到同一份目录
  rememberWorkspace(workspace)

  // 首次为这个工作区服务时：确保执行器就位 + 把旧位置的连接并进全局（都幂等）
  try {
    migrateSkillScriptsIfNeeded(workspace)
    // 旧版把连接存在工作区里，先并进全局；这样下面的导入会看到全局已有连接而跳过
    migrateWorkspaceDataToGlobal(workspace)
    const imported = importLegacyConnectionsIfNeeded(workspace)
    if (imported > 0) audit({ event: 'auto-import', workspace, count: imported })
  } catch (error) {
    noteFailure(null, 'auto-import', error)
  }

  if (method === 'GET' && routePath === '/status') {
    const python = resolvePython(settings)
    const drivers = pythonDrivers(python?.path ?? '')
    const bundled = bundledPython()
    return sendJson(res, 200, {
      ok: true,
      pythonPath: python?.path ?? null,
      pythonVersion: python?.version ?? null,
      pythonReady: python !== null,
      pythonSource: python?.source ?? null,
      bundledPython: bundled ? { path: bundled.path, version: bundled.version } : null,
      pythonBundledOnly: python?.source === 'bundled',
      pythonConfigured: settings.pythonPath ?? '',
      oracleClient: settings.oracleClient ?? '',
      writePolicy: writePolicyOf(settings.writePolicy),
      lockTimeoutSeconds: settings.lockTimeoutSeconds ?? 5,
      keepAliveEnabled: settings.keepAliveEnabled === true,
      autoInstallDrivers: settings.autoInstallDrivers !== false,
      driverLibDir: driverLibDir(),
      driversInstalling: installTask?.running === true,
      workerCount: workers.size,
      pythonDrivers: drivers.filter((module) => module !== 'sqlglot'),
      pythonDriversMissing: DRIVER_MODULES.filter((m) => m !== 'sqlglot' && !drivers.includes(m)),
      /** AST 分类是否可用（装上 sqlglot 才走 AST，否则执行层退回正则） */
      sqlglotAvailable: drivers.includes('sqlglot'),
      scriptsDir: runnerDir(workspace),
      scriptsReady: fs.existsSync(path.join(runnerDir(workspace), 'db_run.py')),
      runnerVersion: runnerVersion(workspace),
      workspace,
      connectionsDir: connDirOf(workspace),
      treeFile: treePathOf(workspace),
      connections: loadConnections(workspace).length,
      drivers: Object.values(drivers).map((d) => ({ id: d.id, label: d.label })),
      kinds: KIND_SPECS,
    })
  }

  // 安装驱动：后台跑 pip，立即返回任务快照；进度由 /install-status 轮询
  if (method === 'POST' && routePath === '/install-drivers') {
    if (installTask?.running) return sendJson(res, 200, { ok: false, error: '已有安装任务在跑' })
    const requested = typeof body?.python === 'string' ? body.python.trim() : ''
    const python = requested === '' ? resolvePython(settings) : probePython(requested)
    if (!python) return sendJson(res, 200, { ok: false, error: '没有可用的 Python 解释器' })
    const started = startInstallDrivers(python.path)
    if (!started.ok) return sendJson(res, 200, { ok: false, error: started.error })
    audit({ event: 'install-drivers', workspace, python: python.path })
    return sendJson(res, 200, { ok: true, job: started.job })
  }

  if (method === 'GET' && routePath === '/install-status') {
    const job = installJobView(installTask)
    return sendJson(res, 200, {
      ok: true,
      running: job?.running ?? false,
      exitCode: job?.exitCode ?? null,
      startedAt: job?.startedAt ?? null,
      finishedAt: job?.finishedAt ?? null,
      python: job?.python ?? null,
      tail: job?.tail ?? '',
    })
  }

  // 表单用：本机检测到的 Instant Client 目录（thick 模式）
  if (method === 'GET' && routePath === '/oracle-clients') {
    return sendJson(res, 200, { ok: true, dirs: oracleClientCandidates() })
  }

  // 达梦客户端目录扫描（只读）：供设置页选择 + 导入前展示位数
  if (method === 'GET' && routePath === '/dm-clients') {
    const clients = dmClientCandidates()
    const python = resolvePython(settings)
    const bits = python ? pythonBits(python.path) : null
    // missingSsl 由执行器的 SSL 缺失诊断回报，后续接入；目前固定 false
    return sendJson(res, 200, { ok: true, clients, pythonBits: bits, missingSsl: false })
  }

  // 导入用户选中的达梦客户端 DLL：只在点击后执行，只写插件驱动目录下 dmclient
  if (method === 'POST' && routePath === '/dm-client/import') {
    const result = importDmClientDlls(body?.path)
    if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error })
    return sendJson(res, 200, result)
  }

  // 表单里手填了 tnsnames.ora 路径时，由宿主读文件（浏览器读不到任意本地路径）
  if (method === 'POST' && routePath === '/read-text') {
    const target = typeof body?.path === 'string' ? body.path.trim() : ''
    if (target === '') return sendJson(res, 400, { ok: false, error: '缺少文件路径' })
    try {
      const full = path.resolve(target)
      const info = fs.statSync(full)
      if (!info.isFile()) return sendJson(res, 400, { ok: false, error: '这不是文件：' + full })
      if (info.size > 2 * 1024 * 1024) return sendJson(res, 400, { ok: false, error: '文件超过 2MB，拒绝读取' })
      return sendJson(res, 200, { ok: true, path: full, text: fs.readFileSync(full, 'utf8') })
    } catch (error) {
      return sendJson(res, 400, { ok: false, error: '读不到这个文件：' + (error?.message ?? error) })
    }
  }

  // 连接目录树（分组可嵌套、连接可拖动）
  if (method === 'GET' && routePath === '/tree') {
    const view = connectionTree(workspace)
    return sendJson(res, 200, { ok: true, ...view })
  }

  // 分组树的变更：新增/改名/删除分组，拖动分组或连接，全部只改 tree.json
  if (method === 'POST' && routePath === '/tree') {
    const action = typeof body?.action === 'string' ? body.action : ''
    try {
      const tree = loadTree(workspace)
      if (action === 'add-group') {
        const group = addGroup(tree, body?.name, body?.parentId ? String(body.parentId) : null)
        saveTree(workspace, tree)
        audit({ event: 'group-add', workspace, groupId: group.id, name: group.name, parentId: group.parentId })
        return sendJson(res, 200, { ok: true, ...connectionTree(workspace), created: group.id })
      }
      if (action === 'rename-group') {
        const group = renameGroup(tree, String(body?.groupId ?? ''), body?.name)
        saveTree(workspace, tree)
        audit({ event: 'group-rename', workspace, groupId: group.id, name: group.name })
        return sendJson(res, 200, { ok: true, ...connectionTree(workspace) })
      }
      if (action === 'delete-group') {
        const groupId = String(body?.groupId ?? '')
        // 组内连接：deleteConnections=true 连脚本一起删，否则退回「未分组」
        const before = connectionTree(workspace)
        const owned = collectGroupConnections(before.groups, groupId)
        removeGroup(tree, groupId, body?.deleteConnections === true)
        if (body?.deleteConnections !== true) {
          const flat = (tree.order ?? []).filter((item) => !item.startsWith('c:'))
          tree.order = [...flat, ...owned.map((id) => 'c:' + id)]
          tree.groups = (tree.groups ?? []).map((group) => ({ ...group, conns: (group.conns ?? []).filter((id) => !owned.includes(id)) }))
        }
        saveTree(workspace, tree)
        let deleted = 0
        if (body?.deleteConnections === true) {
          for (const id of owned) if (removeConnection(workspace, id)) deleted += 1
        }
        audit({ event: 'group-delete', workspace, groupId, deleteConnections: body?.deleteConnections === true, conns: owned.length, deleted })
        return sendJson(res, 200, { ok: true, ...connectionTree(workspace), removedConnections: deleted })
      }
      if (action === 'move-group') {
        const group = moveGroup(tree, String(body?.groupId ?? ''), body?.parentId ? String(body.parentId) : null, body?.beforeId ? String(body.beforeId) : null)
        saveTree(workspace, tree)
        audit({ event: 'group-move', workspace, groupId: group.id, parentId: group.parentId })
        return sendJson(res, 200, { ok: true, ...connectionTree(workspace) })
      }
      if (action === 'move-connection') {
        const connId = String(body?.connId ?? '')
        if (!findConnection(workspace, connId)) {
          return sendJson(res, 404, fail('NOT_FOUND', '连接不存在：' + connId))
        }
        moveConnection(tree, connId, body?.groupId ? String(body.groupId) : null, body?.beforeId ? body.beforeId : null)
        saveTree(workspace, tree)
        audit({ event: 'connection-move', workspace, connId, groupId: body?.groupId ?? null })
        return sendJson(res, 200, { ok: true, ...connectionTree(workspace) })
      }
      if (action === 'reorder') {
        // 整棵树按前端给的顺序重写（拖动落点最直观的实现）
        if (Array.isArray(body?.order)) tree.order = body.order.filter((item) => typeof item === 'string')
        if (Array.isArray(body?.groups)) {
          const patches = new Map(body.groups.map((g) => [String(g.id), g]))
          tree.groups = (tree.groups ?? []).map((group) => {
            const patch = patches.get(group.id)
            return patch ? { ...group, parentId: patch.parentId ?? null, conns: Array.isArray(patch.conns) ? patch.conns : group.conns } : group
          })
        }
        saveTree(workspace, tree)
        audit({ event: 'tree-reorder', workspace })
        return sendJson(res, 200, { ok: true, ...connectionTree(workspace) })
      }
      return sendJson(res, 400, fail('INVALID_ARGUMENT', '未知 action：' + action))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      audit({ event: 'tree', workspace, action, ok: false, error: message })
      return sendJson(res, 200, fail('INVALID_ARGUMENT', message))
    }
  }

  if (method === 'GET' && routePath === '/connections') {
    return sendJson(res, 200, {
      ok: true,
      workspace,
      kinds: KIND_SPECS,
      connections: loadConnections(workspace).map(publicConnection),
    })
  }

  if (method === 'POST' && routePath === '/connections') {
    try {
      const { conn } = saveConnectionFromBody(workspace, body)
      return sendJson(res, 200, { ok: true, connection: publicConnection(conn) })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      audit({ event: 'save-connection', workspace, ok: false, error: message })
      return sendJson(res, 200, fail('INVALID_ARGUMENT', message))
    }
  }

  if (method === 'DELETE' && routePath === '/connections') {
    // 双通道取 id：查询串优先，其次请求体（浏览器端用 DELETE + JSON body）
    const id = String(url.searchParams.get('id') ?? '') || String(body?.id ?? '')
    if (id === '') return sendJson(res, 400, fail('INVALID_ARGUMENT', '缺少 id'))
    if (!removeConnection(workspace, id)) {
      return sendJson(res, 404, fail('NOT_FOUND', '没有这条连接的脚本：' + id))
    }
    return sendJson(res, 200, { ok: true, id })
  }

  if (method === 'GET' && routePath === '/audit') {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') ?? 50)))
    return sendJson(res, 200, { ok: true, entries: readAudit(limit) })
  }

  if (method === 'GET' && routePath === '/settings') {
    return sendJson(res, 200, { ok: true, settings })
  }

  if (method === 'POST' && routePath === '/settings') {
    const patch = {}
    if (typeof body?.pythonPath === 'string') patch.pythonPath = body.pythonPath
    if (typeof body?.oracleClient === 'string') patch.oracleClient = body.oracleClient.trim()
    if (typeof body?.dmClientDir === 'string') patch.dmClientDir = body.dmClientDir.trim()
    if (typeof body?.scriptsDir === 'string') patch.scriptsDir = body.scriptsDir
    if (typeof body?.writePolicy === 'string' && WRITE_POLICIES.includes(body.writePolicy)) patch.writePolicy = body.writePolicy
    if (body?.lockTimeoutSeconds !== undefined) {
      const seconds = Number(body.lockTimeoutSeconds)
      if (Number.isFinite(seconds)) patch.lockTimeoutSeconds = Math.min(600, Math.max(0, Math.round(seconds)))
    }
    if (typeof body?.keepAliveEnabled === 'boolean') patch.keepAliveEnabled = body.keepAliveEnabled
    if (typeof body?.autoInstallDrivers === 'boolean') patch.autoInstallDrivers = body.autoInstallDrivers
    const next = saveSettings(patch)
    audit({ event: 'settings', patch })
    return sendJson(res, 200, { ok: true, settings: next })
  }

  // 连接级 worker 覆盖：always（强制常驻）/ never（禁止）/ auto（跟随自动检测）
  if (method === 'GET' && routePath === '/keepalive') {
    return sendJson(res, 200, { ok: true, overrides: keepAliveOverrides() })
  }

  if (method === 'POST' && routePath === '/keepalive') {
    const id = String(body?.id ?? '')
    if (id === '') return sendJson(res, 400, fail('INVALID_ARGUMENT', '缺少 id'))
    const mode = String(body?.mode ?? 'auto')
    const overrides = { ...keepAliveOverrides() }
    if (mode === 'always' || mode === 'never') overrides[id] = mode
    else delete overrides[id]
    writeJsonAtomic(fileOf('keepalive.json'), overrides, 0o600)
    audit({ event: 'keepalive', connId: id, mode })
    if (mode !== 'always') stopWorker(id)
    return sendJson(res, 200, { ok: true, overrides })
  }

  /**
   * 读一个本地文本文件（给「美化规则」用：直接吃 PL/SQL Developer 的 .br）。
   * 只读、限大小；路径由用户显式给出，插件本身不扫描目录。
   /**
   * 读一个本地文本文件（给「美化规则」用：直接吃 PL/SQL Developer 的 .br）。
   * 只读、限大小；路径由用户显式给出，插件本身不扫描目录。
   */
  /**
   * 缩写替换表。
   * 面板直接编辑，存插件自己的文件（`~/.dsh/db-console/shortcuts.txt`）。
   * 首次读取时，如果这个文件还不存在，就从 PL/SQL Developer 那份复制一次 —— 只复制一次，
   * 之后以插件自己这份为准（免得你在面板里改了又被 PL/SQL 的文件覆盖回去）。
   */
  if (method === 'POST' && routePath === '/shortcuts') {
    const file = path.join(dataDir(), 'shortcuts.txt')
    if (String(body?.action ?? 'read') === 'read') {
      if (!fs.existsSync(file)) {
        try {
          if (fs.existsSync(PLSQL_SHORTCUTS)) {
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.copyFileSync(PLSQL_SHORTCUTS, file)
            audit({ event: 'shortcuts-seed', from: PLSQL_SHORTCUTS, to: file })
          }
        } catch {
          // 复制不了就当没有，面板会显示默认表
        }
      }
      try {
        const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
        return sendJson(res, 200, { ok: true, path: file, text, exists: fs.existsSync(file) })
      } catch (e) {
        return sendJson(res, 200, fail('READ_FAILED', '读取失败：' + (e instanceof Error ? e.message : String(e))))
      }
    }
    const text = typeof body?.text === 'string' ? body.text : ''
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text, 'utf8')
      audit({ event: 'shortcuts-save', path: file, bytes: Buffer.byteLength(text, 'utf8') })
      return sendJson(res, 200, { ok: true, path: file })
    } catch (e) {
      return sendJson(res, 200, fail('WRITE_FAILED', '保存失败：' + (e instanceof Error ? e.message : String(e))))
    }
  }

  // 编辑表单要回显密码（本地工具，凭据是用户自己的）：按需单条取，不随 /connections 批量下发
  if (method === 'POST' && routePath === '/secret') {
    const id = String(body?.id ?? '')
    const conn = resolveConnection(workspace, id)
    if (!conn) return sendJson(res, 404, fail('NOT_FOUND', '连接不存在：' + id))
    return sendJson(res, 200, { ok: true, password: passwordFor(conn) })
  }

  if (method === 'POST' && routePath === '/mode') {
    const conn = resolveConnection(workspace, String(body?.id ?? ''))
    if (!conn) return sendJson(res, 404, fail('NOT_FOUND', '连接不存在：' + String(body?.id ?? '')))
    const mode = modeOf(body?.mode)
    saveModeOverride(conn.id, mode)
    conn.mode = mode
    audit({ event: 'mode', workspace, connId: conn.id, mode })
    return sendJson(res, 200, { ok: true, connection: publicConnection(conn) })
  }

  if (method === 'POST' && routePath === '/test') {
    // 表单里「测试连接」：还没保存的连接直接跑执行器探活，不落脚本
    if (String(body?.id ?? '') === '' || body?.draft === true) {
      return sendJson(res, 200, await probeDraft(workspace, body ?? {}))
    }
    const conn = resolveConnection(workspace, String(body?.id ?? ''))
    if (!conn) return sendJson(res, 404, fail('NOT_FOUND', '连接不存在：' + String(body?.id ?? '')))
    try {
      const result = await driverOf(conn).test(conn)
      audit({ event: 'test', workspace, connId: conn.id, ok: true, ms: result.ms })
      return sendJson(res, 200, { ok: true, ...result })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      audit({ event: 'test', workspace, connId: conn.id, ok: false, error: message })
      return sendJson(res, 200, fail('DRIVER_ERROR', message))
    }
  }

  if (method === 'POST' && (routePath === '/query' || routePath === '/execute')) {
    const conn = resolveConnection(workspace, String(body?.id ?? ''))
    if (!conn) return sendJson(res, 404, fail('NOT_FOUND', '连接不存在：' + String(body?.id ?? '')))
    const sql = typeof body?.sql === 'string' ? body.sql : ''
    if (sql.trim() === '') return sendJson(res, 400, fail('INVALID_ARGUMENT', 'SQL 不能为空'))
    // 面板可以带自己的权限模式（SQL 控制台的 ro / rw），不带就用连接的模式（AI 的权限）
    const panelMode = typeof body?.mode === 'string' && body.mode !== '' ? body.mode : undefined
    try {
      return sendJson(res, 200, await executeRequest(conn, sql, { mode: panelMode }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      audit({ event: 'error', connId: conn.id, sql: brief(sql), error: message })
      return sendJson(res, 200, fail('DRIVER_ERROR', message))
    }
  }

  // 事务执行（面板「作为事务执行」）：同一连接内跑整个脚本，失败整体回滚
  if (method === 'POST' && routePath === '/execute-script') {
    const conn = resolveConnection(workspace, String(body?.id ?? ''))
    if (!conn) return sendJson(res, 404, fail('NOT_FOUND', '连接不存在：' + String(body?.id ?? '')))
    const statements = Array.isArray(body?.statements) ? body.statements : []
    const panelMode = typeof body?.mode === 'string' && body.mode !== '' ? body.mode : undefined
    try {
      return sendJson(res, 200, await executeScriptRequest(conn, statements, { mode: panelMode }))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return sendJson(res, 200, fail('DRIVER_ERROR', message))
    }
  }

  return sendJson(res, 404, fail('NOT_FOUND', '未知接口：' + method + ' ' + routePath))
}

// ---------------------------------------------------------------- 模型工具

/** 工具描述：查库的主入口，并把权限模型与危险操作确认流程写给模型。 */
const TOOL_DESCRIPTION = [
  'dsh-db-console 的数据库工具：在本机已配置的连接上查询或写数据，是本机查库的主入口。',
  '连接按「连接目录」的分组树组织，每条连接对应一个独立脚本；连接清单是全局的（不随工作区分叉）。',
  '先 action=list_connections 取连接 id 与各自的模式，再用 conn_id 指定连接。',
  '权限规则（三档连接模式，DDL 与 DML 同权）：',
  '  ro      只读：写入直接返回 READ_ONLY，没有审批入口；',
  '  confirm 写需确认：读直接执行；写入会弹出审批框让用户在对话里点允许/拒绝，拒绝则不执行；',
  '  rw      可写：读与写都直接执行。',
  'confirm 连接上的写入会**自动弹出审批框**（就在对话里）。你不需要为审批做任何额外操作，',
  '也没有任何可以自己填写或复用的凭据；不要试图传 challenge_id 之类的参数。',
  '用户点了允许语句才执行、点了拒绝就到此为止 —— 不要反复重试、不要改写语句、不要换个连接绕过去。',
  '遇到 READ_ONLY 也不要重试，那是用户刻意设的只读。',
  '',
  '动作：',
  '  list_connections  列出全部连接（id / 名称 / 模式 / 分组）',
  '  query             一条只读 SQL；支持 offset/limit 分页（默认 1000 行，最大 5000），返回 hasMore',
  '  execute           一条写入（DML / DDL）',
  '  run_script        事务执行：statements 数组在同一个连接内按顺序执行，全部成功才 COMMIT，',
  '                    任何一条失败整体 ROLLBACK。语句全部是 read 时走只读事务（同一快照），ro 连接也能用；',
  '                    含写语句时按连接模式判定，confirm 连接会先弹审批。',
  '  schema            表结构（数据字典查询，三种模式都能用）',
  '  preview           预览一张表（limit 默认 50，最大 200）',
  '  test              测试连接是否可用',
  '',
  '分页：query 的 offset/limit 只对读语句生效。大表不要一次拉全表，用 offset 翻页（hasMore=true 表示还有）。',
  '锁等待：执行器会给会话设置锁超时（默认 5 秒），等锁超时会直接报错（例如 ORA-00054），不会无限排队；',
  '  遇到锁超时说明有别的会话持锁，先查锁/等对方提交，不要反复重试。',
  '错误码：READ_ONLY / WRITE_DISABLED 是权限拒绝（不要重试）；NEEDS_CONFIRMATION 表示审批不可用，',
  '  把语句和目标告诉用户并停下等回复。',
  '不确定某个用法时，先 action=help 取完整操作手册（动作、权限、分页、事务、错误码、常见场景）。',
].join('')

/** 模型操作手册：随插件发布的 docs/model-guide.md，action=help 时原样返回。 */
const MODEL_GUIDE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'model-guide.md')

function modelGuide() {
  try {
    return fs.readFileSync(MODEL_GUIDE_PATH, 'utf8')
  } catch {
    // 文件不在（例如只装了 lib）时退回工具描述，至少不会 404
    return TOOL_DESCRIPTION
  }
}

/** 把嵌套分组展开成「路径 → 分组内连接」的扁平清单（给模型看目录结构）。 */
function flattenGroups(groups, prefix, out) {
  const list = out ?? []
  for (const group of groups ?? []) {
    const groupPath = prefix === '' ? group.name : prefix + '/' + group.name
    list.push({ path: groupPath, connections: (group.connections ?? []).map((c) => c.id) })
    flattenGroups(group.children ?? [], groupPath, list)
  }
  return list
}

/** 按连接 id 定位连接（连接 id 在同一个工作区内唯一）。 */
function findConnectionAnywhere(ref) {
  const text = String(ref ?? '').trim()
  if (text === '') return { conn: null, error: '连接 id 为空' }
  // 兼容传「分组/连接id」的写法：取最后一段当 id
  const id = text.includes('/') ? text.split('/').filter(Boolean).slice(-1)[0] : text
  const conn = findConnection(undefined, id)
  if (!conn) {
    const known = loadConnections(undefined)
      .slice(0, 40)
      .map((c) => c.id)
      .join('、')
    return { conn: null, error: '连接不存在：' + id + (known === '' ? '' : '（当前工作区可用：' + known + '）') }
  }
  return { conn }
}

/**
 * 未保存的表单连接探活：直接拿 db_run.py 跑一条最轻的查询。
 * 不写连接脚本、不落 secrets，所以失败了也不会留下垃圾数据。
 */
async function probeDraft(workspace, body) {
  const kind = String(body?.driver ?? 'oracle')
  const settings = loadSettings()
  const runner = path.join(runnerDir(workspace), 'db_run.py')
  if (!fs.existsSync(runner)) return fail('NO_RUNNER', '找不到执行器 db_run.py（插件数据目录缺失）')
  const sql = kind === 'oracle' || kind === 'dm' ? 'SELECT 1 AS OK FROM DUAL' : 'SELECT 1 AS OK'
  const payload = {
    sql,
    mode: 'query',
    lock_timeout_seconds: settings.lockTimeoutSeconds,
    password: typeof body?.password === 'string' ? body.password : '',
    config: {
      id: '__draft__',
      kind,
      name: 'draft',
      host: body?.host ?? null,
      port: body?.port ?? null,
      service: body?.service ?? null,
      user: body?.user ?? null,
      dsn: body?.dsn ?? null,
      thick_lib: resolvedOracleThickLib(body?.thickLib, settings),
      url: body?.url ?? null,
      server_id: body?.serverId ?? null,
    },
  }
  const started = Date.now()
  const result = await runConnectionScript(runner, payload, workspace)
  const parsed = parseScriptOutput(result.out)
  if (parsed && parsed.ok === true) {
    return { ok: true, ms: Date.now() - started, probe: parsed.rows?.[0]?.[0] ?? null }
  }
  return fail('DRIVER_ERROR', parsed?.error ? String(parsed.error) : scriptFailure(result))
}

/** 工具里 schema / preview 的方言化 SQL：表名引用与分页都按库种生成。 */
function tableRef(kind, table) {
  if (kind === 'mysql' || kind === 'mariadb') return '`' + String(table).replace(/`/g, '``') + '`'
  if (kind === 'postgres') return '"' + String(table).replace(/"/g, '""') + '"'
  return '"' + String(table).replace(/"/g, '""') + '"'
}

function schemaSql(kind, table) {
  const name = String(table ?? '').replace(/'/g, "''")
  if (kind === 'mysql' || kind === 'mariadb') {
    return name === ''
      ? 'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME'
      : 'SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE FROM information_schema.COLUMNS ' +
        'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ' + "'" + name + "'" + ' ORDER BY ORDINAL_POSITION'
  }
  if (kind === 'postgres') {
    return name === ''
      ? 'SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY table_name'
      : 'SELECT column_name, data_type, is_nullable FROM information_schema.columns ' +
        'WHERE table_schema = current_schema() AND table_name = ' + "'" + name + "'" + ' ORDER BY ordinal_position'
  }
  // Oracle / 达梦
  return name === ''
    ? 'SELECT TABLE_NAME AS T FROM USER_TABLES ORDER BY TABLE_NAME'
    : "SELECT COLUMN_NAME, DATA_TYPE, NULLABLE FROM USER_TAB_COLUMNS WHERE TABLE_NAME = '" +
      name +
      "' ORDER BY COLUMN_ID"
}

function previewSql(kind, table, limit) {
  const ref = tableRef(kind, table)
  if (kind === 'mysql' || kind === 'mariadb' || kind === 'postgres') {
    return 'SELECT * FROM ' + ref + ' LIMIT ' + limit
  }
  return 'SELECT * FROM ' + ref + ' WHERE ROWNUM <= ' + limit
}

/**
 * 给只读 SQL 套一层方言分页（模型工具用；面板自己在前端切页）。
 *
 * - MySQL / MariaDB / PG：`SELECT * FROM (原SQL) dbc_page LIMIT n OFFSET m`
 * - Oracle / 达梦：老版本没有 OFFSET/FETCH，用 ROWNUM 包到 offset+limit+1，
 *   多出来的 offset 行由调用方在内存里切掉（slice 字段告诉它从哪切）。
 *
 * 只对 classify() 判定为 read 的语句调用；写语句不要包装。
 */
function pagedSql(kind, sql, offset, limit) {
  let text = String(sql ?? '').trim()
  // 去掉末尾分号：注释会被 maskSql 抹成空格，所以末尾「; -- 注释」也能正确定位
  const masked = maskSql(text)
  let tail = masked.length - 1
  while (tail >= 0 && /\s/.test(masked[tail])) tail -= 1
  if (tail >= 0 && masked[tail] === ';') text = text.slice(0, tail).trim()
  const start = Math.max(0, Math.floor(offset))
  const take = Math.max(1, Math.min(5000, Math.floor(limit)))
  if (kind === 'mysql' || kind === 'mariadb' || kind === 'postgres') {
    // 多取一行用于判断 hasMore，返回前由 shapePagedResult 切掉
    // 包一层换行：原 SQL 末尾若有 -- 注释，直接拼 ) 会把右括号注释掉
    return { sql: 'SELECT * FROM (\n' + text + '\n) dbc_page LIMIT ' + (take + 1) + ' OFFSET ' + start, slice: 0, take }
  }
  return {
    sql: 'SELECT * FROM (\n' + text + '\n) WHERE ROWNUM <= ' + (start + take + 1),
    slice: start,
    take,
  }
}

/** 工具侧分页结果整形：切掉 Oracle 包装多取的 offset 行，并给出 hasMore。 */
function shapePagedResult(result, page) {
  if (!result?.ok || !Array.isArray(result.rows)) return result
  const rows = page.slice > 0 ? result.rows.slice(page.slice) : result.rows
  const hasMore = result.truncated === true || rows.length > page.take
  const visible = rows.slice(0, page.take)
  return { ...result, rows: visible, rowCount: visible.length, hasMore, offset: page.slice }
}

/** 工具 action 分发：与 HTTP 路径共用 executeRequest，因此写闸门与审计完全一致。 */
async function dispatchToolAction(args) {
  const action = typeof args?.action === 'string' ? args.action : ''
  const connId = typeof args?.conn_id === 'string' ? args.conn_id : ''

  // 手册动作：不需要 conn_id，模型不确定用法时先调它
  if (action === 'help') {
    return { ok: true, guide: modelGuide() }
  }

  if (action === 'list_connections') {
    const all = loadConnections(undefined)
    const tree = connectionTree(undefined)
    return {
      ok: true,
      workspace: tree.workspace,
      groups: flattenGroups(tree.groups, ''),
      connections: all.map((conn) => publicConnection(conn)),
    }
  }

  const found = findConnectionAnywhere(connId)
  if (!found.conn) {
    return fail('NOT_FOUND', found.error + '；先用 action=list_connections 取 id')
  }
  const conn = found.conn
  const driver = driverOf(conn)

  if (action === 'test') {
    return { ok: true, ...(await driver.test(conn)) }
  }

  if (action === 'schema') {
    const table = typeof args?.table === 'string' ? args.table.trim() : ''
    return executeRequest(conn, schemaSql(driver.id, table))
  }

  if (action === 'preview') {
    const table = typeof args?.table === 'string' ? args.table.trim() : ''
    if (table === '') return fail('INVALID_ARGUMENT', 'preview 需要 table')
    const limit = Math.min(200, Math.max(1, Number(args?.limit) || 50))
    return executeRequest(conn, previewSql(driver.id, table, limit))
  }

  if (action === 'query' || action === 'execute') {
    const sql =
      typeof args?.sql === 'string' && args.sql.trim() !== ''
        ? args.sql
        : typeof args?.statement === 'string'
          ? args.statement
          : ''
    if (sql.trim() === '') return fail('INVALID_ARGUMENT', '需要 sql（或 statement）')
    // 只读语句支持 offset/limit：host 做方言下推，返回 hasMore 供翻页。
    // 写语句忽略分页参数，走原来的 executeRequest（包装成子查询会破坏写入）。
    if (classify(sql) === 'read') {
      const offset = Math.max(0, Math.floor(Number(args?.offset) || 0))
      const limit = Math.min(5000, Math.max(1, Math.floor(Number(args?.limit) || 1000)))
      const page = pagedSql(driver.id, sql, offset, limit)
      const result = await executeRequest(conn, page.sql, { forTool: true })
      return shapePagedResult(result, page)
    }
    // 工具通道一律不带凭据（连模型自己传的也忽略）：写确认只能由用户在面板上点
    // 也不传 mode —— 模型走的是**连接的模式**（AI 的权限），不是面板那个 ro/rw
    return executeRequest(conn, sql, { forTool: true })
  }

  if (action === 'run_script') {
    // 事务执行：语句全部是 read 时走只读事务；有写则按连接模式判定（写脚本会先过审批闸门）
    return executeScriptRequest(conn, Array.isArray(args?.statements) ? args.statements : [], { forTool: true })
  }

  return fail('INVALID_ARGUMENT', '未知 action：' + action)
}

async function handleToolAction(args) {
  try {
    return await dispatchToolAction(args)
  } catch (error) {
    return fail('DRIVER_ERROR', error instanceof Error ? error.message : String(error))
  }
}

/** 工具返回值契约：{ text, isError }（对齐 dsh-db-tool 的 DatabaseManager）。 */
function toolResult(payload) {
  return { text: JSON.stringify(payload, null, 2), isError: payload?.ok === false }
}

/**
 * 记录一次挂载阶段的失败：写日志 + 落审计。
 * audit 是跨重启唯一可见的诊断线索（面板 404 时也能读到原因）。
 */
function noteFailure(ctx, stage, error) {
  const message = error instanceof Error ? (error.stack ?? error.message) : String(error)
  ctx?.logger?.warn?.('[dsh-db-console] %s 阶段失败：%s', stage, message)
  audit({ event: 'failure', stage, error: message })
}

/**
 * 挂载插件：迁移数据、注册路由与模型工具。
 *
 * 每一步独立兜底：任何一步抛错都只记录自己，不会让 loader 回滚整个条目——
 * 否则「面板 404 但没有任何错误可见」这种故障最难查。
 * @param ctx - host cordis context。
 */
export function apply(ctx) {
  try {
    const copied = migrateSkillScriptsIfNeeded()
    if (copied > 0) ctx.logger?.info?.('[dsh-db-console] 已把 Python 执行器放好（%d 个文件）', copied)
    // 旧连接的导入不在这里做：启动时还不知道用户在哪个工作区（面板首次请求才带上 cwd），
    // 现在按进程 cwd 猜会落到错误目录。改为首次请求时按真实工作区导入一次。
  } catch (error) {
    noteFailure(ctx, 'migrate', error)
  }

  try {
    ctx.effect(
      () => {
        try {
          const webServer = ctx.get('webServer')
          if (!webServer || typeof webServer.register !== 'function') {
            noteFailure(ctx, 'route', new Error('webServer 服务不可用（ctx.get("webServer") 为空）'))
            return () => {}
          }
          return webServer.register({
            kind: 'prefix',
            path: ROUTE_PREFIX,
            handler: async (req, res) => {
              try {
                // DELETE 也读 body：浏览器端用 DELETE + JSON 传连接 id
                const withBody = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' || req.method === 'DELETE'
                const body = withBody ? await readBody(req) : undefined
                await route(req, res, body)
              } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                try {
                  sendJson(res, 500, fail('INTERNAL', message))
                } catch {
                  // 响应已发出
                }
              }
            },
          })
        } catch (error) {
          noteFailure(ctx, 'route', error)
          return () => {}
        }
      },
      'dsh-db-console: api route',
    )
  } catch (error) {
    noteFailure(ctx, 'route-effect', error)
  }

  try {
    // 走 effect + ctx.get('tools')：直接读 ctx.tools 在热重载（Fiber._reload）路径上会抛
    // 「cannot get property "tools" without inject」，那样工具就静默注册不上。
    ctx.effect(
      () => {
        try {
          const tools = ctx.get('tools')
          if (!tools || typeof tools.register !== 'function') {
            noteFailure(ctx, 'tool', new Error('tools 服务不可用（ctx.get("tools") 为空）'))
            return () => {}
          }
          const dispose = tools.register({
            name: 'DbConsole',
            timeoutMs: 120000,
            description: TOOL_DESCRIPTION,
            parameters: {
              type: 'object',
              properties: {
                action: {
                  type: 'string',
                  enum: ['help', 'list_connections', 'test', 'query', 'execute', 'run_script', 'schema', 'preview'],
                  description: '要执行的操作',
                },
                conn_id: { type: 'string', description: '连接 id（除 list_connections 外必填），取自 action=list_connections' },
                sql: { type: 'string', description: 'query / execute 的 SQL 语句' },
                statement: { type: 'string', description: 'sql 的别名（execute 用）' },
                statements: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'run_script 的语句数组：同一连接内按顺序执行，全部成功才提交，任何一条失败整体回滚',
                },
                table: { type: 'string', description: 'schema / preview 的目标表名' },
                offset: { type: 'number', description: 'query 分页偏移（默认 0，只对读语句生效）' },
                limit: {
                  type: 'number',
                  description: 'query 分页行数（默认 1000，最大 5000）；preview 为行数上限（默认 50，最大 200）',
                },
              },
              required: ['action'],
            },
            output: {
              schema: {
                type: 'object',
                properties: {
                  text: { type: 'string', description: 'JSON 结果文本' },
                  isError: { type: 'boolean', description: 'true 表示操作被拒或失败' },
                },
                required: ['text'],
              },
              render: (_args, value) => [{ type: 'text', text: value.text }],
            },
            execute: async (args) => toolResult(await handleToolAction(args)),
          })
          audit({ event: 'tool', ok: true, name: 'DbConsole' })
          return typeof dispose === 'function' ? dispose : () => {}
        } catch (error) {
          noteFailure(ctx, 'tool', error)
          return () => {}
        }
      },
      'dsh-db-console: model tool',
    )
  } catch (error) {
    noteFailure(ctx, 'tool-effect', error)
  }

  /**
   * 写审批：confirm 连接上的写入**在调用它的会话里问用户**。
   *
   * 审批策略为 ask：走 DSH `tools/pre-execute` 的 `{ kind: 'ask' }` 原生审批。
   * 为 never（danger-full-access / 完全权限）时原生会在分发前直接拒绝，不弹窗；
   * 这时改用 DSH `userQuestions.ask()` 的 approval intent 做插件级确认（独立于 approval/policy）。
   * 两条路都只有用户明确允许才继续，模型拿不到任何凭据。
   *
   * 不要改用「challengeId 让模型重试」或「挂起队列 + 面板黄条」：前者模型会自己把凭据用掉，
   * 后者交互在面板上，不是对话框。
   */
  try {
    if (typeof ctx.on === 'function') {
      ctx.effect(
        () =>
          ctx.on('tools/pre-execute', async (exec, next) => {
            try {
              if (exec?.name !== 'DbConsole') return next()
              const args = parseToolArguments(exec.arguments)
              const action = args?.action
              if (action !== 'query' && action !== 'execute' && action !== 'run_script') return next()
              const scriptStatements =
                action === 'run_script' && Array.isArray(args?.statements)
                  ? args.statements.map((item) => String(item ?? ''))
                  : []
              if (action === 'run_script' && scriptStatements.length === 0) return next()
              const sql =
                action === 'run_script' ? scriptStatements.join(';\n') : String(args?.sql ?? args?.statement ?? '')
              const isWrite =
                action === 'run_script'
                  ? scriptStatements.some((item) => classify(item) !== 'read')
                  : classify(sql) !== 'read'
              if (!isWrite) return next()
              if (action !== 'run_script' && sql.trim() === '') return next()
              const found = findConnectionAnywhere(args.conn_id)
              // 总闸会收紧实际权限：rw 连接在「写需审批」下同样要问一次
              const policy = writePolicyOf(loadSettings().writePolicy)
              if (!found.conn || effectiveMode(found.conn.mode, policy) !== 'confirm') return next()
              const preview =
                action === 'run_script' ? '共 ' + scriptStatements.length + ' 条语句：' + brief(sql) : brief(sql)
              const target = found.conn.name + (found.conn.host ? '（' + found.conn.host + '）' : '')
              // DSH 的 approval 在会话为 danger-full-access（approval: never）时会在分发前直接拒绝，不弹窗。
              // 这时用 userQuestions 的 approval intent 做插件级确认；它不受 approval/policy 限制。
              // 服务/agent 不可用（旧版 DSH、程序调用）才退回原来的原生 ask。
              if (approvalPolicyOf(ctx, exec) !== 'ask') {
                const forced = await confirmWriteViaUserQuestions(ctx, exec, target, preview)
                if (forced) {
                  if (forced.outcome === 'allow') return next()
                  return { kind: 'deny', reason: forced.reason }
                }
              }
              return {
                kind: 'ask',
                reason: 'dsh-db-console: write on confirm connection "' + found.conn.id + '"',
                displayReason: {
                  en: 'Run this write on "' + target + '"?\n\n' + preview,
                  zh: '要在连接「' + target + '」上执行写操作：\n\n' + preview,
                },
              }
            } catch {
              // **不能放行**。审批层自己出错时（参数解析异常、连接查找失败…）如果 next()，
              // 写操作就会在没问过用户的情况下执行 —— 那是 fail-open 的审批，等于没有。
              // 这里改成 fail-closed：宁可多问一次。
              return {
                kind: 'ask',
                reason: 'dsh-db-console: approval gate failed, ask anyway',
                displayReason: {
                  en: 'dsh-db-console 的审批检查出错了，无法判断这条语句是否安全。是否仍要执行？',
                  zh: 'dsh-db-console 的审批检查出错了，无法判断这条语句是否安全。是否仍要执行？',
                },
              }
            }
          }),
        'dsh-db-console: write approval',
      )
      approvalGateActive = true
    }
  } catch (error) {
    noteFailure(ctx, 'approval-gate', error)
  }
}

/**
 * 审批闸门是否挂上了（`tools/pre-execute` 注册成功）。
 * 挂上了就由闸门在对话框里问用户，工具体直接执行；
 * 没挂上（DSH 版本不支持）则退回「让模型问用户」，且依然不给任何凭据。
 */
let approvalGateActive = false

/** pre-execute 拿到的 arguments 是 JSON 文本；解析失败就当空参数。 */
function parseToolArguments(raw) {
  if (raw === undefined || raw === null || raw === '') return {}
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(String(raw))
  } catch {
    return {}
  }
}

/**
 * 当前会话的有效审批策略；读不到返回空串（沿用原生 ask）。
 * danger-full-access 预设在 profile 里是 approval: never，原生 approval 会在分发前直接拒绝。
 */
function approvalPolicyOf(ctx, exec) {
  let approval = null
  try {
    approval = typeof ctx?.get === 'function' ? ctx.get('approval') : null
  } catch {
    approval = null
  }
  if (!approval) return ''
  if (exec?.agent?.session && typeof approval.overrideOf === 'function') {
    try {
      const override = approval.overrideOf(exec.agent.session)
      if (override === 'ask' || override === 'never') return override
    } catch {
      // 读不到 override 就继续看配置默认值
    }
  }
  try {
    const configured = approval.config?.policy
    if (configured === 'ask' || configured === 'never') return configured
  } catch {
    // 忽略
  }
  return ''
}

/** userQuestions 失败（取消、无应答者、子会话等）时的可读原因；一律拒绝。 */
function userQuestionFailure(error) {
  const code = String(error?.code ?? '')
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (code === 'DELEGATED_CALLER') return 'dsh-db-console: 子 agent 会话无法弹出用户确认，写操作已拒绝；请让主会话执行。'
  if (code === 'NO_PROVIDER') return 'dsh-db-console: 没有可用的用户确认应答（客户端未连接），写操作已拒绝。'
  if (code === 'ASK_ABORTED' || code === 'ASK_CANCELLED') return 'dsh-db-console: 写确认已取消，写操作未执行。'
  if (code === 'CALLER_NOT_LIVE') return 'dsh-db-console: 发起调用的会话已不在活动状态，无法确认，写操作已拒绝。'
  return 'dsh-db-console: 无法弹出写确认（' + (message || 'userQuestions 不可用') + '），写操作已拒绝。'
}

/**
 * 用 DSH 的 userQuestions（approval intent）做插件级写确认。
 * 它不经过 approval/policy，所以 danger-full-access（never）会话也会弹；只有用户明确选“允许执行”才允许。
 * 返回 null 表示 userQuestions 服务或调用 agent 不可用，由调用方退回原生 ask。
 */
async function confirmWriteViaUserQuestions(ctx, exec, target, preview) {
  let service = null
  try {
    service = typeof ctx?.get === 'function' ? ctx.get('userQuestions') : null
  } catch {
    service = null
  }
  if (!service || typeof service.ask !== 'function' || !exec?.agent) return null
  const id = 'dsh-db-console-write' + (exec.callId ? ':' + exec.callId : '')
  const approve = '允许执行'
  const reject = '拒绝'
  const question = '要在连接「' + target + '」上执行写操作吗？'
  const options = [{ label: approve }, { label: reject }]
  const base = { id, question, detail: preview, options }
  let result
  try {
    result = await service.ask({
      agent: exec.agent,
      signal: exec.signal,
      questions: [
        {
          ...base,
          intent: {
            kind: 'approval',
            approve,
            reject,
            subject: { name: target },
            display: {
              question: { en: 'Run this write on "' + target + '"?', zh: question },
              detail: { en: preview, zh: preview },
              approve: { en: 'Allow once', zh: approve },
            },
          },
        },
      ],
    })
  } catch (error) {
    if (String(error?.code) === 'BAD_INTENT') {
      // 某些 DSH 版本/UI 不认 approval intent，退回普通单选问题；仍是用户亲自点选，不是模型确认。
      try {
        result = await service.ask({ agent: exec.agent, signal: exec.signal, questions: [base] })
      } catch (retryError) {
        return { outcome: 'error', reason: userQuestionFailure(retryError) }
      }
    } else {
      return { outcome: 'error', reason: userQuestionFailure(error) }
    }
  }
  const answers = Array.isArray(result?.answers) ? result.answers : []
  const item = answers.find((entry) => entry && entry.id === id)
  const custom = String(item?.custom ?? '').trim()
  const allowed =
    !!item &&
    Array.isArray(item.selected) &&
    item.selected.length === 1 &&
    item.selected[0] === approve &&
    custom === ''
  if (allowed) return { outcome: 'allow' }
  if (custom !== '') {
    // 单选里选「其他回答」会覆盖选项（selected 为空，custom 是用户原话）。
    // 必须把原话带进 deny reason——模型只看得到工具结果，否则会把澄清误当成无内容的拒绝。
    return {
      outcome: 'deny',
      reason: 'dsh-db-console: 用户未允许在连接「' + target + '」上执行写操作（未执行）。用户原话：' + custom,
    }
  }
  return { outcome: 'deny', reason: 'dsh-db-console: 用户拒绝在连接「' + target + '」上执行写操作' }
}
