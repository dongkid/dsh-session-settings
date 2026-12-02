/**
 * api-probe.mjs — 一条命令查询/操作 DSH 插件的 HTTP 接口（零依赖，只用 Node 内置能力）。
 *
 * 这座接口要求「登录凭据」，而凭据不是账号密码，是 DSH 启动时打印的入口链接里的一次性
 * token 换来的 Cookie。所以脚本严格按浏览器第一次打开页面的顺序走三步：
 *   1. 你把 DSH 打印的入口链接交给它：http://127.0.0.1:3080/?token=<43位base64url>
 *   2. 脚本 GET 这条链接（redirect: 'manual'，不跟随重定向），从响应的 set-cookie 里
 *      原样取出 name=value 那一段 dsh-auth-<hex>=v1.xxx.yyy，就是这张 Cookie；
 *   3. 带着这张 Cookie 向同一个 origin 的 <prefix>/<method> 发 POST（JSON 体），
 *      打印 HTTP 状态与响应 JSON。
 *
 * 两条示例（XXX 换成你自己的 token；别贴到公开地方）：
 *   查注册表：
 *     node scripts/api-probe.mjs 'http://127.0.0.1:3080/?token=XXX'
 *   查某个会话的值：
 *     node scripts/api-probe.mjs 'http://127.0.0.1:3080/?token=XXX' \
 *       --method values.get --body '{"sessionId":"<会话ID>"}'
 *
 * 安全提醒：这条 token 就是这把 DSH 的钥匙，谁拿到链接都能换出一张能用的 Cookie。
 * 别把它贴进公网、群聊、issue、截图或日志里。脚本自己会把所有输出里的 token 换成
 * <token>，但你的终端历史和引用它的其他命令不归脚本管。
 */

import { parseArgs } from 'node:util'
import { createInterface } from 'node:readline'
import process from 'node:process'

const TOKEN_KEY = 'token'
const TOKEN_MASK = '<token>'
const COOKIE_NAME = /^dsh-auth-[A-Za-z0-9_-]+$/u
const METHOD_NAME = /^[A-Za-z0-9._-]+$/u
const DEFAULT_PREFIX = 'session-settings/api'
const DEFAULT_METHOD = 'registrations.list'
const DEFAULT_BODY = '{}'
const DEFAULT_TIMEOUT_MS = 10000

/** 退出码：0 成功、1 其它失败、2 用法错误、3 凭据缺失/过期、4 信任校验未通过。 */
const EXIT_OK = 0
const EXIT_FAIL = 1
const EXIT_USAGE = 2
const EXIT_UNAUTHORIZED = 3
const EXIT_UNTRUSTED = 4

const USAGE = [
  '用法：',
  '  node scripts/api-probe.mjs <launch-url> [options]',
  '',
  '  <launch-url>',
  '      DSH 启动时打印的入口链接，形如 http://127.0.0.1:3080/?token=...',
  '      省略时依次读环境变量 DSH_LAUNCH_URL，再读 stdin 的一行。',
  '',
  '选项：',
  '  --method <name>   调用哪个方法，默认 registrations.list',
  '  --body <json>     请求体 JSON，默认 {}',
  '  --prefix <path>   接口前缀，默认 session-settings/api',
  '  --timeout <ms>    单次请求超时（毫秒），默认 10000',
  '  -h, --help        打印这份用法',
  '',
  '退出码：',
  '  0  成功：HTTP 200 且 ok:true',
  '  1  其它失败：非 200/401/403 的状态、网络异常或超时',
  '  2  用法错误：没有入口链接、参数不合法',
  '  3  凭据缺失或过期：401，或这条链接换不出 Cookie',
  '  4  信任校验未通过：403',
].join('\n')

/** 把任意文本里的 token 抹掉：URL 上的 ?token=... 与明文 token 一律换成 <token>。 */
function maskTokens(text, token) {
  let out = String(text).replace(/([?&]token=)[^&#\s]*/giu, `$1${TOKEN_MASK}`)
  if (typeof token === 'string' && token !== '') out = out.split(token).join(TOKEN_MASK)
  return out
}

/** 从入口链接里读出 token，只用于脱敏比对；读不到就是空串（链接可能不带 token）。 */
function tokenFromUrl(rawUrl) {
  try {
    return new URL(rawUrl).searchParams.get(TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

/** 参数与环境变量都没有入口链接时，读 stdin 的第一行非空内容。 */
async function readLineFromStdin() {
  if (process.stdin.isTTY) process.stderr.write('请粘贴 DSH 启动时打印的入口链接，回车：\n')
  const reader = createInterface({ input: process.stdin })
  try {
    for await (const line of reader) {
      const trimmed = line.trim()
      if (trimmed !== '') return trimmed
    }
    return ''
  } finally {
    reader.close()
  }
}

/**
 * 从响应的 set-cookie 里挑出 dsh-auth- 那张 Cookie，只保留 name=value 一段
 * （丢掉 Path/HttpOnly/Expires 这些属性），同名第一张胜出。
 */
function sessionCookieOf(response) {
  const entries = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')]
  for (const entry of entries) {
    if (typeof entry !== 'string' || entry === '') continue
    const pair = entry.split(';')[0].trim()
    const at = pair.indexOf('=')
    if (at <= 0) continue
    const name = pair.slice(0, at).trim()
    const value = pair.slice(at + 1).trim()
    if (value !== '' && COOKIE_NAME.test(name)) return { name, pair: `${name}=${value}` }
  }
  return undefined
}

/** JSON 解析但不抛：parsed 区分「解析成功但是 null」与「根本不是 JSON」。 */
function parseJson(text) {
  try {
    return { parsed: true, value: JSON.parse(text) }
  } catch {
    return { parsed: false, value: undefined }
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 网络异常/超时的可读说明，目标 URL 一律脱敏。 */
function describeFailure(error, url, token, timeoutMs) {
  const name = isRecord(error) && typeof error.name === 'string' ? error.name : ''
  const message = error instanceof Error ? error.message : String(error)
  const cause = error instanceof Error && error.cause instanceof Error ? `（${error.cause.message}）` : ''
  const target = maskTokens(url, token)
  if (name === 'TimeoutError' || name === 'AbortError') {
    return `请求超时（超过 ${timeoutMs}ms）：${target}\n`
  }
  return `请求失败：${target}\n  ${maskTokens(message + cause, token)}\n`
}

async function main() {
  let parsedArgs
  try {
    parsedArgs = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        method: { type: 'string', default: DEFAULT_METHOD },
        body: { type: 'string', default: DEFAULT_BODY },
        prefix: { type: 'string', default: DEFAULT_PREFIX },
        timeout: { type: 'string', default: String(DEFAULT_TIMEOUT_MS) },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    process.stderr.write(`参数有问题：${reason}\n\n${USAGE}\n`)
    return EXIT_USAGE
  }
  const options = parsedArgs.values
  if (options.help) {
    process.stdout.write(`${USAGE}\n`)
    return EXIT_OK
  }

  const timeoutMs = Number(options.timeout)
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    process.stderr.write(`--timeout 需要一个正整数毫秒数，收到的是 ${options.timeout}\n`)
    return EXIT_USAGE
  }
  const method = options.method.trim()
  if (!METHOD_NAME.test(method)) {
    process.stderr.write(`--method 只能用字母、数字、点、下划线、连字符：${options.method}\n`)
    return EXIT_USAGE
  }
  const prefix = options.prefix.trim().replace(/^\/+/u, '').replace(/\/+$/u, '')
  if (prefix === '') {
    process.stderr.write('--prefix 不能是空的\n')
    return EXIT_USAGE
  }
  const bodyCheck = parseJson(options.body)
  if (!bodyCheck.parsed) {
    process.stderr.write(`--body 不是合法 JSON：${options.body}\n`)
    return EXIT_USAGE
  }

  let launchUrl = [parsedArgs.positionals[0], process.env.DSH_LAUNCH_URL]
    .map(value => (typeof value === 'string' ? value.trim() : ''))
    .find(value => value !== '')
  if (launchUrl === undefined) {
    const fromStdin = await readLineFromStdin()
    launchUrl = fromStdin === '' ? undefined : fromStdin
  }
  if (launchUrl === undefined) {
    process.stderr.write(`没有入口链接。\n\n${USAGE}\n`)
    return EXIT_USAGE
  }
  const token = tokenFromUrl(launchUrl)

  let launch
  try {
    launch = new URL(launchUrl)
  } catch {
    process.stderr.write(`入口链接不是合法 URL：${maskTokens(launchUrl, token)}\n`)
    return EXIT_USAGE
  }
  if (launch.protocol !== 'http:' && launch.protocol !== 'https:') {
    process.stderr.write(`入口链接必须是 http/https：${maskTokens(launchUrl, token)}\n`)
    return EXIT_USAGE
  }
  /** 接口地址只认用户给的这条链接的 origin：Cookie 绑定 authority，换 host/端口就失效。 */
  const origin = launch.origin

  process.stdout.write(`[1/2] GET  ${maskTokens(launchUrl, token)}\n`)
  let launchStatus = 0
  let cookie
  try {
    const response = await fetch(launchUrl, {
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })
    launchStatus = response.status
    cookie = sessionCookieOf(response)
  } catch (error) {
    process.stderr.write(describeFailure(error, launchUrl, token, timeoutMs))
    return EXIT_FAIL
  }
  if (cookie === undefined) {
    process.stderr.write(
      '这张链接可能不带 token，或不属于这台 DSH。\n'
      + `（GET 入口链接返回 HTTP ${launchStatus}，但 set-cookie 里没有 dsh-auth- 开头的 Cookie）\n`,
    )
    return EXIT_UNAUTHORIZED
  }
  process.stdout.write(`      → HTTP ${launchStatus}，拿到 ${cookie.name}（值已隐藏）\n`)

  const endpoint = new URL(`${prefix}/${method}`, `${origin}/`)
  process.stdout.write(`[2/2] POST ${endpoint.href}\n`)
  let status = 0
  let bodyText = ''
  try {
    const response = await fetch(endpoint.href, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        cookie: cookie.pair,
      },
      body: JSON.stringify(bodyCheck.value),
    })
    status = response.status
    bodyText = await response.text()
  } catch (error) {
    process.stderr.write(describeFailure(error, endpoint.href, token, timeoutMs))
    return EXIT_FAIL
  }

  const envelope = parseJson(bodyText)
  const success = status === 200 && envelope.parsed && isRecord(envelope.value)
    && envelope.value.ok === true
  if (success) {
    const value = envelope.value.value
    process.stdout.write(`HTTP ${status} ok\n`)
    process.stdout.write(`${JSON.stringify(value === undefined ? null : value, null, 2)}\n`)
    return EXIT_OK
  }
  if (status === 401) {
    process.stderr.write('凭据缺失或过期：请用带 ?token= 的启动链接重新换一次，或重启 DSH 拿新链接\n')
    return EXIT_UNAUTHORIZED
  }
  if (status === 403) {
    process.stderr.write('信任校验未通过：Host/Origin 不是这台 DSH 认的地址\n')
    return EXIT_UNTRUSTED
  }
  process.stdout.write(`HTTP ${status}\n`)
  const shown = envelope.parsed ? JSON.stringify(envelope.value, null, 2) : bodyText.trim()
  process.stdout.write(`${maskTokens(shown === '' ? '（响应体为空）' : shown, token)}\n`)
  return EXIT_FAIL
}

main().then(
  (code) => {
    process.exitCode = code
  },
  (error) => {
    const message = error instanceof Error ? error.message : String(error)
    process.stderr.write(`未预期的错误：${message}\n`)
    process.exitCode = EXIT_FAIL
  },
)