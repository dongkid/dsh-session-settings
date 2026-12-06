/**
 * dsh-session-settings — the workspace template store.
 *
 * A template is a named, editable set of plugin values. It is NEVER read at
 * resolve time: a template is a starting point that gets COPIED into a session
 * once, and from then on the session owns its own values. Editing a template
 * therefore cannot change any session that already copied it — that property is
 * the whole point of the feature, not an accident (docs/design-v2-templates.md).
 *
 * Templates live in their own storage domain so a rollback is `delete the
 * directory` and the v1 session records are not touched. Unlike the session
 * store, this one refuses to work at all when the domain is unavailable: a
 * template is a long-lived asset, and a silent in-memory fallback would lose it.
 * @module dsh-session-settings/templates
 */

import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'

import { SessionSettingsError, sanitizeOverrides, cloneJson } from './resolve.js'

/** Domain name (protocol 5). */
export const DOMAIN_NAME = 'session_templates'
/** Table holding one record per template. */
export const TEMPLATE_TABLE = 'templates'
/** Table holding one record per workspace that points at a template. */
export const WORKSPACE_TABLE = 'workspace_defaults'
/** Domain version (protocol 5). */
export const DOMAIN_VERSION = 1

/** Per-record layout: a key must be path safe (dsh-storage-json). */
export const PER_RECORD_KEY_RE = /^[a-zA-Z0-9_-]+$/

/** Upper bound on a template name, so a pasted blob cannot become a file name. */
export const MAX_NAME_LENGTH = 80

/**
 * One template (protocol 5 durable shape). `values` is a full snapshot of what
 * the source session resolved to, including items that equalled their default:
 * the template is self-describing and does not inherit future default changes.
 */
export const templateRecordSchema = z.object({
  templateId: z.string().min(1),
  name: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number(),
  values: z.record(z.string(), z.record(z.string(), z.unknown())),
})

/** One workspace's default template pointer. Absent = no default (v1 behaviour). */
export const workspaceDefaultSchema = z.object({
  workspaceId: z.string().min(1),
  templateId: z.string().min(1),
  updatedAt: z.number(),
})

/** The domain declaration, checked by the official helpers at module load. */
export const domainSpec = defineDomain({
  name: DOMAIN_NAME,
  version: DOMAIN_VERSION,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  tables: {
    [TEMPLATE_TABLE]: domainTable(templateRecordSchema),
    [WORKSPACE_TABLE]: domainTable(workspaceDefaultSchema),
  },
})

/** Compact one-line description of an unknown thrown value. */
function describeError(error) {
  if (error === null || error === undefined) return String(error)
  if (error instanceof Error) return error.message === '' ? error.name : error.message
  return String(error)
}

/** Refuse a key the per-record layout cannot store. */
export function assertStorageKey(key) {
  if (typeof key !== 'string' || !PER_RECORD_KEY_RE.test(key)) {
    throw new SessionSettingsError('bad-request', 'key "' + String(key) + '" cannot address a per-record storage document (must match ' + PER_RECORD_KEY_RE.source + ')')
  }
  return key
}

/** How many declared items a values map carries. */
function countItems(values) {
  let total = 0
  for (const pluginId of Object.keys(values ?? {})) {
    const group = values[pluginId]
    if (group !== null && typeof group === 'object' && !Array.isArray(group)) total += Object.keys(group).length
  }
  return total
}

/**
 * Build the template store over ctx.storageDomain.
 * @param options - ctx (for profile/diagnostics) and logger.
 * @returns the store surface used by the host half.
 */
export function createTemplateStore({ ctx, logger } = {}) {
  let domain = null
  let templates = null
  let defaults = null
  let attaching = null
  let reason = 'storageDomain service is not available'
  /** One promise chain: template writes are rare, and ordering them beats racing. */
  let chain = Promise.resolve()

  const now = () => Date.now()

  /** Whether the durable side is open. */
  function isDurable() {
    return templates !== null && defaults !== null
  }

  /** Current capability, surfaced through the bridge so the page can hide the block. */
  function status() {
    return {
      available: isDurable(),
      backend: isDurable() ? 'storageDomain' : 'unavailable',
      reason: isDurable() ? null : reason,
    }
  }

  /** Template operations require durable storage; there is no memory fallback. */
  function requireDurable() {
    if (isDurable()) return
    throw new SessionSettingsError('storage-unavailable',
      'the workspace template store is unavailable, so templates cannot be read or written (' + String(reason ?? 'no reason reported') + ')')
  }

  /** Run one task after every earlier task has settled; a failure never poisons the chain. */
  function enqueue(task) {
    const run = chain.then(task, task)
    chain = run.then(() => {}, () => {})
    return run
  }

  /** Every stored template, name-sorted, annotated with its size and its workspace pointers. */
  function list() {
    requireDurable()
    const pointers = new Map()
    for (const key of [...defaults.keys()]) {
      const record = defaults.get(key)
      if (record === undefined) continue
      const owners = pointers.get(record.templateId) ?? []
      owners.push(key)
      pointers.set(record.templateId, owners)
    }
    const out = []
    for (const key of [...templates.keys()]) {
      const record = templates.get(key)
      if (record === undefined) continue
      out.push({
        templateId: record.templateId,
        name: record.name,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        itemCount: countItems(record.values),
        usedByWorkspaces: pointers.get(record.templateId) ?? [],
      })
    }
    return out.sort((left, right) => String(left.name).localeCompare(String(right.name)))
  }

  /** One template in full, or undefined when unknown. */
  function get(templateId) {
    if (!isDurable() || typeof templateId !== 'string' || templateId === '') return undefined
    const record = templates.get(templateId)
    return record === undefined ? undefined : cloneJson(record)
  }

  /** The template a workspace starts new sessions from, or undefined (v1 behaviour). */
  function defaultOf(workspaceId) {
    if (!isDurable() || typeof workspaceId !== 'string' || workspaceId === '') return undefined
    const pointer = defaults.get(workspaceId)
    if (pointer === undefined) return undefined
    const record = templates.get(pointer.templateId)
    return record === undefined ? undefined : cloneJson(record)
  }

  /**
   * Every workspace pointer, with the template's CURRENT name, keyed by
   * workspaceId. One pass for a whole subtree, so listing descendants does not
   * cost one lookup per row. Empty when the domain is closed: the caller only
   * uses this to annotate rows it can already see.
   * @returns {Map<string, { templateId: string, name: string | null }>}
   */
  function defaultEntries() {
    const out = new Map()
    if (!isDurable()) return out
    for (const key of [...defaults.keys()]) {
      const pointer = defaults.get(key)
      if (pointer === undefined) continue
      const record = templates.get(pointer.templateId)
      out.set(key, {
        templateId: pointer.templateId,
        name: record === undefined ? null : record.name,
      })
    }
    return out
  }

  /** Validate and trim a name the caller supplied. */
  function normalizeName(raw) {
    if (typeof raw !== 'string') throw new SessionSettingsError('bad-request', 'template name must be a string')
    const name = raw.trim()
    if (name === '') throw new SessionSettingsError('bad-request', 'template name must not be empty')
    if (name.length > MAX_NAME_LENGTH) {
      throw new SessionSettingsError('bad-request', 'template name must be at most ' + String(MAX_NAME_LENGTH) + ' characters')
    }
    return name
  }

  /** Whether another template already owns this name. */
  function nameTaken(name, exceptId) {
    for (const key of [...templates.keys()]) {
      if (key === exceptId) continue
      const record = templates.get(key)
      if (record !== undefined && record.name === name) return true
    }
    return false
  }

  /**
   * A free name: the desired one, else `desired (2)`, `desired (3)`, … The caller
   * gets the final name back, so a silently adjusted name is never a surprise.
   */
  function uniqueName(desired, exceptId) {
    if (!nameTaken(desired, exceptId)) return desired
    for (let n = 2; n < 1000; n += 1) {
      const candidate = desired + ' (' + String(n) + ')'
      if (!nameTaken(candidate, exceptId)) return candidate
    }
    return desired + ' (' + String(now()) + ')'
  }

  /** Create one template from a full values snapshot. */
  async function create({ name, values }) {
    requireDurable()
    const desired = normalizeName(name)
    const clean = sanitizeOverrides(values)
    return enqueue(async () => {
      const templateId = 'tpl-' + randomUUID().replace(/-/g, '')
      const stamp = now()
      const record = { templateId, name: uniqueName(desired), createdAt: stamp, updatedAt: stamp, values: clean }
      await templates.put(templateId, record)
      logger?.info?.('[dsh-session-settings] template "' + record.name + '" created (' + String(countItems(clean)) + ' item(s))')
      return cloneJson(record)
    })
  }

  /**
   * Replace a template's content and/or name. `values` undefined keeps the
   * current content, which is what a pure rename passes.
   */
  async function replace(templateId, { name, values } = {}) {
    requireDurable()
    assertStorageKey(templateId)
    return enqueue(async () => {
      const current = templates.get(templateId)
      if (current === undefined) throw new SessionSettingsError('bad-request', 'template "' + templateId + '" does not exist')
      const nextName = name === undefined || name === null ? current.name : uniqueName(normalizeName(name), templateId)
      const nextValues = values === undefined ? current.values : sanitizeOverrides(values)
      const next = { ...current, name: nextName, updatedAt: now(), values: nextValues }
      await templates.put(templateId, next)
      return cloneJson(next)
    })
  }

  /** Delete a template and every workspace pointer that named it. */
  async function remove(templateId) {
    requireDurable()
    assertStorageKey(templateId)
    return enqueue(async () => {
      const removed = await templates.delete(templateId)
      let cleared = 0
      for (const key of [...defaults.keys()]) {
        const record = defaults.get(key)
        if (record === undefined || record.templateId !== templateId) continue
        await defaults.delete(key)
        cleared += 1
      }
      return { removed: removed === true, clearedDefaults: cleared }
    })
  }

  /** Point a workspace at a template, or clear the pointer with null. */
  async function setDefault(workspaceId, templateId) {
    requireDurable()
    assertStorageKey(workspaceId)
    if (templateId !== null && templateId !== undefined) assertStorageKey(templateId)
    return enqueue(async () => {
      if (templateId === null || templateId === undefined) {
        const removed = await defaults.delete(workspaceId)
        return { workspaceId, templateId: null, removed: removed === true }
      }
      if (templates.get(templateId) === undefined) {
        throw new SessionSettingsError('bad-request', 'template "' + templateId + '" does not exist')
      }
      await defaults.put(workspaceId, { workspaceId, templateId, updatedAt: now() })
      return { workspaceId, templateId }
    })
  }

  /**
   * Open the domain over the mounted facility. Failure is not fatal for the
   * plugin: the session half keeps working, only the template block is off.
   */
  async function attach(facility) {
    if (isDurable()) return status()
    if (attaching !== null) return attaching
    attaching = (async () => {
      try {
        if (facility === null || facility === undefined || typeof facility.open !== 'function') {
          reason = 'ctx.storageDomain is not a domain facility'
          logger?.error?.('[dsh-session-settings] ' + reason + '; workspace templates are unavailable')
          return status()
        }
        const opened = await facility.open(domainSpec)
        templates = opened.table(TEMPLATE_TABLE)
        defaults = opened.table(WORKSPACE_TABLE)
        domain = opened
        reason = null
        logger?.info?.('[dsh-session-settings] workspace templates stored in domain ' + DOMAIN_NAME)
        return status()
      } catch (error) {
        templates = null
        defaults = null
        domain = null
        reason = 'storageDomain.open failed: ' + describeError(error)
        logger?.error?.('[dsh-session-settings] ' + reason + '; workspace templates are unavailable')
        return status()
      } finally {
        attaching = null
      }
    })()
    return attaching
  }

  /** Release the domain handle (the domain is owned by this store). */
  async function close() {
    const opened = domain
    domain = null
    templates = null
    defaults = null
    reason = 'store closed'
    if (opened !== null && typeof opened.close === 'function') await opened.close()
  }

  return {
    domainSpec, status, isDurable,
    list, get, defaultOf, defaultEntries,
    create, replace, remove, setDefault,
    attach, close,
  }
}
