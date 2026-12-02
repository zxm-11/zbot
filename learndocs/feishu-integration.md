# kbot-final 飞书集成全链路

本文以 `kbot-final` 当前源码为准。它使用 **HTTP 回调接收事件、Redis/Asynq 投递任务、飞书 OpenAPI 发送消息**。课程第 22 课的 WebSocket 长连接是另一套实现，配置飞书开放平台时要对应当前运行的程序。

## 1. 先看一条消息怎么走

```mermaid
sequenceDiagram
    participant F as 飞书
    participant S as Server / app
    participant R as Redis / Asynq
    participant W as Worker
    participant A as Agent Runtime

    F->>S: POST /integrations/lark/events
    S->>S: 校验请求，解析事件
    S->>R: 按 event_id 去重，投递 lark_reply
    S-->>F: HTTP 202 Accepted
    R->>W: Worker 取任务
    W->>A: Chat(agent_id, text, user_id)
    A-->>W: 最终文本
    W->>R: 缓存回答
    W->>F: Message Create，发到原 chat_id
```

**Server** 是对外提供 HTTP 接口的 Go 进程，Compose 服务名是 `app`。**Worker** 是另一个 Go 进程，Compose 服务名是 `worker`。两者可以部署在同一台服务器上，共用 Redis。飞书收到 `202` 只代表任务已入队，用户看到的回答由 Worker 随后发送。网址校验走单独分支，Server 回显 `challenge` 即可。

## 2. 配好飞书应用、Agent 和环境变量

1. 在飞书开放平台创建企业自建应用，添加「机器人」能力。在「凭证与基础信息」取得 App ID 和 App Secret。
2. 在「权限管理」开通机器人发消息权限 `im:message:send_as_bot`。单聊需要接收单聊消息权限 `im:message.p2p_msg:readonly`，群聊 @ 机器人的场景按需开通 `im:message.group_at_msg:readonly`。
3. 在「事件与回调」的「加密策略」中查看 Verification Token，并按需设置 Encrypt Key。然后在 kbot 管理台创建或选择目标 Agent，确认已有可运行的发布版本，复制 **Agent ID**。
4. 在 `kbot-final/.env` 设置以下变量。下面都是占位值，实际凭据只保存在本地环境或部署密钥配置里。

```dotenv
KBOT_LARK_APP_ID=cli_your_app_id
KBOT_LARK_APP_SECRET=your_app_secret
KBOT_LARK_VERIFY_TOKEN=your_verification_token
KBOT_LARK_ENCRYPT_KEY=
KBOT_LARK_AGENT_ID=your_agent_uuid
```

| 环境变量 | 谁用 | 对应行为 |
| --- | --- | --- |
| `KBOT_LARK_APP_ID`、`KBOT_LARK_APP_SECRET` | Server、Worker | Server 检查两项是否齐全，Worker 用它们初始化 SDK |
| `KBOT_LARK_VERIFY_TOKEN` | Server | 校验明文事件或解密后载荷中的 Token |
| `KBOT_LARK_ENCRYPT_KEY` | Server | 可选。配置后要求飞书签名，并支持解密事件 |
| `KBOT_LARK_AGENT_ID` | Server | 将固定的目标 Agent ID 写入任务 |

飞书侧启用 Encrypt Key 时，Server 环境变量也必须填写同一个值。运行时通过 `os.Getenv` 读配置。Compose 通过 `--env-file .env` 读取变量用于替换，容器实际能读到哪些变量由各服务的 `environment` 等配置决定。[配置模板](../.env.example#L80) · [配置读取](../internal/config/config.go#L125)

### 当前 Compose 的 Worker 凭据缺口

仓库的基础 Compose 已在 `app.environment` 注入五项飞书配置。当前 `worker.environment` 缺少 App ID 和 App Secret，单独修改 `.env` 时，Worker 仍可能报 `lark outbound not configured`。可把下面两行加到**已有的** `worker.environment`，随后重建容器。这里展示的是部署修复片段。[Compose 中的 Worker](../deploy/docker-compose.yml#L107)

```yaml
      KBOT_LARK_APP_ID: ${KBOT_LARK_APP_ID:-}
      KBOT_LARK_APP_SECRET: ${KBOT_LARK_APP_SECRET:-}
```

以轻量环境为例，在 `kbot-final` 中运行。更新配置后重新运行 `up`，Compose 才会按新环境配置重建相关容器。

```powershell
docker compose -p kbot-lite -f deploy/docker-compose.yml --env-file .env up --build -d
docker compose -p kbot-lite -f deploy/docker-compose.yml --env-file .env ps
docker compose -p kbot-lite -f deploy/docker-compose.yml --env-file .env logs -f --tail 100 app worker
```

## 3. 填写飞书请求地址并验证

1. 在「事件与回调」选「将事件发送至开发者服务器」，请求地址填 `https://你的域名/integrations/lark/events`。生产环境由公网 HTTPS 网关转发给 Server。若先做本地验证，可用临时 HTTPS 隧道转发到本机 Server，轻量环境默认端口为 `8080`。
2. 保持 Server 运行后再保存。飞书会立即 POST 一次 `url_verification` 请求，Server 验证通过后返回 `200` 和 `{"challenge":"收到的值"}`。
3. 添加「接收消息」事件 `im.message.receive_v1`，创建并发布版本，确认测试账号在应用可用范围内。先在单聊发一条文本。测群聊时先邀请机器人入群，再 @ 机器人。
4. 网址校验可以只测 Server。完整收发还需要同一套 Redis 上的 Worker、可运行的 Agent 和有效出站凭据。

## 4. 从 Server 配置到回调路由

`cmd/server/main.go` 通过 `SetLark` 注入 Verify Token、Encrypt Key 和 Agent ID，并根据 App ID 和 Secret 是否都已设置计算 `OutboundEnabled`。路由层再把飞书适配器、队列客户端和去重存储接到同一个处理器上。[Server 装配](../cmd/server/main.go#L195) · [路由注册](../internal/api/router.go#L149)

```go
integrationHandler := v1.NewIntegrationHandler(h.webhookSecret, h.runtime).
    WithLark(h.lark.VerifyToken, h.lark.EncryptKey, h.lark.AgentID, h.lark.OutboundEnabled).
    WithLarkQueue(h.jobs).
    WithReplayStore(h.idemStore)
r.Post("/integrations/webhook", integrationHandler.Webhook)
r.Post("/integrations/lark/events", integrationHandler.LarkEvents)
```

飞书应填写第二条路由。它挂在 JWT 保护组之外，身份校验由飞书请求验证逻辑完成。

## 5. LarkEvents 如何处理入站请求

1. 读取有大小限制的请求体，调用 `h.lark.Verify`。若配置 Encrypt Key，用请求头中的时间戳、nonce、密钥和原始请求体计算 SHA-256，并比对 `X-Lark-Signature`。如配置 Verify Token，再比较载荷中的 Token。
2. 调用 `h.lark.Translate`。它支持解密 `{"encrypt":"…"}`，并区分 URL 校验和 `im.message.receive_v1`。消息事件提取 `event_id`、`chat_id`、发送者 `open_id` 和 `content.text`，要求聊天 ID 和文本存在。
3. URL 校验请求立即回显 `challenge`。普通消息继续检查 Agent ID、持久化队列、出站凭据是否已配置，以及 `event_id` 是否存在。
4. 用 Redis 的 `SetIfAbsent` 写入 24 小时去重标记。重复事件返回 `200 duplicate`。首次事件尝试写入 Asynq，成功时返回 `202 accepted`，失败时尝试删除标记并返回 `503`。

[回调处理](../internal/api/v1/integration.go#L135) · [请求验证](../internal/integration/lark/lark.go#L41) · [事件解析](../internal/integration/lark/lark.go#L116)

```go
if err := h.larkQueue.EnqueueLarkReply(r.Context(), jobs.LarkReplyPayload{
    EventID: in.EventID, AgentID: h.larkAgent, Channel: in.Channel, UserID: in.UserID, Text: in.Text,
}); err != nil {
    _ = h.replay.Delete(context.WithoutCancel(r.Context()), "integration:lark:"+in.EventID)
    http.Error(w, "lark queue unavailable", http.StatusServiceUnavailable)
    return
}
writeJSON(w, http.StatusAccepted, map[string]string{"status": "accepted", "event_id": in.EventID})
```

Asynq 的任务类型是 `lark_reply`，进入 `critical` 队列。TaskID 由事件 ID 派生，任务 ID 冲突按已投递处理。每次任务执行最多 3 分钟，失败最多重试 8 次。Redis 去重标记和队列写入是两步，进程如果在两步之间中断，标记可能尚在而任务未入队。排查少量丢失事件时，要同时确认去重记录和真实任务状态。[队列实现](../internal/infrastructure/jobs/jobs.go#L56)

## 6. Worker 执行 Agent 并缓存回答

Worker 启动时创建出站客户端，并注册该任务类型。[Worker 装配](../cmd/worker/main.go#L180)

```go
larkOutbound := larkintegration.NewOutbound(cfg.LarkAppID, cfg.LarkAppSecret)
server.HandleFunc(jobs.TypeLarkReply, larkintegration.ReplyTaskHandler(
    resumeEngine, larkOutbound, cache.NewRedisIdemStore(rds),
))
```

`ReplyTaskHandler` 根据 `event_id` 查 Redis 回答缓存。缓存未命中时执行下面的调用，成功后保存回答 24 小时。飞书发送失败后，队列重试可复用已保存的回答。若失败发生在回答写入缓存之前，任务下次执行可能再次调用 Agent。[任务处理](../internal/integration/lark/job.go#L30)

```go
reply, err := runtime.Chat(ctx, engine.ChatStreamRequest{
    AgentID: payload.AgentID, Message: payload.Text, UserID: "lark:" + payload.UserID,
})
```

`Engine.Chat` 消费内部流式事件并返回最终文本。此处只传了 Agent ID、用户标识、文本，未传已有 `ConversationID`。当前 Worker 每次执行新消息时走新建会话逻辑。同一 `open_id` 作为用户标识使用，飞书连续发两条消息不会因此复用上一次的历史。等待审批等同步执行错误也会返回给任务系统，当前飞书处理器没有把审批结果转换成专用的聊天消息。[引擎入口](../internal/runtime/engine/engine.go#L111) · [会话解析](../internal/runtime/engine/engine.go#L242)

## 7. Outbound 调用飞书发送 API

Worker 调用 `SendTextIdempotent(ctx, "chat_id", payload.Channel, text, uuid)`。其中 `payload.Channel` 来自入站事件的聊天 ID，UUID 由 `event_id` 派生。[出站调用](../internal/integration/lark/job.go#L59)

- `NewOutbound` 用 App ID 和 Secret 创建官方 SDK 客户端。缺任一项时，出站方法返回 `ErrNotConfigured`。
- `SendTextIdempotent` 把答案编码成 `{"text":"…"}`，设置消息类型为 `text`。底层 `send` 用 `ReceiveIdType` 指定 ID 类型，用 `ReceiveId` 指定具体目标，并将 UUID 附在请求中。
- `o.client.Im.Message.Create(ctx, req)` 在原聊天创建一条新消息。SDK 请求出错或飞书返回业务码非零时，错误返回给队列。重试沿用同一 UUID，供飞书在其去重窗口内识别重复发送。
- `SendCard` 也复用 `send`，消息类型为 `interactive`。飞书自动回复任务当前使用文本。

[出站实现](../internal/integration/lark/outbound.go#L25) · [发送请求构造](../internal/integration/lark/outbound.go#L50)

## 8. 按现象排查

先判断卡在 **地址校验、事件接收、入队、Agent 执行、出站发送** 中的哪一步。按照回调 HTTP 状态和 Worker 日志缩小范围。

| 现象 | 检查和处理 |
| --- | --- |
| 保存地址时提示访问失败或超时 | 检查 Server 是否运行，公网域名、证书和转发规则是否有效，确认路径完整且代理允许 POST。先访问同域名下的 `/healthz` 检查线路，再看 Server 是否收到飞书请求。只有本地地址时，先配置临时 HTTPS 隧道或部署网关。 |
| `404` 或 `405` | 检查是否请求了 `POST /integrations/lark/events`。浏览器地址栏通常发 GET，可用 `/healthz` 检查连通性。确认反向代理没有截断路径。 |
| `401`，提示 Token 不匹配 | 核对 Server 的 `KBOT_LARK_VERIFY_TOKEN` 与飞书当前 Token。更新后重建 Server 容器，再保存地址。 |
| `401`，提示签名缺失、不匹配或解密失败 | 检查 Encrypt Key、签名头和原始请求体。代理应透传飞书签名相关请求头，不要重写请求体。两侧采用一致的加密设置。 |
| 地址已通过，发消息后没有回调 | 检查是否订阅 `im.message.receive_v1`、应用版本是否已发布、测试账号是否在可用范围内。单聊先发普通文本，群聊确认机器人已入群并被 @。 |
| `400` | 检查事件类型、`event_id`、`chat_id` 和文本内容。先用纯文本验证。URL 校验请求缺少 `challenge` 也会返回 `400`。 |
| `503`，提示 Agent、出站凭据或队列未配置 | 检查 `app` 是否收到 `KBOT_LARK_AGENT_ID` 和两项 App 凭据，以及 Server 是否已注入队列客户端。 |
| `503`，提示 Redis 去重存储或队列不可用 | 查 Redis 健康状态、连接地址和网络。恢复后检查事件是否再次投递，结合日志确认同一事件有没有实际入队。 |
| `200 duplicate` | 该事件触发了去重分支。查原事件的任务和 Worker 日志。排查时可发一条新消息获取新的 `event_id`。 |
| `202`，但飞书没收到回复 | 先看 Worker 是否运行、是否与 Server 连接同一 Redis、是否有 `lark_reply` 任务错误。HTTP 确认已经完成，后续故障看 Worker。 |
| Worker 报 `lark outbound not configured` | 给 `worker.environment` 注入 App ID 和 Secret 并重建 Worker。只在 `.env` 或 `app` 设置凭据无法让当前 Worker 获得它们。 |
| Worker 报会话、Agent 或模型错误 | 核对 Agent ID、发布版本和模型或工具配置。先在管理台用同一 Agent 完成一次普通对话，再验证飞书链路。 |
| Worker 报 `lark send failed: code=...` | 按飞书业务码检查应用凭据、机器人发送权限、应用发布状态以及机器人是否能向该 `chat_id` 发消息。 |
| 飞书的下一条消息接不上上一轮 | 当前任务每次新建会话。如果产品要支持多轮，需要增加渠道身份到 kbot `ConversationID` 的映射，并在 Worker 执行时传入。 |

## 9. 验收清单

- [ ] `app`、`worker` 和 Redis 都在运行，Server 的 `/readyz` 可用。
- [ ] 在飞书开放平台保存回调地址，URL 校验成功。
- [ ] 发布已订阅 `im.message.receive_v1` 且具备收发权限的应用版本。
- [ ] 在机器人单聊发送一条文本，Server 确认入队，Worker 执行完成，原会话出现一条文本消息。
- [ ] 需要群聊时，把机器人加入测试群并 @ 测试。

用于回归的本地 Go 测试覆盖签名、加密 URL 校验、事件解析、入队失败和回答缓存复用等路径。飞书平台权限、实际网络和真实消息投递仍由上面的端到端验收覆盖。

```powershell
go test ./internal/integration/lark
go test ./internal/api/v1 -run TestLarkEvents
```

[回调测试](../internal/api/v1/integration_lark_test.go) · [适配器测试](../internal/integration/lark/lark_test.go) · [Worker 任务测试](../internal/integration/lark/job_test.go) · [项目集成说明](../docs/integrations/lark.md)
