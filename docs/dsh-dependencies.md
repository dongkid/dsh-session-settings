# 对 DSH 的依赖与变更对照

这份文档只服务一件事：**DSH 升级时，能快速判断这个插件会不会坏、坏在哪、要改哪一行。**
它是"基础设施"插件：既自己依赖 DSH，也给别的插件提供契约，所以两类都要对照。

- 对照基线：**@deepseek-ai/dsh 0.2.3-alpha.2**（安装路径 `C:\Users\dongkid\AppData\Roaming\npm\node_modules\@deepseek-ai\dsh`，源码 checkout 停在 tag `dsh-v0.2.3-alpha.2`）。此前基线是 0.2.1-rc.2；两版之间本插件用到的契约均未变，差异见 §5。
- 插件的定位：**增量插件 + 契约提供者**。不修改 DSH 的任何文件，但会在宿主里注册服务、路由、存储域、侧边栏标签与插槽席位。

## 一、依赖的 DSH 能力

### 宿主半边（lib/index.js）

| # | 依赖 | 用到的具体接口 | 失效时表现 |
|---|---|---|---|
| 1 | cordis 4.0.4 | `Service` / `ctx.effect` / `ctx.inject` / `ctx.get` / `ctx.provide` / `ctx.logger` / `ctx.loader.await` | **硬失败**，整个插件不激活 |
| 2 | **dsh-storage-domain**（唯一被 import 的 DSH 包） | `import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'`；`ctx.inject(['storageDomain'])` → `storageDomain.open(spec)` | **降级**：退回内存存储并告警；值在重启后丢失（`backend: 'memory'`），桥接层对读写返回 503 |
| 3 | dsh-host-webserver + WebServer auth admission | `ctx.webServer.register({ kind: 'prefix', path: '/session-settings/api', auth: 'required', handler })`，包在 `ctx.effect` 里；`auth` 使用 DSH `webserver/authorize` 与 Connection Provider（默认由 `dsh-host-authentication-token` 验证 signed-entry Cookie） | 无认证 provider → WebServer 503；无效/缺失凭据 → 401。两者不进业务 handler，Client 显示认证错误（`unauthorized` / `authentication-unavailable`）并只读；**不降级、不匿名**。非浏览器调用者怎么进：见 §4.1 |
| 4 | dsh-webStartup（0.2.1+，可选；0.2.0 对应 dsh-webRuntime）+ WebServer 的监听事实 | `ctx.get('webStartup').trustedHosts`（每次请求重新读取；缺失时回退 `ctx.get('webRuntime').trustedHosts`）；另读 `ctx.webServer.host` 与 `.protocol` 供信任闸门使用 | **降级**：信任列表读不到时只剩"回环 + 监听地址"；通过这三者之外的域名访问时页面报"信任校验未通过 (forbidden)" |
| 5 | dsh-session-persistence（可选） | `ctx.get('sessionPersistence').list()`，用于把已不存在的会话的记录对账清掉 | **降级**：对账被禁用并告警；已删会话的残留记录不会被清理 |
| 6 | profileContext（可选） | `ctx.get('profileContext')`，写进记录里的 `profile` 字段（诊断用） | **降级**：字段缺失 |
| 6.1 | **dsh-workspace** 的 `ctx.workspaceRegistry`（v1.3 起，可选） | `ctx.get('workspaceRegistry').list()` → `{ id, title, path }[]`；用于把会话的 `header.cwd` 映射到工作区 | **降级**：模板层整体不可用（模板区块隐藏），v1 的两层解析与存储完全不受影响 |

### 浏览器半边（lib/client.js）

| # | 依赖 | 用到的具体接口 | 失效时表现 |
|---|---|---|---|
| 7 | dsh-client-modules | `window.__ModuleLoader__.load({ id, factory })`；`factory(require)` 只允许基线模块（本插件只用 `react`） | **硬失败**：模块装不上，右侧栏看不到本页 |
| 8 | dsh-client-ui-sidebar-right | `ctx.inject(['sidebarRightTabs'])` → `sidebarRightTabs.register({ id, kind, title: (address) => string, guide: [{ id, order, title, description }] })` | **硬失败**：没有标签类型，页签不出现 |
| 9 | dsh-client-ui-slots | `ctx.slots.inject(name, factory)` + `ctx.slots.register({ name, key }, Component)`，用的 slot 名是 `sidebar.right.pane.tab` 与 `sidebar.right.pane.tab.title`，key = 类型 id | **硬失败**：标签在但没有内容（界面显示"这类内容还没有可用的查看方式"） |
| 10 | dsh-client-locale（可选） | `ctx.get('locale').getLocale().active`、`locale.subscribe(listener)` | **降级**：按 `navigator.language` 回退 |
| 11 | 视觉主题 | 只用 `var(--dsw-alias-*, fallback)` 语义令牌 | **外观**：令牌改名会退化成 fallback 颜色 |

## 二、它对外提供的契约（别的插件依赖这些）

| 契约 | 形式 | 由谁消费 |
|---|---|---|
| 宿主服务 `ctx.sessionSettings` | `register(registration)` / `listRegistrations()` / `get(pluginId, sessionId)` / `getItem(pluginId, itemKey, sessionId)`（同步） / `set(...)` / `reset(...)` / `resetSession(sessionId)` / `dropUnregistered(...)` / `subscribe(listener)` | 任何想加会话级选项的插件。当前 5 家：`dsh-extra-workspaces`、`@local/dsh-jev-gate`、`dsh-unrestricted`、`@local/dsh-world-switch`、`dsh-prompt-history` |
| 浏览器服务 `sessionSettings` | 协议承诺三个：`registerRenderer(pluginId, itemKey, Component)` / `getResolved(...)` / `subscribe(...)`；实现另有 `listRegistrations` / `setValue` / `reset` / `refresh`（不承诺兼容） | 外部只用 `registerRenderer`：extra-workspaces / jev-gate / unrestricted / world-switch-web 四家各接一个自定义控件；其余成员目前只有本插件页面在用 |
| HTTP 协议 v1 | `POST /session-settings/api/{registrations.list, values.get, values.set, values.reset}`，信封 `{ok, value}` / `{ok:false, error:{code,message}}` | 本插件的浏览器半边；见 `docs/protocol-v1.md` |
| 值形状 | 声明项必须给 `default`（任意 JSON）；**写入接受任意 JSON 值** | 消费方可以借此在一个声明的 `stringList` 项里存对象数组（`dsh-extra-workspaces` 就是这么做的） |
| 存储域 | `session_settings` v1，每记录一条，键 = sessionId，落盘 `<DSH_HOME>/storages/session_settings/sessions/<sessionId>.json` | 本插件自有；删除对账只按 `sessionPersistence.list()` 差集 |

五种声明控件类型：`switch` / `text` / `number` / `select` / `stringList`（列表见 `lib/resolve.js` 的 `ITEM_TYPES`）。

| 契约 | 形式 | 由谁消费 |
|---|---|---|
| 残留值（v1.2） | 快照多带 `unregistered: { pluginId: string[] }`；HTTP 侧多一个方法 `values.drop`；宿主服务多一个 `dropUnregistered(...)` | 目前只有本插件页面用（显示 + 清除） |
| 宿主服务 `ctx.sessionTemplates`（v1.3） | `list` / `get` / `status` / `workspaces` / `workspaceOf` / `save` / `remove` / `apply` / `setDefault` | 目前只有本插件页面用。它与 `ctx.sessionSettings` **是两个服务**，v1 的五个消费方完全不需要它 |
| 存储域 `session_templates`（v1.3） | 两张表：`templates`（key = templateId）、`workspace_defaults`（key = workspaceId），落盘 `<DSH_HOME>/storages/session_templates/` | 本插件自有；**没有内存降级**——该域打不开时模板方法返回 503 |
| HTTP 协议 v1.3 | 新增 `templates.list` / `templates.save` / `templates.remove` / `templates.apply` / `workspace.default.set` | 本插件的浏览器半边 |

## 三、对 DSH 做出的变更

**DSH 本体：零改动。** 这个插件只做**增量注册**：

| 注册了什么 | 通过什么 | 注意 |
|---|---|---|
| 宿主服务 `sessionSettings` | cordis Service | 名字是全局契约，改名会打断所有消费方 |
| HTTP 前缀路由 `/session-settings/api` | `ctx.webServer.register({kind:'prefix'})` | 只接受 POST；信任闸门只防 DNS 重绑定/跨站，不是身份认证 |
| 存储域 `session_settings` | `storageDomain.open(...)` | 数据由本插件拥有，不写进会话日志 |
| 右侧栏标签类型 `session-settings` + 两条插槽席位 | `sidebarRightTabs.register` / `slots.register` | 席位 key 必须等于类型 id |
| 浏览器服务 `sessionSettings` | `ctx.provide('sessionSettings', service)` | 同上，名字是契约 |
| 宿主服务 `sessionTemplates`（v1.3） | cordis Service | 与 `sessionSettings` 分开，改它不会波及五个消费方 |
| 存储域 `session_templates`（v1.3） | `storageDomain.open(...)` | 与 `session_settings` 物理隔离，回滚 = 删目录 |

**DSH 周边只有 profile**：`dependencies` 里一条 `link:` + `dsh.profile.bundles` 里一条名字。

### 本仓库自身的行为变更记录（与本仓库历史版本对照用）

1. **窄面板排版**：`rowMain` 加 `flexWrap`、`rowText` 给最小宽度、`rowControl` 改为可收缩。原因：第一个"很宽"的自定义控件（`dsh-extra-workspaces` 的列表）暴露了旧布局会把说明文字压成一字一行的缺陷。
2. **不破坏不可表达的值**：新增 `builtinRepresentable(item, value)`。当某个声明项当前存的值不是它声明类型的内置控件能表达的形式（例如 `stringList` 里存的是对象数组）时，内置控件只读、条目/整组的"恢复默认"一并禁用，避免把值 stringify 成 `[object Object]` 或直接清掉。**会话级"全部恢复默认"仍保持可用**（它是显式、两步确认的整会话重置，也是值卡死时唯一的恢复出口），`lib/client.js` 里对此有注释说明。
3. **2026-10-24：信任列表改读 `webStartup`**。DSH 0.2.1 删除了 `webRuntime` 服务，`--trusted-host` 的 authority 改由 `ctx.webStartup.trustedHosts` 携带（与 connection 行同源）。本插件改为优先读 `webStartup`、缺失时回退 `webRuntime`，因此通过反向代理/域名访问会话设置不再报 403。宿主半代码变更后需要重启 DSH（或由 Plugin Manager 触发重新组合）才生效。
4. **2026-12-02（0.2.0）：后台刷新不再打回加载态**。`loadValues` 在已有快照时改为静默重读：保留屏幕上的值，只置 `refreshing`；失败只出一条 `refresh-failed` 提示，不把页面变成占位。`focus` 与 `visibilitychange` 的重复触发在触发器侧合并（300ms），`registrations.list` 的并发强制刷新也改为复用在途请求。刷新走写队列，避免读越过写。
5. **2026-12-02（0.2.0）：下拉框如实显示未知值**。存的值不在 `options` 里时，插入一个禁用的 `当前值：X（不在选项中）` 占位并选中它，而不是回落到第一项（那是界面在撒谎）。
6. **2026-12-02（0.2.0）：残留值可见可清**。见 §2「残留值」一行与协议 v1.2。页面底部新增区块，按插件一行、两步确认；**只要一个插件都没注册就不显示该区块**（那种状态意味着宿主没启动好，不能在那里提供删数据的按钮）。
7. **2026-12-02（0.2.0）：信任闸门与官方对齐**。补上「监听地址字面量」接受分支（读 `ctx.webServer.host`）、Origin 改为按完整 `host:port` 比较并只认 http(s)，保留 `dsh-app://app` 这一条桌面壳豁免。取舍说明：仍然不是认证，只是把「谁可以到达这条路由」判得与官方一致，认证照旧由 `auth: 'required'` 承担。
8. **2026-12-05（0.3.0）：新增工作区模板层**。模板是**初始化参考**，不是运行时依赖：会话创建时把模板的值抄一份进自己的设置，之后模板怎么改都与该会话无关。因此 `lib/resolve.js` 的两层解析、`lib/store.js` 的记录形状、v1 的五个方法与存储域**一行都没改**。新增 `lib/templates.js`、第二个服务 `sessionTemplates`、第二个存储域 `session_templates`、五个协议方法。详见 `docs/design-v2-templates.md`。
9. **2026-12-06（0.4.0）：默认模板可以铺到子工作区**。判定规则**逐字复刻**官方左侧栏「分组方式 → 按工作区树」的实现（`@deepseek-ai/dsh-client-ui-workspace` 的 `src/client/tree.ts:645-670`：只比已注册工作区的路径、Windows 分隔符统一、带分隔符边界、**大小写敏感**）。这里有一个必须记住的边界：**DSH 没有工作区父子模型**，`workspaceRegistry.list()` 返回的是扁平表，所以「子工作区」永远只是"路径包含的已注册工作区"——不读文件系统，未注册的子目录不会出现，也存不了默认。协议追加 v1.4（`workspaces.list` 只读方法 + `workspace.default.set` 的可选 `workspaceIds`/`updated`/`failed`），v1–v1.3 一字未动。写入是逐条的、不回滚，失败如实上报。详见 `docs/design-v2-templates.md` §10。

## 四、升级 DSH 后要跑的核对清单

1. `node --test "tests/**/*.spec.mjs"`（当前 121 例；注意 Node 24 下 `node --test tests/` 会把目录当模块解析而失败）。
2. 活体确认桥接可用（需要 DSH 在跑）。**注意**：裸 `Invoke-RestMethod` 现在会得到 401——这条路由要求登录凭据，请用 §4.1 的方式：
   ```powershell
   node scripts/api-probe.mjs 'http://127.0.0.1:3080/?token=<启动链接里的 token>'
   node scripts/api-probe.mjs '<同一条链接>' --method values.get --body '{"sessionId":"session-..."}'
   ```
   期望 `ok: true`；`values.get` 的 `resolved` 里能看到消费方注册的项，`unregistered` 里能看到没有注册项覆盖的残留。
3. 界面里打开右侧栏的"会话设置"：应能渲染消费方注册的项；若显示"这类内容还没有可用的查看方式"，先 **Ctrl+Shift+R** 硬刷新（客户端模块换版本号后普通刷新可能拿旧清单）。
4. 逐行对照第一节：`storageDomain.open` 的域规格 API、`webServer.register` 的 `kind`/`path` 语义、`webStartup.trustedHosts`（0.2.0 回退 `webRuntime.trustedHosts`）、`sessionPersistence.list()`、`sidebarRightTabs.register` 的字段（尤其 `title` 是**函数**、`guide[].order` 必填）、两条 slot 名与 key 规则。
5. 消费方回归：`dsh-extra-workspaces` 的注册项能出现、能写、能在重启后读回。

### 4.1 非浏览器调用者怎么进（鉴权与脚本）

接口要登录凭据，这是 DSH 官方对插件路由的默认值（`auth` 缺省即 `required`），不是本插件加的。凭据是
`dsh-auth-*` Cookie：`dsh web` 启动时会打印一条 `http://127.0.0.1:3080/?token=...` 的入口链接，用这条链接
换一次 Cookie 即可（`GET` → 303 + `set-cookie`），默认 30 天、跨重启仍然有效（签名密钥在
`<DSH_HOME>/.credentials.yaml`；**不要读它、也不要自己签 Cookie**，那等于伪造凭据）。

    node scripts/api-probe.mjs 'http://127.0.0.1:3080/?token=<token>'
    node scripts/api-probe.mjs '<同一条链接>' --method values.get --body '{"sessionId":"session-..."}'

token 只在启动那一刻打印一次，没记下来就重启一次 DSH。换 host 或端口访问会 401/403（Cookie 绑定 authority）。

为什么不为了省这一步改成免登录：这条路由是唯一能改写**所有插件行为**的写入口。改成 `auth: 'anonymous'` 只靠
信任闸门，等于「本机任何进程、同机其他账户、以及 `--trusted-host` 那个域名的对端，只要能连上就能改」。官方对
同类端点（`/connect`、`/pairing/*`）用的是 anonymous + 高熵一次性凭据 + 人工批准，而不是只留闸门。


## 五、已知脆弱点（升级时优先看）

1. **两处字符串契约**：宿主服务名 `sessionSettings`、浏览器服务名 `sessionSettings`，以及 slot 名 `sidebar.right.pane.tab` / `.title`——官方改名不会有编译期报错，只会静默失效。
2. **`ITEM_TYPES` 是写死的五种**：官方若新增控件类型，需要在这里补并补渲染分支。
3. **值的宽容性是有意的**：值可以是任意 JSON，靠消费方自己保证形状；页面端靠 `builtinRepresentable` 兜底，不假设声明类型能表达当前值。
4. **信任闸门不是认证**：它只按 Host/Origin/Sec-Fetch-Site 判断。0.2.0 起与官方 `isTrustedApiRequest` 等价（回环 / 监听地址 / `trustedHosts` 三者之一，Origin 按完整 `host:port`），只多认 `dsh-app://app`。部署到既非回环、也没 `--trusted-host` 的地址时，页面会显示"信任校验未通过 (forbidden)"。
5. **对账依赖 `sessionPersistence.list()`**：会话被归档仍会保留记录（这是有意的），只有真正不在列表里的记录才会被清。**已知缺口**：没有"待删比例异常"保护——若持久化后端切换（如换 `session-persistence-sqlite`）导致 list 只返回新后端的会话，旧记录会被整批判为 stale 而删除。切换后端前请先备份 `storages/session_settings/`。
6. **单独热重载本插件会丢注册表**：DSH 的 HMR 只重载被改动的插件（配置为 `root: []`，不监视插件源码；但浏览器半的 `lib/client.js` 会被 client-hmr 每 0.5s 比对一次并触发页面模块重载）。宿主半一旦重新 apply，消费方的 `register()` 不会重跑，页面变成"当前没有插件注册会话设置"，重启 DSH 才恢复。开发时不要边跑边改这个目录，或者改完立刻重启。
7. **会话级设置会随会话 id 走**：resume 延续；fork 产生新 id 所以**不**延续；Web 的"新建会话"会复用同一个空白会话 id（`ui-workspace` 的 blank 复用），所以**在空白会话里改过的值会被下一个新会话继承**——这条容易被感知成"有时带过来有时不带"，属于 DSH 产品语义，不是本插件的 bug。
8. **卸载时不排空写链**：`store.close()` 只停重试定时器并关域，不 await 在飞的写任务。域自身 close 会 drain，数据不丢，但在飞写入可能在日志里留下 close 之后的失败记录。
9. **devDependencies 落后于运行时**：钉的是 cordis 4.0.4 / storage-domain 0.2.0-rc.2，而 0.2.3-alpha.2 跑的是 cordis 4.2.0-alpha.1 / storage-domain 0.2.3-alpha.2。单测因此没有覆盖真实契约，升级 DSH 时这些用例的"绿"不代表运行时没问题。
10. **工作区映射靠路径字符串相等**：会话只有 `header.cwd`，工作区只有 `path`，两者都应是 canonical 绝对路径。一旦 DSH 改了 `cwd` 的规范化规则（大小写、分隔符、UNC），映射会静默失配——表现为「新会话没有套用工作区模板」。届时改用 `registry.resolveByPath()` 兜底。
11. **物化与首轮读的竞态**：`session/created` 是同步钩子、写存储是异步，首轮读可能早于写落盘（毫秒级），消费方在那一瞬间看到的是插件默认值。**不要**为了消除它而让钩子抛错——那会否决会话创建。
