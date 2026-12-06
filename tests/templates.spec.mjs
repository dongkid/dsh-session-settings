/**
 * Workspace template tests: the domain declaration, the store surface, and the
 * one promise the whole feature rests on — a template is an INITIALISER, so
 * editing it must never change a session that already copied it.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DOMAIN_NAME,
  TEMPLATE_TABLE,
  WORKSPACE_TABLE,
  DOMAIN_VERSION,
  domainSpec,
  createTemplateStore,
} from '../lib/templates.js'
import { apply, folderPathOf, isInsideWorkspace } from '../lib/index.js'
import { TABLE_NAME as SESSION_TABLE } from '../lib/store.js'

const silentLogger = { info() {}, warn() {}, error() {} }

/** In-memory stand-in for one opened domain table (KvTable). */
function createFakeTable(initial = {}) {
  const records = new Map(Object.entries(initial))
  let chain = Promise.resolve()
  const enqueue = fn => {
    const next = chain.then(fn, fn)
    chain = next.then(() => {}, () => {})
    return next
  }
  return {
    records,
    get(key) { return records.get(key) },
    keys() { return records.keys() },
    get size() { return records.size },
    put(key, value) { return enqueue(async () => { records.set(key, value) }) },
    delete(key) { return enqueue(async () => records.delete(key)) },
    update(key, fn) {
      return enqueue(async () => {
        if (!records.has(key)) {
          const error = new Error('missing record')
          error.code = 'missing-key'
          throw error
        }
        const next = fn(records.get(key))
        records.set(key, next)
        return next
      })
    },
  }
}

/** A stand-in for ctx.storageDomain that serves both tables by name. */
function createFakeFacility(tables, options = {}) {
  const opened = { specs: [] }
  return {
    opened,
    async open(spec) {
      opened.specs.push(spec)
      if (options.failWith !== undefined) throw options.failWith
      return {
        name: spec.name,
        table(name) {
          if (Array.isArray(options.failTables) && options.failTables.indexOf(name) !== -1) {
            throw new Error('table ' + name + ' is unavailable')
          }
          const table = tables[name]
          assert.ok(table !== undefined, 'the domain must serve table ' + name)
          return table
        },
        async close() {},
      }
    },
  }
}

/** Build a template store over two fake tables. */
async function bootTemplates() {
  const tables = { [TEMPLATE_TABLE]: createFakeTable(), [WORKSPACE_TABLE]: createFakeTable(), [SESSION_TABLE]: createFakeTable() }
  const store = createTemplateStore({ ctx: { get: () => undefined }, logger: silentLogger })
  await store.attach(createFakeFacility(tables))
  return { store, tables }
}

/** Wait for an asynchronous step to become observable. */
async function waitFor(predicate, message, timeoutMs = 2000) {
  const started = Date.now()
  for (;;) {
    if (predicate()) return
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for ' + message)
    await new Promise(resolve => setTimeout(resolve, 1))
  }
}

test('the template domain is its own domain, per-record, with two tables', () => {
  assert.equal(DOMAIN_NAME, 'session_templates')
  assert.equal(DOMAIN_VERSION, 1)
  assert.equal(domainSpec.name, 'session_templates')
  assert.equal(domainSpec.version, 1)
  assert.equal(domainSpec.layout, 'per-record')
  assert.deepEqual(Object.keys(domainSpec.tables).sort(), [TEMPLATE_TABLE, WORKSPACE_TABLE].sort())
})

test('templates are unavailable until the domain opens, and say why', async () => {
  const store = createTemplateStore({ logger: silentLogger })
  assert.equal(store.status().available, false)
  assert.throws(() => store.list(), error => error.code === 'storage-unavailable')
  await assert.rejects(() => store.create({ name: 'x', values: {} }), error => error.code === 'storage-unavailable')
  const failed = createTemplateStore({ logger: silentLogger })
  await failed.attach(createFakeFacility({}, { failWith: new Error('disk gone') }))
  assert.equal(failed.status().available, false)
  assert.match(failed.status().reason, /disk gone/)
})

test('a template is stored with its full snapshot and listed with its size', async () => {
  const { store } = await bootTemplates()
  const created = await store.create({ name: '研究模式', values: { 'a.plugin': { one: 1, two: 'x' }, 'b.plugin': { k: true } } })
  assert.match(created.templateId, /^tpl-[0-9a-f]{32}$/)
  assert.equal(created.name, '研究模式')
  const listed = store.list()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].itemCount, 3)
  assert.deepEqual(listed[0].usedByWorkspaces, [])
  assert.equal(store.get(created.templateId).values['a.plugin'].one, 1)
})

test('a duplicate name gets a numbered suffix instead of overwriting', async () => {
  const { store } = await bootTemplates()
  const first = await store.create({ name: '默认', values: {} })
  const second = await store.create({ name: '默认', values: {} })
  const third = await store.create({ name: '默认', values: {} })
  assert.equal(first.name, '默认')
  assert.equal(second.name, '默认 (2)')
  assert.equal(third.name, '默认 (3)')
  assert.equal(store.list().length, 3)
})

test('renaming keeps the content, replacing content keeps the name', async () => {
  const { store } = await bootTemplates()
  const created = await store.create({ name: 'old', values: { p: { k: 'v1' } } })
  const renamed = await store.replace(created.templateId, { name: 'new' })
  assert.equal(renamed.name, 'new')
  assert.deepEqual(renamed.values, { p: { k: 'v1' } })
  const replaced = await store.replace(created.templateId, { values: { p: { k: 'v2' } } })
  assert.equal(replaced.name, 'new')
  assert.deepEqual(replaced.values, { p: { k: 'v2' } })
})

test('the workspace pointer round-trips, clears, and dies with its template', async () => {
  const { store } = await bootTemplates()
  const template = await store.create({ name: 'ws', values: {} })
  await store.setDefault('workspace-1', template.templateId)
  assert.equal(store.defaultOf('workspace-1').templateId, template.templateId)
  assert.deepEqual(store.list()[0].usedByWorkspaces, ['workspace-1'])
  await store.setDefault('workspace-1', null)
  assert.equal(store.defaultOf('workspace-1'), undefined)
  await store.setDefault('workspace-2', template.templateId)
  const removal = await store.remove(template.templateId)
  assert.deepEqual(removal, { removed: true, clearedDefaults: 1 })
  assert.equal(store.defaultOf('workspace-2'), undefined, 'a dangling pointer must not survive its template')
  assert.equal(store.list().length, 0)
})

/** A minimal host context: only what apply() actually reads. */
function createFakeHost(services, options = {}) {
  // The session table is served too: without it the session store silently
  // degrades to memory and the durable half of materialisation is never tested.
  const tables = {
    [TEMPLATE_TABLE]: createFakeTable(),
    [WORKSPACE_TABLE]: createFakeTable(),
    [SESSION_TABLE]: createFakeTable(),
  }
  const facility = createFakeFacility(tables, options)
  const provided = new Map()
  const listeners = new Map()
  const ctx = {
    logger: silentLogger,
    loader: { async await() {} },
    get(name) {
      if (name === 'storageDomain') return facility
      if (name === 'profileContext') return { name: 'web' }
      return services[name]
    },
    provide(key, value) { provided.set(key, value) },
    effect(fn) { const disposer = fn(); return () => { if (typeof disposer === 'function') disposer() } },
    on(name, listener) {
      const bucket = listeners.get(name) ?? []
      bucket.push(listener)
      listeners.set(name, bucket)
    },
    inject(names, callback) {
      if (names.every(name => ctx.get(name) !== undefined)) callback(ctx)
    },
  }
  return { ctx, provided, listeners, tables }
}

/** Boot the whole plugin over the fake host. */
async function bootPlugin(options = {}) {
  const sessions = new Map()
  const registry = {
    list: () => (Array.isArray(options.workspaces)
      ? options.workspaces
      : [{ id: 'workspace-1', title: 'Proj', path: 'D:\\proj' }]),
  }
  const host = createFakeHost({
    sessionPersistence: { async list() { return [] } },
    workspaceRegistry: registry,
    sessions: { get: id => sessions.get(id) },
  }, options)
  apply(host.ctx)
  const settings = host.provided.get('sessionSettings')
  const templates = host.provided.get('sessionTemplates')
  assert.ok(settings !== undefined && templates !== undefined, 'apply must provide both services')
  await waitFor(() => templates.status().available, 'the template domain to open')
  return { host, settings, templates, sessions }
}

test('a saved template is the full resolved values, not just the overrides', async () => {
  const { settings, templates } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [
      { key: 'enabled', type: 'switch', title: 'Enabled', default: false },
      { key: 'mode', type: 'select', title: 'Mode', default: 'auto' },
    ],
  })
  await settings.set('example.plugin', 'enabled', 's1', true)
  const template = await templates.save({ sessionId: 's1', name: '研究' })
  assert.deepEqual(template.values, { 'example.plugin': { enabled: true, mode: 'auto' } })
})

test('applying a template writes the sparse set, so defaults are not pinned', async () => {
  const { settings, templates } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [
      { key: 'enabled', type: 'switch', title: 'Enabled', default: false },
      { key: 'mode', type: 'select', title: 'Mode', default: 'auto' },
    ],
  })
  await settings.set('example.plugin', 'enabled', 's1', true)
  const template = await templates.save({ sessionId: 's1', name: 't' })
  const applied = await templates.apply(template.templateId, 's2')
  assert.equal(applied.itemCount, 1, 'mode equals its default, so it must not be stored')
  assert.equal(settings.getItem('example.plugin', 'enabled', 's2'), true)
  assert.equal(settings.getItem('example.plugin', 'mode', 's2'), 'auto')
})

test('editing a template never changes a session that already copied it', async () => {
  const { settings, templates } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [{ key: 'enabled', type: 'switch', title: 'Enabled', default: false }],
  })
  await settings.set('example.plugin', 'enabled', 's1', true)
  const template = await templates.save({ sessionId: 's1', name: 't' })
  await templates.apply(template.templateId, 's2')
  assert.equal(settings.getItem('example.plugin', 'enabled', 's2'), true)
  // Change the template's content through another session.
  await settings.set('example.plugin', 'enabled', 's1', false)
  await templates.save({ sessionId: 's1', templateId: template.templateId, name: 't' })
  assert.deepEqual(templates.get(template.templateId).values, { 'example.plugin': { enabled: false } })
  assert.equal(settings.getItem('example.plugin', 'enabled', 's2'), true, 'the copy must survive a template edit')
})

test('applying a template replaces the session values instead of merging them', async () => {
  const { settings, templates } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [
      { key: 'enabled', type: 'switch', title: 'Enabled', default: false },
      { key: 'mode', type: 'select', title: 'Mode', default: 'auto' },
    ],
  })
  await settings.set('example.plugin', 'enabled', 's1', true)
  const template = await templates.save({ sessionId: 's1', name: 't' })
  await settings.set('example.plugin', 'mode', 's2', 'manual')
  await templates.apply(template.templateId, 's2')
  assert.equal(settings.getItem('example.plugin', 'mode', 's2'), 'auto', 'a replace must drop the old override')
})

test('a new session in a workspace with a default template starts from it', async () => {
  const { settings, templates, host, sessions } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [{ key: 'enabled', type: 'switch', title: 'Enabled', default: false }],
  })
  await settings.set('example.plugin', 'enabled', 's1', true)
  const template = await templates.save({ sessionId: 's1', name: 'default' })
  await templates.setDefault('workspace-1', template.templateId)
  sessions.set('s3', { id: 's3', header: { id: 's3', cwd: 'D:\\proj' } })
  for (const listener of host.listeners.get('session/created') ?? []) listener(sessions.get('s3'))
  await waitFor(() => settings.getItem('example.plugin', 'enabled', 's3') === true, 'the template to be copied in')
})

test('a session outside any workspace is left alone, and so is a workspace without a default', async () => {
  const { settings, templates, host, sessions } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [{ key: 'enabled', type: 'switch', title: 'Enabled', default: false }],
  })
  sessions.set('s4', { id: 's4', header: { id: 's4', cwd: 'D:\\elsewhere' } })
  for (const listener of host.listeners.get('session/created') ?? []) listener(sessions.get('s4'))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(settings.getItem('example.plugin', 'enabled', 's4'), false)
  assert.equal(templates.list().length, 0)
})

test('the materialisation hook never throws, whatever the session looks like', async () => {
  const { host } = await bootPlugin()
  const listeners = host.listeners.get('session/created') ?? []
  assert.equal(listeners.length, 1)
  for (const payload of [undefined, null, {}, { id: '' }, { id: 'x' }, { id: 'x', header: null }]) {
    assert.doesNotThrow(() => listeners[0](payload))
  }
})

test('a RESUMED session is never materialised over (session/created fires on resume too)', async () => {
  const { settings, templates, host, sessions } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [
      { key: 'enabled', type: 'switch', title: 'Enabled', default: false },
      { key: 'mode', type: 'select', title: 'Mode', default: 'auto' },
    ],
  })
  await settings.set('example.plugin', 'mode', 's1', 'manual')
  const template = await templates.save({ sessionId: 's1', name: 'default' })
  await templates.setDefault('workspace-1', template.templateId)
  // An old session being opened again: announce() dispatches session/created for it.
  sessions.set('old', { id: 'old', header: { id: 'old', cwd: 'D:\\proj', createdAt: Date.now() - 60_000 } })
  for (const listener of host.listeners.get('session/created') ?? []) listener(sessions.get('old'))
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(settings.getItem('example.plugin', 'mode', 'old'), 'auto', 'a resumed session must keep its own values')
})

test('a session that already carries values is never overwritten by an implicit copy', async () => {
  const { settings, templates, host, sessions } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [
      { key: 'enabled', type: 'switch', title: 'Enabled', default: false },
      { key: 'mode', type: 'select', title: 'Mode', default: 'auto' },
    ],
  })
  await settings.set('example.plugin', 'mode', 's1', 'manual')
  const template = await templates.save({ sessionId: 's1', name: 'default' })
  await templates.setDefault('workspace-1', template.templateId)
  await settings.set('example.plugin', 'enabled', 'busy', true)
  sessions.set('busy', { id: 'busy', header: { id: 'busy', cwd: 'D:\\proj', createdAt: Date.now() } })
  for (const listener of host.listeners.get('session/created') ?? []) listener(sessions.get('busy'))
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(settings.getItem('example.plugin', 'enabled', 'busy'), true)
  assert.equal(settings.getItem('example.plugin', 'mode', 'busy'), 'auto', 'the template must not be copied over existing values')
})

test('materialisation writes the sparse set to the DURABLE session record', async () => {
  const { settings, templates, host, sessions } = await bootPlugin()
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [
      { key: 'enabled', type: 'switch', title: 'Enabled', default: false },
      { key: 'mode', type: 'select', title: 'Mode', default: 'auto' },
    ],
  })
  await settings.set('example.plugin', 'enabled', 's1', true)
  const template = await templates.save({ sessionId: 's1', name: 'default' })
  await templates.setDefault('workspace-1', template.templateId)
  assert.equal(settings.storageStatus().durable, true, 'this case must run on the durable path')
  sessions.set('fresh', { id: 'fresh', header: { id: 'fresh', cwd: 'D:\\proj', createdAt: Date.now() } })
  for (const listener of host.listeners.get('session/created') ?? []) listener(sessions.get('fresh'))
  await waitFor(() => host.tables[SESSION_TABLE].records.has('fresh'), 'the copy to reach the durable record')
  assert.deepEqual(host.tables[SESSION_TABLE].records.get('fresh').values, { 'example.plugin': { enabled: true } })
})

test('a session store that refuses to open does not break materialisation', async () => {
  const { settings, templates, host, sessions } = await bootPlugin({ failTables: [SESSION_TABLE] })
  assert.equal(settings.storageStatus().durable, false, 'the session store must be degraded for this case')
  assert.equal(templates.status().available, true, 'the template store must still be usable')
  settings.register({
    pluginId: 'example.plugin',
    title: 'Example',
    items: [{ key: 'enabled', type: 'switch', title: 'Enabled', default: false }],
  })
  await settings.set('example.plugin', 'enabled', 's1', true)
  const template = await templates.save({ sessionId: 's1', name: 't' })
  await templates.setDefault('workspace-1', template.templateId)
  sessions.set('fresh', { id: 'fresh', header: { id: 'fresh', cwd: 'D:\\proj', createdAt: Date.now() } })
  assert.doesNotThrow(() => {
    for (const listener of host.listeners.get('session/created') ?? []) listener(sessions.get('fresh'))
  })
  await waitFor(() => settings.getItem('example.plugin', 'enabled', 'fresh') === true, 'the copy to land in memory')
})

/* ------------------------------------------- v1.4: the workspace subtree */

/** A workspace tree the sidebar would also draw this way. */
function subtreeRegistry() {
  return [
    { id: 'w-root', title: 'Root', path: 'D:\\proj' },
    { id: 'w-a', title: 'a', path: 'D:\\proj\\a' },
    { id: 'w-ab', title: 'ab', path: 'D:\\proj\\ab' },
    { id: 'w-deep', title: 'deep', path: 'D:\\proj\\a\\deep' },
    { id: 'w-out', title: 'out', path: 'D:\\elsewhere' },
  ]
}

/** Which workspaces a template currently backs, sorted for a stable assertion. */
function usedBy(templates, templateId) {
  const row = templates.list().find(entry => entry.templateId === templateId)
  return (row === undefined ? [] : row.usedByWorkspaces.slice()).sort()
}

test('the child list is the official tree rule over registered workspaces only', async () => {
  const { templates, sessions } = await bootPlugin({ workspaces: subtreeRegistry() })
  sessions.set('s1', { id: 's1', header: { id: 's1', cwd: 'D:\\proj' } })
  const listing = templates.workspacesOf('s1')
  assert.equal(listing.workspace.workspaceId, 'w-root')
  // Ordered by normalised path, so a parent always precedes its descendants and
  // depth tells the page how far to indent.
  assert.deepEqual(listing.descendants.map(row => row.workspaceId), ['w-a', 'w-deep', 'w-ab'])
  assert.deepEqual(listing.descendants.map(row => row.depth), [1, 2, 1])
  assert.equal(listing.descendants.some(row => row.workspaceId === 'w-out'), false, 'only workspaces inside are offered')

  // The two things that make this rule trustworthy:
  // 1. the separator boundary - "a" must not swallow "ab";
  assert.equal(isInsideWorkspace('D:\\proj\\a', 'D:\\proj\\ab'), false)
  assert.equal(isInsideWorkspace('D:\\proj\\a', 'D:\\proj\\a\\deep'), true)
  // 2. case sensitivity, the same rule as workspace identity and the sidebar tree.
  assert.equal(isInsideWorkspace('d:\\proj', 'D:\\proj\\x'), false)
  // Trailing separators and Windows backslashes normalise; nothing else does.
  assert.equal(folderPathOf('D:\\proj\\a\\'), 'D:/proj/a')
})

test('a session outside any workspace gets no child list at all', async () => {
  const { templates, sessions } = await bootPlugin({ workspaces: subtreeRegistry() })
  sessions.set('s9', { id: 's9', header: { id: 's9', cwd: 'D:\\nowhere' } })
  const listing = templates.workspacesOf('s9')
  assert.equal(listing.workspace, null)
  assert.deepEqual(listing.descendants, [])
})

test('a cascade writes one pointer per workspace and reports each result', async () => {
  const { templates, sessions } = await bootPlugin({ workspaces: subtreeRegistry() })
  sessions.set('s1', { id: 's1', header: { id: 's1', cwd: 'D:\\proj' } })
  const template = await templates.save({ sessionId: 's1', name: 'base' })
  const result = await templates.setDefault('w-root', template.templateId, ['w-a', 'w-deep'])
  assert.deepEqual(result.updated, ['w-root', 'w-a', 'w-deep'])
  assert.deepEqual(result.failed, [])
  assert.deepEqual(usedBy(templates, template.templateId), ['w-a', 'w-deep', 'w-root'])
})

test('a cascade cannot reach outside its own workspace, and clearing never cascades', async () => {
  const { templates, sessions } = await bootPlugin({ workspaces: subtreeRegistry() })
  sessions.set('s1', { id: 's1', header: { id: 's1', cwd: 'D:\\proj' } })
  const template = await templates.save({ sessionId: 's1', name: 'base' })

  // A workspace that exists but is not below this one: refused, nothing written.
  await assert.rejects(
    () => templates.setDefault('w-root', template.templateId, ['w-out']),
    (error) => error.code === 'bad-request',
  )
  assert.deepEqual(usedBy(templates, template.templateId), [], 'the refused call wrote nothing')

  // A sibling that merely shares a prefix is not a child either.
  await assert.rejects(
    () => templates.setDefault('w-a', template.templateId, ['w-ab']),
    (error) => error.code === 'bad-request',
  )

  // Clearing with a subtree is a bad request, never a mass deletion.
  await templates.setDefault('w-root', template.templateId, ['w-a'])
  await assert.rejects(
    () => templates.setDefault('w-root', null, ['w-a']),
    (error) => error.code === 'bad-request',
  )
  assert.deepEqual(usedBy(templates, template.templateId), ['w-a', 'w-root'], 'the refused clear wrote nothing, so both pointers survive')
})

test('an unknown template fails the whole cascade before anything is written', async () => {
  const { templates, sessions } = await bootPlugin({ workspaces: subtreeRegistry() })
  sessions.set('s1', { id: 's1', header: { id: 's1', cwd: 'D:\\proj' } })
  await assert.rejects(
    () => templates.setDefault('w-root', 'tpl-missing', ['w-a']),
    (error) => error.code === 'bad-request',
  )
  assert.deepEqual(usedBy(templates, 'tpl-missing'), [])
})

test('a sibling directory is never interleaved into another workspace subtree', async () => {
  const { templates, sessions } = await bootPlugin({
    workspaces: [
      { id: 'w-root', title: 'Root', path: 'D:\\proj' },
      { id: 'w-a', title: 'a', path: 'D:\\proj\\a' },
      { id: 'w-old', title: 'a-old', path: 'D:\\proj\\a-old' },
      { id: 'w-deep', title: 'deep', path: 'D:\\proj\\a\\deep' },
    ],
  })
  sessions.set('s1', { id: 's1', header: { id: 's1', cwd: 'D:\\proj' } })
  const rows = templates.workspacesOf('s1').descendants
  // Plain string order puts "a-old" before "a/deep" ('-' sorts below '/'), which
  // then indents the grandchild under the wrong parent. Segment order keeps a
  // workspace directly after the directory it lives in.
  assert.deepEqual(rows.map(row => row.workspaceId), ['w-a', 'w-deep', 'w-old'])
  assert.deepEqual(rows.map(row => row.depth), [1, 2, 1])
})

test('a session whose cwd is spelled differently still finds its workspace', async () => {
  const { templates, sessions } = await bootPlugin({ workspaces: subtreeRegistry() })
  // DSH canonicalises with realpath (which keeps the caller's case) and that call
  // is asynchronous, so the mapping normalises instead of comparing literally:
  // a trailing separator, the other slash direction, or a drive-letter case used
  // to drop the whole template layer to "unknown workspace" for such a session.
  for (const cwd of ['D:\\proj\\', 'D:/proj', 'd:\\proj']) {
    sessions.set('sv', { id: 'sv', header: { id: 'sv', cwd } })
    const listing = templates.workspacesOf('sv')
    assert.equal(listing.workspace === null ? null : listing.workspace.workspaceId, 'w-root', cwd + ' must resolve to its workspace')
  }
  // A genuinely different directory still resolves to nothing.
  sessions.set('sx', { id: 'sx', header: { id: 'sx', cwd: 'D:\\proj-other' } })
  assert.equal(templates.workspacesOf('sx').workspace, null)
})

