/*
 * dsh-session-settings — browser half (T4/T5).
 *
 * Registers one native right-sidebar tab through the official registry
 * (sidebarRightTabs), renders the per-session settings page, and provides the
 * browser-side sessionSettings service other client plugins consume.
 *
 * Wire contract: docs/protocol-v1.md (frozen), extended by protocol v1.3
 * (docs/design-v2-templates.md). The host methods, in full:
 *   registrations.list / values.get / values.set / values.reset / values.drop
 *   templates.list / templates.save / templates.remove / templates.apply
 *   workspace.default.set
 * There is no other transport, no import beyond the module table's react, and
 * no build step: this file is the shipped artifact. Style uses host theme
 * tokens only; copy comes from the registrant's locale dictionary with a
 * built-in zh/en fallback that follows the host language.
 *
 * Two layers live here. The session layer (v1) owns per-session plugin values;
 * the template layer (v1.3) owns global, named copies of such values. A
 * template is an INITIALISER: a session copies one once and owns its values
 * afterwards, so nothing in the template layer is ever read at resolve time.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-settings',
  factory: function (require) {
    var React = require('react')
    var h = React.createElement

    /* ------------------------------------------------------------ contract */

    var SERVICE_KEY = 'sessionSettings'
    var TAB_ID = 'session-settings'
    var TAB_KIND = 'session-settings'
    /** Host route prefix (protocol §1): the client must build it relative to
     *  the page base — a leading slash would drop a reverse-proxy prefix. */
    var ROUTE_PREFIX = 'session-settings/api/'
    var METHOD_LIST = 'registrations.list'
    var METHOD_GET = 'values.get'
    var METHOD_SET = 'values.set'
    var METHOD_RESET = 'values.reset'
    /** v1.2: removes stored entries no live registration covers. */
    var METHOD_DROP = 'values.drop'
    /** v1.3 (docs/design-v2-templates.md): the workspace template layer. A
     *  template is an INITIALISER — a session copies one once and owns its
     *  values afterwards, so none of these methods touch the resolve path. */
    var METHOD_TEMPLATES_LIST = 'templates.list'
    var METHOD_TEMPLATES_SAVE = 'templates.save'
    var METHOD_TEMPLATES_REMOVE = 'templates.remove'
    var METHOD_TEMPLATES_APPLY = 'templates.apply'
    var METHOD_DEFAULT_SET = 'workspace.default.set'
    /** v1.4: the workspaces below this one. Read-only, and the only way the page
     *  can learn that other workspaces exist at all. */
    var METHOD_WORKSPACES_LIST = 'workspaces.list'
    /** Placeholder origin for the non-DOM case; never actually requested. */
    var PLACEHOLDER_ORIGIN = 'http://dsh.internal/'
    /** Codes that mean "the bridge or the storage behind it cannot be used":
     *  the page keeps rendering but every control goes read-only. */
    var READ_ONLY_CODES = {
      forbidden: true,
      unauthorized: true,
      'authentication-unavailable': true,
      'method-not-allowed': true,
      'unknown-method': true,
      'storage-unavailable': true,
      network: true,
    }
    var PLUGIN_TAG = '[dsh-session-settings]'

    /* --------------------------------------------------------------- glyph */

    /** The guide card's glyph: two slider rails with a handle on each, drawn
     *  on `currentColor` so every surface inks it itself (the shipped guide
     *  asks for 26 beside a description and 22 on a bare title, the start-page
     *  card for 16). `guide[].icon` takes a component, not an element, so this
     *  is a function of the props the host passes: `size`, and `className`
     *  where it has one. Rails stop short of their handle so the two strokes
     *  never overlap at small sizes. */
    function SettingsGlyph(props) {
      var given = props !== null && typeof props === 'object' ? props : {}
      var size = typeof given.size === 'number' ? given.size : 16
      var stroke = { stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        className: given.className,
      },
      h('path', Object.assign({ d: 'M2.6 5.1h1.45M8.65 5.1h4.75' }, stroke)),
      h('circle', { cx: 6.35, cy: 5.1, r: 1.35, stroke: 'currentColor', strokeWidth: 1.2 }),
      h('path', Object.assign({ d: 'M2.6 10.9h4.8M11.95 10.9h1.45' }, stroke)),
      h('circle', { cx: 9.75, cy: 10.9, r: 1.35, stroke: 'currentColor', strokeWidth: 1.2 }))
    }

    /* --------------------------------------------------------------- copy */

    /** Built-in dictionaries. Own UI strings only — texts that arrive from a
     *  registrant go through that registrant's dictionary first. */
    var OWN_TEXT = {
      zh: {
        title: '会话设置',
        tabDescription: '每个会话独立的插件配置',
        sessionLabel: '当前会话',
        changed: '本会话已改 {n} 项',
        unchanged: '本会话尚未修改任何配置',
        resetAll: '全部恢复默认',
        confirmResetAll: '确认全部恢复？',
        resetGroup: '整组恢复',
        confirmResetGroup: '确认整组恢复？',
        resetItem: '恢复默认',
        overridden: '已覆盖',
        defaultValue: '默认：{value}',
        loading: '正在读取设置…',
        retry: '重试',
        readOnly: '只读',
        emptyTitle: '当前没有插件注册会话设置',
        emptyBody: '插件在宿主侧调用 ctx.sessionSettings.register(...) 注册声明式选项后，它们的配置会按插件分组出现在这里。',
        noItems: '该插件没有声明任何配置项。',
        noSession: '还没有选中的会话，无法读取会话设置。',
        linesHint: '每行一项',
        dismiss: '知道了',
        errorTitle: '读取会话设置失败',
        errorBody: '读取失败时不会显示任何可写控件，以免把未知的值写回宿主。请重试，或稍后再打开本页。',
        numberInvalid: '请输入数字',
        controlUnavailable: '这个选项由它自己的插件控件编辑。控件当前没有加载，所以这里不能修改，已有的配置保持不变。',
        refreshing: '刷新中',
        currentNotListed: '当前值：{value}（不在选项中）',
        orphanTitle: '未加载插件的残留设置',
        orphanBody: '这些值来自已停用或改名的插件。这里不能编辑，可以清除。',
        orphanItems: '{n} 项',
        orphanRemove: '清除',
        orphanRemoveAll: '全部清除',
        orphanConfirm: '确认清除？',
        orphanConfirmAll: '确认全部清除？',
        orphanOptionGone: '（选项已不存在）',
        orphanDone: '已清除 {n} 项',
        // v1.3 workspace templates: an initialiser, never a runtime layer.
        templateTitle: '工作区模板',
        templateNoWorkspace: '未识别工作区',
        templateDefault: '默认：{name}',
        templateNoDefault: '未设置默认模板',
        templateSaveAs: '保存为模板',
        templateApplyPick: '应用模板…',
        templateClearDefault: '清除默认',
        templateToggleOpen: '▾ 模板（{n}）',
        templateToggleClosed: '▸ 模板（{n}）',
        templateEmpty: '还没有模板',
        templateItems: '{n} 项',
        templateDefaultBadge: '默认',
        templateApply: '应用',
        templateUpdate: '更新',
        templateSetDefault: '设为默认',
        templateRename: '改名',
        templateRemove: '删除',
        templateConfirmApply: '确认应用「{name}」？',
        templateConfirmUpdate: '确认更新？',
        templateConfirmRemove: '确认删除？',
        templateWarnApply: '应用模板会整体替换本会话的设置，手改的内容会丢失。',
        templateWarnUpdate: '更新只替换模板内容，不影响已经抄过它的会话。',
        templateWarnRemove: '删除不影响已经抄过它的会话；指向它的工作区默认会被清除。',
        templateSaved: '已保存模板「{name}」',
        templateSavedDeduped: '重名，已保存为「{name}」',
        templateUpdated: '已更新模板「{name}」',
        templateRenamed: '已改名为「{name}」',
        templateRemoved: '已删除模板「{name}」',
        templateRemovedWithDefaults: '已删除模板「{name}」，并清除了 {n} 个工作区默认指针',
        templateApplied: '已应用模板「{name}」，写入 {n} 项',
        templateDefaultSet: '已把「{name}」设为工作区默认模板',
        templateDefaultCleared: '已清除工作区默认模板',
        templateUnavailable: '模板不可用：{reason}',
        templateFallbackName: '模板',
        templateNameLabel: '模板名称',
        templateSave: '保存',
        templateCancel: '取消',
        // v1.4: one default can be the starting point for a whole subtree.
        templateCascadeHint: '这个工作区下面还有 {n} 个已注册工作区。要一起设成默认吗？已经开始的会话不受影响。',
        templateCascadeWillOverwrite: '将覆盖：{name}',
        templateCascadeNoDefault: '无默认',
        templateCascadeSame: '已相同',
        templateConfirmCascade: '应用到 {n} 个工作区',
        templateConfirmCascadeOverwrite: '将覆盖 {n} 个，确认？',
        templateSetDefaultMany: '已把「{name}」设为 {n} 个工作区的默认模板',
        templateSetDefaultPartial: '已更新 {ok} 个，{failed} 个失败',
        templateClearOnlyCurrent: '清除只影响当前工作区；下面 {n} 个工作区仍用它们各自的默认。',
        templateCascadeUnsupported: '这个宿主不提供子工作区列表，所以「设为默认」只影响当前工作区。',
        templateSetDefaultPartialNamed: '已更新 {ok} 个；{failed} 个失败（{name}）',
      },
      en: {
        title: 'Session settings',
        tabDescription: 'Per-session plugin configuration',
        sessionLabel: 'Session',
        changed: '{n} changed in this session',
        unchanged: 'Nothing changed in this session yet',
        resetAll: 'Reset all',
        confirmResetAll: 'Confirm reset all?',
        resetGroup: 'Reset group',
        confirmResetGroup: 'Confirm group reset?',
        resetItem: 'Reset',
        overridden: 'overridden',
        defaultValue: 'default: {value}',
        loading: 'Loading settings…',
        retry: 'Retry',
        readOnly: 'Read-only',
        emptyTitle: 'No plugin registers session settings yet',
        emptyBody: 'Once a plugin calls ctx.sessionSettings.register(...) on the host side, its options appear here grouped by plugin.',
        noItems: 'This plugin declares no items.',
        noSession: 'No session is selected, so session settings cannot be read.',
        linesHint: 'one entry per line',
        dismiss: 'Dismiss',
        errorTitle: 'Could not read session settings',
        errorBody: 'No writable control is shown while a read is failing, so an unknown value is never written back to the host. Retry, or reopen this page later.',
        numberInvalid: 'Enter a number',
        controlUnavailable: 'This option is edited by its own plugin control. That control is not loaded right now, so it cannot be changed here and the stored value stays as it is.',
        refreshing: 'Refreshing',
        currentNotListed: 'current: {value} (not in the list)',
        orphanTitle: 'Settings left by plugins that are not loaded',
        orphanBody: 'These belong to plugins that are disabled or renamed. They cannot be edited here, but can be removed.',
        orphanItems: '{n} items',
        orphanRemove: 'Remove',
        orphanRemoveAll: 'Remove all',
        orphanConfirm: 'Remove?',
        orphanConfirmAll: 'Remove all?',
        orphanOptionGone: ' (option no longer exists)',
        orphanDone: 'Removed {n} items',
        templateTitle: 'Workspace templates',
        templateNoWorkspace: 'No workspace recognised',
        templateDefault: 'default: {name}',
        templateNoDefault: 'No default template',
        templateSaveAs: 'Save as template',
        templateApplyPick: 'Apply template…',
        templateClearDefault: 'Clear default',
        templateToggleOpen: '▾ Templates ({n})',
        templateToggleClosed: '▸ Templates ({n})',
        templateEmpty: 'No templates yet',
        templateItems: '{n} items',
        templateDefaultBadge: 'default',
        templateApply: 'Apply',
        templateUpdate: 'Update',
        templateSetDefault: 'Set default',
        templateRename: 'Rename',
        templateRemove: 'Delete',
        templateConfirmApply: 'Apply “{name}”?',
        templateConfirmUpdate: 'Confirm update?',
        templateConfirmRemove: 'Confirm delete?',
        templateWarnApply: 'Applying a template replaces this session’s settings as a whole; anything changed by hand is lost.',
        templateWarnUpdate: 'Updating only replaces the template content; sessions that already copied it are untouched.',
        templateWarnRemove: 'Deleting does not affect sessions that already copied it; workspace defaults pointing at it are cleared.',
        templateSaved: 'Saved template “{name}”',
        templateSavedDeduped: 'Name taken, saved as “{name}”',
        templateUpdated: 'Updated template “{name}”',
        templateRenamed: 'Renamed to “{name}”',
        templateRemoved: 'Deleted template “{name}”',
        templateRemovedWithDefaults: 'Deleted template “{name}” and cleared {n} workspace default pointer(s)',
        templateApplied: 'Applied template “{name}”, wrote {n} items',
        templateDefaultSet: '“{name}” is now this workspace’s default template',
        templateDefaultCleared: 'Cleared the workspace default template',
        templateUnavailable: 'Templates unavailable: {reason}',
        templateFallbackName: 'Template',
        templateNameLabel: 'Template name',
        templateSave: 'Save',
        templateCancel: 'Cancel',
        // v1.4: one default can be the starting point for a whole subtree.
        templateCascadeHint: '{n} registered workspaces sit below this one. Set the default for them too? Sessions that already started are not affected.',
        templateCascadeWillOverwrite: 'overwrites: {name}',
        templateCascadeNoDefault: 'no default',
        templateCascadeSame: 'already the same',
        templateConfirmCascade: 'Apply to {n} workspaces',
        templateConfirmCascadeOverwrite: 'Overwrite {n}, confirm?',
        templateSetDefaultMany: 'Made “{name}” the default for {n} workspaces',
        templateSetDefaultPartial: 'Updated {ok}; {failed} failed',
        templateClearOnlyCurrent: 'Clearing affects this workspace only; the {n} workspaces below keep their own defaults.',
        templateCascadeUnsupported: 'This host does not list sub-workspaces, so setting a default affects this workspace only.',
        templateSetDefaultPartialNamed: 'Updated {ok}; {failed} failed ({name})',
      },
    }

    /** Human wording per protocol §6 code, plus the two client-side ones. */
    var CODE_TEXT = {
      forbidden: ['宿主拒绝了这次请求（信任校验未通过）。', 'The host rejected this request (trust check failed).'],
      unauthorized: ['登录凭据缺失或已过期。请通过 DSH 提供的登录入口重新打开本页。', 'Authentication is missing or expired. Reopen this page through DSH’s signed-in entry URL.'],
      'authentication-unavailable': ['宿主认证服务当前不可用，请稍后重试。', 'Host authentication is unavailable. Please retry later.'],
      'method-not-allowed': ['宿主接口只接受 POST。', 'The host endpoint accepts POST only.'],
      'unknown-method': ['宿主接口版本不匹配（没有这个方法）。', 'The host does not provide that method (version mismatch).'],
      'bad-request': ['请求参数不合法。', 'The request was malformed.'],
      'unknown-plugin': ['该插件已不在宿主注册表中。', 'That plugin is no longer registered on the host.'],
      'unknown-item': ['该设置项已不存在。', 'That setting item no longer exists.'],
      conflict: ['写入冲突：宿主上的值已被改动，已重新读取最新值。', 'Write conflict: the host value changed; the latest state was reloaded.'],
      'storage-unavailable': ['宿主存储不可用，本页暂时只读。', 'Host storage is unavailable; this page is read-only for now.'],
      internal: ['宿主内部错误。', 'The host hit an internal error.'],
      network: ['无法连接宿主接口。', 'Could not reach the host endpoint.'],
      http: ['宿主接口返回了非预期响应。', 'The host endpoint answered unexpectedly.'],
      // Client-side codes: a background refresh that failed while the page kept
      // showing the last good snapshot, and an older host that has no
      // values.drop yet. Neither turns the page read-only.
      'refresh-failed': ['刷新失败，下面显示的是上次读取的值', 'Refresh failed; showing the values read last time'],
      'host-too-old': ['宿主版本较旧，暂不支持清除残留值', 'The host version is older and cannot remove these yet'],
      // A write the host never answered: the page stopped waiting and will
      // re-read on its own, so the controls come back instead of freezing.
      timeout: ['宿主长时间没有响应，已停止等待；稍后会自动重新读取。', 'The host did not answer in time, so the page stopped waiting; it will re-read shortly.'],
    }

    function makeOwnT(lang) {
      var dict = lang === 'en' ? OWN_TEXT.en : OWN_TEXT.zh
      return function (key, params) {
        var text = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key
        if (params === undefined || params === null) return text
        return text.replace(/\{(\w+)\}/g, function (match, name) {
          return Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match
        })
      }
    }

    function codeText(code, lang) {
      var entry = Object.prototype.hasOwnProperty.call(CODE_TEXT, code) ? CODE_TEXT[code] : undefined
      if (entry === undefined) return lang === 'en' ? 'The host reported an error.' : '宿主报告了一个错误。'
      return lang === 'en' ? entry[1] : entry[0]
    }

    /** Registrant dictionary first, the text itself second (protocol §2.1). */
    function registrantT(registration, lang) {
      var locale = registration === null || registration === undefined ? undefined : registration.locale
      var dict = locale === null || locale === undefined ? undefined : locale[lang]
      return function (text) {
        if (typeof text !== 'string') return text === undefined || text === null ? '' : String(text)
        if (dict !== undefined && dict !== null && Object.prototype.hasOwnProperty.call(dict, text)) {
          var translated = dict[text]
          if (typeof translated === 'string') return translated
        }
        return text
      }
    }

    /* -------------------------------------------------------------- helpers */

    function hasOwn(target, key) {
      return target !== null && target !== undefined && Object.prototype.hasOwnProperty.call(target, key)
    }

    function noop() {}

    function isRecord(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    }

    function isReadOnlyCode(code) {
      return code !== undefined && code !== null && READ_ONLY_CODES[code] === true
    }

    /** Prefix-safe route URL, the host-route-url.ts rule: resolve the route
     *  RELATIVE to the page base, with every leading slash stripped. */
    function httpBase() {
      try {
        if (typeof document !== 'undefined' && typeof document.baseURI === 'string' && document.baseURI !== '') {
          return document.baseURI
        }
      } catch (error) { /* non-DOM run */ }
      var transport = typeof globalThis !== 'undefined' ? globalThis.__DSH_TRANSPORT__ : undefined
      if (transport !== null && transport !== undefined && typeof transport.streamBaseUrl === 'string' && transport.streamBaseUrl !== '') {
        return transport.streamBaseUrl
      }
      return PLACEHOLDER_ORIGIN
    }

    function routeUrl(path) {
      var base = new URL(httpBase(), PLACEHOLDER_ORIGIN)
      base.search = ''
      base.hash = ''
      if (base.pathname.charAt(base.pathname.length - 1) !== '/') base.pathname += '/'
      return new URL(String(path).replace(/^\/+/, ''), base.href).href
    }

    function bridgeError(code, message) {
      var error = new Error(message === undefined || message === '' ? String(code) : String(message))
      error.code = code
      return error
    }

    /** How long one write may wait for the host before the page stops waiting.
     *  Read at factory time so a host (or a test) can shorten it through
     *  globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__. */
    var WRITE_TIMEOUT_MS = typeof globalThis !== 'undefined' && typeof globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__ === 'number' && globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__ > 0 ? globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__ : 20000

    /** The deadline in force right now (a later override wins over the one
     *  captured when the plugin materialized). */
    function writeDeadlineMs() {
      try {
        var live = typeof globalThis === 'undefined' ? undefined : globalThis.__DSH_SESSION_SETTINGS_WRITE_TIMEOUT_MS__
        if (typeof live === 'number' && live > 0) return live
      } catch (error) { /* no globalThis: keep the captured value */ }
      return WRITE_TIMEOUT_MS
    }

    /**
     * Bound one write to the host. A host that never answers must not leave
     * every control disabled forever, so after the deadline the caller sees a
     * `timeout` error and can clear its busy flag. The late answer, if it ever
     * arrives, is dropped by the store's writeSeq guard: it must never
     * overwrite a newer write that already landed.
     * @param promise - the bridge call.
     * @param onTimeout - runs before the rejection (clears busy, posts a notice).
     * @returns a promise that settles with the call or rejects with timeout.
     */
    function withDeadline(promise, onTimeout) {
      return new Promise(function (resolve, reject) {
        var settled = false
        var deadline = writeDeadlineMs()
        var timer = setTimeout(function () {
          if (settled) return
          settled = true
          var error = bridgeError('timeout', 'the host did not answer within ' + String(deadline) + 'ms')
          if (typeof onTimeout === 'function') {
            try {
              onTimeout(error)
            } catch (ignored) { /* the rejection below still reports the timeout */ }
          }
          reject(error)
        }, deadline)
        Promise.resolve(promise).then(function (value) {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(value)
        }, function (error) {
          if (settled) return
          settled = true
          clearTimeout(timer)
          reject(error)
        })
      })
    }

    /** One POST to the plugin's own route; the envelope is unwrapped here so
     *  every caller sees either the payload or an error carrying the wire code. */
    function createBridge(fetchImpl) {
      var doFetch = typeof fetchImpl === 'function' ? fetchImpl : function (url, init) {
        return fetch(url, init)
      }

      function unwrap(response) {
        return Promise.resolve(response).then(function (settled) {
          // A body that is not JSON reads as "no envelope" and falls through
          // to the status-based error below.
          return Promise.resolve(settled.json()).then(function (value) { return value }, function () { return null }).then(function (body) {
            if (body !== null && body !== undefined && body.ok === true && hasOwn(body, 'value')) return body.value
            var status = Number(settled.status)
            var statusCode = status === 401 ? 'unauthorized' : status === 503 ? 'authentication-unavailable' : 'http'
            var code = isRecord(body) && isRecord(body.error) && typeof body.error.code === 'string' ? body.error.code : statusCode
            var message = isRecord(body) && isRecord(body.error) && typeof body.error.message === 'string' ? body.error.message : ''
            if (message === '' && code === 'unauthorized') message = 'Authentication is missing or expired.'
            if (message === '' && code === 'authentication-unavailable') message = 'Host authentication is unavailable.'
            if (message === '') message = 'HTTP ' + String(status)
            throw bridgeError(code, message)
          })
        })
      }

      function call(method, payload) {
        return Promise.resolve()
          .then(function () {
            return doFetch(routeUrl(ROUTE_PREFIX + method), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload === undefined ? {} : payload),
              // The Token provider signs an authority-bound browser-session Cookie; send it to this page's origin only.
              credentials: 'same-origin',
            })
          })
          .then(unwrap, function (error) {
            throw bridgeError('network', error !== null && error !== undefined && error.message ? error.message : String(error))
          })
      }

      return {
        listRegistrations: function () {
          return call(METHOD_LIST, {})
        },
        getValues: function (sessionId) {
          return call(METHOD_GET, { sessionId: sessionId })
        },
        setValue: function (sessionId, pluginId, itemKey, value) {
          return call(METHOD_SET, { sessionId: sessionId, pluginId: pluginId, itemKey: itemKey, value: value })
        },
        resetValues: function (sessionId, pluginId, itemKey) {
          var payload = { sessionId: sessionId }
          if (typeof pluginId === 'string' && pluginId !== '') payload.pluginId = pluginId
          if (typeof itemKey === 'string' && itemKey !== '') payload.itemKey = itemKey
          return call(METHOD_RESET, payload)
        },
        /** Removes stored entries no live registration covers (protocol v1.2). */
        dropUnregistered: function (sessionId, pluginId) {
          var payload = { sessionId: sessionId }
          if (typeof pluginId === 'string' && pluginId !== '') payload.pluginId = pluginId
          return call(METHOD_DROP, payload)
        },
        /* v1.3 template layer (protocol §2.6-§2.10). Each method posts only the
         * fields its own operation needs: a rename carries a templateId and a
         * name and no session at all. */
        listTemplates: function (sessionId) {
          return call(METHOD_TEMPLATES_LIST, { sessionId: sessionId })
        },
        /** Create (sessionId + name), update (templateId + sessionId) or
         *  rename (templateId + name). */
        saveTemplate: function (payload) {
          var body = {}
          if (payload !== null && payload !== undefined) {
            if (typeof payload.sessionId === 'string' && payload.sessionId !== '') body.sessionId = payload.sessionId
            if (typeof payload.templateId === 'string' && payload.templateId !== '') body.templateId = payload.templateId
            if (typeof payload.name === 'string') body.name = payload.name
          }
          return call(METHOD_TEMPLATES_SAVE, body)
        },
        removeTemplate: function (templateId) {
          return call(METHOD_TEMPLATES_REMOVE, { templateId: templateId })
        },
        applyTemplate: function (templateId, sessionId) {
          return call(METHOD_TEMPLATES_APPLY, { templateId: templateId, sessionId: sessionId })
        },
        /** Every registered workspace below this session's own (protocol v1.4). */
        listWorkspaces: function (sessionId) {
          return call(METHOD_WORKSPACES_LIST, { sessionId: sessionId })
        },
        /** Point a workspace at a template, or clear the pointer with null.
         *  `workspaceIds` writes the same pointer for those workspaces too; the
         *  host validates each one against the live hierarchy. */
        setWorkspaceDefault: function (sessionId, templateId, workspaceIds) {
          var body = {
            sessionId: sessionId,
            templateId: templateId === undefined ? null : templateId,
          }
          if (Array.isArray(workspaceIds) && workspaceIds.length > 0) body.workspaceIds = workspaceIds
          return call(METHOD_DEFAULT_SET, body)
        },
      }
    }

    /* ---------------------------------------------------------------- store */

    /**
     * One store per plugin activation: the single source of truth the page,
     * the tab title, and ctx.sessionSettings.subscribe all read.
     *
     * Writes ride one promise queue. The queue is the swallowed chain, so a
     * failed write never poisons the next one; nothing is flipped locally
     * ahead of the host, and every accepted write lands by REPLACING the
     * cached state with the host's own response (protocol §2.3).
     */
    function createStore(options) {
      var bridge = options.bridge
      var listeners = new Set()
      var revision = 0
      var snapshots = new Map()
      var renderers = new Map()
      var registrations = []
      var registrationsStatus = 'idle'
      var registrationsError = null
      var registrationsFlight = null
      var sessions = new Map()
      var queue = Promise.resolve()
      var lang = options.lang === 'en' ? 'en' : 'zh'

      function notify(event) {
        revision += 1
        var list = []
        listeners.forEach(function (listener) { list.push(listener) })
        for (var i = 0; i < list.length; i += 1) {
          try {
            list[i](event)
          } catch (error) {
            console.error(PLUGIN_TAG + ' subscriber failed', error)
          }
        }
      }

      function sessionOf(sessionId) {
        var entry = sessions.get(sessionId)
        if (entry === undefined) {
          entry = {
          status: 'idle',
          error: null,
          notice: null,
          overrides: {},
          resolved: {},
          /** Stored entries no registration covers (protocol v1.2 §2.2). */
          unregistered: {},
          busy: null,
          /** A background re-read while the page already shows a snapshot. */
          refreshing: false,
          flight: null,
          /** Monotonic per-entry write counter: every issued write takes the
           *  next number, so a late answer can be recognized as old. */
          writeSeq: 0,
          /** The highest writeSeq whose answer actually landed. An answer for a
           *  smaller one is stale and must not overwrite the newer state. */
          landedSeq: 0,
        }
          sessions.set(sessionId, entry)
        }
        return entry
      }

      function applyValues(sessionId, payload) {
        var entry = sessionOf(sessionId)
        entry.overrides = isRecord(payload) && isRecord(payload.overrides) ? payload.overrides : {}
        entry.resolved = isRecord(payload) && isRecord(payload.resolved) ? payload.resolved : {}
        entry.unregistered = isRecord(payload) && isRecord(payload.unregistered) ? payload.unregistered : {}
        entry.status = 'ready'
        entry.error = null
      }

      function loadRegistrations(force) {
        // One flight at a time even when forced: focus and visibilitychange fire
        // together, and two identical listings help nobody.
        if (registrationsFlight !== null) return registrationsFlight
        if (registrationsStatus === 'ready' && !force) return Promise.resolve()
        registrationsStatus = 'loading'
        notify({ kind: 'registrations', sessionId: undefined })
        var flight = bridge.listRegistrations().then(function (value) {
          registrations = isRecord(value) && Array.isArray(value.registrations) ? value.registrations : []
          registrationsStatus = 'ready'
          registrationsError = null
          registrationsFlight = null
          notify({ kind: 'registrations', sessionId: undefined })
        }, function (error) {
          registrationsStatus = 'error'
          registrationsError = error
          registrationsFlight = null
          notify({ kind: 'registrations', sessionId: undefined })
        })
        registrationsFlight = flight
        return flight
      }

      function loadValues(sessionId, force) {
        var entry = sessionOf(sessionId)
        if (entry.flight !== null) return entry.flight
        if (entry.status === 'ready' && !force) return Promise.resolve()
        // A page that already shows a snapshot must not collapse into the loading
        // placeholder on every focus: the re-read is silent, and a failure keeps
        // the last good values on screen behind a notice instead of blanking it.
        var silent = entry.status === 'ready'
        if (silent) {
          entry.refreshing = true
        } else {
          entry.status = 'loading'
          entry.error = null
        }
        notify({ kind: 'values', sessionId: sessionId })
        // Reads share the write queue, so a host that never answers THIS read
        // would block every later write of every session. Bound it like a write
        // and let the normal failure path take over.
        var flight = withDeadline(bridge.getValues(sessionId), noop).then(function (payload) {
          entry.flight = null
          entry.refreshing = false
          // A read that works retires the "refresh failed" line it produced;
          // any other notice (a cleared count, a write failure) stays put.
          if (entry.notice !== null && entry.notice !== undefined && entry.notice.code === 'refresh-failed') {
            entry.notice = null
          }
          applyValues(sessionId, payload)
          notify({ kind: 'values', sessionId: sessionId })
        }, function (error) {
          entry.flight = null
          entry.refreshing = false
          if (silent) {
            entry.notice = { code: 'refresh-failed', message: '' }
            // A refusal still means "this page may not write", so the read-only
            // state follows it; a transient failure only produces the notice.
            if (isReadOnlyCode(error.code)) entry.error = error
          } else {
            entry.status = 'error'
            entry.error = error
          }
          notify({ kind: 'values', sessionId: sessionId })
        })
        entry.flight = flight
        return flight
      }

      /** Load whatever is missing for one session. Never rejects: the store
       *  keeps failures as state and the page renders them. */
      function ensure(sessionId, force) {
        if (typeof sessionId !== 'string' || sessionId === '') return Promise.resolve()
        return Promise.all([loadRegistrations(force === true), loadValues(sessionId, force === true)]).then(noop, noop)
      }

      function enqueue(task) {
        var result = queue.then(task)
        // The chain the next task rides is the SWALLOWED one: a rejection here
        // is reported to the caller but never blocks later writes.
        queue = result.then(noop, noop)
        return result
      }

      /** Take the next write number for one entry. */
      function nextWriteSeq(entry) {
        entry.writeSeq = (typeof entry.writeSeq === 'number' ? entry.writeSeq : 0) + 1
        return entry.writeSeq
      }

      /** Whether a write's answer is already out of date (a newer one landed). */
      function isStaleWrite(entry, seq) {
        if (typeof seq !== 'number') return false
        return seq < (typeof entry.landedSeq === 'number' ? entry.landedSeq : 0)
      }

      /** Mark one write as the newest that landed, so older answers are dropped. */
      function markLanded(entry, seq) {
        if (typeof seq === 'number' && seq > (typeof entry.landedSeq === 'number' ? entry.landedSeq : 0)) {
          entry.landedSeq = seq
        }
      }

      function writeFailure(sessionId, entry, error, token, seq) {
        if (isStaleWrite(entry, seq)) return undefined
        if (entry.busy === token) entry.busy = null
        entry.notice = { code: error.code === undefined ? 'internal' : error.code, message: error.message }
        if (isReadOnlyCode(entry.notice.code)) entry.error = error
        notify({ kind: 'values', sessionId: sessionId })
        if (entry.notice.code === 'conflict' || isReadOnlyCode(entry.notice.code)) {
          return loadValues(sessionId, true)
        }
        return undefined
      }

      /**
       * The host never answered a write: stop waiting, release the controls and
       * say so. The re-read the notice promises rides the same queue, so it can
       * never overtake a write that is already on its way.
       */
      function writeTimeout(sessionId, entry, token, seq) {
        if (isStaleWrite(entry, seq)) return
        if (entry.busy === token) entry.busy = null
        entry.notice = { code: 'timeout', message: '' }
        notify({ kind: 'values', sessionId: sessionId })
        enqueue(function () {
          return loadValues(sessionId, true).then(noop, noop)
        }).then(noop, noop)
      }

      function setValue(sessionId, pluginId, itemKey, value) {
        var entry = sessionOf(sessionId)
        var token = pluginId + '\u0000' + itemKey
        var seq = nextWriteSeq(entry)
        entry.busy = token
        notify({ kind: 'values', sessionId: sessionId, pluginId: pluginId, itemKey: itemKey })
        return enqueue(function () {
          var attempt = withDeadline(bridge.setValue(sessionId, pluginId, itemKey, value), function () {
            writeTimeout(sessionId, entry, token, seq)
          })
          return attempt.then(function (payload) {
            // A write the page already gave up on must never overwrite a newer one.
            if (isStaleWrite(entry, seq)) return
            markLanded(entry, seq)
            if (entry.busy === token) entry.busy = null
            entry.notice = null
            applyValues(sessionId, payload)
            notify({ kind: 'values', sessionId: sessionId, pluginId: pluginId, itemKey: itemKey })
          }, function (error) {
            return Promise.resolve(writeFailure(sessionId, entry, error, token, seq)).then(function () { throw error })
          })
        })
      }

      function reset(sessionId, pluginId, itemKey) {
        var entry = sessionOf(sessionId)
        var token = pluginId === undefined ? '\u0000session' : pluginId + (itemKey === undefined ? '' : '\u0000' + itemKey)
        var seq = nextWriteSeq(entry)
        entry.busy = token
        notify({ kind: 'values', sessionId: sessionId, pluginId: pluginId, itemKey: itemKey })
        return enqueue(function () {
          var attempt = withDeadline(bridge.resetValues(sessionId, pluginId, itemKey), function () {
            writeTimeout(sessionId, entry, token, seq)
          })
          return attempt.then(function (payload) {
            if (isStaleWrite(entry, seq)) return
            markLanded(entry, seq)
            if (entry.busy === token) entry.busy = null
            entry.notice = null
            applyValues(sessionId, payload)
            notify({ kind: 'values', sessionId: sessionId, pluginId: pluginId, itemKey: itemKey })
          }, function (error) {
            return Promise.resolve(writeFailure(sessionId, entry, error, token, seq)).then(function () { throw error })
          })
        })
      }

      /**
       * Remove stored entries no registration covers. Only ever called from the
       * page's own "clear" buttons, so an older host without values.drop shows a
       * notice instead of being asked on every read.
       */
      function dropUnregistered(sessionId, pluginId) {
        var entry = sessionOf(sessionId)
        var token = (pluginId === undefined ? '' : pluginId) + '\u0000orphans'
        var seq = nextWriteSeq(entry)
        entry.busy = token
        notify({ kind: 'values', sessionId: sessionId, pluginId: pluginId })
        return enqueue(function () {
          var attempt = withDeadline(bridge.dropUnregistered(sessionId, pluginId), function () {
            writeTimeout(sessionId, entry, token, seq)
          })
          return attempt.then(function (payload) {
            if (isStaleWrite(entry, seq)) return
            markLanded(entry, seq)
            if (entry.busy === token) entry.busy = null
            var dropped = isRecord(payload) && typeof payload.dropped === 'number' ? payload.dropped : 0
            applyValues(sessionId, payload)
            entry.notice = { code: 'cleared', message: '', count: dropped }
            notify({ kind: 'values', sessionId: sessionId, pluginId: pluginId })
          }, function (error) {
            if (isStaleWrite(entry, seq)) throw error
            if (entry.busy === token) entry.busy = null
            // "No such method" means the host half is older than this page. That
            // is not a reason to disable every control, so it becomes a notice.
            if (error !== null && error !== undefined && error.code === 'unknown-method') {
              entry.notice = { code: 'host-too-old', message: '' }
              notify({ kind: 'values', sessionId: sessionId, pluginId: pluginId })
              throw error
            }
            return Promise.resolve(writeFailure(sessionId, entry, error, token, seq)).then(function () { throw error })
          })
        })
      }

      function changedIn(entry, registration) {
        var items = Array.isArray(registration.items) ? registration.items : []
        var overrides = entry.overrides[registration.pluginId]
        if (!isRecord(overrides)) return 0
        var count = 0
        for (var i = 0; i < items.length; i += 1) {
          if (hasOwn(overrides, items[i].key)) count += 1
        }
        return count
      }

      function countChanged(entry) {
        var total = 0
        for (var i = 0; i < registrations.length; i += 1) total += changedIn(entry, registrations[i])
        return total
      }

      function snapshot(sessionId) {
        var key = typeof sessionId === 'string' ? sessionId : ''
        var cached = snapshots.get(key)
        if (cached !== undefined && cached.revision === revision) return cached.value
        var entry = sessionOf(key)
        var error = entry.error !== null ? entry.error : registrationsError
        var value = {
          revision: revision,
          sessionId: key,
          lang: lang,
          status: entry.status,
          registrationsStatus: registrationsStatus,
          readOnly: isReadOnlyCode(error === null || error === undefined ? undefined : error.code),
          errorCode: error === null || error === undefined ? null : (error.code === undefined ? 'internal' : error.code),
          errorMessage: error === null || error === undefined ? '' : String(error.message),
          notice: entry.notice,
          busy: entry.busy,
          registrations: registrations,
          overrides: entry.overrides,
          resolved: entry.resolved,
          unregistered: entry.unregistered,
          refreshing: entry.refreshing === true,
          changed: countChanged(entry),
        }
        snapshots.set(key, { revision: revision, value: value })
        return value
      }

      return {
        subscribe: function (listener) {
          if (typeof listener !== 'function') throw new Error('sessionSettings.subscribe: listener must be a function')
          listeners.add(listener)
          return function () { listeners.delete(listener) }
        },
        getRevision: function () { return revision },
        getLang: function () { return lang },
        setLang: function (next) {
          var value = next === 'en' ? 'en' : 'zh'
          if (value === lang) return
          lang = value
          notify({ kind: 'locale', sessionId: undefined })
        },
        snapshot: snapshot,
        ensure: ensure,
        refresh: function (sessionId) {
          if (typeof sessionId !== 'string' || sessionId === '') return Promise.resolve()
          // Queued behind pending writes, so a re-read can never overtake a write
          // that is already on its way to the host.
          return enqueue(function () {
            return Promise.all([loadRegistrations(true), loadValues(sessionId, true)]).then(noop, noop)
          }).then(noop, noop)
        },
        getRegistrations: function () { return registrations },
        getResolved: function (pluginId, sessionId) {
          return ensure(sessionId, false).then(function () {
            var entry = sessionOf(sessionId)
            return isRecord(entry.resolved) && isRecord(entry.resolved[pluginId]) ? entry.resolved[pluginId] : {}
          })
        },
        setValue: setValue,
        reset: reset,
        dropUnregistered: dropUnregistered,
        dismissNotice: function (sessionId) {
          var entry = sessionOf(sessionId)
          if (entry.notice === null) return
          entry.notice = null
          notify({ kind: 'values', sessionId: sessionId })
        },
        registerRenderer: function (pluginId, itemKey, Component) {
          if (typeof pluginId !== 'string' || pluginId === '') throw new Error('sessionSettings.registerRenderer: pluginId is required')
          if (typeof itemKey !== 'string' || itemKey === '') throw new Error('sessionSettings.registerRenderer: itemKey is required')
          if (Component === null || (typeof Component !== 'function' && typeof Component !== 'object')) {
            throw new Error('sessionSettings.registerRenderer: Component must be a React component')
          }
          var slot = renderers.get(pluginId)
          if (slot === undefined) {
            slot = new Map()
            renderers.set(pluginId, slot)
          }
          slot.set(itemKey, Component)
          notify({ kind: 'renderers', sessionId: undefined })
          return function () {
            if (slot.get(itemKey) !== Component) return
            slot.delete(itemKey)
            if (slot.size === 0) renderers.delete(pluginId)
            notify({ kind: 'renderers', sessionId: undefined })
          }
        },
        getRenderer: function (pluginId, itemKey) {
          var slot = renderers.get(pluginId)
          return slot === undefined ? undefined : slot.get(itemKey)
        },
      }
    }

    /* ------------------------------------------------------- template store */

    /**
     * The v1.3 workspace template layer (docs/design-v2-templates.md).
     *
     * A template is an INITIALISER, not a runtime layer: a session copies one
     * once and owns its values afterwards. This store therefore holds global
     * state (the template list, the workspace pointer) next to the session
     * store, with the same shape: one promise queue, one revision, snapshot()
     * as the only read, and a notice instead of an exception on the page.
     *
     * Two properties the page depends on:
     *  - a listing in flight for session A never answers a request for B
     *    (flightSessionId, and the second request chains behind the first);
     *  - a mutation never leaves the page waiting forever: the write deadline
     *    releases the busy flag and says so in a notice.
     */
    function createTemplateStore(options) {
      var bridge = options.bridge
      var sessionStore = options.store === undefined || options.store === null ? null : options.store
      var listeners = new Set()
      var revision = 0
      var cached = null
      var queue = Promise.resolve()
      var lang = options.lang === 'en' ? 'en' : 'zh'
      var state = {
        status: 'idle',
        /** false once the host answers unknown-method: the whole layer hides. */
        visible: true,
        /** true when the host's template storage is closed: reason only, no buttons. */
        unavailable: false,
        sessionId: '',
        templates: [],
        workspace: null,
        storage: { available: false, backend: 'unavailable', reason: null },
        notice: null,
        error: null,
        busy: null,
        flight: null,
        flightSessionId: null,
        /** v1.4: the registered workspaces below this one, or null until read. */
        workspaces: null,
        workspacesSessionId: '',
        workspacesFlight: null,
        workspacesFlightSessionId: '',
        /** false once the host answers unknown-method for workspaces.list. */
        cascadeAvailable: true,
      }

      function notify(event) {
        revision += 1
        var list = []
        listeners.forEach(function (listener) { list.push(listener) })
        for (var i = 0; i < list.length; i += 1) {
          try {
            list[i](event)
          } catch (error) {
            console.error(PLUGIN_TAG + ' template subscriber failed', error)
          }
        }
      }

      function enqueue(task) {
        var result = queue.then(task)
        queue = result.then(noop, noop)
        return result
      }

      /** A workspace id as this page would name it, for a failure line. */
      function titleOfWorkspace(workspaceId) {
        if (typeof workspaceId !== 'string' || workspaceId === '') return ''
        if (isRecord(state.workspace) && state.workspace.workspaceId === workspaceId
          && typeof state.workspace.title === 'string' && state.workspace.title !== '') {
          return state.workspace.title
        }
        var loaded = state.workspaces
        var rows = isRecord(loaded) && Array.isArray(loaded.descendants) ? loaded.descendants : []
        for (var i = 0; i < rows.length; i += 1) {
          if (isRecord(rows[i]) && rows[i].workspaceId === workspaceId
            && typeof rows[i].title === 'string' && rows[i].title !== '') {
            return rows[i].title
          }
        }
        return String(workspaceId)
      }

      function templateNameOf(templateId, record) {
        if (isRecord(record) && typeof record.name === 'string' && record.name !== '') return record.name
        var rows = Array.isArray(state.templates) ? state.templates : []
        for (var i = 0; i < rows.length; i += 1) {
          if (rows[i].templateId === templateId) return String(rows[i].name)
        }
        return String(templateId === undefined || templateId === null ? '' : templateId)
      }

      function applyListing(sessionId, payload) {
        var record = isRecord(payload) ? payload : {}
        if (state.workspacesSessionId !== sessionId) {
          // The subtree is a fact about THAT session's workspace, not about the
          // page: switching sessions must never show another one's children.
          state.workspaces = null
          state.workspacesSessionId = ''
        }
        state.sessionId = sessionId
        state.status = 'ready'
        state.error = null
        state.visible = true
        state.templates = Array.isArray(record.templates) ? record.templates : []
        state.workspace = isRecord(record.workspace) ? record.workspace : null
        state.storage = isRecord(record.storage)
          ? record.storage
          : { available: false, backend: 'unavailable', reason: null }
        state.unavailable = state.storage.available === false
      }

      function applyFailure(sessionId, error) {
        var code = error !== null && error !== undefined && error.code !== undefined ? error.code : 'internal'
        var message = error !== null && error !== undefined && error.message ? String(error.message) : ''
        state.sessionId = sessionId
        if (code === 'unknown-method') {
          // An older host: hide the whole layer silently. It is not an error
          // state and it must not turn the page read-only.
          state.visible = false
          state.status = 'idle'
          state.error = null
          return
        }
        if (code === 'storage-unavailable') {
          // The host's template domain is closed: the reason is the whole story.
          state.unavailable = true
          state.status = 'ready'
          state.error = null
          state.templates = []
          state.workspace = null
          state.storage = { available: false, backend: 'unavailable', reason: message === '' ? null : message }
          return
        }
        state.status = 'error'
        state.error = { code: code, message: message }
      }

      /**
       * Read the registered workspaces below this session's own (protocol v1.4).
       * Cached per session, never rejects: "no list" has a defined meaning — the
       * page then behaves exactly as it did before this feature existed.
       * @param targetSessionId - the session whose workspace is the root.
       * @param force - re-read even when the answer is cached.
       */
      function loadWorkspaces(targetSessionId, force) {
        var id = typeof targetSessionId === 'string' && targetSessionId !== '' ? targetSessionId : state.sessionId
        if (force !== true && state.workspaces !== null && state.workspacesSessionId === id) {
          return Promise.resolve(state.workspaces)
        }
        if (state.workspacesFlight !== null) {
          // A read that is already in flight belongs to ITS session: handing it
          // to another would show this session's list of workspaces below the
          // wrong workspace and then write those ids against the wrong session.
          if (state.workspacesFlightSessionId === id) return state.workspacesFlight
          return state.workspacesFlight.then(function () {
            return loadWorkspaces(id, force)
          }, function () {
            return loadWorkspaces(id, force)
          })
        }
        var empty = { workspace: null, descendants: [] }
        state.workspacesFlightSessionId = id
        state.workspacesFlight = withDeadline(bridge.listWorkspaces(id), noop).then(function (payload) {
          state.workspacesFlight = null
          state.workspacesFlightSessionId = ''
          var record = isRecord(payload) ? payload : {}
          state.workspacesSessionId = id
          state.workspaces = {
            workspace: isRecord(record.workspace) ? record.workspace : null,
            descendants: Array.isArray(record.descendants) ? record.descendants : [],
          }
          notify({ kind: 'templates' })
          return state.workspaces
        }, function (error) {
          state.workspacesFlight = null
          state.workspacesFlightSessionId = ''
          state.workspacesSessionId = id
          state.workspaces = empty
          var code = error !== null && error !== undefined && error.code !== undefined ? error.code : 'internal'
          if (code === 'unknown-method') {
            // An older host: no subtree to offer. Recorded as a capability, never
            // as a notice — a notice reads as the result of an action and would
            // claim "only this workspace was set" when nothing was set. Still
            // notified: the capability line has to appear.
            state.cascadeAvailable = false
          } else {
            state.notice = {
              code: code,
              message: error !== null && error !== undefined && error.message ? String(error.message) : '',
            }
          }
          notify({ kind: 'templates' })
          return empty
        })
        return state.workspacesFlight
      }

      /**
       * Read the template list for one session. Never rejects: failures become
       * state, and the page renders them.
       * @param targetSessionId - the session whose workspace should be shown.
       * @param force - re-read even when a listing for this session is cached.
       */
      function load(targetSessionId, force) {
        var id = typeof targetSessionId === 'string' ? targetSessionId : ''
        // A listing in flight for one session must never answer the next one:
        // wait for it, then ask again for the session this caller wants.
        if (state.flight !== null) {
          if (state.flightSessionId === id) return state.flight
          return state.flight.then(function () {
            return load(id, force)
          }, function () {
            return load(id, force)
          })
        }
        if (force !== true && state.sessionId === id && state.status === 'ready') return Promise.resolve()
        if (force !== true && state.sessionId === id && state.visible === false) return Promise.resolve()
        var silent = state.status === 'ready'
        if (!silent) state.status = 'loading'
        state.flightSessionId = id
        notify({ kind: 'templates', sessionId: id })
        var flight = withDeadline(bridge.listTemplates(id), noop).then(function (payload) {
          state.flight = null
          state.flightSessionId = null
          applyListing(id, payload)
          notify({ kind: 'templates', sessionId: id })
        }, function (error) {
          state.flight = null
          state.flightSessionId = null
          applyFailure(id, error)
          notify({ kind: 'templates', sessionId: id })
        })
        state.flight = flight
        return flight
      }

      /**
       * Run one template mutation: mark busy, bound it with the write deadline,
       * turn the outcome into a notice, then re-read the listing.
       * @param label - the operation name ('save', 'update', 'rename', …).
       * @param run - performs the bridge call and returns its payload.
       * @param targetSessionId - the session the listing should end up on.
       */
      function mutate(label, run, targetSessionId) {
        var id = typeof targetSessionId === 'string' && targetSessionId !== '' ? targetSessionId : state.sessionId
        state.busy = label
        notify({ kind: 'templates' })
        return enqueue(function () {
          var attempt = withDeadline(Promise.resolve().then(run), function () {
            if (state.busy === label) state.busy = null
            state.notice = { code: 'timeout', message: '' }
            notify({ kind: 'templates' })
            enqueue(function () { return load(id, true).then(noop, noop) }).then(noop, noop)
          })
          return attempt.then(function (value) {
            if (state.busy === label) state.busy = null
            notify({ kind: 'templates' })
            return load(id, true).then(function () { return value })
          }, function (error) {
            if (state.busy === label) state.busy = null
            var code = error !== null && error !== undefined && error.code !== undefined ? error.code : 'internal'
            state.notice = code === 'timeout'
              ? { code: 'timeout', message: '' }
              : { code: code, message: error !== null && error !== undefined && error.message ? String(error.message) : '' }
            notify({ kind: 'templates' })
            throw error
          })
        })
      }

      /** Create a new template from a session's current values. */
      function saveNew(name, sessionId) {
        var typed = typeof name === 'string' ? name.trim() : ''
        var target = typeof sessionId === 'string' && sessionId !== '' ? sessionId : state.sessionId
        return mutate('save', function () {
          return bridge.saveTemplate({ sessionId: target, name: typed }).then(function (record) {
            // The name shown is the one the HOST stored (it dedupes by appending
            // " (2)"), never the one the user typed.
            var finalName = templateNameOf(undefined, record)
            state.notice = { code: finalName === typed ? 'saved' : 'saved-deduped', name: finalName }
            return record
          })
        }, target)
      }

      /** Replace an existing template's content with the session's values. */
      function update(templateId, sessionId) {
        var target = typeof sessionId === 'string' && sessionId !== '' ? sessionId : state.sessionId
        return mutate('update', function () {
          return bridge.saveTemplate({ sessionId: target, templateId: templateId }).then(function (record) {
            state.notice = { code: 'updated', name: templateNameOf(templateId, record) }
            return record
          })
        }, target)
      }

      /** Rename only: the payload carries the id and the name, never a session. */
      function rename(templateId, name) {
        var typed = typeof name === 'string' ? name.trim() : ''
        return mutate('rename', function () {
          return bridge.saveTemplate({ templateId: templateId, name: typed }).then(function (record) {
            state.notice = { code: 'renamed', name: templateNameOf(templateId, record) }
            return record
          })
        }, state.sessionId)
      }

      /** Delete a template; the host also clears the workspace pointers to it. */
      function remove(templateId) {
        var name = templateNameOf(templateId, null)
        return mutate('remove', function () {
          return bridge.removeTemplate(templateId).then(function (payload) {
            var cleared = isRecord(payload) && typeof payload.clearedDefaults === 'number' ? payload.clearedDefaults : 0
            state.notice = cleared > 0
              ? { code: 'removed-defaults', name: name, count: cleared }
              : { code: 'removed', name: name }
            return payload
          })
        }, state.sessionId)
      }

      /** Copy a template into a session (REPLACES its values) and re-read them. */
      function apply(templateId, sessionId) {
        var target = typeof sessionId === 'string' && sessionId !== '' ? sessionId : state.sessionId
        return mutate('apply', function () {
          return bridge.applyTemplate(templateId, target).then(function (payload) {
            var name = isRecord(payload) && typeof payload.name === 'string' ? payload.name : templateNameOf(templateId, null)
            var count = isRecord(payload) && typeof payload.itemCount === 'number' ? payload.itemCount : 0
            state.notice = { code: 'applied', name: name, count: count }
            // The session's values were replaced: re-read the SESSION store so
            // the page shows what the host now holds, not what it held before.
            if (sessionStore === null) return payload
            return Promise.resolve(sessionStore.refresh(target)).then(function () { return payload })
          })
        }, target)
      }

      /**
       * What "set default" would touch BEFORE writing anything (v1.4).
       *
       * The click has to end in one of two places, and which one it is depends on
       * a fact the page does not have until it asks: a workspace with no
       * sub-workspaces keeps the old one-click behaviour, a workspace with some
       * has to show the list first. Reads only — nothing is written here.
       * @param sessionId - the session being configured.
       * @param templateId - the template the user picked.
       * @returns { templateId, name, rows } with rows [] when the write can go ahead.
       */
      function prepareDefault(sessionId, templateId) {
        var target = typeof sessionId === 'string' && sessionId !== '' ? sessionId : state.sessionId
        var name = templateNameOf(templateId, null)
        state.busy = 'default-probe'
        notify({ kind: 'templates' })
        return enqueue(function () {
          return loadWorkspaces(target, false).then(function (loaded) {
            if (state.busy === 'default-probe') state.busy = null
            var rows = []
            var list = loaded !== null && loaded !== undefined && Array.isArray(loaded.descendants) ? loaded.descendants : []
            for (var i = 0; i < list.length; i += 1) {
              var entry = list[i]
              if (!isRecord(entry)) continue
              var workspaceId = typeof entry.workspaceId === 'string' ? entry.workspaceId : ''
              if (workspaceId === '') continue
              rows.push({
                workspaceId: workspaceId,
                title: typeof entry.title === 'string' && entry.title !== '' ? entry.title : workspaceId,
                path: typeof entry.path === 'string' ? entry.path : '',
                depth: typeof entry.depth === 'number' && entry.depth > 0 ? entry.depth : 1,
                currentName: typeof entry.defaultTemplateName === 'string' ? entry.defaultTemplateName : '',
                checked: true,
              })
            }
            notify({ kind: 'templates' })
            return { templateId: templateId, name: name, rows: rows }
          })
        })
      }

      /**
       * Point the session's workspace at a template, or clear the pointer.
       * @param sessionId - the session being configured.
       * @param templateId - the template, or null to clear.
       * @param workspaceIds - other workspaces that get the same pointer (v1.4).
       *   The host validates every id against the live hierarchy; clearing never
       *   accepts any, so a clear can only ever touch one workspace.
       */
      function setDefault(sessionId, templateId, workspaceIds) {
        var target = typeof sessionId === 'string' && sessionId !== '' ? sessionId : state.sessionId
        var clearing = templateId === null || templateId === undefined
        var name = clearing ? '' : templateNameOf(templateId, null)
        var extras = !clearing && Array.isArray(workspaceIds) ? workspaceIds.slice() : []
        return mutate('default', function () {
          return bridge.setWorkspaceDefault(target, clearing ? null : templateId, extras).then(function (payload) {
            if (isRecord(payload) && isRecord(payload.workspace)) state.workspace = payload.workspace
            var updated = isRecord(payload) && Array.isArray(payload.updated) ? payload.updated : []
            var failed = isRecord(payload) && Array.isArray(payload.failed) ? payload.failed : []
            var notice
            if (clearing) {
              notice = { code: 'default-cleared' }
            } else if (failed.length > 0) {
              // Written one at a time, so this is a real half-applied result and
              // the page says so. Do NOT subtract one to "remove the caller's own
              // workspace": if that write is the one that failed, the subtraction
              // reports a successful cascade as zero. Ask the failed list instead.
              var ownId = isRecord(state.workspace) && typeof state.workspace.workspaceId === 'string'
                ? state.workspace.workspaceId
                : ''
              var ownFailed = ownId !== '' && failed.some(function (entry) {
                return isRecord(entry) && entry.workspaceId === ownId
              })
              var firstFailed = isRecord(failed[0]) && typeof failed[0].workspaceId === 'string' ? failed[0].workspaceId : ''
              notice = {
                code: firstFailed === '' || firstFailed === ownId ? 'default-set-partial' : 'default-set-partial-named',
                ok: ownFailed ? updated.length : Math.max(updated.length - 1, 0),
                failed: failed.length,
                name: titleOfWorkspace(firstFailed),
              }
            } else if (updated.length > 1) {
              notice = { code: 'default-set-many', name: name, count: updated.length - 1 }
            } else {
              notice = { code: 'default-set', name: name }
            }
            // Every row's current default just changed, so re-read them BEFORE
            // posting the notice: a refresh that fails (an older host) would
            // otherwise overwrite the result of the write that did succeed.
            return loadWorkspaces(target, true).then(function () {
              state.notice = notice
              notify({ kind: 'templates' })
              return payload
            })
          })
        }, target)
      }

      function snapshot() {
        if (cached !== null && cached.revision === revision) return cached.value
        var value = {
          revision: revision,
          lang: lang,
          status: state.status,
          visible: state.visible,
          unavailable: state.unavailable,
          sessionId: state.sessionId,
          templates: state.templates,
          workspace: state.workspace,
          /** v1.4: { workspace, descendants } or null until read. */
          workspaces: state.workspaces,
          /** v1.4: false when the host has no workspaces.list at all. */
          cascadeAvailable: state.cascadeAvailable,
          storage: state.storage,
          notice: state.notice,
          error: state.error,
          busy: state.busy,
        }
        cached = { revision: revision, value: value }
        return value
      }

      return {
        subscribe: function (listener) {
          if (typeof listener !== 'function') throw new Error('sessionTemplates.subscribe: listener must be a function')
          listeners.add(listener)
          return function () { listeners.delete(listener) }
        },
        getRevision: function () { return revision },
        getLang: function () { return lang },
        setLang: function (next) {
          var value = next === 'en' ? 'en' : 'zh'
          if (value === lang) return
          lang = value
          notify({ kind: 'locale' })
        },
        snapshot: snapshot,
        /** The page's read: load once per session, never reject. */
        ensure: function (sessionId) { return load(sessionId, false) },
        /** Force a re-read (a mutation, a retry, or a focus refresh). */
        refresh: function (sessionId) { return load(sessionId, true) },
        /** The same read under the name the bridge uses. */
        list: function (sessionId) { return load(sessionId, false) },
        /** The workspaces below this one (protocol v1.4); [] when unavailable. */
        ensureWorkspaces: function (sessionId) { return loadWorkspaces(sessionId, false) },
        /** Read-only: what "set default" would touch, so the page can ask first. */
        prepareDefault: prepareDefault,
        /** Create, update or rename according to which fields are present. */
        save: function (options) {
          var request = options === null || options === undefined ? {} : options
          var hasTemplate = typeof request.templateId === 'string' && request.templateId !== ''
          var hasSession = typeof request.sessionId === 'string' && request.sessionId !== ''
          if (hasTemplate && hasSession) return update(request.templateId, request.sessionId)
          if (hasTemplate) return rename(request.templateId, request.name)
          if (!hasSession) {
            return Promise.reject(bridgeError('bad-request', 'save: sessionId is required when creating a template'))
          }
          return saveNew(request.name, request.sessionId)
        },
        saveNew: saveNew,
        update: update,
        rename: rename,
        remove: remove,
        apply: apply,
        setDefault: setDefault,
        /** Retire a notice line. A read failure is NOT dismissable: only a read
         *  that works may claim the layer is usable again. */
        dismissNotice: function () {
          if (state.notice === null) return
          state.notice = null
          notify({ kind: 'templates' })
        },
      }
    }

    /* ------------------------------------------------------------- controls */

    /** Local draft that follows the external value; commits happen on blur or
     *  Enter so a keystroke never becomes a write.
     *  @param value - the current external value.
     *  @param toText - formats that value for the field.
     *  @param resetKey - which session's row this draft belongs to. A draft is
     *    re-seeded when the TEXT changes AND when the session does: two sessions
     *    that happen to hold the same value would otherwise share one draft, so
     *    text typed in session A stayed on screen in session B and a blur wrote
     *    it there. Keying the element alone is not enough — this makes the reset
     *    explicit instead of relying on React identity. */
    function useDraft(value, toText, resetKey) {
      var text = toText(value)
      var pair = React.useState(text)
      var setDraft = pair[1]
      React.useEffect(function () { setDraft(text) }, [text, resetKey])
      return pair
    }

    function currentText(value) {
      if (typeof value === 'string') return value
      if (value === undefined || value === null) return ''
      return String(value)
    }

    /** One JSON value as the short text the page shows beside a control. */
    function formatValue(value) {
      if (value === undefined || value === null) return '—'
      if (typeof value === 'string') return value === '' ? '""' : value
      if (typeof value === 'boolean') return value ? 'on' : 'off'
      if (Array.isArray(value)) return value.length === 0 ? '[]' : value.map(currentText).join(', ')
      if (typeof value === 'object') {
        try { return JSON.stringify(value) } catch (error) { return String(value) }
      }
      return String(value)
    }

    function defaultText(item) {
      return formatValue(item.default)
    }

    function TextControl(props) {
      var draft = useDraft(props.value, currentText, props.sessionId)
      function commit() {
        var next = draft[0]
        if (next === currentText(props.value)) return
        props.onChange(next)
      }
      return h('input', {
        type: 'text',
        id: props.domId,
        name: props.domId,
        value: draft[0],
        placeholder: typeof props.item.placeholder === 'string' ? props.item.placeholder : '',
        disabled: props.disabled,
        spellCheck: false,
        'aria-label': props.label,
        onChange: function (event) { draft[1](event.target.value) },
        onBlur: commit,
        onKeyDown: function (event) {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
        },
        style: STYLES.input,
      })
    }

    function NumberControl(props) {
      var draft = useDraft(props.value, currentText, props.sessionId)
      var invalid = React.useState(false)
      var setInvalid = invalid[1]
      function commit() {
        var raw = draft[0]
        if (raw === '') {
          draft[1](currentText(props.value))
          setInvalid(false)
          return
        }
        var next = Number(raw)
        if (!isFinite(next)) {
          setInvalid(true)
          return
        }
        setInvalid(false)
        if (typeof props.item.min === 'number' && next < props.item.min) next = props.item.min
        if (typeof props.item.max === 'number' && next > props.item.max) next = props.item.max
        if (typeof props.value === 'number' && next === props.value) return
        props.onChange(next)
      }
      var children = [h('input', {
        key: 'input',
        type: 'number',
        id: props.domId,
        name: props.domId,
        value: draft[0],
        min: typeof props.item.min === 'number' ? props.item.min : undefined,
        max: typeof props.item.max === 'number' ? props.item.max : undefined,
        step: typeof props.item.step === 'number' ? props.item.step : undefined,
        placeholder: typeof props.item.placeholder === 'string' ? props.item.placeholder : '',
        disabled: props.disabled,
        'aria-label': props.label,
        onChange: function (event) { draft[1](event.target.value) },
        onBlur: commit,
        onKeyDown: function (event) {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
        },
        style: STYLES.numberInput,
      })]
      if (typeof props.item.unit === 'string' && props.item.unit !== '') {
        children.push(h('span', { key: 'unit', style: STYLES.unit }, props.item.unit))
      }
      if (invalid[0]) {
        children.push(h('span', { key: 'invalid', style: STYLES.invalidHint }, props.invalidText))
      }
      return h('span', { style: STYLES.numberWrap }, children)
    }

    /** Option value for the read-only "not in the list" entry. Declared option
     *  values are String()-ed JSON primitives, so no real one can collide. */
    var UNKNOWN_OPTION = '\u0000current'

    function SelectControl(props) {
      var options = Array.isArray(props.item.options) ? props.item.options : []
      var matched = ''
      var listed = false
      for (var i = 0; i < options.length; i += 1) {
        if (String(options[i].value) === String(props.value)) {
          matched = String(options[i].value)
          listed = true
          break
        }
      }
      var children = options.map(function (option, index) {
        return h('option', { key: String(option.value) + '#' + index, value: String(option.value) }, props.tr(option.title))
      })
      if (!listed) {
        // The stored value is not one of the declared options any more (the
        // consumer renamed or dropped it). Falling back to the first option
        // would show a value the host does not hold, so the real one is shown
        // read-only and any pick from the list overwrites it as usual.
        children.unshift(h('option', { key: UNKNOWN_OPTION, value: UNKNOWN_OPTION, disabled: true }, props.notListedText))
        matched = UNKNOWN_OPTION
      }
      return h('select', {
        id: props.domId,
        name: props.domId,
        value: matched,
        disabled: props.disabled,
        'aria-label': props.label,
        onChange: function (event) {
          var raw = event.target.value
          for (var j = 0; j < options.length; j += 1) {
            if (String(options[j].value) === raw) {
              // Send the option's own typed value (string | number | boolean),
              // not the DOM's stringified one.
              props.onChange(options[j].value)
              return
            }
          }
          props.onChange(raw)
        },
        style: STYLES.select,
      }, children)
    }

    function stringListText(value) {
      if (!Array.isArray(value)) return currentText(value)
      var lines = []
      for (var i = 0; i < value.length; i += 1) lines.push(currentText(value[i]))
      return lines.join('\n')
    }

    function StringListControl(props) {
      var draft = useDraft(props.value, stringListText, props.sessionId)
      function commit() {
        var raw = draft[0].split('\n')
        var lines = []
        for (var i = 0; i < raw.length; i += 1) {
          var line = raw[i].trim()
          if (line !== '') lines.push(line)
        }
        if (lines.join('\n') === stringListText(props.value)) return
        props.onChange(lines)
      }
      return h('textarea', {
        rows: 3,
        id: props.domId,
        name: props.domId,
        value: draft[0],
        placeholder: typeof props.item.placeholder === 'string' ? props.item.placeholder : props.hint,
        disabled: props.disabled,
        spellCheck: false,
        'aria-label': props.label,
        onChange: function (event) { draft[1](event.target.value) },
        onBlur: commit,
        style: STYLES.textarea,
      })
    }

    function SwitchControl(props) {
      return h('input', {
        type: 'checkbox',
        role: 'switch',
        id: props.domId,
        name: props.domId,
        checked: props.value === true,
        disabled: props.disabled,
        'aria-label': props.label,
        onChange: function (event) { props.onChange(event.target.checked) },
        style: STYLES.switch,
      })
    }

    /** The default control for one declarative item type. */
    function DefaultControl(props) {
      var shared = {
        item: props.item,
        value: props.value,
        disabled: props.disabled,
        label: props.label,
        domId: props.domId,
        hint: props.hint,
        invalidText: props.invalidText,
        notListedText: props.notListedText,
        tr: props.tr,
        onChange: props.onChange,
        // The draft a control keeps is per session; hand it the identity.
        sessionId: props.sessionId,
      }
      switch (props.item.type) {
        case 'switch': return h(SwitchControl, shared)
        case 'number': return h(NumberControl, shared)
        case 'select': return h(SelectControl, shared)
        case 'stringList': return h(StringListControl, shared)
        case 'text': return h(TextControl, shared)
        default:
          // An unknown type from a newer host degrades to text instead of
          // rendering nothing; the value still round-trips as a string.
          return h(TextControl, shared)
      }
    }

    /* ------------------------------------------------------------- page UI */

    function useSnapshot(store, sessionId) {
      var subscribe = React.useCallback(function (listener) { return store.subscribe(listener) }, [store])
      var getSnapshot = React.useCallback(function () { return store.snapshot(sessionId) }, [store, sessionId])
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    function useRefreshOnFocus(store, sessionId) {
      React.useEffect(function () {
        if (sessionId === '') return undefined
        // Focus and visibilitychange arrive as a pair on most browsers: one pass
        // per 300ms keeps the page from double-fetching the same snapshot.
        var lastAt = 0
        function reload() {
          var now = Date.now()
          if (now - lastAt < 300) return
          lastAt = now
          store.refresh(sessionId)
        }
        function onVisibility() {
          if (typeof document === 'undefined' || document.visibilityState === 'visible') reload()
        }
        window.addEventListener('focus', reload)
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
        return function () {
          window.removeEventListener('focus', reload)
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [store, sessionId])
    }

    /**
     * Whether one item's BUILT-IN control can write its current value back
     * unchanged. A registration declares one of a small set of control types,
     * but a consumer may store any JSON under it (the host accepts any JSON
     * value). A control that cannot represent the value would stringify it and
     * write that back, destroying what the consumer stored — so such a value is
     * shown read-only until the consumer's own renderer is registered.
     * @param item - the declared item.
     * @param value - the item's resolved value.
     * @returns whether the built-in control round-trips this value.
     */
    function builtinRepresentable(item, value) {
      // Nothing is stored under this item yet, so there is nothing to destroy.
      if (value === null || value === undefined) return true
      switch (item.type) {
        case 'switch': return typeof value === 'boolean'
        case 'number': return typeof value === 'number'
        case 'text': return typeof value === 'string'
        // The select control writes back whatever the chosen option carries,
        // which may be a boolean value (see SelectControl).
        case 'select': return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
        case 'stringList': return Array.isArray(value) && value.every(function (entry) { return typeof entry === 'string' })
        default: return false
      }
    }

    function ItemRow(props) {
      var item = props.item
      var registration = props.registration
      var state = props.state
      var overrides = state.overrides[registration.pluginId]
      var overridden = isRecord(overrides) && hasOwn(overrides, item.key)
      var resolved = state.resolved[registration.pluginId]
      var value = isRecord(resolved) ? resolved[item.key] : undefined
      var busy = state.busy !== null
      var disabled = state.readOnly || busy
      var ownT = props.ownT
      var tr = props.tr
      var setValue = React.useCallback(function (next) {
        props.store.setValue(props.sessionId, registration.pluginId, item.key, next).catch(noop)
      }, [props.store, props.sessionId, registration.pluginId, item.key])
      var doReset = React.useCallback(function () {
        props.store.reset(props.sessionId, registration.pluginId, item.key).catch(noop)
      }, [props.store, props.sessionId, registration.pluginId, item.key])
      var label = tr(item.title)
      // Stable control id/name (browser form-field warning / a11y): the label
      // below points at it, so clicking the row title focuses or toggles the
      // control. Custom renderers receive the same id to attach themselves.
      var domId = controlDomId(props.tabId, registration.pluginId, item.key)
      var Renderer = props.store.getRenderer(registration.pluginId, item.key)
      var representable = Renderer !== undefined || builtinRepresentable(item, value)
      var controlDisabled = disabled || !representable
      var control = Renderer === undefined
        ? h(DefaultControl, {
          item: item,
          value: value,
          disabled: controlDisabled,
          label: label,
          domId: domId,
          hint: ownT('linesHint'),
          invalidText: ownT('numberInvalid'),
          notListedText: ownT('currentNotListed', { value: formatValue(value) }),
          tr: tr,
          onChange: setValue,
          sessionId: props.sessionId,
        })
        : h(Renderer, {
          pluginId: registration.pluginId,
          sessionId: props.sessionId,
          item: item,
          registration: registration,
          value: value,
          defaultValue: item.default,
          overridden: overridden,
          disabled: disabled,
          busy: busy,
          domId: domId,
          t: tr,
          setValue: setValue,
          reset: doReset,
        })
      var head = [
        // Only a default control renders the element the label points at; a
        // custom renderer stays a plain span (it owns its own labelling).
        Renderer === undefined
          ? h('label', { key: 'title', style: STYLES.rowTitle, htmlFor: domId }, label)
          : h('span', { key: 'title', style: STYLES.rowTitle }, label),
      ]
      if (overridden) head.push(h('span', { key: 'badge', style: STYLES.badge }, ownT('overridden')))
      var body = [
        h('div', { key: 'head', style: STYLES.rowHead }, head),
      ]
      if (typeof item.description === 'string' && item.description !== '') {
        body.push(h('div', { key: 'desc', style: STYLES.rowDesc }, tr(item.description)))
      }
      if (!representable) {
        body.push(h('div', { key: 'unrepresentable', style: STYLES.rowDesc }, ownT('controlUnavailable')))
      }
      body.push(h('div', { key: 'default', style: STYLES.rowDefault }, ownT('defaultValue', { value: defaultText(item) })))
      return h('div', { style: STYLES.row },
        h('div', { key: 'main', style: STYLES.rowMain },
          h('div', { key: 'text', style: STYLES.rowText }, body),
          h('div', { key: 'control', style: STYLES.rowControl }, control),
        ),
        overridden ? h('div', { key: 'actions', style: STYLES.rowActions },
          h('button', { type: 'button', style: STYLES.linkButton, disabled: disabled || !representable, onClick: doReset }, ownT('resetItem')),
        ) : null,
      )
    }

    function Card(props) {
      var registration = props.registration
      var items = Array.isArray(registration.items) ? registration.items : []
      var changed = props.changed
      // Armed = the user already clicked this group's reset once; the second
      // click is the one that executes (see SessionSettingsPage).
      var pluginArmed = props.armed !== null && props.armed !== undefined
        && props.armed.kind === 'plugin' && props.armed.pluginId === registration.pluginId
      var tr = registrantT(registration, props.state.lang)
      // The row rule, applied to the whole group: a reset must not clear a value
      // this page cannot show, including through the group action.
      var resolved = isRecord(props.state.resolved) && isRecord(props.state.resolved[registration.pluginId])
        ? props.state.resolved[registration.pluginId]
        : {}
      var groupResettable = items.every(function (item) {
        var renderer = props.store.getRenderer(registration.pluginId, item.key)
        return renderer !== undefined || builtinRepresentable(item, hasOwn(resolved, item.key) ? resolved[item.key] : item.default)
      })
      var header = [
        h('span', { key: 'title', style: STYLES.cardTitle }, tr(registration.title)),
      ]
      if (changed > 0) header.push(h('span', { key: 'count', style: STYLES.cardCount }, props.ownT('changed', { n: changed })))
      return h('section', { style: STYLES.card },
        h('div', { style: STYLES.cardHeader },
          h('div', { key: 'title', style: STYLES.cardTitleRow }, header),
          // NOTE: the session-wide reset (below, in the page header) is deliberately
          // NOT gated on representability: it is the explicit, twice-confirmed
          // "clear every change in this session" action, and disabling it would
          // remove the only recovery path when a consumer's value cannot be shown.
          changed > 0 ? h('button', {
            key: 'reset',
            type: 'button',
            style: pluginArmed ? STYLES.dangerGhostButton : STYLES.ghostButton,
            disabled: props.state.readOnly || props.state.busy !== null || !groupResettable,
            title: pluginArmed ? props.ownT('confirmResetGroup') : props.ownT('resetGroup'),
            onClick: function () {
              if (!pluginArmed) {
                props.onArm({ kind: 'plugin', pluginId: registration.pluginId })
                return
              }
              props.onDisarm()
              props.store.reset(props.sessionId, registration.pluginId).catch(noop)
            },
          }, pluginArmed ? props.ownT('confirmResetGroup') : props.ownT('resetGroup')) : null,
        ),
        items.length === 0
          ? h('div', { style: STYLES.rowDesc }, props.ownT('noItems'))
          : items.map(function (item) {
            return h(ItemRow, {
              // Keyed by session as well as item: ItemRow keeps a local draft that
              // only re-syncs when the value's TEXT changes, so keying by item
              // alone left a draft typed for session A on screen in session B
              // (identical values there) and committed it into B on blur.
              // A per-session settings page must not carry text across sessions.
              key: props.sessionId + '\u0000' + item.key,
              item: item,
              registration: registration,
              state: props.state,
              store: props.store,
              sessionId: props.sessionId,
              tabId: props.tabId,
              ownT: props.ownT,
              tr: tr,
            })
          }),
      )
    }

    /**
     * Containment for the page body: an uncaught render crash would otherwise
     * reach the slot boundary, which ABDICATES the entry — the tab would then
     * render nothing until the registration is redone. This boundary keeps the
     * tab alive and shows the reason instead.
     */
    class PageBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
      }

      static getDerivedStateFromError(error) {
        return { error: error }
      }

      componentDidCatch(error) {
        reportFailure('render', error)
      }

      render() {
        if (this.state.error === null || this.state.error === undefined) return this.props.children
        var store = this.props.store
        var lang = store !== undefined && store !== null && typeof store.getLang === 'function' ? store.getLang() : 'zh'
        var ownT = makeOwnT(lang)
        var error = this.state.error
        var message = error !== null && error !== undefined && error.message ? String(error.message) : String(error)
        var self = this
        return h('div', { style: STYLES.root },
          h('div', { style: STYLES.errorBar },
            h('div', { key: 'text', style: STYLES.errorText }, ownT('errorTitle') + ' · ' + message),
            h('button', {
              key: 'retry',
              type: 'button',
              style: STYLES.ghostButton,
              onClick: function () { self.setState({ error: null }) },
            }, ownT('retry')),
          ),
        )
      }
    }

    /**
     * Stored entries no live registration covers: a plugin that was uninstalled
     * or renamed, or an item a live plugin dropped. Nothing here can be edited,
     * so the only action is removal, and every removal is two-step like the
     * bulk resets above.
     */
    function OrphanSection(props) {
      var rows = props.rows
      var armed = props.armed
      var ownT = props.ownT
      var disabled = props.state.readOnly || props.state.busy !== null
      var allArmed = armed !== null && armed !== undefined && armed.kind === 'orphanAll'
      return h('section', { style: STYLES.card },
        h('div', { key: 'head', style: STYLES.cardHeader },
          h('span', { key: 'title', style: STYLES.cardTitle }, ownT('orphanTitle')),
          h('button', {
            key: 'all',
            type: 'button',
            style: allArmed ? STYLES.dangerGhostButton : STYLES.ghostButton,
            disabled: disabled,
            onClick: function () {
              if (!allArmed) {
                props.onArm({ kind: 'orphanAll' })
                return
              }
              props.onDisarm()
              props.store.dropUnregistered(props.sessionId).catch(noop)
            },
          }, allArmed ? ownT('orphanConfirmAll') : ownT('orphanRemoveAll')),
        ),
        h('div', { key: 'body', style: STYLES.rowDesc }, ownT('orphanBody')),
        rows.map(function (row) {
          var rowArmed = armed !== null && armed !== undefined
            && armed.kind === 'orphan' && armed.pluginId === row.pluginId
          return h('div', { key: row.pluginId, style: STYLES.row },
            h('div', { style: STYLES.rowMain },
              h('div', { style: STYLES.rowText },
                h('div', { style: STYLES.rowHead },
                  h('span', { key: 'name', style: STYLES.rowTitle }, row.pluginId),
                  h('span', { key: 'count', style: STYLES.badge }, ownT('orphanItems', { n: row.count })),
                  row.registered ? h('span', { key: 'gone', style: STYLES.rowDesc }, ownT('orphanOptionGone')) : null,
                ),
              ),
              h('div', { style: STYLES.rowControl },
                h('button', {
                  type: 'button',
                  style: rowArmed ? STYLES.dangerGhostButton : STYLES.ghostButton,
                  disabled: disabled,
                  onClick: function () {
                    if (!rowArmed) {
                      props.onArm({ kind: 'orphan', pluginId: row.pluginId })
                      return
                    }
                    props.onDisarm()
                    props.store.dropUnregistered(props.sessionId, row.pluginId).catch(noop)
                  },
                }, rowArmed ? ownT('orphanConfirm') : ownT('orphanRemove')),
              ),
            ),
          )
        }),
      )
    }

    /** The snapshot the template layer falls back to when it is not wired. */
    var EMPTY_TEMPLATE_SNAPSHOT = {
      revision: 0,
      lang: 'zh',
      status: 'idle',
      visible: false,
      unavailable: false,
      sessionId: '',
      templates: [],
      workspace: null,
      workspaces: null,
      cascadeAvailable: true,
      storage: { available: false, backend: 'unavailable', reason: null },
      notice: null,
      error: null,
      busy: null,
    }

    function useTemplateSnapshot(store) {
      var usable = store !== null && store !== undefined && typeof store.subscribe === 'function'
      var subscribe = React.useCallback(function (listener) {
        return usable ? store.subscribe(listener) : noop
      }, [store, usable])
      var getSnapshot = React.useCallback(function () {
        return usable ? store.snapshot() : EMPTY_TEMPLATE_SNAPSHOT
      }, [store, usable])
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    /** One line for the template layer's own notice. */
    function templateNoticeText(notice, lang, ownT) {
      if (notice === null || notice === undefined) return ''
      switch (notice.code) {
        case 'saved': return ownT('templateSaved', { name: notice.name })
        case 'saved-deduped': return ownT('templateSavedDeduped', { name: notice.name })
        case 'updated': return ownT('templateUpdated', { name: notice.name })
        case 'renamed': return ownT('templateRenamed', { name: notice.name })
        case 'removed': return ownT('templateRemoved', { name: notice.name })
        case 'removed-defaults': return ownT('templateRemovedWithDefaults', { name: notice.name, n: notice.count })
        case 'applied': return ownT('templateApplied', { name: notice.name, n: notice.count })
        case 'default-set': return ownT('templateDefaultSet', { name: notice.name })
        case 'default-set-many': return ownT('templateSetDefaultMany', { name: notice.name, n: notice.count })
        case 'default-set-partial': return ownT('templateSetDefaultPartial', { ok: notice.ok, failed: notice.failed })
        case 'default-set-partial-named': return ownT('templateSetDefaultPartialNamed', { ok: notice.ok, failed: notice.failed, name: notice.name })
        case 'default-cleared': return ownT('templateDefaultCleared')
        default: return codeText(notice.code, lang) + (notice.message ? ' ' + notice.message : '')
      }
    }

    /** The default name of a new template: the workspace directory's own name. */
    function workspaceDirName(workspace, ownT) {
      var path = isRecord(workspace) && typeof workspace.path === 'string' ? workspace.path.trim() : ''
      var fallback = ownT('templateFallbackName')
      if (path === '') return fallback
      var parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
      var last = parts.length === 0 ? '' : parts[parts.length - 1]
      if (last === '' || last === '.' || last === '..') return fallback
      return last
    }

    /**
     * The workspace-template strip and its collapsed list (design v2 §6-§7).
     *
     * A template is an initialiser: the strip says which workspace this session
     * belongs to and which template that workspace starts from, the block lists
     * the templates and offers the actions. Applying, updating and deleting are
     * destructive, so each needs a second click and says what it will do.
     *
     * Every hook is declared unconditionally, before the early returns: the
     * element keeps one position in the page's children, so its state (open,
     * armed, the name form) survives a re-render that adds a notice.
     */
    function TemplateSection(props) {
      var templates = props.templates
      var sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      var ownT = props.ownT
      var lang = props.lang
      var state = useTemplateSnapshot(templates)
      var openPair = React.useState(false)
      var open = openPair[0] === true
      var setOpen = openPair[1]
      var pickPair = React.useState(false)
      var pick = pickPair[0] === true
      var setPick = pickPair[1]
      var formPair = React.useState(null)
      var form = formPair[0]
      var setForm = formPair[1]
      var armedPair = React.useState(null)
      var armed = armedPair[0]
      var setArmed = armedPair[1]
      /** v1.4: the pending cascade { templateId, name, rows:[{...,checked}] }. */
      var cascadePair = React.useState(null)
      var cascade = cascadePair[0]
      var setCascade = cascadePair[1]
      React.useEffect(function () {
        if (sessionId !== '' && templates !== null && templates !== undefined && typeof templates.ensure === 'function') {
          templates.ensure(sessionId)
        }
      }, [templates, sessionId])
      /**
       * Opening the block is when the subtree is needed: the strip itself never
       * shows it, so a collapsed block still costs exactly what it used to.
       * Deliberately in the click handler rather than an effect — the same place
       * the list is opened, so the two can never disagree.
       */
      function loadSubtree() {
        if (sessionId === '') return
        if (templates === null || templates === undefined || typeof templates.ensureWorkspaces !== 'function') return
        templates.ensureWorkspaces(sessionId)
      }
      // The clear button lives in the always-visible strip, but the warning that
      // it cannot reach the workspaces below only exists once their list is
      // known. So when a default is ALREADY set, read the subtree up front:
      // otherwise the first click after a page refresh would clear silently,
      // without the line the README promises. One request, and only for a
      // workspace that actually has a default to clear.
      React.useEffect(function () {
        var current = state.workspace
        if (!isRecord(current)) return
        if (typeof current.defaultTemplateName !== 'string' || current.defaultTemplateName === '') return
        loadSubtree()
      }, [templates, sessionId, state.workspace])

      // An older host (unknown-method) hides the whole layer, and a layer that
      // has not been asked for anything yet draws nothing at all.
      if (state.visible !== true) return null
      if (state.status === 'idle') return null
      var rows = Array.isArray(state.templates) ? state.templates.slice() : []
      var workspace = isRecord(state.workspace) ? state.workspace : null
      var busy = state.busy !== null && state.busy !== undefined
      // A closed template domain, or a read that failed outright: say why and
      // offer no button at all — nothing here could work.
      var blocked = state.unavailable === true || state.error !== null
      var defaultName = workspace !== null && typeof workspace.defaultTemplateName === 'string'
        ? workspace.defaultTemplateName
        : ''
      var formId = controlDomId(props.tabId, 'workspace-templates', 'name')
      // How many registered workspaces sit below this one. Only ever a hint: the
      // list itself is authoritative and arrives from the host (protocol v1.4).
      var below = state.workspaces !== null && state.workspaces !== undefined && Array.isArray(state.workspaces.descendants)
        ? state.workspaces.descendants.length
        : 0
      var children = []

      children.push(h('div', { key: 'head', style: STYLES.templateHead },
        h('span', { key: 'title', style: STYLES.cardTitle }, ownT('templateTitle')),
        h('span', {
          key: 'workspace',
          style: STYLES.templateWorkspace,
          title: workspace !== null && typeof workspace.path === 'string' ? workspace.path : undefined,
        }, workspace !== null && typeof workspace.title === 'string' && workspace.title !== ''
          ? workspace.title
          : ownT('templateNoWorkspace')),
        h('span', { key: 'default', style: STYLES.rowDesc },
          defaultName === '' ? ownT('templateNoDefault') : ownT('templateDefault', { name: defaultName })),
      ))

      if (blocked) {
        var reason = state.error !== null && state.error !== undefined
          ? codeText(state.error.code, lang) + ' (' + state.error.code + ')'
          : (state.storage !== null && state.storage !== undefined && typeof state.storage.reason === 'string' && state.storage.reason !== ''
            ? state.storage.reason
            : codeText('storage-unavailable', lang))
        children.push(h('div', { key: 'unavailable', style: STYLES.templateWarning }, ownT('templateUnavailable', { reason: reason })))
        return h('section', { style: STYLES.templateStrip }, children)
      }

      children.push(h('div', { key: 'actions', style: STYLES.templateActions },
        h('button', {
          key: 'save',
          type: 'button',
          style: STYLES.ghostButton,
          disabled: busy,
          onClick: function () {
            setPick(false)
            setArmed(null)
            setForm({ mode: 'save', templateId: null, value: workspaceDirName(workspace, ownT) })
          },
        }, ownT('templateSaveAs')),
        h('button', {
          key: 'pick',
          type: 'button',
          style: STYLES.ghostButton,
          disabled: busy || rows.length === 0,
          onClick: function () {
            setForm(null)
            setArmed(null)
            setPick(!pick)
          },
        }, ownT('templateApplyPick')),
        defaultName === ''
          ? null
          : h('button', {
            key: 'clear',
            type: 'button',
            style: STYLES.ghostButton,
            disabled: busy,
            onClick: function () {
              setArmed(null)
              templates.setDefault(sessionId, null).catch(noop)
            },
          }, ownT('templateClearDefault')),
      ))

      // Clearing is deliberately asymmetric: it never reaches below this
      // workspace, so say so BEFORE the click rather than after it.
      if (below > 0 && defaultName !== '') {
        children.push(h('div', { key: 'clearNote', style: STYLES.rowDesc },
          ownT('templateClearOnlyCurrent', { n: below })))
      }

      if (state.notice !== null && state.notice !== undefined) {
        children.push(h('div', { key: 'notice', style: STYLES.noticeBar },
          h('span', { key: 'text', style: STYLES.noticeText }, templateNoticeText(state.notice, lang, ownT)),
          h('button', {
            key: 'dismiss',
            type: 'button',
            style: STYLES.linkButton,
            onClick: function () { templates.dismissNotice() },
          }, ownT('dismiss')),
        ))
      }

      var warning = ''
      if (armed !== null && armed !== undefined) {
        if (armed.kind === 'apply') warning = ownT('templateWarnApply')
        else if (armed.kind === 'update') warning = ownT('templateWarnUpdate')
        else if (armed.kind === 'remove') warning = ownT('templateWarnRemove')
      }
      if (warning !== '') {
        children.push(h('div', { key: 'warning', style: STYLES.templateWarning }, warning))
      }

      if (form !== null && form !== undefined) {
        children.push(h('div', { key: 'form', style: STYLES.templateForm },
          h('label', { key: 'label', style: STYLES.rowDesc, htmlFor: formId }, ownT('templateNameLabel')),
          h('input', {
            key: 'input',
            id: formId,
            name: formId,
            type: 'text',
            style: STYLES.input,
            value: typeof form.value === 'string' ? form.value : '',
            onChange: function (event) {
              var next = event !== null && event !== undefined && event.target !== null && event.target !== undefined
                ? event.target.value
                : ''
              setForm(function (previous) {
                if (previous === null || previous === undefined) return previous
                return { mode: previous.mode, templateId: previous.templateId, value: String(next) }
              })
            },
          }),
          h('button', {
            key: 'ok',
            type: 'button',
            style: STYLES.primaryButton,
            disabled: busy,
            onClick: function () {
              var mode = form.mode
              var templateId = form.templateId
              var value = typeof form.value === 'string' ? form.value : ''
              setForm(null)
              if (mode === 'rename') templates.rename(templateId, value).catch(noop)
              else templates.saveNew(value, sessionId).catch(noop)
            },
          }, ownT('templateSave')),
          h('button', {
            key: 'cancel',
            type: 'button',
            style: STYLES.ghostButton,
            onClick: function () { setForm(null) },
          }, ownT('templateCancel')),
        ))
      }

      if (pick) {
        children.push(h('div', { key: 'picker', style: STYLES.templatePicker }, rows.length === 0
          ? h('div', { key: 'empty', style: STYLES.rowDesc }, ownT('templateEmpty'))
          : rows.map(function (row) {
            var rowArmed = armed !== null && armed !== undefined
              && armed.kind === 'apply' && armed.templateId === row.templateId
            return h('button', {
              key: String(row.templateId),
              type: 'button',
              style: rowArmed ? STYLES.dangerGhostButton : STYLES.ghostButton,
              disabled: busy,
              onClick: function () {
                if (!rowArmed) {
                  setArmed({ kind: 'apply', templateId: row.templateId, name: row.name })
                  return
                }
                setArmed(null)
                templates.apply(row.templateId, sessionId).catch(noop)
              },
            }, rowArmed ? ownT('templateConfirmApply', { name: row.name }) : String(row.name))
          })))
      }

      // An older host cannot list what sits below this workspace. Say that once,
      // as a capability line — never as the result of an action that did not happen.
      if (state.cascadeAvailable === false && open) {
        children.push(h('div', { key: 'cascadeUnsupported', style: STYLES.rowDesc }, ownT('templateCascadeUnsupported')))
      }

      // ── v1.4: the cascade list ────────────────────────────────────────────
      // Shown only when the host reported sub-workspaces. Nothing has been
      // written at this point: the write happens on the button at the bottom,
      // which names how many workspaces it will touch.
      if (cascade !== null && cascade !== undefined) {
        var pickedCount = 0
        var overwriteCount = 0
        for (var ci = 0; ci < cascade.rows.length; ci += 1) {
          if (cascade.rows[ci].checked !== true) continue
          pickedCount += 1
          if (cascade.rows[ci].currentName !== '') overwriteCount += 1
        }
        children.push(h('div', { key: 'cascade', style: STYLES.templatePicker },
          h('div', { key: 'hint', style: STYLES.rowDesc }, ownT('templateCascadeHint', { n: cascade.rows.length })),
          cascade.rows.map(function (row) {
            var mark = row.checked === true ? '☑' : '☐'
            var stateText = row.currentName === ''
              ? ownT('templateCascadeNoDefault')
              : row.currentName === cascade.name
                ? ownT('templateCascadeSame')
                : ownT('templateCascadeWillOverwrite', { name: row.currentName })
            return h('button', {
              key: row.workspaceId,
              type: 'button',
              // Indented by depth, the same 12px-per-level the sidebar tree uses,
              // so a grandchild cannot be mistaken for a direct child.
              style: Object.assign({}, STYLES.ghostButton, {
                marginLeft: String((row.depth - 1) * 12) + 'px',
                textAlign: 'left',
                maxWidth: '100%',
                whiteSpace: 'normal',
                wordBreak: 'break-word',
              }),
              disabled: busy,
              title: row.path,
              onClick: function () {
                setCascade(function (previous) {
                  if (previous === null || previous === undefined) return previous
                  var next = { templateId: previous.templateId, name: previous.name, rows: [] }
                  for (var i = 0; i < previous.rows.length; i += 1) {
                    var item = previous.rows[i]
                    next.rows.push(item.workspaceId === row.workspaceId
                      ? { workspaceId: item.workspaceId, title: item.title, path: item.path, depth: item.depth, currentName: item.currentName, checked: item.checked !== true }
                      : item)
                  }
                  return next
                })
              },
            }, mark + ' ' + row.title + (row.path === '' ? '' : ' · ' + row.path) + ' — ' + stateText)
          }),
          h('div', { key: 'actions', style: STYLES.templateActions },
            h('button', {
              key: 'ok',
              type: 'button',
              // Overwriting an existing default is the only destructive part, so
              // that is the only case that turns the button into a warning.
              style: overwriteCount > 0 && pickedCount > 0 ? STYLES.dangerGhostButton : STYLES.primaryButton,
              disabled: busy,
              onClick: function () {
                var ids = []
                for (var i = 0; i < cascade.rows.length; i += 1) {
                  if (cascade.rows[i].checked === true) ids.push(cascade.rows[i].workspaceId)
                }
                var templateId = cascade.templateId
                setCascade(null)
                templates.setDefault(sessionId, templateId, ids).catch(noop)
              },
            }, pickedCount === 0
              ? ownT('templateSetDefault')
              : overwriteCount > 0
                // The warning number is the number of DEFAULTS ABOUT TO BE
                // REPLACED, not the number of rows ticked: "no default" rows are
                // not overwritten by anything.
                ? ownT('templateConfirmCascadeOverwrite', { n: overwriteCount })
                : ownT('templateConfirmCascade', { n: pickedCount })),
            h('button', {
              key: 'cancel',
              type: 'button',
              style: STYLES.ghostButton,
              onClick: function () { setCascade(null) },
            }, ownT('templateCancel')),
          ),
        ))
      }
      children.push(h('button', {
        key: 'toggle',
        type: 'button',
        style: STYLES.templateToggle,
        onClick: function () {
          var next = !open
          setOpen(next)
          if (next) loadSubtree()
        },
      }, open
        ? ownT('templateToggleOpen', { n: rows.length })
        : ownT('templateToggleClosed', { n: rows.length })))

      if (open) {
        children.push(h('div', { key: 'body', style: STYLES.templateBody }, rows.length === 0
          ? h('div', { key: 'empty', style: STYLES.rowDesc }, ownT('templateEmpty'))
          : rows.map(function (row) {
            var used = Array.isArray(row.usedByWorkspaces) && row.usedByWorkspaces.length > 0
            var armedApply = armed !== null && armed !== undefined && armed.kind === 'apply' && armed.templateId === row.templateId
            var armedUpdate = armed !== null && armed !== undefined && armed.kind === 'update' && armed.templateId === row.templateId
            var armedRemove = armed !== null && armed !== undefined && armed.kind === 'remove' && armed.templateId === row.templateId
            return h('div', { key: String(row.templateId), style: STYLES.templateRow },
              h('span', { key: 'name', style: STYLES.rowTitle }, String(row.name)),
              h('span', { key: 'count', style: STYLES.badge }, ownT('templateItems', {
                n: typeof row.itemCount === 'number' ? row.itemCount : 0,
              })),
              used ? h('span', { key: 'used', style: STYLES.badge }, ownT('templateDefaultBadge')) : null,
              h('button', {
                key: 'apply',
                type: 'button',
                style: armedApply ? STYLES.dangerGhostButton : STYLES.ghostButton,
                disabled: busy,
                onClick: function () {
                  if (!armedApply) {
                    setArmed({ kind: 'apply', templateId: row.templateId, name: row.name })
                    return
                  }
                  setArmed(null)
                  templates.apply(row.templateId, sessionId).catch(noop)
                },
              }, armedApply ? ownT('templateConfirmApply', { name: row.name }) : ownT('templateApply')),
              h('button', {
                key: 'update',
                type: 'button',
                style: armedUpdate ? STYLES.dangerGhostButton : STYLES.ghostButton,
                disabled: busy,
                onClick: function () {
                  if (!armedUpdate) {
                    setArmed({ kind: 'update', templateId: row.templateId, name: row.name })
                    return
                  }
                  setArmed(null)
                  templates.update(row.templateId, sessionId).catch(noop)
                },
              }, armedUpdate ? ownT('templateConfirmUpdate') : ownT('templateUpdate')),
              h('button', {
                key: 'default',
                type: 'button',
                style: STYLES.ghostButton,
                // No workspace means there is no pointer to move.
                disabled: busy || workspace === null,
                // One click still means "just do it" when nothing sits below this
                // workspace (the overwhelming majority of cases). Only when the
                // host reports sub-workspaces does a list appear first, and
                // nothing is written until the second click.
                onClick: function () {
                  setArmed(null)
                  setPick(false)
                  setForm(null)
                  templates.prepareDefault(sessionId, row.templateId).then(function (plan) {
                    if (plan === null || plan === undefined || !Array.isArray(plan.rows) || plan.rows.length === 0) {
                      templates.setDefault(sessionId, row.templateId).catch(noop)
                      return
                    }
                    setCascade(plan)
                  }, noop)
                },
              }, ownT('templateSetDefault')),
              h('button', {
                key: 'rename',
                type: 'button',
                style: STYLES.ghostButton,
                disabled: busy,
                onClick: function () {
                  setPick(false)
                  setArmed(null)
                  setForm({ mode: 'rename', templateId: row.templateId, value: String(row.name) })
                },
              }, ownT('templateRename')),
              h('button', {
                key: 'remove',
                type: 'button',
                style: armedRemove ? STYLES.dangerGhostButton : STYLES.ghostButton,
                disabled: busy,
                onClick: function () {
                  if (!armedRemove) {
                    setArmed({ kind: 'remove', templateId: row.templateId, name: row.name })
                    return
                  }
                  setArmed(null)
                  templates.remove(row.templateId).catch(noop)
                },
              }, armedRemove ? ownT('templateConfirmRemove') : ownT('templateRemove')),
            )
          })))
      }
      return h('section', { style: STYLES.templateStrip }, children)
    }

    function SessionSettingsPage(props) {
      var store = props.store
      var sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      var state = useSnapshot(store, sessionId)
      useRefreshOnFocus(store, sessionId)
      React.useEffect(function () {
        if (sessionId !== '') store.ensure(sessionId)
      }, [store, sessionId])
      var lang = state.lang
      var ownT = makeOwnT(lang)
      // Bulk resets are two-step and inline (never window.confirm): the first
      // click arms, the second executes, and 3s of no further click disarms, so
      // a stray click can never wipe a session's configuration.
      var armedPair = React.useState(null)
      var armed = armedPair[0]
      var setArmed = armedPair[1]
      React.useEffect(function () {
        if (armed === null || armed === undefined) return undefined
        var timer = setTimeout(function () { setArmed(null) }, 3000)
        return function () { clearTimeout(timer) }
      }, [armed])
      // Arming is a statement about THIS session's settings. Carrying a
      // half-pressed "wipe everything" button into the next session would let one
      // click reset a session the user was not looking at when they armed it.
      React.useEffect(function () { setArmed(null) }, [sessionId])
      var sessionArmed = armed !== null && armed !== undefined && armed.kind === 'session'
      // useSessions is part of the session-scope standard kit (GlobalStandardProps,
      // merged by dsh-client-ui-session). Its PRESENCE is frozen at mount so the
      // hook order stays stable even in a composition that omits the kit.
      var useSessionsRef = React.useRef(undefined)
      if (useSessionsRef.current === undefined) {
        useSessionsRef.current = typeof props.useSessions === 'function' ? props.useSessions : null
      }
      var useSessions = useSessionsRef.current
      var selectSummary = React.useCallback(function (sessions) {
        if (sessions === null || sessions === undefined) return undefined
        if (sessions.byId === null || sessions.byId === undefined) return undefined
        return sessions.byId[sessionId]
      }, [sessionId])
      var summary = useSessions === null ? undefined : useSessions(selectSummary)
      // useTabInfo is this seat's own slot-level hook context (the same one the
      // official FilesBody uses). It names the tab occurrence, which the control
      // ids need so two panes cannot collide. Presence is frozen at mount, same
      // reason as useSessions above.
      var useTabInfoRef = React.useRef(undefined)
      if (useTabInfoRef.current === undefined) {
        useTabInfoRef.current = typeof props.useTabInfo === 'function' ? props.useTabInfo : null
      }
      var useTabInfo = useTabInfoRef.current
      var tabId = ''
      if (useTabInfo !== null) {
        var tabInfo = useTabInfo()
        if (tabInfo !== null && tabInfo !== undefined && tabInfo.tab !== null && tabInfo.tab !== undefined && typeof tabInfo.tab.id === 'string') {
          tabId = tabInfo.tab.id
        }
      }
      if (sessionId === '') {
        return h('div', { style: STYLES.root }, h('div', { style: STYLES.placeholder }, ownT('noSession')))
      }
      var registrations = Array.isArray(state.registrations) ? state.registrations.slice() : []
      registrations.sort(function (left, right) {
        var leftOrder = typeof left.order === 'number' ? left.order : 0
        var rightOrder = typeof right.order === 'number' ? right.order : 0
        if (leftOrder !== rightOrder) return leftOrder - rightOrder
        return String(left.pluginId).localeCompare(String(right.pluginId))
      })
      // Only a settled read can draw controls: an unresolved value must never
      // be presented as the session's value (or written back over it).
      var ready = state.status === 'ready'
      var failed = state.errorCode !== null
      // Entries nobody declares any more. They are listed only once at least one
      // plugin is live: with no registration at all the page is in its broken
      // state (a half-restarted host, an empty profile), and offering to delete
      // stored values there would be a trap.
      var orphanRows = []
      if (ready && registrations.length > 0 && isRecord(state.unregistered)) {
        var orphanIds = Object.keys(state.unregistered)
        orphanIds.sort()
        for (var oi = 0; oi < orphanIds.length; oi += 1) {
          var orphanPluginId = orphanIds[oi]
          var orphanKeys = state.unregistered[orphanPluginId]
          if (!Array.isArray(orphanKeys) || orphanKeys.length === 0) continue
          var orphanRegistered = false
          for (var ri = 0; ri < registrations.length; ri += 1) {
            if (registrations[ri].pluginId === orphanPluginId) orphanRegistered = true
          }
          orphanRows.push({ pluginId: orphanPluginId, count: orphanKeys.length, registered: orphanRegistered })
        }
      }
      var children = []
      children.push(h('div', { key: 'header', style: STYLES.header },
        h('div', { key: 'titleRow', style: STYLES.titleRow },
          h('span', { key: 'title', style: STYLES.title }, ownT('title')),
          state.readOnly ? h('span', { key: 'ro', style: STYLES.readOnlyBadge }, ownT('readOnly')) : null,
        ),
        h('div', { key: 'session', style: STYLES.sessionLine, title: sessionId },
          ownT('sessionLabel') + ' · ' + sessionLabel(summary, sessionId)),
        h('div', { key: 'actions', style: STYLES.headerActions },
          h('div', { key: 'status', style: STYLES.statusLine },
            // A silent background re-read while a snapshot is already on screen.
            state.refreshing
              ? h('span', { key: 'spin', style: STYLES.refreshing },
                h('span', { key: 'dot', style: STYLES.spinner }),
                ownT('refreshing'))
              : null,
            h('span', { key: 'count', style: STYLES.changedLine },
              state.changed > 0 ? ownT('changed', { n: state.changed }) : ownT('unchanged')),
          ),
          h('button', {
            key: 'resetAll',
            type: 'button',
            style: sessionArmed ? STYLES.dangerButton : STYLES.primaryButton,
            disabled: state.readOnly || state.busy !== null || state.changed === 0,
            title: sessionArmed ? ownT('confirmResetAll') : ownT('resetAll'),
            onClick: function () {
              if (!sessionArmed) {
                setArmed({ kind: 'session' })
                return
              }
              setArmed(null)
              store.reset(sessionId).catch(noop)
            },
          }, sessionArmed ? ownT('confirmResetAll') : ownT('resetAll')),
        ),
      ))
      // The template strip sits at a FIXED position (right after the header) so
      // its own hook state survives every notice or error bar that appears
      // after it: a child's identity is its index in this list.
      children.push(h(TemplateSection, {
        key: 'templates',
        templates: props.templates,
        sessionId: sessionId,
        tabId: tabId,
        ownT: ownT,
        lang: lang,
      }))
      if (state.notice !== null && state.notice !== undefined) {
        children.push(h('div', { key: 'notice', style: STYLES.noticeBar },
          h('span', { key: 'text', style: STYLES.noticeText },
            noticeText(state.notice, lang, ownT)),
          h('button', {
            key: 'dismiss',
            type: 'button',
            style: STYLES.linkButton,
            onClick: function () { store.dismissNotice(sessionId) },
          }, ownT('dismiss')),
        ))
      }
      if (state.errorCode !== null) {
        children.push(h('div', { key: 'error', style: STYLES.errorBar },
          h('div', { key: 'text', style: STYLES.errorText },
            ownT('errorTitle') + ' · ' + codeText(state.errorCode, lang) + ' (' + state.errorCode + ')'),
          h('button', {
            key: 'retry',
            type: 'button',
            style: STYLES.ghostButton,
            onClick: function () { store.refresh(sessionId) },
          }, ownT('retry')),
        ))
      }
      if (!ready) {
        children.push(h('div', { key: 'loading', style: STYLES.placeholder },
          failed ? ownT('errorBody') : ownT('loading')))
      } else if (registrations.length === 0) {
        children.push(h('div', { key: 'empty', style: STYLES.empty },
          h('div', { key: 't', style: STYLES.emptyTitle }, ownT('emptyTitle')),
          h('div', { key: 'b', style: STYLES.rowDesc }, ownT('emptyBody')),
        ))
      } else {
        children.push(h('div', { key: 'cards', style: STYLES.cards }, registrations.map(function (registration) {
          return h(Card, {
            key: String(registration.pluginId),
            registration: registration,
            state: state,
            store: store,
            sessionId: sessionId,
            tabId: tabId,
            ownT: ownT,
            changed: changedCount(state.overrides, registration),
            armed: armed,
            onArm: setArmed,
            onDisarm: function () { setArmed(null) },
          })
        })))
      }
      if (orphanRows.length > 0) {
        children.push(h(OrphanSection, {
          key: 'orphans',
          rows: orphanRows,
          armed: armed,
          ownT: ownT,
          state: state,
          sessionId: sessionId,
          store: store,
          onArm: setArmed,
          onDisarm: function () { setArmed(null) },
        }))
      }
      return h('div', { style: STYLES.root }, children)
    }

    /** One notice line: the client's own "removed N" wording, else the code text. */
    function noticeText(notice, lang, ownT) {
      if (notice === null || notice === undefined) return ''
      if (notice.code === 'cleared') {
        return ownT('orphanDone', { n: typeof notice.count === 'number' ? notice.count : 0 })
      }
      return codeText(notice.code, lang) + (notice.message ? ' ' + notice.message : '')
    }

    function changedCount(overrides, registration) {
      var items = Array.isArray(registration.items) ? registration.items : []
      var map = isRecord(overrides) ? overrides[registration.pluginId] : undefined
      if (!isRecord(map)) return 0
      var count = 0
      for (var i = 0; i < items.length; i += 1) {
        if (hasOwn(map, items[i].key)) count += 1
      }
      return count
    }

    /**
     * DOM id for one declarative control. The FIRST segment is the tab
     * occurrence, because the same page may be open in two panes at once — two
     * occurrences must not share ids. The tab id is stable for the life of that
     * tab, so re-renders and refreshes inside one pane reuse the same ids.
     *
     * Escaping is injective: the safe set excludes '-', so a '-' in the result
     * can only be an escape marker or the separator, and two different
     * (tabId, pluginId, itemKey) triples can never collide.
     */
    function controlDomId(tabId, pluginId, itemKey) {
      var occurrence = typeof tabId === 'string' && tabId !== '' ? tabId : 'pane'
      return 'session-settings-' + escapeIdPart(occurrence) + '-' + escapeIdPart(pluginId) + '-' + escapeIdPart(itemKey)
    }

    function escapeIdPart(part) {
      return String(part).replace(/[^A-Za-z0-9_]/g, function (character) {
        return '-' + character.charCodeAt(0).toString(16)
      })
    }

    function shortSession(sessionId) {
      if (sessionId.length <= 12) return sessionId
      return sessionId.slice(0, 8) + '…' + sessionId.slice(sessionId.length - 3)
    }

    /**
     * The session identity a header can show: the durable title first, the
     * working directory second, the truncated id last — the truncated id is the
     * only value a session-scope seat is guaranteed to have on its own. The
     * field names come from the official SessionSummary
     * (title?: string, cwd?: string; see @deepseek-ai/dsh-api-session-controller).
     */
    function sessionLabel(summary, sessionId) {
      if (summary !== null && summary !== undefined) {
        if (typeof summary.title === 'string' && summary.title.trim() !== '') return summary.title.trim()
        if (typeof summary.cwd === 'string' && summary.cwd.trim() !== '') return summary.cwd.trim()
      }
      return shortSession(sessionId)
    }

    /* -------------------------------------------------------------- styles */

    /** Host theme tokens only — no Harness client package is imported. The
     *  fallbacks after each var() are for standalone rendering; in the GUI the
     *  alias always resolves. */
    var STYLES = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: '12px',
        padding: '14px 16px 32px',
        minHeight: '100%',
        boxSizing: 'border-box',
        overflowY: 'auto',
        color: 'var(--dsw-alias-label-primary, #e8e8ec)',
        fontSize: '13px',
        lineHeight: 1.55,
      },
      header: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        paddingBottom: '10px',
        borderBottom: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.08))',
      },
      titleRow: { display: 'flex', alignItems: 'center', gap: '8px' },
      title: { fontSize: '14px', fontWeight: 600 },
      readOnlyBadge: {
        padding: '1px 6px',
        borderRadius: '4px',
        fontSize: '11px',
        color: 'var(--dsw-alias-label-secondary, rgba(232,232,236,0.7))',
        background: 'var(--dsw-alias-bg-layer-3, rgba(255,255,255,0.08))',
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14))',
      },
      sessionLine: {
        fontSize: '12px',
        color: 'var(--dsw-alias-label-tertiary, rgba(232,232,236,0.5))',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        wordBreak: 'break-all',
      },
      headerActions: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginTop: '2px' },
      changedLine: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, rgba(232,232,236,0.7))' },
      statusLine: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 },
      refreshing: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: '4px',
        fontSize: '11px',
        color: 'var(--dsw-alias-label-tertiary, rgba(232,232,236,0.5))',
      },
      spinner: {
        width: '9px',
        height: '9px',
        borderRadius: '50%',
        border: '1.5px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.22))',
        borderTopColor: 'var(--dsw-alias-label-secondary, rgba(232,232,236,0.85))',
        animation: 'dsw-session-settings-spin 0.9s linear infinite',
      },
      cards: { display: 'flex', flexDirection: 'column', gap: '10px' },
      card: {
        border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.08))',
        background: 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,0.03))',
        borderRadius: '10px',
        padding: '10px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
      },
      cardHeader: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' },
      cardTitleRow: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      cardTitle: { fontWeight: 600 },
      cardCount: { fontSize: '11px', color: 'var(--dsw-alias-state-warn-label, #d8b46a)' },
      row: { display: 'flex', flexDirection: 'column', gap: '2px', padding: '6px 0' },
      /** A consumer's control can be far wider than one box (the extra-workspaces
       *  list is the first such control). Without wrapping, and with a text column
       *  that may shrink to zero, a narrow pane squeezes the description to one
       *  character per line. The row wraps instead, and the text keeps a floor. */
      rowMain: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' },
      rowText: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '150px', flex: '1 1 220px' },
      rowHead: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      rowTitle: { color: 'var(--dsw-alias-label-primary, #e8e8ec)' },
      rowDesc: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, rgba(232,232,236,0.55))' },
      rowDefault: { fontSize: '11px', color: 'var(--dsw-alias-label-dimmed, rgba(232,232,236,0.38))' },
      rowControl: { flex: '1 1 auto', minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px' },
      rowActions: { display: 'flex', justifyContent: 'flex-end' },
      badge: {
        padding: '0 5px',
        borderRadius: '4px',
        fontSize: '10px',
        color: 'var(--dsw-alias-state-warn-label, #d8b46a)',
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14))',
        background: 'var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06))',
      },
      input: {
        width: '150px',
        padding: '4px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14))',
        background: 'var(--dsw-alias-bg-layer-1, rgba(0,0,0,0.18))',
        color: 'var(--dsw-alias-label-primary, #e8e8ec)',
        fontSize: '12px',
      },
      numberWrap: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
      numberInput: {
        width: '86px',
        padding: '4px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14))',
        background: 'var(--dsw-alias-bg-layer-1, rgba(0,0,0,0.18))',
        color: 'var(--dsw-alias-label-primary, #e8e8ec)',
        fontSize: '12px',
      },
      unit: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, rgba(232,232,236,0.55))' },
      invalidHint: { fontSize: '11px', color: 'var(--dsw-alias-label-error, #f2a1a1)' },
      select: {
        maxWidth: '190px',
        padding: '4px 6px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14))',
        background: 'var(--dsw-alias-bg-layer-1, rgba(0,0,0,0.18))',
        color: 'var(--dsw-alias-label-primary, #e8e8ec)',
        fontSize: '12px',
      },
      textarea: {
        width: '210px',
        padding: '4px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14))',
        background: 'var(--dsw-alias-bg-layer-1, rgba(0,0,0,0.18))',
        color: 'var(--dsw-alias-label-primary, #e8e8ec)',
        fontSize: '12px',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        resize: 'vertical',
      },
      switch: { width: '16px', height: '16px', accentColor: 'var(--dsw-alias-brand-primary, #4a7dff)', cursor: 'pointer' },
      primaryButton: {
        padding: '4px 10px',
        borderRadius: '6px',
        border: '1px solid transparent',
        background: 'var(--dsw-alias-button-primary-fill, #4a7dff)',
        color: 'var(--dsw-alias-label-primary-foreground, #ffffff)',
        fontSize: '12px',
        cursor: 'pointer',
      },
      dangerButton: {
        padding: '4px 10px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-state-error-primary, #e05a5a)',
        background: 'var(--dsw-alias-interactive-bg-hover-danger, rgba(224,90,90,0.12))',
        color: 'var(--dsw-alias-label-error, #f2a1a1)',
        fontSize: '12px',
        cursor: 'pointer',
      },
      dangerGhostButton: {
        padding: '3px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-state-error-primary, #e05a5a)',
        background: 'var(--dsw-alias-interactive-bg-hover-danger, rgba(224,90,90,0.12))',
        color: 'var(--dsw-alias-label-error, #f2a1a1)',
        fontSize: '11px',
        cursor: 'pointer',
      },
      ghostButton: {
        padding: '3px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.14))',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary, rgba(232,232,236,0.75))',
        fontSize: '11px',
        cursor: 'pointer',
      },
      linkButton: {
        padding: '2px 4px',
        border: 'none',
        background: 'transparent',
        color: 'var(--dsw-alias-link, #7aa2ff)',
        fontSize: '11px',
        cursor: 'pointer',
      },
      noticeBar: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        padding: '6px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-state-warn-primary, #b98a2f)',
        background: 'var(--dsw-alias-bg-layer-3, rgba(255,255,255,0.06))',
        fontSize: '12px',
      },
      noticeText: { color: 'var(--dsw-alias-state-warn-label, #d8b46a)' },
      errorBar: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        padding: '6px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-state-error-primary, #e05a5a)',
        background: 'var(--dsw-alias-interactive-bg-hover-danger, rgba(224,90,90,0.12))',
        fontSize: '12px',
      },
      errorText: { color: 'var(--dsw-alias-label-error, #f2a1a1)' },
      placeholder: { padding: '10px 2px', color: 'var(--dsw-alias-label-tertiary, rgba(232,232,236,0.55))' },
      empty: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '12px',
        borderRadius: '10px',
        border: '1px dashed var(--dsw-alias-border-l2, rgba(255,255,255,0.14))',
      },
      emptyTitle: { fontWeight: 600, color: 'var(--dsw-alias-label-secondary, rgba(232,232,236,0.8))' },
      /** v1.3 template strip: a quiet panel above the plugin cards. */
      templateStrip: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '8px 10px',
        borderRadius: '10px',
        border: '1px solid var(--dsw-alias-border-l1, rgba(255,255,255,0.08))',
        background: 'var(--dsw-alias-bg-layer-1, rgba(0,0,0,0.12))',
      },
      templateHead: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      templateWorkspace: {
        fontSize: '12px',
        color: 'var(--dsw-alias-label-secondary, rgba(232,232,236,0.75))',
        wordBreak: 'break-all',
      },
      templateActions: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      templateWarning: { fontSize: '12px', color: 'var(--dsw-alias-label-error, #f2a1a1)' },
      templateForm: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' },
      templatePicker: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' },
      templateToggle: {
        alignSelf: 'flex-start',
        padding: '2px 4px',
        border: 'none',
        background: 'transparent',
        color: 'var(--dsw-alias-label-secondary, rgba(232,232,236,0.75))',
        fontSize: '12px',
        cursor: 'pointer',
      },
      templateBody: { display: 'flex', flexDirection: 'column', gap: '2px' },
      templateRow: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', padding: '3px 0' },
    }

    /* ----------------------------------------------------------------- ctx */

    function readLang(ctx) {
      try {
        var locale = ctx !== null && ctx !== undefined && typeof ctx.get === 'function' ? ctx.get('locale') : undefined
        var snapshot = locale !== null && locale !== undefined && typeof locale.getLocale === 'function' ? locale.getLocale() : undefined
        var active = snapshot !== null && snapshot !== undefined && typeof snapshot.active === 'string' ? snapshot.active : ''
        if (active === '') {
          active = typeof navigator !== 'undefined' && typeof navigator.language === 'string' ? navigator.language : 'en'
        }
        return String(active).toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en'
      } catch (error) {
        return 'en'
      }
    }

    function reportFailure(phase, error) {
      try {
        console.error(PLUGIN_TAG + ' ' + phase + ' failed', error)
      } catch (ignored) { /* nothing left to report with */ }
    }

    return {
      name: 'dsh-session-settings',
      inject: ['slots'],
      apply: function (ctx) {
        var bridge = createBridge()
        var store = createStore({ bridge: bridge, lang: readLang(ctx) })
        // The template layer shares the transport but not the state: it is a
        // global asset list, and it re-reads the SESSION store after an apply.
        var templateStore = createTemplateStore({ bridge: bridge, store: store, lang: readLang(ctx) })

        /** Browser-side service: the three contract members plus the reads the
         *  page and third-party consumers need (see docs/protocol-v1.md §4). */
        var service = {
          registerRenderer: function (pluginId, itemKey, Component) {
            return store.registerRenderer(pluginId, itemKey, Component)
          },
          getResolved: function (pluginId, sessionId) {
            return store.getResolved(pluginId, sessionId)
          },
          subscribe: function (listener) {
            return store.subscribe(listener)
          },
          listRegistrations: function () {
            return store.getRegistrations()
          },
          setValue: function (pluginId, itemKey, sessionId, value) {
            return store.setValue(sessionId, pluginId, itemKey, value)
          },
          reset: function (pluginId, sessionId, itemKey) {
            return store.reset(sessionId, pluginId, itemKey)
          },
          refresh: function (sessionId) {
            return store.refresh(sessionId)
          },
        }
        ctx.provide(SERVICE_KEY, service)

        /**
         * Browser-side template service (protocol v1.3 §4). Same shape as the
         * session service: subscribe for change events, snapshot for a render,
         * one method per bridge method. Every mutating method rejects with the
         * wire error so a caller can report it; the page turns that into a
         * notice instead of a read-only state.
         */
        ctx.provide('sessionTemplates', {
          subscribe: function (listener) {
            return templateStore.subscribe(listener)
          },
          snapshot: function () {
            return templateStore.snapshot()
          },
          ensure: function (sessionId) {
            return templateStore.ensure(sessionId)
          },
          refresh: function (sessionId) {
            return templateStore.refresh(sessionId)
          },
          list: function (sessionId) {
            return templateStore.list(sessionId)
          },
          save: function (options) {
            return templateStore.save(options)
          },
          remove: function (templateId) {
            return templateStore.remove(templateId)
          },
          apply: function (templateId, sessionId) {
            return templateStore.apply(templateId, sessionId)
          },
          setDefault: function (sessionId, templateId, workspaceIds) {
            return templateStore.setDefault(sessionId, templateId, workspaceIds)
          },
          /** v1.4: the registered workspaces below this one (never rejects). */
          ensureWorkspaces: function (sessionId) {
            return templateStore.ensureWorkspaces(sessionId)
          },
          /** v1.4: read-only, so a caller can decide whether to ask first. */
          prepareDefault: function (sessionId, templateId) {
            return templateStore.prepareDefault(sessionId, templateId)
          },
        })

        // Inline styles cannot carry @keyframes: the one animation this page uses
        // (the refresh spinner) is installed once and removed with the plugin.
        ctx.effect(function () {
          if (typeof document === 'undefined' || document === null
            || typeof document.createElement !== 'function'
            || document.head === null || document.head === undefined
            || typeof document.head.appendChild !== 'function') return undefined
          var style = document.createElement('style')
          style.id = 'dsh-session-settings-keyframes'
          style.textContent = '@keyframes dsw-session-settings-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}'
          document.head.appendChild(style)
          return function () {
            if (style.parentNode !== null && style.parentNode !== undefined) style.parentNode.removeChild(style)
          }
        }, 'dsh-session-settings: spinner keyframes')

        // Follow the host language; the page re-renders because every change
        // bumps the store revision.
        ctx.effect(function () {
          store.setLang(readLang(ctx))
          templateStore.setLang(readLang(ctx))
          var locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
          if (locale === null || locale === undefined || typeof locale.subscribe !== 'function') return undefined
          return locale.subscribe(function () {
            store.setLang(readLang(ctx))
            templateStore.setLang(readLang(ctx))
          })
        }, 'dsh-session-settings: follow host language')

        // Keep the official right-sidebar tab registration from T1: the tab
        // type plus its body/title seats. Every disposer is collected so a
        // failed registration rolls back instead of leaking a taken id.
        ctx.inject(['sidebarRightTabs'], function (sidebarCtx) {
          var disposers = []
          try {
            disposers.push(sidebarCtx.sidebarRightTabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              title: function () { return makeOwnT(store.getLang())('title') },
              guide: [{
                id: 'open',
                order: 25,
                title: function () { return makeOwnT(store.getLang())('title') },
                description: function () { return makeOwnT(store.getLang())('tabDescription') },
                // Without a glyph the card shows an empty slot: the shipped
                // guide falls back to its own cube, but a guide page from
                // another plugin draws the entry's icon and nothing else.
                icon: SettingsGlyph,
              }],
            }))
            disposers.push(sidebarCtx.slots.inject('sidebar.right.pane.tab', function () {
              return sidebarCtx.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, function (props) {
                var sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
                // Forward the WHOLE standard kit, not just sessionId: the page
                // reads useSessions for the session label, and any future
                // standard source should reach it the same way.
                var pageProps = Object.assign({}, props, {
                  store: store,
                  templates: templateStore,
                  sessionId: sessionId,
                })
                return h(PageBoundary, { store: store }, h(SessionSettingsPage, pageProps))
              })
            }))
            disposers.push(sidebarCtx.slots.inject('sidebar.right.pane.tab.title', function () {
              return sidebarCtx.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, function TabTitle(props) {
                var sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
                var state = useSnapshot(store, sessionId)
                return h('span', null, makeOwnT(state.lang)('title'))
              })
            }))
          } catch (error) {
            for (var i = 0; i < disposers.length; i += 1) disposers[i]()
            throw error
          }
          return function () {
            for (var j = 0; j < disposers.length; j += 1) disposers[j]()
          }
        })
      },
    }
  },
})
