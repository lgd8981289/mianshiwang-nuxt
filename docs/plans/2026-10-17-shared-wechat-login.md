# 面试汪与简历汪统一微信登录实施计划

**目标：** 面试汪默认使用简历汪现有的公众号口令登录，以相同微信身份获取原账号的简历。

**方案：** 复用共享后端的 `/wechat/login-code` 和 `/wechat/check-qr-status`，保留 `NUXT_PUBLIC_LOGIN_MODE=qrcode` 配置兼容旧扫码模式。简历仍由受 JWT 保护的 `/resume/getInterviewResumeList` 按当前用户查询，不在前端拼接或合并账号。

**技术：** Nuxt 4、Vue 3、Pinia、Node 原生测试。

1. 修改 `nuxt.config.js`、`app/api/login.js`，默认开启口令模式，增加口令接口。
2. 修改 `app/components/login/LoginWeChatPanel.vue`，增加口令、加载、失败、过期、成功界面；按照后端到期时间倒计时；刷新、卸载时清理定时器并忽略旧响应；登录完成后清空旧账号简历缓存，返回原页面。
3. 修改登录页提示，确保移动端可完整滚动。简历选择器区分加载失败与真正空列表，提供重试和使用简历汪账号重新登录入口。
4. 用 Node 测试覆盖口令与扫码模式、过期、刷新竞态、轮询并发与卸载；构建 Nuxt；使用隔离浏览器模拟后端验证登录跳回 `/interview/start`、鉴权头和简历显示，并检查移动端布局。

**已核验：** 简历汪生产环境配置 `NUXT_PUBLIC_LOGIN_MODE=code`，面试汪没有该配置且仅调用服务号扫码接口。后端明确区分订阅号与服务号身份，简历接口已合并当前账号的简历汪简历和上传简历。

**发布后使用：** 现有旧扫码会话不会自行切换账号，需要使用与简历汪相同的微信重新登录。无需修改数据库或账号归属。

## 验证结果

- `node --test tests/wechat-login.test.js`：11 项通过，覆盖扫码兼容、服务端到期时间、刷新乱序、并发轮询、卸载和协议控制。
- `node_modules/.bin/nuxi build`：通过。保留已有浏览器兼容数据库更新时间警告，没有新增构建错误。
- `scripts/check-shared-login.mjs`：6 组隔离浏览器检查通过，覆盖口令生成与刷新、旧账号切换、登录后携带新凭证读取两类简历、返回原路径、失败重试、空列表重新登录入口、匿名路由拦截、协议控制和 390px 手机布局。没有浏览器未捕获异常。
- 已检查桌面登录、手机登录和简历选择页截图；截图位于 `/tmp/wwmianshi-shared-login-checks/`。

以上本地浏览器检查全部模拟后端响应，没有使用真实微信登录，未核验用户线上账号的实际简历数据。后续已于北京时间 2026-10-17 17:57:39 发布线上，详见[发布记录](../deployment/shared-wechat-login-2026-10-17.md)。

本地复测（已安装 Playwright 时）：

```sh
node --test tests/wechat-login.test.js
node_modules/.bin/nuxi build
PORT=3108 HOST=127.0.0.1 node .output/server/index.mjs
# 另一个终端中执行；可用 PLAYWRIGHT_MODULE_PATH 指定本机 Playwright 模块路径。
node scripts/check-shared-login.mjs
```
