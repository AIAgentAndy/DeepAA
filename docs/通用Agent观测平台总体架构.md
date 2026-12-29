# DeepAA 通用 Agent 观测平台总体架构

本设计覆盖[版本计划](./通用Agent观测平台版本计划.md)全程。标注“首期”的内容是本轮实现边界。后续版的表名和事件字段是候选契约，不提前建表、不提供空端点。服务继续在本机运行，保留现有五个内置 Agent 的配置、路由和深链接。

## 1. 系统上下文与职责

```mermaid
flowchart LR
  subgraph Clients["本机调用方"]
    Builtin["五个内置客户端"]
    Custom["自研 Agent"]
    Native["官方直连客户端"]
  end
  subgraph Node["独立 Node 网关 · 首期"]
    Auth["路径与访问认证"]
    Route["模型 × 协议 × 目标授权"]
    Forward["凭据注入与流式转发"]
    Auth --> Route --> Forward
  end
  subgraph Web["Web 与异步 Worker"]
    Control["授权控制台与配置服务"]
    Local["只读本地适配器"]
    Worker["登记、派生与语义插件"]
    Obs["证据关联 · 后续"]
    Receiver["HTTP / OTLP 适配器 · 后续"]
    Read["有界查询与可视化"]
  end
  Builtin --> Auth
  Custom --> Auth
  Custom -.-> Receiver
  Native --> Local
  Control --> V3[("V3 原子配置")]
  V3 --> Auth
  Forward --> Vendor["模型供应商"]
  Forward --> Raw[("Raw v2 与 Blob")]
  Local --> Raw
  Raw --> Worker --> DB[("SQLite 层级、预览与账本")]
  Receiver --> Obs --> DB
  DB --> Read
```

代理不依赖 Next、SQLite、价格模块、配置同步或客户端安装目录。上游密钥由现有 helper 从系统凭据库取出，仅在转发时注入。Worker 停机时网关照常转发和追加 Raw。已有本地适配器继续独立调度，Codex、ZCode 负责直连导入，dsh 默认只补充身份。新的自研 Agent 不获得 CLI 启动、文件扫描、Skill 同步、官方套餐权益或登录透传能力。

### 模块边界

| 模块 | 输入 → 输出 | 扩展规则 |
| --- | --- | --- |
| 内置注册表 | AgentId → 协议、原生语义和 CLI 能力 | 已有五个身份与内置启动策略保持封闭 |
| 自研接入契约 | 经校验的 Agent 定义 → 授权集合 | 纯函数、显式协议表、保留字和容量约束；用户配置不能加载可执行插件 |
| Web 授权服务 | 独立命令 + 凭据元数据 + 目标 → 下一配置 | 在 V3 文件锁内验证版本、专属归属、价格映射与引用；无 CLI 副作用 |
| 代理快照与访问控制 | 声明式授权 → 只读路由快照 | 未知身份拒绝，目录、POST、备份候选使用同一规则 |
| 观测身份和语义 | Raw 来源及稳定 ID → 指纹、层级和置信度 | 品牌身份与通用协议解析分离，历史解析不查询当前注册表 |
| 事件入口与关联器（后续） | SDK、OTLP、原生证据 → Run、Span、关联 | 版本化适配器声明支持的字段；缺证据时保留未知 |
| 查询和展示 | 有界读模型 → 六参数导航、按需详情 | 不向 UI 复制计费公式，不根据品牌字符串分派授权 |

## 2. 首期接入、管理与撤销

```mermaid
sequenceDiagram
  actor U as 管理者
  participant UI as 自研 Agent 面板
  participant API as 本地配置 API
  participant S as V3 Store
  participant K as 系统凭据服务
  participant P as 网关快照
  U->>UI: 创建稳定 ID 和显示名
  UI->>UI: 生成 256 位随机令牌，仅展示给用户
  UI->>API: create，提交校验摘要、nonce、expectedRevision
  API->>S: 同源检查，锁内版本校验
  S-->>UI: 新版本，尚无授权
  U->>UI: 选择目标，新建或选用专用密钥
  UI->>API: 同源、nonce、专用凭据请求
  API->>K: 写入系统凭据库，仅返回脱敏元数据
  U->>UI: 明确勾选模型与协议
  UI->>API: grant，单个目标的完整授权
  API->>S: 重读目标、凭据和版本
  alt 版本或权限不符
    S-->>UI: 拒绝并刷新，保留可修正的说明
  else 验证通过
    S->>S: 原子替换，revision 递增
    S-->>P: 文件变更触发加载
    P-->>API: 已应用版本
    API-->>UI: 已生效或等待加载
  end
  U->>UI: 撤销该目标或停用身份
  UI->>API: revoke 或 setEnabled
  API->>S: 同一版本与锁约束
  S-->>P: 后续新请求按新快照判定
```

- V3 增加可选 gatewayAgents 列表，缺省为空。id 采用小写字母开头、后接小写字母数字和连字符，共 1～32 位；禁止内置路由名、已占用语义名和原型键。同 ID 为永久观测身份，停用保留记录。标签仅用于管理显示，历史聚合用稳定 ID。
- PUT /api/proxy-config 复用同源、回环 Host、JSON、一次 nonce、64 KiB 及 expectedRevision。gatewayAgentPatch 为独占命令，create(id,label,tokenHash)、rotate(id,tokenHash)、setEnabled(id,enabled)、grant(id,targetId,credentialId,routes)、revoke(id,targetId)。routes 是 modelId 与 wireApi 对的非空集合。一个 Agent 可授权多个目标，同目标替换仅影响自己的该目标。最多 64 个身份、每身份 16 个目标、每授权 128 个模型协议对，整个 V3 仍限制 1 MiB，超限在写前拒绝。
- 客户端令牌和供应商密钥独立。浏览器生成带保留前缀 daa_gw_ 的随机令牌并提交 SHA-256 摘要，明文不进入接口响应、持久化浏览器状态、配置、日志和 Raw；遗失可轮换。专用 API Key 元数据仅含 gateway:<id> 范围。创建不自动授权，不借用 CLI 默认项。撤销只解除引用。专用密钥归属不可变，换密钥须新建再授权以隔离旧缓存。删除在配置文件锁内重读引用，先解除授权才能删除，避免与 grant 竞争；普通编辑器不得把专用密钥转成 CLI 或其他 Agent 的密钥。任何常规目标写入不得增加动态授权，目标删除、上游地址变更、模型删除或协议收窄需收回相关权限。配置损坏时保留上次可用快照，不能把“已保存”显示为“已生效”。
- 本机单用户信任边界不变。内置 CLI 仍按原有本地占位令牌约定，不能把本机网关暴露成公网多租户服务。自研令牌只授权自己的路径。已有课堂试验工作树不作为生产迁移源，旧 testagent 专属配置不会自动授予新访问权限，需按通用流程重新登记。历史 testagent 数据按原 ID 读取。

## 3. 首期请求与证据链

```mermaid
flowchart TD
  A["收到本地请求"] --> V{"本地令牌误投内置路径？"}
  V -->|是| X
  V -->|否| B{"内置路径？"}
  B -->|是| C["现有静态绑定与 scope"]
  B -->|否| D{"已登记、启用且令牌有效？"}
  D -->|否| X["本地拒绝，不请求上游"]
  D -->|是| E["移除本地认证与私有头，提取有界身份"]
  E --> F{"请求类型"}
  F -->|GET| G["按有效授权列出模型"]
  F -->|POST| H["有界探测模型，按最后一个下划线拆分"]
  H --> I{"目标、模型、wire、专属凭据均可用？"}
  I -->|否| X
  I -->|是| J["转发，备份候选逐个同权复核"]
  C --> J
  J --> K["每次实际尝试一份 Raw v2"]
  K --> L["Registrar 事务登记与游标推进"]
  L --> M["Worker 解析协议、会话、工具和用量"]
  M --> N["按捕获时间冻结价格与写入账本"]
  N --> O["脏桶、会话聚合、仪表盘与明细"]
```

三种 POST 路径均为 /{id}/v1 下的 responses、chat/completions、messages。GET /{id}/v1/models 可按 wireApi 过滤。复用网关模型编码函数。自研身份只用显式有协议支持的已配置模型，禁止订阅透传。访问令牌通过 Bearer 或 x-api-key 提交。在读取正文、写 Raw、选择内置转发路径前，检查任何误投内置路径的本地令牌前缀（包括过期令牌和重复认证头），拒绝且零出站，G2 验证 Bearer 和 x-api-key 两种误投。私有 X-DeepAA-* 头只在本地消费，不把令牌、Cookie 和跟踪身份作为上游认证。模型内容仍按原网关语义落本机 Raw，传入真实业务正文前应确认本机存储策略。

| 首期可选头 | 规则 |
| --- | --- |
| X-DeepAA-Session-Id | 同一客户端业务会话稳定，跨目标仍可续接；兼容 x-session-id |
| X-DeepAA-Thread-Id | 独立执行分支，无值为根 |
| X-DeepAA-Parent-Thread-Id | 同一会话内的父分支，无值的子分支挂根；拒绝自指 |
| X-DeepAA-Turn-Id | 用户轮次，线程内稳定；同轮工具后续与重试共用，未提供时现有内容边界为推断 |

缺少明确会话 ID 时按单次 exchange 隔离，避免日期桶串会话。会话归属不依赖授权是否还存在。工具请求和回传结果只证明协议可见的动作。v1.4 定义 Run、Call 和 traceparent 事件，记录真实执行耗时。v1.5 关联实际尝试。GET /api/gateway-agents/status 按当前 target 与 agent 读取代理已应用版本和本目标归属的最近一次会话结束时间（idx_sessions_target_agent_latest、LIMIT 1），不以此推断实时在线或跨目标最后调用。旧链接只传播 target、agent、session、thread、turn、step，内部 Step 主键与 exchangeId 分开使用。

## 4. 后续运行模型和成本一致性

```mermaid
erDiagram
  AGENT ||--o{ SESSION : owns
  SESSION ||--o{ THREAD : branches
  THREAD ||--o{ TURN : contains
  TURN ||--o{ STEP : contains
  STEP o|--|| EXCHANGE : observes
  EXCHANGE ||--o| USAGE_LEDGER : prices
  AGENT ||--o{ RUN : executes
  RUN ||--o{ SPAN : contains
  SPAN o|--o{ SPAN : parent
  SPAN ||--o{ SPAN_EXCHANGE_LINK : links
  EXCHANGE ||--o{ SPAN_EXCHANGE_LINK : references
```

- 保留 agent_steps.exchange_id 唯一外键与 usage_ledger.exchange_id 主键。Run 可独立于对话，Span 可表达没有模型请求的检索、审批、等待、工具和并行执行。新增候选表 agent_runs、agent_spans、span_exchange_links、ingestion_event_keys，索引按来源 + 外部键唯一，按 run + 起始时间 + id 翻页。身份定义逐步抽象为 agent_definitions 和 agent_integrations 端口，V3 仍是网关路由权威。
- SDK 事件 v1 候选字段为 schemaVersion、source、eventId、agentId、runId、traceId、spanId、parentSpanId、kind、startedAt、endedAt、status、callId、attemptId、usage、attributes。按来源认证，字段白名单，单批条数、解压后字节、嵌套深度和每来源队列有硬上限，默认不收提示正文。先持久化再确认，重放去重、迟到父节点补链、环隔离、超时未完成可诊断。SDK 有界缓存、异步发送，后端不可用时不阻塞业务。
- 关联优先用来源命名空间内的调用和尝试 ID 或已验证的供应商请求 ID。网关与 SDK 双报只关联证据，每个实际请求最多记一份费用，重试按物理尝试保留。父节点按叶子请求去重汇总，墙钟耗时不叠加并行分支。只有自报且无网关时单列参考估算，未确认匹配不合并，不伪造原始请求，不进入中转站自动补差。缺价、缺用量、估算、实测及套餐估算分别展示。原始币种、倍率、汇率、价格版本和已有账本冻结规则保持。
- OTLP/HTTP traces 通过版本化适配器映射，GenAI 属性演进不影响内部契约。原生适配器声明可提供的会话、工具、用量和完整性。Kimi 按本地索引有界追踪 wire 增量，Cursor 按 Hooks 和实际账号证据降级。来源无稳定键时不推测跨源身份。

## 5. 容量、演练与回滚

首期配置和访问规则单元测试必须覆盖错密钥、重复 ID、目标漂移、空授权和跨 Agent 隔离。代理构建守卫禁止 SQLite 及业务依赖。临时数据、随机回环端口和模拟上游完成浏览器、流式、热加载、注入隔离、重启恢复、会话下钻与账本核对。大正文只用索引定位、keyset 分页和读前预算，受限响应沿用 candidateCount、processedCount、limited 等信号。单次 Raw 查看仍走原安全闸门。旧数据无扫描、无回填、无价格重算。

退路按版本计划执行。配置应用滞后时先核实 appliedRevision；新快照只影响后续请求，已转发的请求不承诺撤回。事件接收与后续适配器通过独立启停控制。对工具执行证据与模型协议内容分别验收，不能用文本推测运行结果。

参考 [OTLP](https://opentelemetry.io/docs/specs/otlp/)、[GenAI 语义规范](https://github.com/open-telemetry/semantic-conventions-genai)、[Kimi Code Hooks](https://www.kimi.com/code/docs/kimi-code-cli/customization/hooks.html)、[Cursor Hooks](https://cursor.com/docs/agent/hooks)。
