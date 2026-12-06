# dsh-session-settings 桥协议 v1（已冻结）

> 由 Lead 冻结。宿主半与客户端半必须严格按本文件实现；任何一方要改协议，先给 lead 发消息，不得自行改动实现与协议。
> 修订：v1.1（2026-10-13，Lead）—— §1 的状态码按「方法实际所需能力」判定，不是能力集合一刀切（见 §1 的能力表）。触发原因：reviewer-1 指出 sessionPersistence 缺失时的字面不一致。
> 修订：v1.2（2026-12-02）—— **只增不改**：新增方法 §2.5 `values.drop`，以及 values.* 响应里新增字段 `unregistered`。v1 的四个方法与原有字段一字未动，旧客户端与旧宿主仍可互操作。
> 修订：v1.3（2026-12-05）—— **只增不改**：新增 §2.6–§2.10 五个方法（工作区模板层）、第二个宿主服务 `ctx.sessionTemplates`、第二个存储域 `session_templates`。v1/v1.2 的五个方法、字段与存储记录一字未动。
> 修订：v1.4（2026-12-06）—— **只增不改**：新增 §2.11 `workspaces.list`（只读：这个会话的工作区，以及它下面所有**已注册**工作区）；§2.10 增加**可选**字段 `workspaceIds` 与响应字段 `updated` / `failed`（satisfied by「一次把默认铺到子工作区」）。§2.10 原有字段与语义、v1–v1.3 的所有方法、存储记录**一字未动**；不传 `workspaceIds` 的旧客户端行为完全相同。

## 1. 传输

- 载体：宿主半用 ctx.webServer.register 注册一条 kind=prefix 的路由，路径 /session-settings/api。
- 只接受 POST；其他方法返回 405。
- 方法名取自 pathname 去掉前缀后的剩余部分，必须用 Object.hasOwn 严格查表（防 constructor / toString 之类原型污染命中）。
- 请求体：JSON 对象。响应体统一为：

    成功  200  { ok: true,  value: <payload> }
    失败  4xx/5xx  { ok: false, error: { code: <string>, message: <string> } }

- 状态码映射：未过信任闸门 403；未知方法 404；非 POST 405；请求体不合法 400；写冲突 409；其他异常 500。
- 能力与状态码（v1.1：按**方法实际所需能力**判定，不是能力集合一刀切）：

    registrations.list        只需要进程内注册表 → 永远 200（存储不可用时页面仍要能渲染注册项与只读态）
    values.get/set/reset      需要可用的耐久存储（storageDomain 存在且 open 成功）→ 否则 503（code: storage-unavailable）
    sessionPersistence 缺失   不影响任何方法的状态码；只让后台对账被跳过（必须记日志），数据面照常
    webServer 不可用          插件不注册路由，不产生状态码
- 信任闸门：每个 handler 第一行执行。规则与官方 isTrustedApiRequest 一致（Host 必须是回环或命中 ctx.webStartup.trustedHosts（0.2.1+；0.2.0 回退 ctx.webRuntime.trustedHosts）；sec-fetch-site: cross-site 拒绝；Origin 必须同 hostname，或等于桌面壳的 dsh-app://app）。官方包不导出该 helper，本插件自带一份实现，信任列表按请求现读。
- 客户端调用自家前缀时不得硬写前导斜杠（反代子路径会丢前缀），必须走一个前缀安全的 URL 构造器。

## 2. 方法表（v1 四个方法；v1.2 增补 2.5；v1.3 增补 2.6–2.10）

### 2.1 registrations.list

    请求  {}
    响应  { registrations: SerializedRegistration[] }

    SerializedRegistration {
      pluginId: string
      title: string
      order?: number
      locale?: { zh?: Record<string,string>; en?: Record<string,string> }
      items: SerializedItem[]
    }

    SerializedItem {
      key: string
      type: 'switch' | 'text' | 'number' | 'select' | 'stringList'
      title: string
      description?: string
      default: unknown
      min?: number; max?: number; step?: number; unit?: string; placeholder?: string
      options?: { value: string|number|boolean; title: string; description?: string }[]
    }

    序列化规则：注册时 title/description 允许是字符串或函数；跨进程时函数在宿主侧求值一次，传输求值后的字符串。要跟随浏览器语言请用 locale 字典：客户端渲染时执行 dict[文本] ?? 文本。

### 2.2 values.get

    请求  { sessionId: string }
    响应  { sessionId, overrides: { [pluginId]: { [itemKey]: unknown } }, resolved: { [pluginId]: { [itemKey]: unknown } },
            unregistered: { [pluginId]: string[] } }

    overrides 只含被改过且不同于默认值的项；resolved 是解析后的完整值（默认 + 覆盖）。

    unregistered 是 v1.2 新增字段：磁盘上存着、但没有任何注册项覆盖的条目
    （插件被卸载或改名，或插件还在但那一项被删了）。键是 pluginId，值是该插件下
    未被声明的 itemKey 数组，已排序。旧宿主不返回这个字段，客户端按空对象处理；
    旧客户端忽略它。

### 2.3 values.set

    请求  { sessionId: string, pluginId: string, itemKey: string, value: unknown }
    响应  与 values.get 相同的形状（写入后的最新状态）

    规则：写入值等于该项默认值时，删除该覆盖（稀疏）。未知 pluginId 或 itemKey 返回 400（code: unknown-plugin / unknown-item）。

### 2.4 values.reset

    请求  { sessionId: string, pluginId?: string, itemKey?: string }
    响应  与 values.get 相同的形状

    省略 pluginId = 清空该会话全部覆盖；给 pluginId 不给 itemKey = 该插件在本会话全部恢复；两个都给 = 单项恢复。

### 2.5 values.drop

    （v1.2 新增；v1 的宿主不认识这个方法，返回 404 unknown-method。）

    请求  { sessionId: string, pluginId?: string, itemKey?: string }
    响应  与 values.get 相同的形状，另加 dropped: number

    只删 §2.2 的 unregistered 里列出的条目。已被注册的项一律拒绝（400 bad-request），
    因为「恢复默认」属于 values.reset，必须按稀疏规则与默认值比较；把两件事混在
    一起就会绕开那条规则。

    省略 pluginId = 删掉本会话的全部残留；给 pluginId 不给 itemKey = 该插件下的全部
    残留（含「插件还在、选项已删」这一类）；两个都给 = 单个残留项。
    dropped 是实际删掉的条目数，可能为 0（重复点击不会报错）。
    未登记的 pluginId 在这里不是错误——它正是要被删的对象。

### 2.6 templates.list

    （v1.3 新增；v1.2 的宿主不认识这个方法，返回 404 unknown-method。）

    请求  { sessionId?: string }
    响应  {
      templates: TemplateSummary[]
      workspace: WorkspaceTemplateInfo | null
      storage: { available: boolean, backend: string, reason: string | null }
    }

    TemplateSummary {
      templateId: string
      name: string
      createdAt: number
      updatedAt: number
      itemCount: number
      usedByWorkspaces: string[]      // 把这份模板当默认起点的工作区 id
    }

    WorkspaceTemplateInfo {
      workspaceId: string
      title: string
      path: string
      defaultTemplateId: string | null
      defaultTemplateName: string | null
    }

    模板存储不可用时本方法仍然 200：templates 返回空数组、storage.available=false，页面据此把
    整个模板区块显示为不可用，而不是整页报错。省略 sessionId 时 workspace 为 null。

### 2.7 templates.save

    请求  { sessionId?: string, templateId?: string, name?: string }
    响应  TemplateRecord = { templateId, name, createdAt, updatedAt, values }

    三种用法，按字段组合决定：
      只有 sessionId          → 把该会话的完整解析值存成一份新模板
      sessionId + templateId  → 用该会话的完整解析值覆盖这份模板的内容
      只有 templateId (+name) → 只改名字，内容不动

    name 由页面预填（默认是工作区目录名）；宿主负责去重：重名追加 " (2)"、" (3)"…，最终名字
    放在响应里。不覆盖、不静默合并。覆盖模板内容不会改变任何已经抄过它的会话——模板只是
    初始化参考（design-v2-templates.md §3）。

### 2.8 templates.remove

    请求  { templateId: string }
    响应  { removed: boolean, clearedDefaults: number }

    删除模板本体，并清掉所有指向它的工作区默认指针（clearedDefaults = 清掉的条数）。
    已经抄过这份模板的会话不受影响。

### 2.9 templates.apply

    请求  { templateId: string, sessionId: string }
    响应  { templateId: string, name: string, sessionId: string, itemCount: number }

    把模板的值抄进该会话，**整体替换**该会话的设置（不是合并）。走稀疏规则：等于插件默认值
    的项不落盘，所以 itemCount 是实际写入的项数，可能小于模板自身的 itemCount。
    这是唯一会抹掉会话里手工改动的写方法，页面必须两步确认后才调用。

### 2.10 workspace.default.set

    请求  { sessionId: string, templateId: string | null, workspaceIds?: string[] }
    响应  { workspace: WorkspaceTemplateInfo, updated: string[], failed: FailedTarget[] }

    FailedTarget { workspaceId: string, code: string, message: string }

    把该会话所属工作区的默认模板指针指向 templateId；null = 清除指针（该工作区回到「没有
    默认模板」= v1 行为）。工作区由宿主按会话 cwd 解析，调用方不传路径。
    会话不属于任何工作区时 400 bad-request。

    v1.4 追加（全部可选，缺省时行为与 v1.3 完全相同）：

    - `workspaceIds`：同一个指针**同时**写给这些工作区。每一项都必须是**已注册**工作区，
      且路径落在本会话工作区之内（否则 400 bad-request）——调用方不能借这条接口改动它没有
      被列举过的工作区。本会话自己的工作区出现在列表里会被忽略（它总会被写）。
    - 写入**逐条进行**，存储层没有跨记录的原子性，因此响应如实给出 `updated` 与 `failed`：
      半途失败不会回滚，也不会被伪装成整体成功。
    - `templateId` 为 null 时**禁止**携带非空 `workspaceIds`（400）：清除永不级联，一次只能
      清一个工作区，避免一次点击抹掉整棵子树的默认。
    - `templateId` 指向不存在的模板时，整次调用 400，任何工作区都不会被写。
    - `workspaceIds` 里不需要包含本会话自己的工作区，传了也无害。

### 2.11 workspaces.list

    请求  { sessionId: string }
    响应  { workspace: WorkspaceTemplateInfo | null,
            descendants: WorkspaceEntry[],
            storage: { available, backend, reason } }

    WorkspaceEntry {
      workspaceId: string
      title: string
      path: string
      depth: number                         // 1 = 直接下级；每多一层已注册的中间工作区 +1
      defaultTemplateId: string | null
      defaultTemplateName: string | null
    }

    该会话所属工作区，以及它下面**所有已注册工作区**（递归全部后代）。页面靠它决定「设为默认」
    时是否要多问一句，以及把哪些工作区列出来。

    判定规则与官方「分组方式 → 按工作区树」逐字一致（@deepseek-ai/dsh-client-ui-workspace
    src/client/tree.ts:645-670）：只比**已注册工作区**的路径；Windows 盘符/UNC 路径统一分隔符、
    去尾分隔符；包含判定必须带分隔符边界（`D:/a` 不是 `D:/ab` 的父）；**大小写敏感**
    （与工作区身份同一口径）；中间未注册的目录不占层级。

    这条方法**从不读文件系统**：没有被注册成工作区的子目录永远不会出现在 descendants 里，
    它也没有地方存默认模板。这与官方树的取舍完全相同（其 README：「It does not scan for
    projects」）。

    descendants 按规范化路径升序，因此父一定排在自己的后代之前，可直接按 `depth` 缩进渲染。
    会话不属于任何工作区时 workspace 为 null、descendants 为空（不是错误）。

## 3. 宿主进程内服务 API（ctx.sessionSettings，宿主半）

    register(registration): () => void            // 声明式项只能由宿主半注册
    listRegistrations(): registration[]
    get(pluginId, sessionId): Record<string, unknown> | undefined
    getItem(pluginId, itemKey, sessionId): unknown
    set(pluginId, itemKey, sessionId, value): Promise<void>
    reset(pluginId, sessionId, itemKey?): Promise<void>
    resetSession(sessionId): Promise<void>
    subscribe(listener): () => void
    dropUnregistered(pluginId, sessionId, itemKey?): Promise<{ ...snapshot, dropped }>   // v1.2

    变更通知 change：{ kind: 'registered' | 'unregistered' | 'values', pluginId?, sessionId?, itemKey? }

    实现可在此基础上提供附加方法（当前有 snapshot(sessionId) → { overrides, resolved, unregistered } 与 storageStatus() → 耐久性状态），
    供桥与诊断使用；对消费方的承诺以本表为准，附加方法不承诺兼容。

    以下属于 v1.3 的**第二个宿主服务** ctx.sessionTemplates（与 ctx.sessionSettings 分开，
    互不影响；v1 的五个消费方完全不需要它）：

    status(): { available, backend, reason }
    list(): TemplateSummary[]
    get(templateId): TemplateRecord | undefined
    workspaces(): { workspaceId, title, path }[]
    workspaceOf(sessionId): WorkspaceTemplateInfo | undefined
    save({ sessionId?, templateId?, name? }): Promise<TemplateRecord>
    remove(templateId): Promise<{ removed, clearedDefaults }>
    apply(templateId, sessionId): Promise<{ templateId, name, sessionId, itemCount }>
    workspacesOf(sessionId): { workspace, descendants, storage }                    // v1.4
    setDefault(workspaceId, templateId | null, extraWorkspaceIds?): Promise<{ workspaceId, templateId, updated, failed }>

## 4. 浏览器进程内服务 API（ctx.sessionSettings，客户端半）

    registerRenderer(pluginId, itemKey, Component): () => void
    getResolved(pluginId, sessionId): Promise<Record<string, unknown>>
    subscribe(listener): () => void

v1.3 起浏览器侧另有第二个服务 ctx.sessionTemplates（页面自用，不构成对第三方消费方的契约）：
snapshot / subscribe / ensure / refresh / list / save / remove / apply / setDefault。
v1.4 追加 ensureWorkspaces(sessionId)（读子树，可能为空）与 prepareDefault(sessionId, templateId)
（只读：返回 { templateId, name, rows }，rows 非空时页面必须先让用户确认再写）。

组件拿到的 props 不在本文件描述，**源码就是契约**：
- 字段集合：`lib/client.js` 的 `ItemRow`，搜 `h(Renderer, {`（13 个字段，setValue/reset 已内部 catch）；
- 不可表达的值如何降级为只读：同文件 `builtinRepresentable` 与 `DefaultControl`；
- 内置控件各自的行为（何时提交、怎么校验）：同文件 `TextControl` / `NumberControl` /
  `SelectControl` / `StringListControl` / `SwitchControl`；
- 真实消费样例：`dsh-extra-workspaces/lib/client.js` 里调用 `registerRenderer(...)` 的那几行。

## 5. 存储记录（宿主半，官方 storageDomain）

- 域：session_settings，version 1，layout per-record，invalidRecords backup-and-skip，表 sessions，key = sessionId。
- 记录：{ sessionId, profile?, updatedAt, values: { [pluginId]: { [itemKey]: unknown } } }，values 只存覆盖。
- 写路径：table.update(sessionId, fn) 原子读改写；读取走 table.get。
- 清空：某插件 map 空 → 删该键；values 空 → table.delete(sessionId)。
- 对账：仅用 ctx.sessionPersistence.list() 得到现存会话集合做差集清理；禁止用 session/disposed 触发删除。

v1.3 新增域（与上面这个域物理隔离）：

- 域：session_templates，version 1，layout per-record，invalidRecords backup-and-skip，两张表：

      templates           key = templateId（'tpl-' + 32 位十六进制）  { templateId, name, createdAt, updatedAt, values }
      workspace_defaults  key = workspaceId（uuid）                  { workspaceId, templateId, updatedAt }

- 落盘 <DSH_HOME>/storages/session_templates/。回滚 = 删掉这个目录，session_settings 一个字节不动。
- 该域**没有**内存降级：storageDomain 不可用时模板方法返回 503 storage-unavailable（模板是长期资产，
  静默退化成内存等于丢数据）。

## 6. 错误码表

    forbidden            403  未过信任闸门
    method-not-allowed   405  非 POST
    unknown-method       404  方法名不在表内
    bad-request          400  请求体不合法 / 缺字段
    unknown-plugin       400  pluginId 未注册
    unknown-item         400  itemKey 不在该插件注册项内
    conflict             409  预留给将来的写栅栏（修订：当前实现没有任何触发路径，也不伪造 409；客户端文案保留）
    storage-unavailable  503  仅按 v1.1 §1 的能力表：需要耐久存储的方法（values.*）在 storageDomain 缺失/不可持久时返回；sessionPersistence 缺失不影响状态码
    internal             500  未预期异常
