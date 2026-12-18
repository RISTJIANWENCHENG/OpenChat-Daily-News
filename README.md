# OpenChat-Bot-Daily News

面向 ICP OpenChat 的 Node.js 24 链下服务。参考 https://github.com/open-chat-labs/open-chat-bots/tree/main/ts/examples/news 。

## 部署

1. 在带持久磁盘的服务器执行 `npm ci` 和 `npm test`。以单实例运行，使用 HTTPS 反向代理到端口 3000，保留 x-oc-jwt 请求头，禁止记录令牌。
2. 单独生成机器人身份 `umask 077 && openssl ecparam -name secp256k1 -genkey -noout -out bot.pem`。妥善备份，不要使用钱包私钥。将 OpenChat 主网验签公钥保存为 oc.pub，按官方主网配置获取 STORAGE_INDEX_CANISTER。
3. 复制 .env.example 为 .env，填入路径和配置，首次可留空 BOT_ID。运行 `node --env-file=.env server.js`，记录启动日志中的 Principal。检查 GET /bot_definition。空 BOT_ID 时拒绝命令。
4. 用自己的 OpenChat 账号注册 OpenChat-Bot-Daily News，提供机器人 Principal 和公网 HTTPS 服务根地址。将注册返回的机器人 ID（JWT 的 bot 字段）填入 BOT_ID 后重启。先在测试群安装，授予自主发送文本权限，验证 /news、/subscribe、新文章推送和 /unsubscribe。确认后按平台流程申请公开展示。未完成注册或公开审核时，其他社区可能无法搜索到。
5. 管理员在目标群或频道执行 /subscribe，停止前执行 /unsubscribe。管理命令默认 Admin，权限由 OpenChat 控制。卸载前请退订，目前没有自动清理卸载记录。

## 实现与限制

server.js 校验 POST /execute_command 签名、机器人 ID 和重放，使用 SDK 回复。news.js 的 fetchNews 每轮结束后等 60 秒再读取首页英文滚动栏。store 首次建立基线，按原文 URL 去重，SQLite 保存订阅和待发队列。每轮每个聊天最多合并三篇，失败下轮重试。进程在发送成功与删除队列之间退出可能重复推送。长期失败需人工清理。首页滚动栏容量有限，更新过快、停机或改版可能漏报。生产建议改用站点发布事件或完整 API。

news.test.js 覆盖链接过滤、去重、失败重试、退订隔离和令牌重放。开发环境两项测试通过，首页实测读取 9 条。临时密钥模拟签名订阅返回 200。NODE_ENV=test 禁止轮询和外发，生产请勿设置为 test。尚未验证真实 OpenChat 主网投递。
