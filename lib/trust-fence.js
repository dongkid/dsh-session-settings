/**
 * Browser-trust fence for the /session-settings/api route.
 *
 * Equivalent to the /api gateway's fence (@deepseek-ai/dsh-client-connection
 * src/api-request-trust.ts + src/loopback-hostname.ts, which the package does
 * not export), plus one deliberate addition: the desktop shell's application
 * origin (dsh-app://app), which no http(s) authority can express.
 *
 * This is a DNS-rebinding / cross-site defense, not authentication: a Host that
 * is loopback, the deployment's own bind address, or a configured trusted
 * authority passes; cross-site browser markers and foreign origins refuse.
 * @module dsh-session-settings/trust-fence
 */

/** Origin of the Electron desktop shell's application page (dsh-app: scheme). */
export const SHELL_APP_ORIGIN = 'dsh-app://app'

/** One header value, or undefined when absent / repeated. */
function header(headers, name) {
  if (headers === null || headers === undefined) return undefined
  const value = typeof headers.get === 'function' ? headers.get(name) : headers[name]
  return typeof value === 'string' ? value : undefined
}

/**
 * Normalized URL of a bare authority (hostname lowercased, default port
 * stripped, IPv6 bracketed), or undefined when unparsable.
 * @param authority - `host` or `host:port` text.
 * @param scheme - special scheme to parse under; its default port is stripped.
 */
function parseAuthority(authority, scheme) {
  const protocol = scheme === 'https:' ? 'https:' : 'http:'
  try {
    return new URL(protocol + '//' + authority)
  } catch (error) {
    return undefined
  }
}

/**
 * Whether a hostname names the local loopback authority.
 * @param hostname - normalized hostname.
 * @returns true for localhost, [::1] and 127.0.0.0/8 literals.
 */
export function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
}

/**
 * Canonical authority form: `hostname`, or `hostname:port` when a port was
 * written. The port is read from URL parses under both special schemes (their
 * default ports differ, so `:80` and `:443` still count as explicit), never
 * from the raw string.
 */
function canonicalAuthority(entry, entryUrl) {
  const other = entryUrl.protocol === 'http:' ? 'https:' : 'http:'
  const port = entryUrl.port !== '' ? entryUrl.port : new URL(other + '//' + entry).port
  return port === '' ? entryUrl.hostname : entryUrl.hostname + ':' + port
}

/**
 * Whether the request authority matches a trustedHosts entry: an entry with an
 * explicit port matches that exact authority, a port-less entry matches the
 * hostname on any port. Both sides compare through URL normalization, so case
 * and a redundant scheme-default port never decide trust.
 */
function isTrustedAuthority(hostUrl, trustedHosts, protocol) {
  return trustedHosts.some(entry => {
    const entryUrl = parseAuthority(entry, protocol)
    if (entryUrl === undefined) return false
    return canonicalAuthority(entry, entryUrl) === entryUrl.hostname
      ? entryUrl.hostname === hostUrl.hostname
      : entryUrl.host === hostUrl.host
  })
}

/**
 * Whether a parsed authority names the deployment's own bind address. A browser
 * dialing that literal sends it as Host, and accepting it grants nothing
 * further: it is no rebinding target, the Origin and cross-site checks still
 * apply, and it stays outside trustedHosts. Matching ignores the port, like a
 * port-less entry, and any `%zone` id (an interface selector, not address text).
 */
function isBindAddressAuthority(hostUrl, bindHost) {
  if (typeof bindHost !== 'string' || bindHost === '') return false
  const zoneAt = bindHost.indexOf('%')
  const address = zoneAt === -1 ? bindHost : bindHost.slice(0, zoneAt)
  const bindUrl = parseAuthority(address.includes(':') ? '[' + address + ']' : address)
  return bindUrl !== undefined && bindUrl.hostname === hostUrl.hostname
}

/**
 * Whether an attached Origin names this very listener. Only http(s) can: the
 * opaque `null` of a sandboxed frame parses to no host, and every other scheme
 * (file:, ftp:) fails here rather than matching by hostname alone.
 * @param origin - verbatim Origin header value.
 * @param host - verbatim Host header value already accepted by the Host fence.
 */
function isSameAuthorityOrigin(origin, host) {
  let originUrl
  try {
    originUrl = new URL(origin)
  } catch (error) {
    return false
  }
  const scheme = originUrl.protocol === 'https:'
    ? 'https:'
    : originUrl.protocol === 'http:' ? 'http:' : undefined
  if (scheme === undefined) return false
  const hostUrl = parseAuthority(host, scheme)
  return hostUrl !== undefined && originUrl.host === hostUrl.host
}

/**
 * Decide whether one request may reach the plugin route.
 * @param request - node HTTP request facts (headers).
 * @param trustedHosts - non-loopback authorities this deployment serves. Read
 *   fresh per request from ctx.webStartup.trustedHosts (0.2.1+); the removed
 *   ctx.webRuntime carried the same list on 0.2.0 and remains a fallback.
 * @param bindHost - the listener's own bind IP literal, accepted on any port
 *   independently of trustedHosts (the official rule).
 * @param protocol - listener protocol, so a Host spelling the scheme's default
 *   port still normalizes; HTTP when unknown.
 * @returns true when the Host is ours and any attached browser markers are
 *   same-origin.
 */
export function isTrustedApiRequest(request, trustedHosts, bindHost, protocol) {
  const headers = request?.headers
  const listenerProtocol = protocol === 'https:' ? 'https:' : 'http:'
  const host = header(headers, 'host')
  if (host === undefined) return false
  const hostUrl = parseAuthority(host, listenerProtocol)
  if (hostUrl === undefined) return false
  const hosts = Array.isArray(trustedHosts) ? trustedHosts : []
  if (!isLoopbackHostname(hostUrl.hostname)
    && !isTrustedAuthority(hostUrl, hosts, listenerProtocol)
    && !isBindAddressAuthority(hostUrl, bindHost)) return false
  // Cross-site fence: modern browsers label the initiator relationship on every
  // fetch, and an explicit cross-site marker is refused regardless of Origin.
  if (header(headers, 'sec-fetch-site') === 'cross-site') return false
  // Origin fence: when a browser attaches an Origin it must be this listener's
  // own authority. Absent Origin is fine - the Host fence above already bound
  // the request.
  const origin = header(headers, 'origin')
  if (origin === undefined) return true
  if (origin === SHELL_APP_ORIGIN) return true
  return isSameAuthorityOrigin(origin, host)
}
