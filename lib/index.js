/**
 * dsh-session-settings — host half.
 *
 * Owns the per-session configuration truth: the registration registry, the
 * two-layer resolution (registered default -> this session's override), the
 * sparse override store, change notification, reconciliation, and the fenced
 * POST bridge the browser half talks to.
 *
 * Storage, resolution and the fence live in their own modules; this file is the
 * assembly that wires them to Cordis (protocol 3 service surface, protocol 5
 * storage, protocol 1/2 transport).
 */

import {
  SessionSettingsError,
  normalizeRegistration,
  buildSnapshot,
  isJsonValue,
  setValue,
  resetValues,
  unregisteredEntries,
  removeEntries,
  reconcileSessionIds,
  jsonEqual,
  cloneJson,
} from './resolve.js'
import { createStore, assertStorageKey } from './store.js'
import { createTemplateStore } from './templates.js'
import { createBridge } from './bridge.js'

/** Cordis plugin name. */
export const name = 'dsh-session-settings'

/** Service key other plugins inject: ctx.sessionSettings */
const SERVICE_KEY = 'sessionSettings'

/**
 * How often a page-driven reconciliation pass is allowed. Reconciliation is
 * cheap but reads every stored session header, so it runs at mount and then at
 * most this often; the trigger is a bridge request, which means a page being
 * used.
 */
export const RECONCILE_INTERVAL_MS = 30 * 60 * 1000

/**
 * How many records one reconciliation pass may delete before it starts refusing.
 * A partial listing (a backend that cannot see all of its own history) is far
 * more likely than a genuine mass deletion, and a deletion here is permanent.
 */
export const RECONCILE_BULK_THRESHOLD = 5

/**
 * Normalize a workspace path for containment comparison.
 *
 * This mirrors @deepseek-ai/dsh-client-ui-workspace (src/client/tree.ts:645-649)
 * exactly, on purpose: the child list this plugin offers and the workspace tree
 * the sidebar draws must be the same relation, or "the page said there were
 * children" and "the tree shows them nested" would disagree. Only Windows
 * drive/UNC paths get their separators unified (a POSIX backslash is a real
 * filename character), trailing separators go, and nothing else changes:
 * matching stays CASE-SENSITIVE, like workspace identity itself.
 * @param path - a workspace directory as DSH stored it.
 * @returns the comparable form.
 */
export function folderPathOf(path) {
  if (typeof path !== 'string' || path === '') return ''
  const windows = /^[A-Za-z]:[/\\]/.test(path) || path.startsWith('\\\\')
  const unified = windows ? path.replaceAll('\\', '/') : path
  return unified.replace(/\/+$/, '')
}

/**
 * Whether one workspace directory is strictly inside another.
 *
 * Same rule as the official tree (tree.ts:658-670): a separator-bounded prefix
 * test, so "D:/a" is NOT the parent of "D:/ab", and an intermediate directory
 * that was never registered adds no level.
 * @param parentPath - candidate parent workspace directory.
 * @param childPath - candidate child workspace directory.
 */
export function isInsideWorkspace(parentPath, childPath) {
  const root = folderPathOf(parentPath)
  const child = folderPathOf(childPath)
  if (child === '') return false
  return child !== root && child.startsWith(root + '/')
}

/**
 * Normalise a path for IDENTITY comparison — "which workspace does this cwd
 * name" — not for nesting. Windows paths fold case because the platform does;
 * POSIX paths stay case-sensitive because the platform does. Nesting keeps the
 * official case-sensitive rule on purpose (see isInsideWorkspace): there the
 * question is who is whose child, and it must match the sidebar tree exactly.
 * @param path - a workspace directory or a session cwd.
 * @returns the comparable key, or '' when there is nothing to compare.
 */
export function canonicalPathKey(path) {
  const unified = folderPathOf(path)
  if (unified === '') return ''
  const windows = /^[A-Za-z]:\//.test(unified) || unified.startsWith('//')
  return windows ? unified.toLowerCase() : unified
}

/** Compact one-line description of an unknown thrown value. */
function describeError(error) {
  if (error instanceof Error) return error.message === '' ? error.name : error.message
  return String(error)
}

export function apply(ctx) {
  const store = createStore({ ctx })
  const logger = ctx.logger
  /** v2: workspace templates (docs/design-v2-templates.md). */
  const templates = createTemplateStore({ ctx, logger })
  /**
   * Mount time, the boundary between "a new session" and "a resumed one".
   * session/created fires for both (see materializeOnCreate).
   */
  const mountedAt = Date.now()

  /** pluginId -> normalized registration, in registration order. */
  const registrations = new Map()
  const listeners = new Set()

  function profileOf() {
    try {
      const profileContext = ctx.get('profileContext')
      const profileName = profileContext?.name
      return typeof profileName === 'string' && profileName !== '' ? profileName : undefined
    } catch (error) {
      return undefined
    }
  }

  /** Change notification (protocol 3): registered / unregistered / values. */
  function notify(change) {
    for (const listener of [...listeners]) {
      try {
        listener(change)
      } catch (error) {
        logger?.warn?.('[dsh-session-settings] subscriber failed: ' + describeError(error))
      }
    }
  }

  function requireSessionId(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') {
      throw new SessionSettingsError('bad-request', 'sessionId must be a non-empty string')
    }
    // Same rule in both storage modes: a degraded (memory) host must not accept
    // an id that a durable host would refuse, or the rejection would depend on
    // whether storage happened to be available.
    return assertStorageKey(sessionId)
  }

  function requireRegistration(pluginId) {
    const registration = registrations.get(pluginId)
    if (registration === undefined) {
      throw new SessionSettingsError('unknown-plugin', 'pluginId "' + String(pluginId) + '" is not registered with sessionSettings')
    }
    return registration
  }

  function requireItem(registration, itemKey) {
    const item = registration.items.find(candidate => candidate.key === itemKey)
    if (item === undefined) {
      throw new SessionSettingsError('unknown-item', 'itemKey "' + String(itemKey) + '" is not registered by pluginId "' + registration.pluginId + '"')
    }
    return item
  }

  /** Registrations in display order: order ascending, registration order for ties. */
  function orderedRegistrations() {
    return [...registrations.values()].sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
  }

  /** Read one session record and apply the two-layer resolution. */
  function snapshot(sessionId) {
    requireSessionId(sessionId)
    const registrations = orderedRegistrations()
    const stored = store.readValues(sessionId)
    const { overrides, resolved } = buildSnapshot(registrations, stored)
    // Entries nothing declares any more travel with every snapshot: the page
    // can only report and remove what it is told about (protocol v1.2).
    return { sessionId, overrides, resolved, unregistered: unregisteredEntries(registrations, stored) }
  }

  /** Read-modify-write one session's values map through the store. */
  async function writeValues(sessionId, transform) {
    await store.mutate(sessionId, current => {
      const base = current ?? {}
      const next = { ...base, values: transform(base.values ?? {}) }
      if (next.profile === undefined) {
        const profile = profileOf()
        if (profile !== undefined) next.profile = profile
      }
      return next
    })
  }

  /** Per-session writes on the store keep going after reset/delete of a record. */
  const service = {
    /**
     * Register one consumer's declarative items. Host half only, by design:
     * the host must resolve defaults even with no page open.
     * @param registration - see docs/design-v1.md section 4.1.
     * @returns a disposer withdrawing this exact registration.
     */
    register(registration) {
      const normalized = normalizeRegistration(registration)
      const occupant = registrations.get(normalized.pluginId)
      if (occupant !== undefined) {
        const title = typeof occupant.title === 'string' ? occupant.title : occupant.pluginId
        throw new SessionSettingsError('bad-request', 'sessionSettings.register: pluginId "' + normalized.pluginId + '" is already registered by "' + title + '"')
      }
      registrations.set(normalized.pluginId, normalized)
      notify({ kind: 'registered', pluginId: normalized.pluginId })
      return () => {
        if (registrations.get(normalized.pluginId) !== normalized) return
        registrations.delete(normalized.pluginId)
        notify({ kind: 'unregistered', pluginId: normalized.pluginId })
      }
    },
    /** Every live registration, in display order. */
    listRegistrations() {
      return orderedRegistrations()
    },
    /**
     * Fully resolved values of one plugin for one session (protocol 3).
     * @param pluginId - registered plugin.
     * @param sessionId - session key.
     * @returns the resolved map, or undefined when the plugin is not registered.
     */
    get(pluginId, sessionId) {
      requireSessionId(sessionId)
      const registration = registrations.get(pluginId)
      if (registration === undefined) return undefined
      const stored = store.readValues(sessionId)
      return buildSnapshot([registration], stored).resolved[registration.pluginId]
    },
    /**
     * One resolved item value.
     * @param pluginId - registered plugin.
     * @param itemKey - item key within that plugin.
     * @param sessionId - session key.
     * @returns the resolved value, or undefined when plugin or item is unknown.
     */
    getItem(pluginId, itemKey, sessionId) {
      const values = service.get(pluginId, sessionId)
      if (values === undefined) return undefined
      return Object.hasOwn(values, itemKey) ? values[itemKey] : undefined
    },
    /**
     * Write one item (protocol 3). Writing the item's default removes the
     * override instead of storing a copy of the default.
     * @param pluginId - registered plugin.
     * @param itemKey - item key within that plugin.
     * @param sessionId - session key.
     * @param value - the new value.
     */
    async set(pluginId, itemKey, sessionId, value) {
      const registration = requireRegistration(pluginId)
      const item = requireItem(registration, itemKey)
      requireSessionId(sessionId)
      if (!isJsonValue(value)) {
        throw new SessionSettingsError('bad-request', 'value must be a JSON value')
      }
      await writeValues(sessionId, values => setValue(values, pluginId, itemKey, value, item.default))
      notify({ kind: 'values', pluginId, sessionId, itemKey })
    },
    /**
     * Restore defaults at one of three grains (protocol 3).
     * @param pluginId - registered plugin, or undefined to clear the whole session.
     * @param sessionId - session key.
     * @param itemKey - optional single item of pluginId.
     */
    async reset(pluginId, sessionId, itemKey) {
      requireSessionId(sessionId)
      let target
      if (pluginId !== undefined && pluginId !== null) {
        const registration = requireRegistration(pluginId)
        if (itemKey !== undefined && itemKey !== null) requireItem(registration, itemKey)
        target = { pluginId: registration.pluginId, itemKey: itemKey ?? undefined }
      } else if (itemKey !== undefined && itemKey !== null) {
        throw new SessionSettingsError('bad-request', 'reset: itemKey requires pluginId')
      } else {
        target = {}
      }
      await writeValues(sessionId, values => resetValues(values, target))
      notify({ kind: 'values', pluginId: target.pluginId, sessionId, itemKey: target.itemKey })
    },
    /**
     * Drop every override of one session.
     * @param sessionId - session key.
     */
    async resetSession(sessionId) {
      requireSessionId(sessionId)
      await store.drop(sessionId)
      notify({ kind: 'values', sessionId })
    },
    /**
     * Remove stored entries nothing declares any more — a plugin that was
     * uninstalled or renamed, or an item a live plugin dropped (protocol v1.2).
     * Registered items are refused here on purpose: they belong to reset(),
     * which applies the sparse rule against the registered default.
     * @param pluginId - owning plugin, or undefined to remove every such entry.
     * @param sessionId - session key.
     * @param itemKey - optional single item of pluginId.
     * @returns the bridge snapshot plus how many entries were removed.
     */
    async dropUnregistered(pluginId, sessionId, itemKey) {
      requireSessionId(sessionId)
      let targetPlugin
      let targetItem
      if (pluginId !== undefined && pluginId !== null) {
        if (typeof pluginId !== 'string' || pluginId === '') {
          throw new SessionSettingsError('bad-request', 'dropUnregistered: pluginId must be a non-empty string when present')
        }
        const registration = registrations.get(pluginId)
        if (registration !== undefined && itemKey !== undefined && itemKey !== null) {
          const known = registration.items.some(candidate => candidate.key === itemKey)
          if (known) {
            throw new SessionSettingsError('bad-request', 'dropUnregistered: "' + pluginId + '/' + String(itemKey) + '" is registered; use reset to restore its default')
          }
        }
        targetPlugin = pluginId
        targetItem = itemKey ?? undefined
      } else if (itemKey !== undefined && itemKey !== null) {
        throw new SessionSettingsError('bad-request', 'dropUnregistered: itemKey requires pluginId')
      }
      const stored = store.readValues(sessionId)
      const entries = []
      const found = unregisteredEntries(orderedRegistrations(), stored)
      for (const candidate of Object.keys(found)) {
        if (targetPlugin !== undefined && candidate !== targetPlugin) continue
        for (const key of found[candidate]) {
          if (targetItem !== undefined && key !== targetItem) continue
          entries.push({ pluginId: candidate, itemKey: key })
        }
      }
      if (entries.length > 0) {
        await writeValues(sessionId, values => removeEntries(values, entries))
        notify({ kind: 'values', pluginId: targetPlugin, sessionId, itemKey: targetItem })
      }
      return { ...snapshot(sessionId), dropped: entries.length }
    },
    /**
     * Subscribe to change notifications.
     * @param listener - called with { kind, pluginId?, sessionId?, itemKey? }.
     * @returns the unsubscribe function.
     */
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new SessionSettingsError('bad-request', 'subscribe: listener must be a function')
      }
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /**
     * Bridge-shaped snapshot of one session (protocol 2.2-2.4 response body).
     * Not part of the protocol 3 list; it exists so the transport layer never
     * reaches past the service into the store.
     * @param sessionId - session key.
     * @returns { sessionId, overrides, resolved }.
     */
    snapshot(sessionId) {
      return snapshot(sessionId)
    },
    /**
     * Storage capability, so a host-side consumer or test can see that the
     * store is running from memory ("lost on restart") instead of guessing.
     * @returns { durable, backend, reason }.
     */
    storageStatus() {
      return store.status()
    },
  }

  ctx.provide(SERVICE_KEY, service)
  ctx.effect(() => () => store.close(), 'dsh-session-settings: session_settings domain handle')

  // ── Workspace templates (v2) ─────────────────────────────────────────────
  // A template is an initialiser, never a resolve-time layer: it is copied into
  // a session once and the session owns its values from then on. Nothing below
  // touches the two-layer resolution, so every v1 consumer keeps working.

  /** ctx.workspaceRegistry, or undefined in a profile without workspaces. */
  function workspaceRegistry() {
    try {
      const registry = ctx.get('workspaceRegistry')
      return registry !== null && registry !== undefined && typeof registry.list === 'function' ? registry : undefined
    } catch (error) {
      return undefined
    }
  }

  /** Every registered workspace as { workspaceId, title, path }; [] when unavailable. */
  function workspaceList() {
    const registry = workspaceRegistry()
    if (registry === undefined) return []
    try {
      return registry.list().map(workspace => ({
        workspaceId: String(workspace?.id ?? ''),
        title: typeof workspace?.title === 'string' ? workspace.title : '',
        path: typeof workspace?.path === 'string' ? workspace.path : '',
      })).filter(entry => entry.workspaceId !== '' && entry.path !== '')
    } catch (error) {
      logger?.warn?.('[dsh-session-settings] could not list workspaces: ' + describeError(error))
      return []
    }
  }

  /**
   * The workspace this cwd names, or undefined.
   *
   * The exact comparison comes first (that is the normal case: DSH stores both as
   * canonical absolute paths). The fallback exists because the two spellings can
   * still differ — a trailing separator, the other slash direction, or a
   * drive-letter case — and a literal comparison silently dropped the whole
   * template layer to "unknown workspace" for such a session. DSH itself falls
   * back to realpath; that call is asynchronous, which these synchronous callers
   * cannot use, so the comparison is normalised instead (design v2 section 4).
   * Note this is NOT the tree rule: nesting stays case-sensitive, because there
   * it decides who is whose child.
   * @param cwd - the session's working directory.
   */
  function workspaceForCwd(cwd) {
    if (typeof cwd !== 'string' || cwd === '') return undefined
    const registered = workspaceList()
    const exact = registered.find(workspace => workspace.path === cwd)
    if (exact !== undefined) return exact
    const key = canonicalPathKey(cwd)
    if (key === '') return undefined
    return registered.find(workspace => canonicalPathKey(workspace.path) === key)
  }

  /**
   * Every REGISTERED workspace strictly inside `workspace`, by the official
   * tree's rule, annotated with the indent level that tree would draw and the
   * template each one currently starts from.
   *
   * Only registered workspaces can ever appear here: the list comes from
   * ctx.workspaceRegistry and nothing in this function touches the filesystem.
   * A subdirectory that was never added as a workspace has no workspace
   * identity, so it has no default to store and must not be offered one. That
   * is also what the official tree does — its README: "It does not scan for
   * projects".
   *
   * Depth counts REGISTERED intermediate workspaces only, so an unregistered
   * directory between two workspaces adds no level, again like the tree.
   * @param workspace - the parent workspace ({ workspaceId, title, path }).
   * @returns entries sorted by path: parents before their own descendants.
   */
  function descendantsOf(workspace) {
    const inside = []
    for (const candidate of workspaceList()) {
      if (candidate.workspaceId === workspace.workspaceId) continue
      if (!isInsideWorkspace(workspace.path, candidate.path)) continue
      inside.push(candidate)
    }
    let pointers
    try {
      pointers = templates.defaultEntries()
    } catch (error) {
      // A closed template domain must not turn "which workspaces are below me"
      // into an error: the rows still exist, only their current default is unknown.
      pointers = new Map()
    }
    const entries = inside.map(candidate => {
      let depth = 1
      for (const other of inside) {
        if (other.workspaceId === candidate.workspaceId) continue
        if (isInsideWorkspace(other.path, candidate.path)) depth += 1
      }
      const pointer = pointers.get(candidate.workspaceId)
      return {
        workspaceId: candidate.workspaceId,
        title: candidate.title,
        path: candidate.path,
        depth,
        defaultTemplateId: pointer === undefined ? null : pointer.templateId,
        defaultTemplateName: pointer === undefined ? null : pointer.name,
      }
    })
    // Segment-wise, not plain string order: "D:/a-old" sorts before "D:/a/deep"
    // in string order ('-' < '/'), which would print a grandchild AFTER a sibling
    // and indent it under the wrong parent. Comparing whole segments keeps every
    // workspace directly after the directory it lives in.
    const segments = path => folderPathOf(path).split('/')
    entries.sort((left, right) => {
      const a = segments(left.path)
      const b = segments(right.path)
      const shared = Math.min(a.length, b.length)
      for (let index = 0; index < shared; index += 1) {
        if (a[index] === b[index]) continue
        return a[index] < b[index] ? -1 : 1
      }
      return a.length - b.length
    })
    return entries
  }

  /**
   * Validate the caller's optional "write these too" workspace ids (protocol
   * v1.4). Every id must be a registered workspace INSIDE the caller's own, so a
   * request can never move a default on a workspace the page was not offered.
   * The caller's own id is accepted and dropped: it is always written anyway.
   * @param workspace - the session's workspace.
   * @param raw - the request field, already known to be undefined or an array.
   * @returns the ids to write in addition, de-duplicated, in request order.
   */
  function normalizeExtraTargets(workspace, raw) {
    const out = []
    const seen = new Set()
    for (const entry of raw) {
      if (typeof entry !== 'string' || entry === '') {
        throw new SessionSettingsError('bad-request', 'workspaceIds must contain non-empty workspace id strings')
      }
      if (entry === workspace.workspaceId || seen.has(entry)) continue
      const registered = workspaceList().find(candidate => candidate.workspaceId === entry)
      if (registered === undefined) {
        throw new SessionSettingsError('bad-request', 'workspace "' + entry + '" is not registered')
      }
      if (!isInsideWorkspace(workspace.path, registered.path)) {
        throw new SessionSettingsError('bad-request', 'workspace "' + entry + '" is not inside "' + workspace.title + '"')
      }
      seen.add(entry)
      out.push(entry)
    }
    return out
  }

  /** A session's cwd, read synchronously from whichever store is mounted. */
  function cwdOf(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    try {
      const sessions = ctx.get('sessions')
      const session = sessions !== null && sessions !== undefined && typeof sessions.get === 'function' ? sessions.get(sessionId) : undefined
      const cwd = session?.header?.cwd
      if (typeof cwd === 'string' && cwd !== '') return cwd
    } catch (error) { /* rosterless profile: no session store */ }
    try {
      const agents = ctx.get('agents')
      const live = agents !== null && agents !== undefined && typeof agents.get === 'function' ? agents.get(sessionId) : undefined
      const cwd = live?.session?.header?.cwd
      if (typeof cwd === 'string' && cwd !== '') return cwd
    } catch (error) { /* no agents service */ }
    return undefined
  }

  /**
   * Copy one template into one session, REPLACING that session's values.
   *
   * Sparse on purpose: an item equal to the plugin default is not stored, exactly
   * like a manual write through setValue(), so copying a template cannot quietly
   * pin a default that the owning plugin later changes.
   * @param record - the template record.
   * @param sessionId - target session.
   * @returns the values map that was written.
   */
  async function materializeTemplate(record, sessionId) {
    const values = {}
    for (const registration of orderedRegistrations()) {
      const group = record?.values?.[registration.pluginId]
      if (group === null || group === undefined || typeof group !== 'object' || Array.isArray(group)) continue
      const kept = {}
      for (const item of registration.items) {
        if (!Object.hasOwn(group, item.key) || group[item.key] === undefined) continue
        if (jsonEqual(group[item.key], item.default)) continue
        kept[item.key] = cloneJson(group[item.key])
      }
      if (Object.keys(kept).length > 0) values[registration.pluginId] = kept
    }
    await store.mutate(sessionId, base => ({ ...base, values }))
    return values
  }

  /** The full resolved values of one session: what 'save as template' snapshots. */
  function captureValues(sessionId) {
    const { resolved } = buildSnapshot(orderedRegistrations(), store.readValues(sessionId))
    return resolved
  }

  /** The v2 service surface. Consumers of sessionSettings never touch it. */
  const templateService = {
    /** Storage capability of the template domain. */
    status() { return templates.status() },
    /** Every template, name-sorted, with size and workspace pointers. */
    list() { return templates.list() },
    /** One template in full, or undefined. */
    get(templateId) { return templates.get(templateId) },
    /** Every registered workspace (host truth, not the client's copy). */
    workspaces() { return workspaceList() },
    /**
     * The session's workspace plus every registered workspace inside it
     * (protocol v1.4). The page needs the second half to offer "apply this
     * default to the workspaces below this one too"; nothing here reads the
     * filesystem, so a directory that was never added as a workspace can never
     * appear and can never be given a default it has nowhere to store.
     * @param sessionId - session key.
     * @returns { workspace, descendants, storage } with workspace null when the
     *   session's cwd owns no registered workspace.
     */
    workspacesOf(sessionId) {
      requireSessionId(sessionId)
      const storage = templates.status()
      const workspace = workspaceForCwd(cwdOf(sessionId))
      if (workspace === undefined) return { workspace: null, descendants: [], storage }
      return {
        workspace: templateService.workspaceOf(sessionId) ?? null,
        descendants: descendantsOf(workspace),
        storage,
      }
    },
    /**
     * The workspace a session belongs to, plus that workspace's default template.
     * Undefined when the profile has no workspaces or the cwd owns none.
     */
    workspaceOf(sessionId) {
      const workspace = workspaceForCwd(cwdOf(sessionId))
      if (workspace === undefined) return undefined
      const record = templates.defaultOf(workspace.workspaceId)
      return {
        workspaceId: workspace.workspaceId,
        title: workspace.title,
        path: workspace.path,
        defaultTemplateId: record === undefined ? null : record.templateId,
        defaultTemplateName: record === undefined ? null : record.name,
      }
    },
    /**
     * Save one session's values as a template: create when templateId is absent,
     * otherwise replace that template's content. A sessionId-less call renames.
     * @param options - { sessionId?, templateId?, name? }.
     * @returns the stored template record.
     */
    async save(options) {
      const request = options ?? {}
      const hasTemplate = typeof request.templateId === 'string' && request.templateId !== ''
      const hasSession = typeof request.sessionId === 'string' && request.sessionId !== ''
      if (!hasTemplate) {
        if (!hasSession) throw new SessionSettingsError('bad-request', 'save: sessionId is required when creating a template')
        requireSessionId(request.sessionId)
        return templates.create({ name: request.name, values: captureValues(request.sessionId) })
      }
      if (!hasSession) return templates.replace(request.templateId, { name: request.name })
      requireSessionId(request.sessionId)
      return templates.replace(request.templateId, { name: request.name, values: captureValues(request.sessionId) })
    },
    /** Delete a template and every workspace pointer that named it. */
    async remove(templateId) {
      return templates.remove(templateId)
    },
    /**
     * Copy a template into a session, replacing that session's values.
     * @param templateId - source template.
     * @param sessionId - target session.
     * @returns { templateId, name, sessionId, itemCount }.
     */
    async apply(templateId, sessionId) {
      requireSessionId(sessionId)
      const record = templates.get(templateId)
      if (record === undefined) {
        throw new SessionSettingsError('bad-request', 'template "' + String(templateId) + '" does not exist')
      }
      const values = await materializeTemplate(record, sessionId)
      notify({ kind: 'values', sessionId })
      let itemCount = 0
      for (const pluginId of Object.keys(values)) itemCount += Object.keys(values[pluginId]).length
      return { templateId: record.templateId, name: record.name, sessionId, itemCount }
    },
    /**
     * Point a workspace at a template, or clear the pointer with null.
     *
     * With `extraWorkspaceIds` (protocol v1.4) the same pointer is also written
     * for each listed workspace inside this one. They are written one at a time,
     * because the storage layer has no transaction across records: a failure is
     * REPORTED per workspace rather than hidden behind a promise of atomicity.
     *
     * Clearing never cascades — an explicit null writes one workspace only, and
     * asking it to clear several is a bad request, not a mass deletion.
     * @param workspaceId - the session's own workspace.
     * @param templateId - the template, or null to clear.
     * @param extraWorkspaceIds - optional ids from workspacesOf(); each must be
     *   registered and strictly inside workspaceId.
     * @returns { workspaceId, templateId, updated, failed }.
     */
    async setDefault(workspaceId, templateId, extraWorkspaceIds) {
      const current = workspaceList().find(candidate => candidate.workspaceId === workspaceId)
      if (current === undefined) {
        throw new SessionSettingsError('bad-request', 'workspace "' + String(workspaceId) + '" is not registered')
      }
      const clearing = templateId === null || templateId === undefined
      const extras = extraWorkspaceIds === undefined || extraWorkspaceIds === null
        ? []
        : normalizeExtraTargets(current, extraWorkspaceIds)
      if (clearing && extras.length > 0) {
        throw new SessionSettingsError('bad-request', 'clearing a workspace default never cascades; clear one workspace at a time')
      }
      if (!clearing) {
        if (!templates.isDurable()) {
          throw new SessionSettingsError('storage-unavailable', 'the workspace template store is unavailable, so a default cannot be set')
        }
        // Checked once, before any write: an unknown template must fail the whole
        // call, never leave three workspaces pointing at something that vanished.
        if (templates.get(templateId) === undefined) {
          throw new SessionSettingsError('bad-request', 'template "' + String(templateId) + '" does not exist')
        }
      }
      const updated = []
      const failed = []
      for (const id of [workspaceId, ...extras]) {
        try {
          await templates.setDefault(id, clearing ? null : templateId)
          updated.push(id)
        } catch (error) {
          failed.push({
            workspaceId: id,
            code: error instanceof SessionSettingsError ? error.code : 'internal',
            message: describeError(error),
          })
        }
      }
      return { workspaceId, templateId: clearing ? null : templateId, updated, failed }
    },
  }

  ctx.provide('sessionTemplates', templateService)
  ctx.effect(() => () => templates.close(), 'dsh-session-settings: session_templates domain handle')

  /**
   * Whether this session was created after the plugin mounted.
   *
   * A resume of an older session is not an initialisation: it must never be
   * materialised over. A header without a usable timestamp cannot be proven
   * old, so it counts as new — the only cost is an implicit copy nobody asked
   * for, never a lost setting.
   * @param session - the session passed to session/created.
   * @returns true when the session is genuinely new.
   */
  function isFreshSession(session) {
    const createdAt = session?.header?.createdAt
    const parsed = typeof createdAt === 'number'
      ? createdAt
      : typeof createdAt === 'string' ? Date.parse(createdAt) : Number.NaN
    if (!Number.isFinite(parsed)) return true
    return parsed >= mountedAt
  }

  /** Whether the session already carries at least one stored plugin value. */
  function hasStoredValues(sessionId) {
    const stored = store.readValues(sessionId)
    for (const pluginId of Object.keys(stored)) {
      const group = stored[pluginId]
      if (group === null || group === undefined || typeof group !== 'object' || Array.isArray(group)) continue
      if (Object.keys(group).length > 0) return true
    }
    return false
  }

  /**
   * Copy the workspace's default template into a brand-new session.
   *
   * This runs inside session/created, a SYNCHRONOUS hook whose throw vetoes the
   * creation of the session itself, so it swallows everything. It also never
   * awaits: the copy is fire-and-forget and a failure only costs the session its
   * starting values, never its existence.
   * @param session - the freshly created session.
   */
  function materializeOnCreate(session) {
    try {
      const sessionId = session?.id
      const workspace = workspaceForCwd(session?.header?.cwd)
      if (typeof sessionId !== 'string' || sessionId === '' || workspace === undefined) return
      if (!templates.isDurable()) return
      // A RESUMED session also dispatches session/created: dsh-agent-loop calls
      // sessions.enter() + sessions.announce() on the resume path too, and
      // announce() is what fires this event. Copying a template into such a
      // session would overwrite settings the user chose weeks ago, so only a
      // session created after this plugin mounted is eligible.
      if (!isFreshSession(session)) return
      // Belt and braces: whatever the header claims, a session that already
      // carries a stored value is never overwritten by an implicit copy.
      if (hasStoredValues(sessionId)) return
      const record = templates.defaultOf(workspace.workspaceId)
      if (record === undefined) return
      void materializeTemplate(record, sessionId).then(
        () => { logger?.info?.('[dsh-session-settings] template "' + record.name + '" copied into session ' + sessionId) },
        error => { logger?.warn?.('[dsh-session-settings] could not copy template "' + record.name + '" into session ' + sessionId + ': ' + describeError(error)) },
      )
    } catch (error) {
      logger?.warn?.('[dsh-session-settings] template materialisation hook failed: ' + describeError(error))
    }
  }

  // A minimal host (and the test harness) may have no event bus at all: that just
  // means nothing is materialised, never an error at mount.
  if (typeof ctx.on === 'function') ctx.on('session/created', materializeOnCreate)

  // ── Bridge ───────────────────────────────────────────────────────────────
  // read per request from the live service value; a replaced trust list takes
  // effect without a plugin restart.
  const bridge = createBridge({
    service,
    templates: templateService,
    storageStatus: () => store.status(),
    listener: () => {
      // What the fence needs from the listener itself: its bind literal (a
      // browser dialing that address sends it as Host; accepting it grants
      // nothing, Origin and cross-site checks still run) and its protocol, so a
      // Host spelling the scheme's default port still normalizes. Read fresh per
      // request: the route can outlive a listener restart. A listener that cannot
      // answer degrades to "nothing extra is accepted", never to a 500.
      try {
        const server = ctx.get('webServer')
        if (server === null || server === undefined) return {}
        return {
          host: typeof server.host === 'string' && server.host !== '' ? server.host : undefined,
          protocol: server.protocol === 'https:' ? 'https:' : 'http:',
        }
      } catch (error) {
        logger?.warn?.('[dsh-session-settings] could not read the listener facts for the fence: ' + describeError(error))
        return {}
      }
    },
    trustedHosts: () => {
      // DSH 0.2.1 removed the webRuntime service; the invocation's
      // --trusted-host authorities now live on webStartup (the connection row
      // reads the same place). Read fresh per request; webRuntime stays as the
      // 0.2.0 fallback so one build serves both hosts.
      const startup = ctx.get('webStartup')
      if (startup !== null && startup !== undefined && Array.isArray(startup.trustedHosts)) {
        return startup.trustedHosts
      }
      const runtime = ctx.get('webRuntime')
      return runtime !== null && runtime !== undefined && Array.isArray(runtime.trustedHosts)
        ? runtime.trustedHosts
        : []
    },
    onActivity: () => { reconcileIfDue() },
    logger,
  })

  ctx.inject(['webServer'], webCtx => {
    webCtx.effect(() => bridge.register(webCtx), 'dsh-session-settings: ' + bridge.API_PREFIX + ' route')
  })

  // ── Storage attach ───────────────────────────────────────────────────────
  // storageDomain mounts after the storage backends activate, so it may appear
  // after this plugin does. Until then (and forever, if it never arrives) the
  // store serves from memory and storageStatus() reports why.
  ctx.inject(['storageDomain'], storageCtx => {
    void store.attach(storageCtx.get('storageDomain'))
    void templates.attach(storageCtx.get('storageDomain'))
  })

  // ── Reconciliation ───────────────────────────────────────────────────────
  // Never session/disposed: that fires on every session switch, and it must not
  // be allowed to delete data. Reconciliation diffs sessionPersistence.list()
  // against the domain's keys, at mount and then at a low frequency. Archived
  // sessions are still listed, so their settings survive.
  let lastReconcileAt = 0
  let reconcileInFlight = null
  let reconcileAssembled = false
  let lastReconcileWarnAt = 0

  /**
   * A skipped pass must be answerable from the host log: "why was this record
   * never reclaimed?". Throttled to one line per reconcile interval so a busy
   * page cannot flood the log.
   * @param reason - why the pass did not run.
   */
  function warnReconcileDisabled(reason) {
    const nowMs = Date.now()
    if (nowMs - lastReconcileWarnAt < RECONCILE_INTERVAL_MS) return
    lastReconcileWarnAt = nowMs
    logger?.warn?.('[dsh-session-settings] reconciliation skipped: ' + reason + '; records of deleted sessions are not reclaimed until it runs')
  }

  const reconcileNow = () => {
    const persistence = ctx.get('sessionPersistence')
    if (persistence === null || persistence === undefined || typeof persistence.list !== 'function') {
      reconcileAssembled = false
      warnReconcileDisabled('sessionPersistence is not available')
      return Promise.resolve({ skipped: 'sessionPersistence is not available' })
    }
    if (!store.isDurable()) {
      warnReconcileDisabled('storage is running in memory (storageDomain is unavailable)')
      return Promise.resolve({ skipped: 'storage is running from memory' })
    }
    if (reconcileInFlight !== null) return reconcileInFlight
    reconcileInFlight = (async () => {
      try {
        const snapshots = await persistence.list()
        if (!Array.isArray(snapshots)) {
          warnReconcileDisabled('sessionPersistence.list() did not return an array')
          return { skipped: 'listing is not an array' }
        }
        const existing = []
        for (const entry of snapshots) {
          const id = entry?.header?.id
          if (typeof id === 'string' && id !== '') existing.push(id)
        }
        const stored = store.listSessionIds()
        const durable = store.durableSessionIds()
        const durableSet = new Set(durable)
        const { stale } = reconcileSessionIds(existing, stored)
        // A deletion here cannot be undone, so a pass that would take the whole
        // durable history (a listing that saw no session at all, or a backend
        // that cannot see its own old records) is refused and retried later.
        // Pending memory copies are exempt: reclaiming those loses nothing that
        // could have survived a restart anyway.
        const staleDurable = stale.filter(id => durableSet.has(id))
        const wouldEraseHistory = staleDurable.length >= 2 && staleDurable.length === durable.length
        if (staleDurable.length > RECONCILE_BULK_THRESHOLD || wouldEraseHistory) {
          logger?.warn?.('[dsh-session-settings] reconciliation refused: ' + String(staleDurable.length) + ' of '
            + String(durable.length) + ' durable record(s) look stale at once; nothing was deleted'
            + ' (a later pass may retry; clear <DSH_HOME>/storages/session_settings/ by hand if they really are stale)')
          return { skipped: 'bulk deletion refused', stale: staleDurable.length, kept: durable.length }
        }
        for (const id of stale) await store.drop(id)
        if (stale.length > 0) {
          logger?.info?.('[dsh-session-settings] reconciliation removed ' + String(stale.length)
            + ' record(s) of deleted session(s): ' + stale.slice(0, 20).join(', ')
            + (stale.length > 20 ? ', …' : ''))
        }
        return { existing: existing.length, removed: stale.length }
      } catch (error) {
        logger?.warn?.('[dsh-session-settings] reconciliation failed: ' + describeError(error))
        return { error: describeError(error) }
      } finally {
        // Throttle every outcome, not just success: a refused or failed pass must
        // not re-list every session on every page request.
        lastReconcileAt = Date.now()
        reconcileInFlight = null
      }
    })()
    return reconcileInFlight
  }
  function reconcileIfDue() {
    if (reconcileInFlight !== null) return
    if (Date.now() - lastReconcileAt < RECONCILE_INTERVAL_MS) return
    void reconcileNow()
  }

  ctx.inject(['storageDomain', 'sessionPersistence'], reconcileCtx => {
    reconcileAssembled = true
    logger?.info?.('[dsh-session-settings] reconciliation assembled (sessionPersistence + storageDomain)')
    void store.attach(reconcileCtx.get('storageDomain')).then(() => reconcileNow())
  })

  // The inject above simply never fires when sessionPersistence is absent, which
  // used to leave no trace at all. Once the loader has settled, say so loudly
  // instead: an absent service is a fact about this deployment, not a timing
  // accident, and it is the answer to "why was this record never reclaimed?".
  if (typeof ctx.loader?.await === 'function') {
    const loader = ctx.loader
    void Promise.resolve()
      .then(() => loader.await())
      .then(() => {
        if (reconcileAssembled) return
        warnReconcileDisabled('reconciliation was not assembled at mount because sessionPersistence is not mounted')
      }, error => {
        logger?.warn?.('[dsh-session-settings] could not tell whether reconciliation was assembled: ' + describeError(error))
      })
  }

  logger?.info?.('[dsh-session-settings] host half mounted')
}
