/**
 * Client-half tests (lib/client.js).
 *
 * The bundle is a browser script: it registers a lazy factory on
 * window.__ModuleLoader__ and its page is a React tree. The test stubs the
 * loader, react, the Cordis context it is handed, and fetch, then renders the
 * page through a minimal hook runtime (path-keyed state, error boundaries) so
 * the assertions run against the element tree the real GUI would receive.
 *
 * No jsdom, no build step: the bundle itself must stay dependency-free, and so
 * does its test.
 */

import test from 'node:test'
import assert from 'node:assert/strict'

/* ------------------------------------------------------------ mini react */

/** Hook state by component path, so a re-render keeps useState values. */
const hookState = new Map()
const frames = []

function withFrame(key, render) {
  frames.push({ key, index: 0 })
  try {
    return render()
  } finally {
    frames.pop()
  }
}

function slot(init) {
  const frame = frames[frames.length - 1]
  const key = frame.key + '#' + frame.index
  frame.index += 1
  if (!hookState.has(key)) hookState.set(key, typeof init === 'function' ? init() : init)
  return key
}

const ReactStub = {
  createElement(type, props, ...children) {
    const merged = Object.assign({}, props)
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    return { type, props: merged }
  },
  useState(init) {
    const key = slot(init)
    return [hookState.get(key), (next) => {
      hookState.set(key, typeof next === 'function' ? next(hookState.get(key)) : next)
    }]
  },
  useEffect(fn) {
    slot(undefined)
  },
  useCallback(fn) {
    slot(undefined)
    return fn
  },
  useRef(init) {
    const key = slot(null)
    if (hookState.get(key) === null) hookState.set(key, { current: init })
    return hookState.get(key)
  },
  useSyncExternalStore(_subscribe, getSnapshot) {
    slot(undefined)
    return getSnapshot()
  },
  Component: class Component {
    constructor(props) {
      this.props = props
      this.state = undefined
    }
    setState(next) {
      this.state = Object.assign({}, this.state, typeof next === 'function' ? next(this.state) : next)
    }
  },
}

function renderNode(node, path) {
  if (node === null || node === undefined || node === false || node === true) return null
  if (Array.isArray(node)) {
    return { tag: '#array', props: {}, children: node.map((kid, i) => renderNode(kid, path + '.' + i)).filter(Boolean) }
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return { tag: '#text', props: {}, text: String(node) }
  }
  const type = node.type
  const props = node.props || {}
  if (typeof type === 'string') {
    const kids = props.children
    const list = Array.isArray(kids) ? kids : [kids]
    return { tag: type, props, children: list.map((kid, i) => renderNode(kid, path + '.' + i)).filter(Boolean) }
  }
  if (typeof type === 'function') {
    const isClass = type.prototype && typeof type.prototype.render === 'function'
    if (isClass) {
      // Class components get path-keyed state plus React's boundary protocol,
      // so a crashing descendant is contained exactly as the real page's
      // PageBoundary contains it.
      const key = path + '!'
      const instance = new type(props)
      if (hookState.has(key)) instance.state = hookState.get(key)
      instance.setState = (next) => {
        const merged = Object.assign({}, instance.state || {}, typeof next === 'function' ? next(instance.state) : next)
        hookState.set(key, merged)
        instance.state = merged
      }
      try {
        return renderNode(instance.render(), key)
      } catch (error) {
        if (typeof type.getDerivedStateFromError !== 'function') throw error
        if (typeof instance.componentDidCatch === 'function') instance.componentDidCatch(error, { componentStack: '' })
        instance.setState(type.getDerivedStateFromError(error))
        return renderNode(instance.render(), key)
      }
    }
    return withFrame(path, () => renderNode(type(props), path + '>'))
  }
  throw new Error('unsupported element type: ' + String(type))
}

function walk(node, out) {
  if (node === null || node === undefined) return out
  if (node.tag === '#text') {
    out.texts.push(node.text)
    return out
  }
  out.nodes.push(node)
  for (const kid of node.children || []) walk(kid, out)
  return out
}

/** Render one element and expose the flat node list plus text helpers. */
function mount(element) {
  const tree = renderNode(element, 'root')
  const out = { nodes: [], texts: [] }
  walk(tree, out)
  out.tree = tree
  out.find = (tag, pred) => out.nodes.filter((node) => node.tag === tag && (pred === undefined || pred(node.props)))
  out.text = out.texts.join(' | ')
  out.textOf = (node) => walk(node, { nodes: [], texts: [] }).texts.join('')
  out.buttonWithText = (needle) => out.find('button').find((button) => out.textOf(button).includes(needle))
  out.buttonExact = (needle) => out.find('button').find((button) => out.textOf(button).trim() === needle)
  return out
}

/* --------------------------------------------------------- module load */

let captured
globalThis.window = {
  __ModuleLoader__: { load(definition) { captured = definition } },
  addEventListener() {},
  removeEventListener() {},
}
globalThis.document = {
  baseURI: 'https://host/dataops/proxy/3080/',
  visibilityState: 'visible',
  addEventListener() {},
  removeEventListener() {},
}
try {
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true })
} catch (error) { /* the runtime's own navigator stays; copy falls back to it */ }

await import(new URL('../lib/client.js', import.meta.url))

/* ------------------------------------------------------------ fixtures */

const SESSION = 's1'

function registrationsFixture() {
  return {
    registrations: [{
      pluginId: 'demo.plugin',
      title: 'Demo plugin',
      order: 10,
      locale: { zh: { 'Demo plugin': '演示插件' }, en: {} },
      items: [
        { key: 'flag', type: 'switch', title: 'Flag', default: false },
        { key: 'label', type: 'text', title: 'Label', default: 'x' },
        { key: 'count', type: 'number', title: 'Count', default: 3, min: 0, max: 10, step: 1, unit: 's' },
        { key: 'mode', type: 'select', title: 'Mode', default: 'a', options: [{ value: 'a', title: 'A' }, { value: 'b', title: 'B' }] },
        { key: 'list', type: 'stringList', title: 'List', default: [] },
      ],
    }],
  }
}

function backendFixture() {
  return {
    registrations: registrationsFixture(),
    values: {
      sessionId: SESSION,
      overrides: { 'demo.plugin': { count: 7 } },
      resolved: { 'demo.plugin': { flag: false, label: 'x', count: 7, mode: 'a', list: ['one', 'two'] } },
    },
    failSet: false,
    failGet: false,
  }
}

/** One plausible host: the four protocol methods, in-memory state. */
function backendHandler(backend) {
  return (url, body) => {
    if (url.includes('registrations.list')) return { status: 200, body: { ok: true, value: backend.registrations } }
    if (url.includes('values.get')) {
      if (backend.failGet) {
        return { status: 503, body: { ok: false, error: { code: 'storage-unavailable', message: 'no storage' } } }
      }
      return { status: 200, body: { ok: true, value: backend.values } }
    }
    if (url.includes('values.set')) {
      if (backend.failSet) {
        backend.failSet = false
        return { status: 500, body: { ok: false, error: { code: 'internal', message: 'boom' } } }
      }
      backend.values = {
        sessionId: SESSION,
        overrides: { 'demo.plugin': Object.assign({}, backend.values.overrides['demo.plugin'], { [body.itemKey]: body.value }) },
        resolved: { 'demo.plugin': Object.assign({}, backend.values.resolved['demo.plugin'], { [body.itemKey]: body.value }) },
        unregistered: backend.values.unregistered ?? {},
      }
      return { status: 200, body: { ok: true, value: backend.values } }
    }
    if (url.includes('values.reset')) return { status: 200, body: { ok: true, value: backend.values } }
    if (url.includes('values.drop')) {
      // v1.2: drop every entry the caller did not declare — here the fixture's
      // unregistered map, filtered the way the host filters it.
      const unregistered = Object.assign({}, backend.values.unregistered ?? {})
      let dropped = 0
      for (const pluginId of Object.keys(unregistered)) {
        if (body.pluginId !== undefined && body.pluginId !== pluginId) continue
        dropped += unregistered[pluginId].length
        delete unregistered[pluginId]
      }
      backend.values = Object.assign({}, backend.values, { unregistered })
      return { status: 200, body: { ok: true, value: Object.assign({}, backend.values, { dropped }) } }
    }
    // The v1.3 template layer, only for a backend that declares one: the
    // default fixture is an OLDER host, which is what most tests want.
    if (backend.templates !== undefined) {
      const templates = backend.templates
      if (url.includes('templates.list')) {
        return {
          status: 200,
          body: {
            ok: true,
            value: {
              templates: templates.available ? templates.templates : [],
              workspace: templates.workspace,
              storage: { available: templates.available, backend: templates.available ? 'storageDomain' : 'unavailable', reason: templates.reason },
            },
          },
        }
      }
      if (url.includes('templates.save')) {
        // Host-side dedupe (design §6): a taken name gains " (2)", and the FINAL
        // name is what the response carries.
        let finalName = body.name
        if (typeof finalName === 'string' && templates.templates.some((row) => row.name === finalName && row.templateId !== body.templateId)) {
          finalName = finalName + ' (2)'
        }
        if (body.templateId !== undefined) {
          const row = templates.templates.find((entry) => entry.templateId === body.templateId)
          if (body.name !== undefined) row.name = finalName
          if (body.sessionId !== undefined) row.itemCount = 5
          row.updatedAt = 3
          return { status: 200, body: { ok: true, value: { templateId: row.templateId, name: row.name, createdAt: row.createdAt, updatedAt: row.updatedAt, values: row.values } } }
        }
        const created = { templateId: 'tpl-' + String(templates.nextId), name: finalName, createdAt: 3, updatedAt: 3, itemCount: 5, usedByWorkspaces: [], values: {} }
        templates.nextId += 1
        templates.templates.push(created)
        return { status: 200, body: { ok: true, value: created } }
      }
      if (url.includes('templates.remove')) {
        const index = templates.templates.findIndex((row) => row.templateId === body.templateId)
        if (index >= 0) templates.templates.splice(index, 1)
        let clearedDefaults = 0
        if (templates.workspace !== null && templates.workspace.defaultTemplateId === body.templateId) {
          templates.workspace = Object.assign({}, templates.workspace, { defaultTemplateId: null, defaultTemplateName: null })
          clearedDefaults = 1
        }
        return { status: 200, body: { ok: true, value: { removed: index >= 0, clearedDefaults } } }
      }
      if (url.includes('templates.apply')) {
        const row = templates.templates.find((entry) => entry.templateId === body.templateId)
        // protocol §2.9: REPLACE the session's values (sparse), never merge.
        backend.values = {
          sessionId: body.sessionId,
          overrides: row.values,
          resolved: Object.assign({ 'demo.plugin': {} }, row.values),
        }
        let itemCount = 0
        for (const pluginId of Object.keys(row.values)) itemCount += Object.keys(row.values[pluginId]).length
        return { status: 200, body: { ok: true, value: { templateId: row.templateId, name: row.name, sessionId: body.sessionId, itemCount } } }
      }
      // protocol v1.4: the workspaces below this one. Absent on an older host.
      if (url.includes('workspaces.list') && templates.descendants !== undefined) {
        return {
          status: 200,
          body: {
            ok: true,
            value: {
              workspace: templates.workspace,
              descendants: templates.descendants,
              storage: { available: templates.available, backend: 'storageDomain', reason: templates.reason },
            },
          },
        }
      }
      if (url.includes('workspace.default.set')) {
        const target = body.templateId === null || body.templateId === undefined
          ? null
          : templates.templates.find((row) => row.templateId === body.templateId)
        templates.workspace = Object.assign({}, templates.workspace, {
          defaultTemplateId: target === null ? null : target.templateId,
          defaultTemplateName: target === null ? null : target.name,
        })
        // One write per id, and a target may deliberately fail: the page has to
        // report both halves instead of claiming a clean success.
        const ids = Array.isArray(body.workspaceIds) ? body.workspaceIds : []
        const failing = Array.isArray(templates.failTargets) ? templates.failTargets : []
        const failed = ids.filter((id) => failing.includes(id)).map((id) => ({ workspaceId: id, code: 'internal', message: 'boom' }))
        const updated = ['w1'].concat(ids.filter((id) => !failing.includes(id)))
        return { status: 200, body: { ok: true, value: { workspace: templates.workspace, updated, failed } } }
      }
    }
    return { status: 404, body: { ok: false, error: { code: 'unknown-method', message: 'no route' } } }
  }
}

/** A host that ALSO speaks the v1.3 template methods (protocol §2.6-§2.10). */
function templatesFixture(overrides = {}) {
  const backend = backendFixture()
  backend.templates = Object.assign({
    available: true,
    reason: null,
    templates: [{
      templateId: 'tpl-1',
      name: '研究',
      createdAt: 1,
      updatedAt: 2,
      itemCount: 5,
      usedByWorkspaces: [],
      values: { 'demo.plugin': { count: 9 } },
    }],
    workspace: {
      workspaceId: 'w1',
      title: '演示工作区',
      path: 'D:/work/dsh-session-settings',
      defaultTemplateId: null,
      defaultTemplateName: null,
    },
    nextId: 2,
  }, overrides)
  return backend
}

/** A fresh plugin activation over a fresh fetch stub. */
function createHarness(backend = backendFixture(), options = {}) {
  hookState.clear()
  frames.length = 0
  // The seat's own hook context: one tab occurrence per harness, so tests can
  // model two panes as two independent instances. tabId === null models a
  // composition that does not deliver the hook at all.
  const tabProps = options.tabId === null
    ? {}
    : { useTabInfo: () => ({ tab: { id: options.tabId === undefined ? 'pane1' : options.tabId } }) }
  const calls = []
  const load = { maxInFlight: 0 }
  let inFlight = 0
  let hung = 0
  let handler = backendHandler(backend)
  globalThis.fetch = async (url, init) => {
    const body = init.body === undefined ? {} : JSON.parse(init.body)
    inFlight += 1
    load.maxInFlight = Math.max(load.maxInFlight, inFlight)
    calls.push({ url, body, method: init.method, contentType: init.headers['content-type'], credentials: init.credentials })
    await new Promise((resolve) => setTimeout(resolve, 5))
    // A host that never answers: the page must recover on its own deadline
    // instead of leaving every control disabled forever.
    if (Array.isArray(options.hang) && options.hang.some((needle) => url.includes(needle))
      && (options.hangCount === undefined || hung < options.hangCount)) {
      hung += 1
      await new Promise(() => {})
    }
    let answer
    if (options.authRequired === true && options.authenticationProviderAvailable === false) {
      answer = { status: 503, body: null }
    } else if (options.authRequired === true && (options.hasBrowserCookie !== true || init.credentials !== 'same-origin')) {
      answer = { status: 401, body: null }
    } else {
      answer = handler(url, body)
    }
    inFlight -= 1
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body }
  }

  const provided = {}
  const tabDefinitions = []
  const seats = []
  const sidebarCtx = {
    sidebarRightTabs: { register(definition) { tabDefinitions.push(definition); return () => {} } },
    slots: {
      inject(_name, factory) { return factory() },
      register(options, Component) { seats.push({ options, Component }); return () => {} },
    },
  }
  const ctx = {
    provide(name, value) { provided[name] = value },
    effect(fn) { const dispose = fn(); return { dispose } },
    get() { return undefined },
    inject(_deps, callback) { return callback(sidebarCtx) },
  }
  const mod = captured.factory((id) => {
    if (id === 'react') return ReactStub
    throw new Error('unexpected require: ' + id)
  })
  mod.apply(ctx)

  const bodySeat = seats.find((seat) => seat.options.name === 'sidebar.right.pane.tab')
  const titleSeat = seats.find((seat) => seat.options.name === 'sidebar.right.pane.tab.title')
  return {
    backend,
    calls,
    load,
    provided,
    tabDefinitions,
    seats,
    mod,
    handler(next) { handler = next },
    service: provided.sessionSettings,
    templates: provided.sessionTemplates,
    render: (sessionId = SESSION, standardProps = {}) => mount(ReactStub.createElement(bodySeat.Component, Object.assign({ sessionId }, tabProps, standardProps))),
    renderTitle: (sessionId = SESSION, standardProps = {}) => mount(ReactStub.createElement(titleSeat.Component, Object.assign({ sessionId }, tabProps, standardProps))),
  }
}

const urls = (harness, method) => harness.calls.filter((call) => call.url.includes('/' + method)).map((call) => call.url)

/* ---------------------------------------------------------------- tests */

test('the module registers the package factory and materializes with react only', async () => {
  assert.equal(captured.id, 'dsh-session-settings')
  const mod = captured.factory((id) => {
    if (id === 'react') return ReactStub
    throw new Error('unexpected require: ' + id)
  })
  assert.equal(mod.name, 'dsh-session-settings')
  assert.equal(typeof mod.apply, 'function')
  assert.deepEqual(mod.inject, ['slots'])
})

test('the tab type and both keyed seats keep the T1 identity', () => {
  const harness = createHarness()
  assert.equal(harness.tabDefinitions.length, 1)
  assert.equal(harness.tabDefinitions[0].id, 'session-settings')
  assert.equal(harness.tabDefinitions[0].kind, 'session-settings')
  assert.equal(typeof harness.tabDefinitions[0].title, 'function')
  assert.equal(typeof harness.tabDefinitions[0].title('dsh-resource://session/s1'), 'string')
  assert.equal(harness.tabDefinitions[0].guide[0].order, 25)
  const keys = harness.seats.map((seat) => seat.options.name + ':' + seat.options.key)
  assert.deepEqual(keys.sort(), ['sidebar.right.pane.tab.title:session-settings', 'sidebar.right.pane.tab:session-settings'])
})

test('the guide entry carries a glyph the host can draw at any size', () => {
  const harness = createHarness()
  const entry = harness.tabDefinitions[0].guide[0]
  // A guide page that draws only the entry's own icon leaves the card's slot
  // empty when none is declared, so the glyph is part of the card.
  assert.equal(typeof entry.icon, 'function')
  const card = mount(ReactStub.createElement(entry.icon, { size: 16 }))
  const [svg] = card.find('svg')
  assert.ok(svg, 'the glyph renders an svg')
  assert.equal(svg.props.width, 16)
  assert.equal(svg.props.height, 16)
  assert.equal(svg.props.viewBox, '0 0 16 16')
  assert.equal(svg.props['aria-hidden'], 'true')
  assert.equal(card.find('circle').length, 2)
  // Ink and size come from the caller: the shipped guide asks for 26 beside a
  // description and 22 on a bare title, the start-page card for 16.
  const big = mount(ReactStub.createElement(entry.icon, { size: 26, className: 'ink' }))
  assert.equal(big.find('svg')[0].props.width, 26)
  assert.equal(big.find('svg')[0].props.className, 'ink')
  const bare = mount(ReactStub.createElement(entry.icon))
  assert.equal(bare.find('svg')[0].props.width, 16)
})

test('the service offers the three contract members plus the page reads', () => {
  const harness = createHarness()
  assert.equal(typeof harness.service.registerRenderer, 'function')
  assert.equal(typeof harness.service.getResolved, 'function')
  assert.equal(typeof harness.service.subscribe, 'function')
  assert.equal(typeof harness.service.setValue, 'function')
  assert.equal(typeof harness.service.reset, 'function')
  assert.equal(typeof harness.service.refresh, 'function')
})

test('every bridge call is a prefixed JSON POST to one of the four protocol methods', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  assert.ok(harness.calls.length >= 2)
  for (const call of harness.calls) {
    assert.equal(call.method, 'POST')
    assert.equal(call.contentType, 'application/json')
    assert.ok(call.url.startsWith('https://host/dataops/proxy/3080/session-settings/api/'), call.url)
    assert.ok(!call.url.includes('//session-settings'), call.url)
  }
  const methods = new Set(harness.calls.map((call) => call.url.split('/api/')[1]))
  for (const method of methods) {
    assert.ok(['registrations.list', 'values.get', 'values.set', 'values.reset', 'values.drop'].includes(method), method)
  }
})

test('authenticated browser requests send same-origin cookies; missing auth and provider show read-only errors', async () => {
  const signedIn = createHarness(backendFixture(), { authRequired: true, hasBrowserCookie: true, authenticationProviderAvailable: true })
  await signedIn.service.refresh(SESSION)
  assert.ok(signedIn.calls.length >= 2)
  assert.ok(signedIn.calls.every(call => call.credentials === 'same-origin'), 'API fetches must include the first-party Token Cookie')
  await signedIn.service.setValue('demo.plugin', 'label', SESSION, 'signed-in write')
  assert.equal(signedIn.backend.values.resolved['demo.plugin'].label, 'signed-in write')

  const noCookie = createHarness(backendFixture(), { authRequired: true, hasBrowserCookie: false, authenticationProviderAvailable: true })
  await noCookie.service.refresh(SESSION)
  const unauthenticatedPage = noCookie.render()
  assert.ok(unauthenticatedPage.text.includes('登录凭据缺失或已过期'), unauthenticatedPage.text)
  assert.equal(unauthenticatedPage.find('input').length, 0, 'unknown values remain non-editable after 401')
  assert.equal(unauthenticatedPage.find('select').length, 0)

  const noProvider = createHarness(backendFixture(), { authRequired: true, hasBrowserCookie: true, authenticationProviderAvailable: false })
  await noProvider.service.refresh(SESSION)
  const unavailablePage = noProvider.render()
  assert.ok(unavailablePage.text.includes('宿主认证服务当前不可用'), unavailablePage.text)
  assert.equal(unavailablePage.find('input').length, 0, 'missing auth provider remains read-only after 503')
})

test('reads are cached and only a forced refresh refetches them', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  assert.equal(urls(harness, 'registrations.list').length, 1)
  assert.equal(urls(harness, 'values.get').length, 1)
  const before = harness.calls.length
  const resolved = await harness.service.getResolved('demo.plugin', SESSION)
  assert.equal(harness.calls.length, before, 'getResolved must read through the cache')
  assert.deepEqual(resolved, { flag: false, label: 'x', count: 7, mode: 'a', list: ['one', 'two'] })
  await harness.service.refresh(SESSION)
  assert.equal(urls(harness, 'values.get').length, 2, 'refresh refetches')
})

test('writes never overlap and keep submission order', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  harness.load.maxInFlight = 0
  await Promise.all([
    harness.service.setValue('demo.plugin', 'label', SESSION, 'one'),
    harness.service.setValue('demo.plugin', 'label', SESSION, 'two'),
    harness.service.setValue('demo.plugin', 'label', SESSION, 'three'),
  ])
  assert.equal(harness.load.maxInFlight, 1, 'one promise queue, never two writes in flight')
  const sent = harness.calls.filter((call) => call.url.includes('values.set')).map((call) => call.body.value)
  assert.deepEqual(sent, ['one', 'two', 'three'])
  assert.deepEqual(harness.calls.filter((call) => call.url.includes('values.set')).map((call) => call.body.pluginId), ['demo.plugin', 'demo.plugin', 'demo.plugin'])
})

test('a failed write carries the wire code and does not poison the queue', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  harness.backend.failSet = true
  let rejected = null
  await Promise.all([
    harness.service.setValue('demo.plugin', 'count', SESSION, 9).catch((error) => { rejected = error }),
    harness.service.setValue('demo.plugin', 'label', SESSION, 'after-failure'),
  ])
  assert.ok(rejected !== null, 'the failed write rejects')
  assert.equal(rejected.code, 'internal')
  const resolved = await harness.service.getResolved('demo.plugin', SESSION)
  assert.equal(resolved.label, 'after-failure', 'the next write still runs')
})

test('a write lands by replacing local state with the host response (no optimistic flip)', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  // The host answers with a value the client never sent: the client must show
  // the host's truth, never its own guess.
  harness.handler(() => ({
    status: 200,
    body: {
      ok: true,
      value: { sessionId: SESSION, overrides: { 'demo.plugin': { count: 42 } }, resolved: { 'demo.plugin': { flag: true, label: 'host-said-so', count: 42, mode: 'b', list: [] } } },
    },
  }))
  await harness.service.setValue('demo.plugin', 'count', SESSION, 999)
  const resolved = await harness.service.getResolved('demo.plugin', SESSION)
  assert.deepEqual(resolved, { flag: true, label: 'host-said-so', count: 42, mode: 'b', list: [] })
})

test('the page renders every control type, the registrant dictionary and the override badge', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  const page = harness.render()
  assert.ok(page.text.includes('演示插件'), 'registrant locale dictionary wins: ' + page.text.slice(0, 160))
  assert.ok(/会话设置|Session settings/.test(page.text))
  assert.ok(/本会话已改 1 项|1 changed in this session/.test(page.text))
  assert.ok(/已覆盖|overridden/.test(page.text))
  assert.equal(page.find('input', (props) => props.type === 'checkbox').length, 1)
  assert.equal(page.find('input', (props) => props.type === 'number').length, 1)
  assert.equal(page.find('input', (props) => props.type === 'text').length, 1)
  assert.equal(page.find('select').length, 1)
  assert.equal(page.find('textarea').length, 1)
  assert.equal(page.find('option').length, 2)
  assert.ok(page.text.includes('s'), 'the number unit renders')
  assert.ok(page.buttonExact('全部恢复默认') !== undefined || page.buttonExact('Reset all') !== undefined)
  assert.ok(page.buttonExact('整组恢复') !== undefined || page.buttonExact('Reset group') !== undefined)
  assert.ok(page.buttonExact('恢复默认') !== undefined || page.buttonExact('Reset') !== undefined, 'the single-item reset renders on an overridden row')
})

test('a value the built-in control cannot represent is shown read-only, never overwritten', async () => {
  const backend = backendFixture()
  backend.values = {
    sessionId: SESSION,
    overrides: {},
    resolved: { 'demo.plugin': { flag: false, label: 'x', count: 7, mode: 'a', list: [{ path: 'D:/work', alias: 'work', note: '' }] } },
  }
  const harness = createHarness(backend)
  await harness.service.refresh(SESSION)
  const page = harness.render()
  const textareas = page.find('textarea')
  assert.equal(textareas.length, 1)
  assert.equal(textareas[0].props.disabled, true, 'an object list must not be editable by the string control')
  assert.ok(/不能修改/.test(page.text), page.text.slice(0, 300))
})

test('an unrepresentable value cannot be destroyed by the reset actions either', async () => {
  const backend = backendFixture()
  const objects = [{ path: 'D:/work', alias: 'work', note: '' }]
  backend.values = {
    sessionId: SESSION,
    overrides: { 'demo.plugin': { list: objects } },
    resolved: { 'demo.plugin': { flag: false, label: 'x', count: 7, mode: 'a', list: objects } },
  }
  const harness = createHarness(backend)
  await harness.service.refresh(SESSION)
  const page = harness.render()
  assert.equal(page.find('textarea')[0].props.disabled, true)
  const resetItem = page.buttonExact('恢复默认') || page.buttonExact('Reset')
  const resetGroup = page.buttonExact('整组恢复') || page.buttonExact('Reset group')
  assert.equal(resetItem.props.disabled, true, 'the item reset must not clear a value the page cannot show')
  assert.equal(resetGroup.props.disabled, true, 'the group reset must not clear it either')
})

test('a value the built-in control does represent stays editable', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  const page = harness.render()
  const textarea = page.find('textarea')[0]
  assert.notEqual(textarea.props.disabled, true, 'a plain string list keeps its control')
})

test('the override state reaches the controls and the checkbox reflects the resolved value', async () => {
  const harness = createHarness()
  harness.backend.values = {
    sessionId: SESSION,
    overrides: { 'demo.plugin': { flag: true } },
    resolved: { 'demo.plugin': { flag: true, label: 'x', count: 3, mode: 'a', list: [] } },
  }
  await harness.service.refresh(SESSION)
  const page = harness.render()
  const checkbox = page.find('input', (props) => props.type === 'checkbox')[0]
  assert.equal(checkbox.props.checked, true)
  assert.ok(/本会话已改 1 项|1 changed in this session/.test(page.text))
})

test('the empty state explains that no plugin registers settings', async () => {
  const harness = createHarness()
  harness.backend.registrations = { registrations: [] }
  harness.backend.values = { sessionId: SESSION, overrides: {}, resolved: {} }
  await harness.service.refresh(SESSION)
  const page = harness.render()
  assert.ok(/当前没有插件注册会话设置|No plugin registers session settings yet/.test(page.text), page.text.slice(0, 200))
})

test('a storage failure maps to plain words, goes read-only and renders no control', async () => {
  const harness = createHarness()
  harness.backend.failGet = true
  await harness.service.refresh(SESSION)
  const page = harness.render()
  assert.ok(/宿主存储不可用|Host storage is unavailable/.test(page.text), page.text.slice(0, 240))
  assert.ok(/只读|Read-only/.test(page.text))
  assert.ok(page.text.includes('storage-unavailable'))
  assert.equal(page.find('input').length, 0, 'no writable control while the read is failing')
  assert.equal(page.find('select').length, 0)
  assert.equal(page.find('textarea').length, 0)
})

test('an unknown method on the host shows the raw code instead of pretending', async () => {
  const harness = createHarness()
  harness.handler(() => ({ status: 404, body: { ok: false, error: { code: 'unknown-method', message: 'nope' } } }))
  await harness.service.refresh(SESSION)
  const page = harness.render()
  assert.ok(/版本不匹配|version mismatch/.test(page.text), page.text.slice(0, 200))
  assert.ok(/只读|Read-only/.test(page.text))
})

test('the three reset grains send the exact protocol payloads', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  harness.calls.length = 0
  await harness.service.reset('demo.plugin', SESSION, 'flag')
  assert.deepEqual(harness.calls[0].body, { sessionId: SESSION, pluginId: 'demo.plugin', itemKey: 'flag' })
  harness.calls.length = 0
  await harness.service.reset('demo.plugin', SESSION)
  assert.deepEqual(harness.calls[0].body, { sessionId: SESSION, pluginId: 'demo.plugin' })
  harness.calls.length = 0
  await harness.service.reset(undefined, SESSION)
  assert.deepEqual(harness.calls[0].body, { sessionId: SESSION })
  assert.ok(harness.calls[0].url.endsWith('/session-settings/api/values.reset'))
})

test('a registered renderer replaces the default control and its disposer restores it', async () => {
  const harness = createHarness()
  harness.backend.registrations = {
    registrations: [{
      pluginId: 'demo.plugin',
      title: 'Demo plugin',
      order: 10,
      locale: { zh: { 'Demo plugin': '演示插件' }, en: {} },
      items: [{ key: 'flag', type: 'switch', title: 'Flag', default: false }],
    }],
  }
  harness.backend.values = { sessionId: SESSION, overrides: {}, resolved: { 'demo.plugin': { flag: false } } }
  await harness.service.refresh(SESSION)

  const events = []
  const offEvents = harness.service.subscribe((event) => events.push(event))
  let received = null
  function CustomControl(props) {
    received = props
    return ReactStub.createElement('div', { 'data-custom': '1' })
  }
  const dispose = harness.service.registerRenderer('demo.plugin', 'flag', CustomControl)
  assert.ok(events.some((event) => event.kind === 'renderers'), 'registration notifies subscribers')

  const custom = harness.render()
  assert.equal(custom.find('div', (props) => props['data-custom'] === '1').length, 1)
  assert.equal(custom.find('input', (props) => props.type === 'checkbox').length, 0)
  assert.equal(received.value, false)
  assert.equal(received.defaultValue, false)
  assert.equal(received.overridden, false)
  assert.equal(received.pluginId, 'demo.plugin')
  assert.equal(received.sessionId, SESSION)
  assert.equal(typeof received.setValue, 'function')
  assert.equal(typeof received.reset, 'function')

  dispose()
  const reverted = harness.render()
  assert.equal(reverted.find('input', (props) => props.type === 'checkbox').length, 1)
  offEvents()
})

test('bulk resets need a second click; a single item reset does not', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  harness.calls.length = 0

  // Session-wide reset: first click arms, second click executes.
  const first = harness.render()
  const resetAll = first.buttonExact('全部恢复默认') || first.buttonExact('Reset all')
  assert.ok(resetAll !== undefined, 'the reset-all button renders')
  resetAll.props.onClick()
  assert.equal(harness.calls.filter((call) => call.url.includes('values.reset')).length, 0, 'arming sends nothing')
  const armed = harness.render()
  const confirmAll = armed.buttonExact('确认全部恢复？') || armed.buttonExact('Confirm reset all?')
  assert.ok(confirmAll !== undefined, 'the button asks for confirmation: ' + armed.text.slice(0, 200))
  confirmAll.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const allCalls = harness.calls.filter((call) => call.url.includes('values.reset'))
  assert.equal(allCalls.length, 1)
  assert.deepEqual(allCalls[0].body, { sessionId: SESSION })
  const disarmed = harness.render()
  assert.ok(disarmed.buttonExact('全部恢复默认') !== undefined || disarmed.buttonExact('Reset all') !== undefined, 'the button disarms after the reset')

  // Group reset: same two-step gate.
  harness.calls.length = 0
  const group = harness.render()
  const resetGroup = group.buttonExact('整组恢复') || group.buttonExact('Reset group')
  resetGroup.props.onClick()
  assert.equal(harness.calls.filter((call) => call.url.includes('values.reset')).length, 0, 'arming sends nothing')
  const groupArmed = harness.render()
  const confirmGroup = groupArmed.buttonExact('确认整组恢复？') || groupArmed.buttonExact('Confirm group reset?')
  assert.ok(confirmGroup !== undefined, 'the group button asks for confirmation')
  confirmGroup.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const groupCalls = harness.calls.filter((call) => call.url.includes('values.reset'))
  assert.equal(groupCalls.length, 1)
  assert.deepEqual(groupCalls[0].body, { sessionId: SESSION, pluginId: 'demo.plugin' })

  // Item reset stays one click.
  harness.calls.length = 0
  const item = harness.render()
  const resetItem = item.buttonExact('恢复默认') || item.buttonExact('Reset')
  resetItem.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const itemCalls = harness.calls.filter((call) => call.url.includes('values.reset'))
  assert.equal(itemCalls.length, 1)
  assert.deepEqual(itemCalls[0].body, { sessionId: SESSION, pluginId: 'demo.plugin', itemKey: 'count' })
})

test('a crashing page is contained instead of blanking the tab', async () => {
  const harness = createHarness()
  harness.backend.registrations = {
    registrations: [{
      pluginId: 'demo.plugin',
      title: 'Demo plugin',
      order: 10,
      locale: { zh: { 'Demo plugin': '演示插件' }, en: {} },
      items: [{ key: 'flag', type: 'switch', title: 'Flag', default: false }],
    }],
  }
  harness.backend.values = { sessionId: SESSION, overrides: {}, resolved: { 'demo.plugin': { flag: false } } }
  await harness.service.refresh(SESSION)
  function ExplodingControl() {
    throw new Error('control exploded')
  }
  harness.service.registerRenderer('demo.plugin', 'flag', ExplodingControl)
  // The boundary reports the crash on the console; the test's audience is the
  // assertion below, so keep the run output clean.
  const realError = console.error
  console.error = () => {}
  let page
  try {
    page = harness.render()
  } finally {
    console.error = realError
  }
  assert.ok(page.text.includes('control exploded'), 'the reason is shown: ' + page.text.slice(0, 200))
  assert.ok(page.buttonExact('重试') !== undefined || page.buttonExact('Retry') !== undefined)
})

test('the tab title follows the copied dictionary', () => {
  const harness = createHarness()
  const title = harness.renderTitle()
  assert.ok(/会话设置|Session settings/.test(title.text), title.text)
})
test('the header shows the session title when the standard kit carries one', async () => {
  const harness = createHarness()
  const sessionId = 'session-abcdef123456'
  await harness.service.refresh(sessionId)
  const page = harness.render(sessionId, {
    useSessions: (selector) => selector({ byId: { [sessionId]: { id: sessionId, title: '我的会话', cwd: '/home/me/project' } } }),
  })
  assert.ok(page.text.includes('我的会话'), 'title wins over cwd: ' + page.text.slice(0, 200))
  assert.ok(!page.text.includes('/home/me/project'), 'the cwd is not shown when a title exists')
  assert.ok(!page.text.includes('session-…456'), 'the truncated id is not the label')
  const line = page.find('div').find((node) => node.props.title === sessionId)
  assert.ok(line !== undefined, 'the whole session id stays in the title attribute')
})

test('the header falls back to the working directory when the title is absent', async () => {
  const harness = createHarness()
  const sessionId = 'session-abcdef123456'
  await harness.service.refresh(sessionId)
  const page = harness.render(sessionId, {
    useSessions: (selector) => selector({ byId: { [sessionId]: { id: sessionId, cwd: '/home/me/project' } } }),
  })
  assert.ok(page.text.includes('/home/me/project'), 'cwd is the label: ' + page.text.slice(0, 200))
  assert.ok(!page.text.includes('我的会话'))
  assert.ok(!page.text.includes('session-…456'), 'the truncated id is not the label')
  assert.ok(page.find('div').some((node) => node.props.title === sessionId))
})

test('the header falls back to the truncated id without a summary or without the kit', async () => {
  const harness = createHarness()
  const sessionId = 'session-abcdef123456'
  await harness.service.refresh(sessionId)
  // (a) the kit is there but has no row for this session
  const unknown = harness.render(sessionId, { useSessions: (selector) => selector({ byId: {} }) })
  assert.ok(unknown.text.includes('session-…456'), 'truncated id: ' + unknown.text.slice(0, 200))
  assert.ok(!unknown.text.includes(sessionId), 'the whole id is not printed in the header line')
  assert.ok(unknown.find('div').some((node) => node.props.title === sessionId), 'the whole id stays in the title attribute')
  // (b) a composition that omits the standard kit entirely must not crash
  const bare = harness.render(sessionId)
  assert.ok(bare.text.includes('session-…456'), 'absent useSessions still renders the fallback: ' + bare.text.slice(0, 200))
})
test('every control carries a stable id/name and the row label points at it', async () => {
  const harness = createHarness()
  // A key no HTML id may contain verbatim proves the escaping is real.
  harness.backend.registrations.registrations[0].items.push({ key: 'weird key/@#', type: 'text', title: 'Weird', default: '' })
  await harness.service.refresh(SESSION)
  const page = harness.render()
  const fields = [...page.find('input'), ...page.find('select'), ...page.find('textarea')]
  assert.equal(fields.length, 6, 'one field per declarative item')
  const ids = fields.map((field) => field.props.id)
  for (const field of fields) {
    assert.ok(typeof field.props.id === 'string' && field.props.id !== '', 'id present: ' + JSON.stringify(field.props))
    assert.ok(field.props.id.startsWith('session-settings-'), field.props.id)
    assert.equal(field.props.name, field.props.id, 'name mirrors the id')
    assert.ok(/^[A-Za-z0-9_-]+$/.test(field.props.id), 'DOM/CSS safe id: ' + field.props.id)
  }
  assert.equal(new Set(ids).size, ids.length, 'ids are unique: ' + JSON.stringify(ids))
  // Golden ids: the plugin id and every item key are escaped, deterministically.
  assert.deepEqual(ids.slice().sort(), [
    'session-settings-pane1-demo-2eplugin-count',
    'session-settings-pane1-demo-2eplugin-flag',
    'session-settings-pane1-demo-2eplugin-label',
    'session-settings-pane1-demo-2eplugin-list',
    'session-settings-pane1-demo-2eplugin-mode',
    'session-settings-pane1-demo-2eplugin-weird-20key-2f-40-23',
  ])
  const weird = fields.find((field) => field.props.id.includes('weird'))
  assert.ok(weird !== undefined, 'the escaped id is present: ' + JSON.stringify(ids))
  assert.ok(!/[\s/@#]/.test(weird.props.id), 'the raw key never reaches the id: ' + weird.props.id)
  assert.ok(weird.props.id.endsWith('-weird-20key-2f-40-23'), 'escape is deterministic: ' + weird.props.id)
  const labels = page.find('label')
  assert.equal(labels.length, 6, 'every default control has its own label')
  for (const label of labels) {
    assert.ok(ids.includes(label.props.htmlFor), 'label points at a rendered control: ' + String(label.props.htmlFor))
  }
  // A custom renderer replaces the control, so the label must NOT point at an
  // element that no longer exists.
  harness.service.registerRenderer('demo.plugin', 'label', function Custom() { return ReactStub.createElement('input', { id: 'custom' }) })
  const custom = harness.render()
  assert.ok(!custom.find('label').some((label) => label.props.htmlFor === 'session-settings-pane1-demo-2eplugin-label'), 'no dangling label')
})
test('control ids are scoped to the tab occurrence: two panes differ, one pane is stable', async () => {
  const idOf = (page) => page.find('input', (props) => props.type === 'checkbox')[0].props.id

  const left = createHarness(backendFixture(), { tabId: 'pane1' })
  await left.service.refresh(SESSION)
  const first = idOf(left.render())
  const again = idOf(left.render())
  assert.equal(first, 'session-settings-pane1-demo-2eplugin-flag')
  assert.equal(again, first, 'one tab keeps its ids across renders')

  const right = createHarness(backendFixture(), { tabId: 'pane2' })
  await right.service.refresh(SESSION)
  const other = idOf(right.render())
  assert.equal(other, 'session-settings-pane2-demo-2eplugin-flag')
  assert.notEqual(first, other, 'two panes never share a control id')
  assert.ok(!right.render().text.includes('session-settings-pane1'), 'no id leaks across occurrences')

  // A tab id that is not DOM-safe is escaped, not dropped or mangled.
  const odd = createHarness(backendFixture(), { tabId: 'tab/1' })
  await odd.service.refresh(SESSION)
  assert.equal(idOf(odd.render()), 'session-settings-tab-2f1-demo-2eplugin-flag')

  // A seat that never receives the hook context still renders valid ids.
  const bare = createHarness(backendFixture(), { tabId: null })
  await bare.service.refresh(SESSION)
  assert.equal(idOf(bare.render()), 'session-settings-pane-demo-2eplugin-flag')

  // The label follows the same occurrence-scoped id.
  const labelled = left.render()
  const checkboxId = idOf(labelled)
  assert.ok(labelled.find('label').some((label) => label.props.htmlFor === checkboxId), 'label htmlFor matches the scoped id')
  assert.ok(labelled.find('input', (props) => props.type === 'checkbox')[0].props.name === checkboxId)
})

test('a select whose stored value left the option list says so instead of showing option one', async () => {
  const backend = backendFixture()
  backend.values.resolved['demo.plugin'].mode = 'legacy'
  backend.values.overrides = { 'demo.plugin': { count: 7, mode: 'legacy' } }
  const harness = createHarness(backend)
  await harness.service.refresh(SESSION)
  const page = harness.render()
  const select = page.find('select')[0]
  assert.equal(select.props.value, '\u0000current', 'the disabled placeholder is what is selected')
  const options = page.find('option')
  assert.equal(options.length, 3, 'two declared options plus the placeholder')
  assert.equal(options[0].props.disabled, true, 'the placeholder can never be re-picked')
  assert.ok(page.textOf(options[0]).includes('当前值：legacy（不在选项中）'), page.textOf(options[0]))
  assert.ok(!page.textOf(options[1]).includes('legacy'), 'option one is not silently used as the current value')
})

test('stored entries nobody declares are listed with a two-step removal', async () => {
  const backend = backendFixture()
  backend.values.unregistered = { 'ghost.plugin': ['left', 'behind'] }
  const harness = createHarness(backend)
  await harness.service.refresh(SESSION)
  const page = harness.render()
  assert.ok(page.text.includes('未加载插件的残留设置'), page.text.slice(0, 400))
  assert.ok(page.text.includes('ghost.plugin'))
  assert.ok(page.text.includes('2 项'))
  assert.equal(page.find('input').length, 3, 'the orphan block adds no control that could edit it')
  // First click arms, second click removes: nothing is deleted by one click.
  page.buttonExact('清除').props.onClick()
  assert.equal(harness.calls.filter((call) => call.url.includes('values.drop')).length, 0)
  const armed = harness.render()
  assert.ok(armed.buttonExact('确认清除？') !== undefined, armed.text.slice(0, 400))
  armed.buttonExact('确认清除？').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 30))
  const after = harness.render()
  assert.ok(!after.text.includes('未加载插件的残留设置'), 'the block disappears once nothing is left')
  assert.ok(after.text.includes('已清除 2 项'), after.text.slice(0, 300))
  assert.deepEqual(harness.calls.filter((call) => call.url.includes('values.drop')).map((call) => call.body), [{ sessionId: SESSION, pluginId: 'ghost.plugin' }])
})

test('a host without values.drop reports it and leaves the rest of the page usable', async () => {
  const backend = backendFixture()
  backend.values.unregistered = { 'ghost.plugin': ['left'] }
  const harness = createHarness(backend)
  await harness.service.refresh(SESSION)
  harness.handler(() => ({ status: 404, body: { ok: false, error: { code: 'unknown-method', message: 'no such method' } } }))
  harness.render().buttonExact('清除').props.onClick()
  harness.render().buttonExact('确认清除？').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 30))
  const after = harness.render()
  assert.ok(after.text.includes('宿主版本较旧，暂不支持清除残留值'), after.text.slice(0, 400))
  assert.ok(!/只读|Read-only/.test(after.text), 'an older host is not a read-only condition')
  assert.equal(after.find('input', (props) => props.type === 'text')[0].props.disabled, false, 'the normal controls stay editable')
})

test('a background re-read keeps the page and says it is refreshing', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  const pending = harness.service.refresh(SESSION)
  await new Promise((resolve) => setTimeout(resolve, 2))
  const during = harness.render()
  assert.ok(during.text.includes('刷新中'), during.text.slice(0, 300))
  assert.ok(during.text.includes('演示插件'), 'the snapshot stays on screen while the re-read is in flight')
  assert.ok(!during.text.includes('正在读取设置'), 'a silent refresh never falls back to the loading placeholder')
  assert.equal(during.find('select').length, 1, 'controls never unmount during a re-read')
  await pending
  const after = harness.render()
  assert.ok(!after.text.includes('刷新中'), 'the indicator clears when the read settles')
})

test('a failed background re-read keeps the values and only adds a notice', async () => {
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  harness.backend.failGet = true
  await harness.service.refresh(SESSION)
  const page = harness.render()
  assert.ok(page.text.includes('刷新失败，下面显示的是上次读取的值'), page.text.slice(0, 300))
  assert.ok(page.text.includes('演示插件'), 'the last good snapshot is still rendered')
  assert.equal(page.find('select').length, 1, 'controls stay, so the failure does not blank the page')
  // And the next read that works retires the line it produced.
  harness.backend.failGet = false
  await harness.service.refresh(SESSION)
  const recovered = harness.render()
  assert.ok(!recovered.text.includes('刷新失败'), recovered.text.slice(0, 300))
})

/* ------------------------------------------------- template layer (v1.3) */

/** The collapsible block's own header button (collapsed by default). */
const blockToggle = (page) => page.find('button').find((button) => page.textOf(button).includes('模板（'))
const templateCalls = (harness, method) => harness.calls.filter((call) => call.url.includes('/' + method))

test('an older host without the template methods hides the template layer and keeps the page usable', async () => {
  // The default fixture answers 404 unknown-method for every template method.
  const harness = createHarness()
  await harness.service.refresh(SESSION)
  await harness.templates.list(SESSION)
  const page = harness.render()
  assert.ok(!page.text.includes('工作区模板'), 'no template strip: ' + page.text.slice(0, 240))
  assert.equal(blockToggle(page), undefined, 'no template block')
  assert.ok(!/版本不匹配|version mismatch/.test(page.text), 'an old host is not an error bar')
  assert.ok(!/只读|Read-only/.test(page.text), 'an old host is not a read-only page either')
  assert.equal(page.find('input', (props) => props.type === 'checkbox').length, 1, 'the session controls still render')
  assert.equal(page.find('input', (props) => props.type === 'checkbox')[0].props.disabled, false, 'and stay editable')
})

test('a template store that cannot be used shows the reason and offers no button at all', async () => {
  const backend = templatesFixture({ available: false, reason: 'storageDomain.open failed: disk is full' })
  const harness = createHarness(backend)
  await harness.service.refresh(SESSION)
  await harness.templates.list(SESSION)
  const page = harness.render()
  assert.ok(page.text.includes('模板不可用'), page.text.slice(0, 300))
  assert.ok(page.text.includes('disk is full'), 'the host reason is shown: ' + page.text.slice(0, 300))
  assert.equal(blockToggle(page), undefined, 'the template list block is hidden entirely')
})

test('a listing in flight for one session never answers the next session', async () => {
  const backend = templatesFixture()
  const harness = createHarness(backend)
  // Each session gets its own workspace, so the page's state says which one won.
  harness.handler((url, body) => {
    if (url.includes('templates.list')) {
      const id = typeof body.sessionId === 'string' ? body.sessionId : 'none'
      return {
        status: 200,
        body: { ok: true, value: {
          templates: backend.templates.templates,
          workspace: { workspaceId: 'w-' + id, title: 'WS ' + id, path: 'D:/' + id, defaultTemplateId: null, defaultTemplateName: null },
          storage: { available: true, backend: 'storageDomain', reason: null },
        } },
      }
    }
    return backendHandler(backend)(url, body)
  })
  const first = harness.templates.ensure('s1')
  const second = harness.templates.ensure('s2')
  await Promise.all([first, second])
  assert.equal(harness.templates.snapshot().workspace.workspaceId, 'w-s2',
    'the block must end up on the session it was asked for, not the one that happened to be in flight')
})

test('a write the host never answers releases the page instead of freezing it', async () => {
  const previous = globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__
  globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__ = 25
  try {
    const harness = createHarness(backendFixture(), { hang: ['values.set'], hangCount: 1 })
    let rejected = null
    await harness.service.setValue('demo.plugin', 'count', SESSION, 7).catch((error) => { rejected = error })
    assert.ok(rejected !== null, 'a write the host never answers must fail loudly, not hang forever')
    assert.equal(rejected.code, 'timeout')
    // The queue is not stuck behind the dead write: the next one goes through.
    await harness.service.setValue('demo.plugin', 'count', SESSION, 8)
    const resolved = await harness.service.getResolved('demo.plugin', SESSION)
    assert.equal(resolved.count, 8)
  } finally {
    if (previous === undefined) delete globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__
    else globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__ = previous
  }
})

/** Request bodies of one bridge method (templateCalls yields URLs). */
const bodiesOf = (harness, method) => harness.calls
  .filter((call) => call.url.includes('/' + method))
  .map((call) => call.body)

/** Open the template block: its row actions are not rendered while collapsed. */
function openBlock(harness) {
  const page = harness.render()
  const toggle = blockToggle(page)
  assert.ok(toggle !== undefined, 'the template block toggle exists')
  toggle.props.onClick()
  return harness.render()
}

test('the template block starts collapsed and shows the empty state only when opened', async () => {
  const harness = createHarness(templatesFixture({ templates: [] }))
  await harness.templates.ensure(SESSION)
  const page = harness.render()
  assert.ok(page.text.includes('工作区模板'), 'the strip is visible')
  assert.ok(!page.text.includes('还没有模板'), 'the list body stays collapsed')
  const opened = openBlock(harness)
  assert.ok(opened.text.includes('还没有模板'), 'opening it shows the empty state')
})

test('save as template offers the workspace directory name and sends it', async () => {
  const harness = createHarness(templatesFixture())
  await harness.templates.ensure(SESSION)
  harness.render().buttonExact('保存为模板').props.onClick()
  const form = harness.render()
  const field = form.find('input').find((node) => node.props.value === 'dsh-session-settings')
  assert.ok(field !== undefined, 'the name is prefilled from the workspace path: ' + form.text.slice(0, 300))
  form.buttonExact('保存').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 50))
  const sent = bodiesOf(harness, 'templates.save')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].sessionId, SESSION)
  assert.equal(sent[0].name, 'dsh-session-settings')
  assert.ok(harness.render().text.includes('已保存模板「dsh-session-settings」'), 'the block confirms the name it stored')
})

test('applying a template needs two clicks and then re-reads the session values', async () => {
  const harness = createHarness(templatesFixture())
  await harness.templates.ensure(SESSION)
  await harness.service.refresh(SESSION)
  const before = harness.calls.filter((call) => call.url.includes('values.get')).length
  harness.render().buttonExact('应用模板…').props.onClick()
  const picker = harness.render()
  const row = picker.buttonExact('研究')
  assert.ok(row !== undefined, 'the picker lists the template: ' + picker.text.slice(0, 300))
  row.props.onClick()
  assert.equal(bodiesOf(harness, 'templates.apply').length, 0, 'the first click only arms')
  const armed = harness.render()
  assert.ok(armed.text.includes('应用模板会整体替换本会话的设置'), armed.text.slice(0, 400))
  const confirm = armed.buttonExact('确认应用「研究」？') ?? armed.buttonExact('确认应用？')
  assert.ok(confirm !== undefined, armed.text.slice(0, 400))
  confirm.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(bodiesOf(harness, 'templates.apply').length, 1)
  assert.ok(harness.calls.filter((call) => call.url.includes('values.get')).length > before, 'the session values are re-read after an apply')
})

test('updating a template needs two clicks and says copied sessions are left alone', async () => {
  const harness = createHarness(templatesFixture())
  await harness.templates.ensure(SESSION)
  openBlock(harness).buttonExact('更新').props.onClick()
  assert.equal(bodiesOf(harness, 'templates.save').length, 0, 'the first click only arms')
  const armed = harness.render()
  assert.ok(armed.text.includes('更新只替换模板内容'), armed.text.slice(0, 400))
  armed.buttonExact('确认更新？').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 50))
  const sent = bodiesOf(harness, 'templates.save')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].templateId, 'tpl-1')
  assert.equal(sent[0].sessionId, SESSION)
})

test('deleting a template says how many workspace defaults it cleared', async () => {
  const backend = templatesFixture({
    workspace: { workspaceId: 'w1', title: '演示工作区', path: 'D:/work/dsh-session-settings', defaultTemplateId: 'tpl-1', defaultTemplateName: '研究' },
  })
  const harness = createHarness(backend)
  await harness.templates.ensure(SESSION)
  openBlock(harness).buttonExact('删除').props.onClick()
  assert.equal(bodiesOf(harness, 'templates.remove').length, 0, 'the first click only arms')
  const armed = harness.render()
  assert.ok(armed.text.includes('删除不影响已经抄过它的会话'), armed.text.slice(0, 400))
  armed.buttonExact('确认删除？').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(bodiesOf(harness, 'templates.remove').length, 1)
  assert.ok(harness.render().text.includes('并清除了 1 个工作区默认指针'), harness.render().text.slice(0, 400))
})

test('a name the host deduped is shown as the host stored it', async () => {
  const harness = createHarness(templatesFixture())
  await harness.templates.ensure(SESSION)
  harness.render().buttonExact('保存为模板').props.onClick()
  const form = harness.render()
  const field = form.find('input').find((node) => node.props.value === 'dsh-session-settings')
  field.props.onChange({ target: { value: '研究' } })
  harness.render().buttonExact('保存').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.ok(harness.render().text.includes('重名，已保存为「研究 (2)」'), harness.render().text.slice(0, 400))
})

test('set default and clear default move the workspace pointer', async () => {
  const harness = createHarness(templatesFixture())
  await harness.templates.ensure(SESSION)
  openBlock(harness).buttonExact('设为默认').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  let sent = bodiesOf(harness, 'workspace.default.set')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].templateId, 'tpl-1')
  assert.ok(harness.render().text.includes('默认：研究'), harness.render().text.slice(0, 400))
  const clear = harness.render().buttonExact('清除默认')
  assert.ok(clear !== undefined, 'a default now exists, so it can be cleared')
  clear.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  sent = bodiesOf(harness, 'workspace.default.set')
  assert.equal(sent.length, 2)
  assert.equal(sent[1].templateId, null)
})

test('a session outside any workspace shows 未识别工作区 and cannot set a workspace default', async () => {
  const harness = createHarness(templatesFixture({ workspace: null }))
  await harness.templates.ensure(SESSION)
  const page = openBlock(harness)
  assert.ok(page.text.includes('未识别工作区'), page.text.slice(0, 400))
  const setDefault = page.buttonExact('设为默认')
  assert.ok(setDefault !== undefined, 'the row still renders')
  assert.equal(setDefault.props.disabled, true, 'no workspace, so the pointer cannot be moved')
  assert.equal(page.buttonExact('清除默认'), undefined, 'and nothing can be cleared either')
})

test('the sessionTemplates service mirrors the bridge methods and notifies after a mutation', async () => {
  const harness = createHarness(templatesFixture())
  await harness.templates.ensure(SESSION)
  for (const method of ['subscribe', 'save', 'remove', 'apply', 'setDefault', 'snapshot', 'ensure', 'refresh']) {
    assert.equal(typeof harness.templates[method], 'function', method + ' must exist')
  }
  let events = 0
  const off = harness.templates.subscribe(() => { events += 1 })
  await harness.templates.save({ sessionId: SESSION, name: '另一个' })
  assert.ok(events > 0, 'a mutation notifies subscribers')
  off()
})

test('rename sends the template id and the new name, never a session id', async () => {
  const harness = createHarness(templatesFixture())
  await harness.templates.ensure(SESSION)
  await harness.templates.save({ templateId: 'tpl-1', name: '改过的名字' })
  const sent = bodiesOf(harness, 'templates.save')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].templateId, 'tpl-1')
  assert.equal(sent[0].name, '改过的名字')
  assert.equal(sent[0].sessionId, undefined, 'a rename must not carry a session')
})

test('a failed template action reports inside the block and leaves the page writable', async () => {
  const backend = templatesFixture()
  const harness = createHarness(backend)
  await harness.templates.ensure(SESSION)
  await harness.service.refresh(SESSION)
  harness.handler((url, body) => url.includes('templates.save')
    ? { status: 500, body: { ok: false, error: { code: 'internal', message: 'boom' } } }
    : backendHandler(backend)(url, body))
  harness.render().buttonExact('保存为模板').props.onClick()
  harness.render().buttonExact('保存').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  const after = harness.render()
  assert.ok(after.text.includes('宿主内部错误'), after.text.slice(0, 400))
  assert.ok(!/只读|Read-only/.test(after.text), 'a failed template action never turns the page read-only')
  assert.equal(after.find('input', (props) => props.type === 'checkbox')[0].props.disabled, false, 'the session controls stay editable')
})

test('a template read that fails outright says why instead of vanishing', async () => {
  const backend = templatesFixture()
  const harness = createHarness(backend)
  harness.handler((url, body) => url.includes('templates.list')
    ? { status: 500, body: { ok: false, error: { code: 'internal', message: 'boom' } } }
    : backendHandler(backend)(url, body))
  await harness.templates.ensure(SESSION)
  const page = harness.render()
  assert.ok(/模板(不可用|存储不可用)/.test(page.text), page.text.slice(0, 400))
  assert.ok(page.text.includes('宿主内部错误'), 'the reason is spelled out: ' + page.text.slice(0, 400))
})

/* ---------------------------------------------------- v1.4: the subtree */

/** A parent workspace with three registered workspaces below it. */
function cascadeFixture(overrides = {}) {
  return templatesFixture(Object.assign({
    workspace: { workspaceId: 'w1', title: 'dsh-plugins', path: 'D:/projects/dsh-plugins', defaultTemplateId: null, defaultTemplateName: null },
    descendants: [
      { workspaceId: 'w2', title: 'dsh-session-settings', path: 'D:/projects/dsh-plugins/dsh-session-settings', depth: 1, defaultTemplateId: null, defaultTemplateName: null },
      { workspaceId: 'w3', title: 'dsh-prompt-history', path: 'D:/projects/dsh-plugins/dsh-prompt-history', depth: 1, defaultTemplateId: 'tpl-old', defaultTemplateName: '旧方案' },
      { workspaceId: 'w4', title: 'nested', path: 'D:/projects/dsh-plugins/dsh-session-settings/sub', depth: 2, defaultTemplateId: null, defaultTemplateName: null },
    ],
  }, overrides))
}

test('a parent workspace asks before the default reaches the workspaces below', async () => {
  const harness = createHarness(cascadeFixture())
  await harness.templates.ensure(SESSION)
  openBlock(harness).buttonExact('设为默认').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(bodiesOf(harness, 'workspace.default.set').length, 0, 'nothing is written before the second click')

  const panel = harness.render()
  assert.ok(panel.text.includes('这个工作区下面还有 3 个已注册工作区'), panel.text.slice(0, 700))
  assert.ok(panel.text.includes('将覆盖：旧方案'), 'a row that already has another default says so')
  // Only w3 has a default to replace; the other two rows are "no default", so
  // the warning must name 1, not the 3 ticked rows.
  const confirm = panel.buttonExact('将覆盖 1 个，确认？')
  assert.ok(confirm !== undefined, 'the button names how many defaults it replaces: ' + panel.text.slice(0, 700))
  confirm.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 80))
  const sent = bodiesOf(harness, 'workspace.default.set')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].workspaceIds, ['w2', 'w3', 'w4'])
  assert.ok(harness.render().text.includes('已把「研究」设为 3 个工作区的默认模板'), harness.render().text.slice(0, 700))
})

test('unchecking a row leaves that workspace alone', async () => {
  const harness = createHarness(cascadeFixture())
  await harness.templates.ensure(SESSION)
  openBlock(harness).buttonExact('设为默认').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  const panel = harness.render()
  const rows = panel.find('button').filter((node) => panel.textOf(node).trim().startsWith('☑'))
  assert.equal(rows.length, 3, 'every row starts checked')
  rows[0].props.onClick()
  const after = harness.render()
  const confirm = after.buttonExact('将覆盖 1 个，确认？')
  assert.ok(confirm !== undefined, after.text.slice(0, 700))
  confirm.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 80))
  const sent = bodiesOf(harness, 'workspace.default.set')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].workspaceIds, ['w3', 'w4'])
})

test('with nothing below, one click still sets the default immediately', async () => {
  const harness = createHarness(templatesFixture({ descendants: [] }))
  await harness.templates.ensure(SESSION)
  openBlock(harness).buttonExact('设为默认').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  const sent = bodiesOf(harness, 'workspace.default.set')
  assert.equal(sent.length, 1, 'no list, no second click')
  assert.equal(sent[0].workspaceIds, undefined)
})

test('the clear button says it will not reach the workspaces below', async () => {
  const harness = createHarness(cascadeFixture({
    workspace: { workspaceId: 'w1', title: 'dsh-plugins', path: 'D:/projects/dsh-plugins', defaultTemplateId: 'tpl-1', defaultTemplateName: '研究' },
  }))
  await harness.templates.ensure(SESSION)
  openBlock(harness)
  await new Promise((resolve) => setTimeout(resolve, 80))
  const page = harness.render()
  assert.ok(page.text.includes('清除只影响当前工作区'), page.text.slice(0, 800))
})

test('a cascade that half fails reports both halves instead of claiming success', async () => {
  const harness = createHarness(cascadeFixture({ failTargets: ['w3'] }))
  await harness.templates.ensure(SESSION)
  openBlock(harness).buttonExact('设为默认').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 60))
  harness.render().buttonExact('将覆盖 1 个，确认？').props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 100))
  // The failed entry names the workspace; the count is computed from updated[]
  // minus the caller's own row (which succeeded here).
  assert.ok(harness.render().text.includes('已更新 2 个；1 个失败（dsh-prompt-history）'), harness.render().text.slice(0, 800))
})

test('a subtree read in flight for one session never answers another', async () => {
  const harness = createHarness(cascadeFixture())
  await harness.templates.ensure(SESSION)
  // Both asks happen before either answer lands: the second must NOT be served
  // by the first one's promise, or this session would be offered the other
  // session's list of workspaces.
  const first = harness.templates.ensureWorkspaces('s1')
  const second = harness.templates.ensureWorkspaces('s2')
  await Promise.all([first, second])
  const asked = harness.calls.filter((call) => call.url.includes('workspaces.list')).map((call) => call.body.sessionId)
  assert.deepEqual(asked, ['s1', 's2'], 'each session reads its own subtree')
})

test('an older host says it cannot list sub-workspaces, without claiming a write', async () => {
  // No "descendants" in the fixture, so the host answers unknown-method.
  const harness = createHarness(templatesFixture())
  await harness.templates.ensure(SESSION)
  openBlock(harness)
  await new Promise((resolve) => setTimeout(resolve, 60))
  const page = harness.render()
  assert.ok(page.text.includes('这个宿主不提供子工作区列表'), page.text.slice(0, 700))
  assert.ok(!page.text.includes('只设置当前工作区'), 'nothing was written, so nothing may claim a write: ' + page.text.slice(0, 700))
  assert.equal(bodiesOf(harness, 'workspace.default.set').length, 0)
})

test('the browser sessionTemplates service forwards the v1.4 members', async () => {
  const harness = createHarness(templatesFixture({ descendants: [] }))
  assert.equal(typeof harness.templates.ensureWorkspaces, 'function', 'ensureWorkspaces must be on the service')
  assert.equal(typeof harness.templates.prepareDefault, 'function', 'prepareDefault must be on the service')
  await harness.templates.ensure(SESSION)
  await harness.templates.setDefault(SESSION, 'tpl-1', ['w2'])
  const sent = bodiesOf(harness, 'workspace.default.set')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].workspaceIds, ['w2'], 'the third argument must reach the wire')
})

test('a read the host never answers does not block the writes behind it', async () => {
  const previous = globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__
  globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__ = 25
  try {
    const harness = createHarness(backendFixture(), { hang: ['values.get'], hangCount: 1 })
    // Queued first, and never answered: without a deadline it would own the
    // queue forever and the write below would silently never be sent.
    const stuck = harness.service.refresh(SESSION).catch((error) => error)
    const written = harness.service.setValue('demo.plugin', 'count', SESSION, 42)
    const outcome = await Promise.race([
      written.then(() => 'written', () => 'failed'),
      new Promise((resolve) => setTimeout(() => resolve('blocked'), 3000)),
    ])
    await stuck
    assert.equal(outcome, 'written', 'the write must go through despite the dead read')
    assert.equal(bodiesOf(harness, 'values.set').length, 1)
  } finally {
    if (previous === undefined) delete globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__
    else globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__ = previous
  }
})



