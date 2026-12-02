# kbot 项目功能与模块分工

kbot 是一个面向 Go 开发者的企业级 AI Agent 教学平台。开发者可以在工作空间内配置模型、Prompt、Tools、Skills 和知识库，发布 Agent 或 Team，再通过会话、评测和审计检查运行结果。管理端使用 React 和 Ant Design，后端使用 Go、chi 和 Eino ADK，默认 Compose 环境使用 PostgreSQL、pgvector、Redis、Asynq 和 MinIO。

## 已有功能

| 功能 | 当前支持的操作 | 入口 |
| --- | --- | --- |
| 用户与工作空间 | JWT 登录，管理用户和工作空间成员。工作空间角色控制资源读取与修改，后端校验请求身份和资源归属。 | Admin「用户」「工作空间」 |
| 模型配置 | 管理 Provider Account、Deployment、Model Profile 及版本，支持项目与环境绑定。运行时按主备配置和数据分级路由，并记录调用用量、执行速率和预算限制。 | Admin「模型配置」 |
| Prompt | 创建版本、比较差异、预览渲染、晋升和回滚。支持绑定模型配置版本与生成参数，并配置实验和灰度发布。 | Admin「Prompts」 |
| Tools | 注册和试调 REST、内部 SDK、代码执行、MCP 和 A2A 工具。发布检查绑定具体版本的试调记录，运行时执行工具权限及审批策略。 | Admin「Tools」 |
| Skills | 编辑和发布 `SKILL.md` 版本，API 提供订阅操作。运行时先向模型提供技能元数据，触发后加载正文，并按技能约束收窄工具和知识库范围。 | Admin「Skills」、Skills API |
| 知识库 | 同步 Markdown 目录，按内容哈希增量处理，异步切片和向量化。检索支持关键词、向量和混合模式，可在详情页试查。 | Admin「知识库」 |
| Agent 与 Team | Agent 装配 Prompt、Tools、Skills、知识库等资源并发布版本。Team 支持 Supervisor 按任务分派和 Pipeline 按顺序传递结果，两者均有版本和环境晋升入口。 | Admin「Agents」「团队」 |
| 会话 | 支持多轮消息、历史恢复和 Agent 环境选择。服务端提供 REST、SSE 和 WebSocket，Admin 会话页通过 SSE 接收增量事件。 | Admin「会话」、Go SDK、`kbotctl` |
| 人在环审批 | 敏感工具调用可暂停并保存 checkpoint。会话页渲染 A2UI 审批卡片，后端处理批准或拒绝，Worker 恢复已批准的执行。 | Admin「会话」、审批 API |
| 评测 | 管理数据集和用例，运行确定性或 LLM Judge，保存历史并按阈值判断是否通过。 | Admin「评测」、Eval API |
| 护栏、审计与观测 | 在输入、模型调用、工具调用和输出阶段应用相应规则，涵盖注入检测、PII 脱敏、限流和配额。支持查看审计记录、导出和查看运行指标，也可将 OTel Trace 发送到 Langfuse。 | Admin「护栏」「审计」「可观测」、Prometheus、Langfuse |
| 外部渠道 | Webhook 验签后同步调用 Agent 并返回结果。飞书接收事件后可将回复交给 Worker 异步处理。 | `/integrations/webhook`、`/integrations/lark/events` |

## 模块分工

### 接入与进程

| 模块 | 职责 |
| --- | --- |
| [`cmd/server`](../cmd/server/main.go) | 装配存储、控制面、Runtime、观测和静态前端，启动 HTTP 服务。 |
| [`internal/api`](../internal/api/router.go) | 注册路由，处理认证、工作空间上下文和 HTTP 参数。`v1` 对接业务服务，`streaming` 将运行事件转为 SSE 或 WebSocket 消息。 |
| [`web/admin`](../web/admin/src/App.tsx) | 管理工作空间及 Agent 资源，提供会话和评测页面，渲染 A2UI 并提交审批动作。页面导航定义在 [`nav.tsx`](../web/admin/src/nav.tsx)。 |
| [`cmd/worker`](../cmd/worker/main.go) | 消费 Asynq 任务，处理知识库入库、审批续跑、飞书回复和数据库分区维护。 |
| [`cmd/sandbox-runner`](../cmd/sandbox-runner/main.go) | 提供内部 HTTP 执行服务，为 Python 或 Bash 代码创建一次性 Docker 容器，并施加网络与资源限制。 |
| [`internal/integration`](../internal/integration) 和 [`internal/a2ui`](../internal/a2ui) | 前者负责 Webhook、飞书协议适配与飞书回复，后者负责 A2UI 消息、组件校验和审批卡片。 |
| [`cmd/migrate`](../cmd/migrate/main.go)、[`cmd/mockllm`](../cmd/mockllm/main.go)、[`cmd/kbotctl`](../cmd/kbotctl/main.go) | 分别负责数据库迁移、确定性教学模型和命令行操作。 [`pkg/sdk`](../pkg/sdk) 提供 Go 客户端与 Swagger 2.0 描述。 |

### 控制面与运行时

控制面负责资源、版本和权限。运行时读取会话或发布版本解析出的配置，执行模型调用、检索和工具调用。

| 模块 | 职责 |
| --- | --- |
| [`internal/platform/iam`](../internal/platform/iam) | 用户、工作空间、成员关系和角色权限。 |
| [`internal/platform/prompt`](../internal/platform/prompt) 和 [`modelconfig`](../internal/platform/modelconfig) | Prompt 模板、版本、发布及灰度。管理模型凭据、部署、Profile 版本、绑定和额度。 |
| [`internal/platform/tool`](../internal/platform/tool)、[`skill`](../internal/platform/skill) 和 [`kb`](../internal/platform/kb) | 管理工具注册、试调和发布，解析及发布 Skill 版本，管理知识库文档和入库状态。 [`internal/connector`](../internal/connector) 定义同步接口并提供 Markdown 目录实现。 |
| [`internal/platform/agent`](../internal/platform/agent) 和 [`team`](../internal/platform/team) | 管理 Agent 与 Team 版本、环境指针和运行配置快照。Agent 服务还负责会话与消息存取。 |
| [`internal/platform/approval`](../internal/platform/approval)、[`eval`](../internal/platform/eval)、[`audit`](../internal/platform/audit)、[`guardconfig`](../internal/platform/guardconfig) 和 [`maintenance`](../internal/platform/maintenance) | 分别负责审批状态、评测数据与结果、审计记录、工作空间护栏配置、数据库分区维护与归档。 |
| [`internal/runtime/engine`](../internal/runtime/engine) 和 [`team`](../internal/runtime/team) | Engine 编排 Eino ADK 单 Agent 对话、流事件与中断恢复，也装配 Team 成员。Team 包定义协作模式与编排。 |
| [`internal/runtime/llm`](../internal/runtime/llm) | LLM Gateway 解析模型执行计划，处理模型调用、重试和故障转移，记录 Token、用量与调用结果。 |
| [`internal/runtime/tooling`](../internal/runtime/tooling)、[`skillrunner`](../internal/runtime/skillrunner) 和 [`sandbox`](../internal/runtime/sandbox) | 将工具适配到 Eino ToolsNode，应用工具调用策略，装配技能运行策略并调用独立 Sandbox Runner。 |
| [`internal/runtime/retriever`](../internal/runtime/retriever)、[`guard`](../internal/runtime/guard)、[`cache`](../internal/runtime/cache) 和 [`promptcache`](../internal/runtime/promptcache) | 分别负责嵌入与检索、运行时护栏、Embedding 缓存与 Redis 幂等、Prompt 编译缓存与刷新订阅。 |

### 数据、部署与业务示例

| 模块 | 职责 |
| --- | --- |
| [`internal/domain`](../internal/domain) 和 [`internal/config`](../internal/config) | 共享领域类型与环境变量配置。 |
| [`internal/infrastructure`](../internal/infrastructure) | 接入 PostgreSQL 和 sqlc、Redis 和 Pub/Sub、Asynq、MinIO、OpenTelemetry、Prometheus。 [`migrations`](../migrations) 管理数据库结构演进。 |
| [`deploy`](../deploy)、[`scripts`](../scripts) 和 [`Makefile`](../Makefile) | 构建镜像，启动完整课堂环境或轻量开发环境，初始化业务资产并运行演示。 |
| [`projects/crossborder`](../projects/crossborder/README.md) | 独立 Go Module，模拟跨境电商订单履约、库存与供应链协同、结算对账，通过 HTTP Tool 与 kbot 集成。 |
| [`projects/insurance`](../projects/insurance/README.md) | 独立 Go Module，模拟车险承保、理赔和反欺诈，通过 HTTP Tool 与 kbot 集成。 |
| [`internal/platform/coursepreset`](../internal/platform/coursepreset) | 提供平台内置的课程 Prompt 和业务资产。两个独立业务项目各自维护模拟器、安装脚本和端到端演示。 |
| [`tests/integration`](../tests/integration) 和各模块的 `*_test.go` | 验证端到端链路和模块行为。部分存储契约测试由内存实现和 PostgreSQL 实现共用。 |

## 三条常见链路

1. **发起对话**。Admin 向 `/stream/agents/{agent_id}/chat` 发起 POST 请求。API 校验身份与工作空间后调用 Engine。新会话根据所选环境解析版本，后续轮次使用已固化的运行配置。Engine 通过 Gateway 调用模型，ToolsNode 按需调用工具或检索知识库，并将增量结果送回页面。会话与审计记录持久化到 PostgreSQL。
2. **审批敏感工具**。Engine 在调用前建立 Eino 中断和 checkpoint，会话流向页面发送 A2UI 审批卡片。审批 API 校验操作者、会话和审批归属，批准后由 Worker 根据审批记录绑定的中断地址定点恢复。拒绝结果通过会话和审批记录呈现。
3. **同步知识库**。KB API 调用 Markdown Connector 扫描文件，识别变化并投递入库任务。Worker 切片、生成向量并写入 PostgreSQL。Retriever 支持 PostgreSQL 全文检索、pgvector 相似度查询和 RRF 融合；API 的 `bm25` 模式名对应 PostgreSQL 实现的全文检索分支，使用 `ts_rank_cd` 排序。

## 运行与延伸阅读

- 完整课堂环境使用 `make bootstrap`、`make up` 和 `make demo`。轻量环境按 Runbook 配置 `.env` 后使用 `make up-lite` 和 `make seed-lite`。 [运行与配置](runbook.md)
- 两个行业示例可在共享课堂平台中使用独立 Workspace，也可通过各自的 Compose 项目启动独立数据库、Redis 和 Worker。 [课程业务资产](course-business-assets.md)
- `make test` 运行 Go 测试和业务项目测试。`make test-integration` 使用 Docker 启动测试依赖，也可通过 `KBOT_TEST_DATABASE_URL` 和 `KBOT_TEST_REDIS_URL` 复用已有测试服务。 [运行与配置](runbook.md)
- OpenSearch、OpenAPI 3 客户端生成、SSO/OIDC 和 Kubernetes 部署属于后续演进项。 [架构综述](architecture.md)
