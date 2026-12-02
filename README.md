# dsh-session-settings

Per-session settings infrastructure for DeepSeek Harness.

- **Host half** owns the per-session configuration truth and exposes the `sessionSettings` service
  (register / get / set / reset / dropUnregistered / subscribe). Declarative items are registered
  from consumer host halves.
- **Browser half** registers one native right-sidebar tab (id and kind: `session-settings`) that renders
  every registered plugin's options for the session the tab belongs to.
- Overrides are stored per session through the official storage domain
  (`<DSH_HOME>/storages/session_settings/`); nothing is written into session logs or the profile patch.

Design: [docs/design-v1.md](docs/design-v1.md). Wire contract: [docs/protocol-v1.md](docs/protocol-v1.md).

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
