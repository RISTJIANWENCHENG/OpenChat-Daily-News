# OpenChat-Bot-Daily News

## ICP Canister 版本

主网目标为 `pd4ym-5qaaa-aaaae-qkwqq-cai`。链上版本独立运行，无需 Node 服务或机器人私钥。下方 Node.js 说明仅适用于原有链下版本。

- 在 `canister/` 执行 `rustup target add wasm32-unknown-unknown` 和 `cargo build --locked --target wasm32-unknown-unknown --release`。保留 Cargo.lock 和官方 SDK 使用的 MessagePack 补丁。使用 Rust 2024 edition。
- 在 `canister/smoke/` 执行 `npm ci && node check.mjs`。可追加下载的 HashFirstGlobal 首页文件路径。PocketIC 测试安装、定义、POST 升级、新闻转换和升级恢复。
- 接口见 `canister/daily.did`。仅空 Canister 使用 install，后续使用 upgrade。部署前核实控制权和余额。使用 `canister/target/wasm32-unknown-unknown/release/daily_news.wasm` 和空参数。升级时通过 MessagePack 保存订阅、待发队列和身份。
- 在 OpenChat 测试群使用 `/register_bot`，机器人 Principal 填 Canister ID，Endpoint 填 `https://pd4ym-5qaaa-aaaae-qkwqq-cai.raw.icp0.io`。raw 地址的 HTTP 响应没有 ICP 内容认证。注册后由 Controller 调用 `bind_bot` 绑定 OpenChat 分配的机器人用户 Principal，首次绑定后不可改为其他 ID。该值与 Canister ID 用途不同。
- `canister/src/lib.rs` 使用 OpenChat SDK 和来自 https://oc.app/public-key 的 `openchat.pub` 验证命令。平台轮换公钥后需更新并升级。安装时授予自主发送文本权限。/news 仅对调用者展示，/subscribe 和 /unsubscribe 默认管理员可用。卸载前请退订。
- 有订阅时每 15 分钟检查首页英文滚动栏。首次读取建立基线。每次最多推送三条，失败保留重试。最多 100 个聊天，每个保留最近 30 条待发新闻，记录最近 512 个链接。高频发布、改版、超过 256 KiB、节点返回内容不一致或长期失败可能漏报。手动 /news 可触发刷新。无订阅时 Controller 可调用 warmup 测试。status 返回机器人 ID、订阅数和最近成功抓取的毫秒时间戳。headlines 返回缓存。监控 cycles，HTTPS outcall 和消息发送均有成本。

命令验签修复：主网返回的 PEM 末尾含额外空行，SDK 解析失败并返回 HTTP 400。现在 execute 在验签前执行 KEY.trim()，保持签名和身份校验。以 PREVIOUS_WASM 指定旧构建运行上述 PocketIC 测试，已验证升级保留绑定、错误签名被拒绝、本地临时密钥签发的频道退订命令成功。测试只在模拟器内存中的副本替换公钥。

PocketIC 已通过安装、命令定义、POST 升级、解析 9 条新闻及升级恢复测试。主网已验证模块哈希、GET /bot_definition 和 warmup 抓取。尚未验证 OpenChat 群内投递。openchat.pub 保留官方响应的原始换行，以便复现构建。

## Node.js 链下版本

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
