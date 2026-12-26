# session-api

内部工具用的登录模块。会话存在进程内，重启服务后需要重新登录。

- 登录前用 `allowLogin(ip)` 检查请求频率。超过限制时返回 429。
- 密码校验通过后调用 `createSession(userId)`。默认有效期半小时。
- 请求带上 `Authorization: Bearer <token>`，用 `currentUser(request.headers)` 取用户 ID。

Node.js 22.14 以上，在本目录运行 `npm test`。测试不需要 Redis。
