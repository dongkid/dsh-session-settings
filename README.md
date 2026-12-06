# dsh-session-settings

Per-session settings infrastructure for DeepSeek Harness.

- **Host half** owns the per-session configuration truth and exposes the `sessionSettings` service
  (register / get / set / reset / dropUnregistered / subscribe). Declarative items are registered
  from consumer host halves.
- **Browser half** registers one native right-sidebar tab (id and kind: `session-settings`) that renders
  every registered plugin's options for the session the tab belongs to.
- Overrides are stored per session through the official storage domain
  (`<DSH_HOME>/storages/session_settings/`); nothing is written into session logs or the profile patch.

Design: [docs/design-v1.md](docs/design-v1.md) (per-session settings), [docs/design-v2-templates.md](docs/design-v2-templates.md) (workspace templates). Wire contract: [docs/protocol-v1.md](docs/protocol-v1.md).

## 0.4.0 变了什么（不用术语版）

1. **设默认时可以一次铺到子工作区**：在父工作区里点「设为默认」，如果它下面还挂着别的**已注册工作区**，页面会先把它们列出来（默认全勾），再点一次确认才真正写。没有子工作区时，还是点一下立即生效，跟以前一样。
2. **只认你已经在 DSH 里添加过的工作区**：磁盘上的子目录如果没被添加成工作区，**永远不会**出现在清单里——它们没有工作区身份，也就没有地方存「默认模板」。页面不会去扫你的磁盘。
3. **父子关系跟左侧栏的「按工作区树」用的是同一套规则**：左边看着是父子，这里就一定提示；左边看着是平级，这里就不提示。包括大小写敏感这一条也一致（所以不会出现"树里平级、设置页说是父子"这种自相矛盾）。
4. **清除默认不会级联**：只清当前工作区。页面会直接写明"下面 3 个工作区仍用它们各自的默认"，不会让你以为已经清干净了。
5. **部分失败如实说**：写入是一条一条做的，所以可能出现"已更新 6 个，1 个失败"——页面就这么报，不会假装全成功。
6. **已经开始的会话照旧不受影响**：级联只改"以后新建会话的起点"。
7. 协议追加 v1.4：新增一个只读方法 `workspaces.list`，`workspace.default.set` 增加**可选**字段 `workspaceIds` 与响应字段 `updated`/`failed`。v1–v1.3 的方法、字段、存储记录**一字未动**；不传新字段的旧客户端行为完全相同。

升级到 0.4.0 后需要**重启 DSH**（宿主半变了）并**强制刷新页面**（浏览器半变了）。存储格式没有改动。
## 0.3.0 变了什么（不用术语版）

1. **可以把调好的设置存成「模板」了**：把某个会话调到满意的样子，点「保存为模板」；再把它设成某个工作区的默认起点。以后在那个目录里新建会话，一开就是那个样子，不用再一项项调。
2. **模板只是起点，不是活的引用**：会话一旦开始，模板怎么改都**不会**影响它。想换成新的模板，在那个会话里点「应用模板」即可——这一步会覆盖该会话的全部设置，所以要点两下确认。
3. **「恢复默认」没变**：还是回到插件的出厂值，模板不参与。想回到「这个项目的标准」，用「应用模板」。两个按钮各干一件事，不混。
4. **模板可以改、可以改名、可以删**：改模板只影响以后抄它的会话；删模板会顺带清掉「哪个工作区把它当默认」的记录，已经抄过的会话不受影响。
5. **数据分开存**：模板放在新目录 `storages/session_templates/`，和原来的会话设置物理隔离。**回滚 = 删掉这个目录**，你现有的 122 个会话记录一个字节都不会动。
6. 协议追加 v1.3：新增五个方法（`templates.list` / `templates.save` / `templates.remove` / `templates.apply` / `workspace.default.set`），v1/v1.2 的五个方法、字段、存储记录**一字未动**。

升级到 0.3.0 后需要**重启 DSH**（宿主半变了）并**强制刷新页面**（浏览器半变了）。

Status: 可用（宿主服务 + 浏览器页面 + 存储 + 桥接 + 界面）。依赖与升级对照见 [docs/dsh-dependencies.md](docs/dsh-dependencies.md)。

DSH 0.2.1+ 的信任列表来源是 `ctx.webStartup.trustedHosts`（0.2.0 回退 `ctx.webRuntime.trustedHosts`）；宿主半代码更新后需要重启 DSH（或让 Plugin Manager 重新组合）才生效。

## 0.2.0 变了什么（不用术语版）

1. **切回窗口不再闪**：以前从别的窗口/标签页回到 DSH，设置页会先变成"正在读取设置…"，控件短暂消失，正在敲还没提交的文字会丢。现在页面保持原样，右上角出现一个很小的"刷新中"，一闪就没；只有真的读不到时，才在顶部出一条"刷新失败，下面显示的是上次读取的值"，并给重试。
2. **下拉框不再撒谎**：如果磁盘上存的值已经不在插件的选项列表里（比如插件改了选项名），以前页面会安静地显示第一项——看起来像"选的是它"，实际上是另一个值。现在会如实显示 `当前值：X（不在选项中）`（置灰、不可重选），选一个新值就正常覆盖。
3. **残留值可见、可清理**：插件被停用或改名后，它写过的值仍留在磁盘上（重装可续用），但以前既看不见也删不掉。现在页面底部会多出一块"未加载插件的残留设置"，每行是"插件名 · N 项"，可以按插件清，也可以一次全清；**都是点两下才真删**。这块只在真有残留时出现，而且只要一个插件都没注册就不显示（那种状态说明宿主没启动好，不能让你在那儿删数据）。
4. **脚本能用接口了**：`scripts/api-probe.mjs` + 文档说明。接口默认要求登录凭据（这是 DSH 官方的默认，不是本插件加的），脚本用 DSH 启动时打印的入口链接换一张 30 天有效的通行证即可。没有为了让脚本方便去关掉鉴权。
5. **不同访问方式不再被单独挡**：信任校验以前只认回环地址和 `--trusted-host` 列表，比官方严一条——官方还认"服务器绑定的那个网卡地址"。现在与官方一致（例如以后加 `--host` 用局域网 IP 访问时不会再单独报错），Origin 也按完整 `host:port` 比较。
6. 版本号 `0.1.1 → 0.2.0`；协议文档追加 v1.2：新增一个方法 `values.drop`，会话快照多一个字段 `unregistered`，**v1 的四个方法与原有字段一字未动**。

升级到 0.2.0 后需要**重启 DSH**（宿主半变了）并**强制刷新页面**（浏览器半变了）。存储格式没有改动，回滚不丢数据。
