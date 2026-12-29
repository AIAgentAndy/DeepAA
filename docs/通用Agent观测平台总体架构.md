# DeepAA 通用 Agent 观测平台总体架构

本设计覆盖[版本计划](./通用Agent观测平台版本计划.md)全程。标注“首期”的内容是本轮实现边界。后续版的表名和事件字段是候选契约，不提前建表、不提供空端点。服务继续在本机运行，保留现有五个内置 Agent 的配置、路由和深链接。

## 1. 系统上下文与职责

```mermaid
flowchart LR
  subgraph Clients["本机调用方"]
    Builtin["五个内置客户端"]
    Custom["自定义 Agent"]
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

代理不依赖 Next、SQLite、价格模块、配置同步或客户端安装目录。上游密钥由现有 helper 从系统凭据库取出，仅在转发时注入。Worker 停机时网关照常转发和追加 Raw。已有本地适配器继续独立调度，Codex、ZCode 负责直连导入，dsh 默认只补充身份。新的自定义 Agent 不获得 CLI 启动、文件扫描、Skill 同步、官方套餐权益或登录透传能力。

### 模块边界

| 模块 | 输入 → 输出 | 扩展规则 |
| --- | --- | --- |
| 内置注册表 | AgentId → 协议、原生语义和 CLI 能力 | 已有五个身份与内置启动策略保持封闭 |
| 自定义接入契约 | 经校验的 Agent 定义 → 授权集合 | 纯函数、显式协议表、保留字和容量约束；用户配置不能加载可执行插件 |
| Web 授权服务 | 独立命令 + 凭据元数据 + 目标 → 下一配置 | 在 V3 文件锁内验证版本、显式范围、价格映射与引用，自定义无 CLI 副作用 |
| 代理快照与访问控制 | 声明式授权 → 只读路由快照 | 未知身份拒绝，目录、POST、备份候选使用同一规则 |
| 观测身份和语义 | Raw 来源及稳定 ID → 指纹、层级和置信度 | 品牌身份与通用协议解析分离，历史解析不查询当前注册表 |
| 事件入口与关联器（后续） | SDK、OTLP、原生证据 → Run、Span、关联 | 版本化适配器声明支持的字段；缺证据时保留未知 |
| 查询和展示 | 有界读模型 → 六参数导航、按需详情 | 不向 UI 复制计费公式，不根据品牌字符串分派授权 |

## 2. 首期增强版接入、管理与撤销

### 2.1 入口和权限关系

```mermaid
flowchart TD
  D["仪表盘 · 接入更多 Agent"] --> C["统一目录"]
  M["供应商管理 · 接入 Agent"] --> C
  C --> P["选择预设或自定义身份"]
  C --> N["新增自定义 Agent<br/>名称、固定 ID、协议、可选图标"]
  N --> I{"立即绑定？"}
  I -->|否| O["仅注册，保存 DeepAA API Key"]
  I -->|是| T["选择一个或多个供应商"]
  P --> T
  P --> G["管理已有身份"]
  G --> T
  Q["当前供应商 · Agent 接入"] --> A["接入其他 Agent<br/>多选预设、已创建身份或现场新增"]
  A --> B["逐组确认模型协议、可用密钥和两项默认值"]
  T --> B
  R["密钥与模型 · 适用范围"] --> B
  B --> W["验证并保存本次关联"]
  W --> S["接入配置与网关版本状态"]
  S --> V["可选的本机目录检查"]
  S --> L["模型请求与观测"]
```

`src/lib/agent-directory.ts` 合并静态注册表与自定义资料，只向 UI 提供显示和选择需要的字段。预设继续用原有 CLI 策略、配置同步和原生语义插件。自定义客户端使用通用网关，不执行用户上传的脚本。改名或换图标不改变身份。自定义和预设都能在「Agent 接入」管理关联，资源页编辑适用范围时显示变化涉及的模型和密钥。

| 事实 | 唯一持久化位置 | 消费方与不变量 |
| --- | --- | --- |
| 自定义身份 | `gatewayAgents[]` | ID 固定，保存名称、启停、可选图标、协议上限、Key 摘要。每个身份一把 DeepAA API Key |
| 供应商集合及默认供应商 | `agentConnections[id]` | `boundTargetIds` 可多选，`defaultTargetId` 为单值。取消默认后不在请求时用首项兜底 |
| 模型与协议 | 目标的 `supportedModelScopes`、`supportedModelWireApis` 和 `agentModelProtocols` | 自定义权限须同时符合身份、目标、协议和价格映射。预设沿用静态绑定规则 |
| 默认模型及默认密钥 | 目标的 `development.defaultModels[id]`、`development.defaultCredentials[id]` | 每个组合分别取一个有效值，其他目标和身份独立。登录透传不需要密钥引用 |
| 可用密钥 | 凭据元数据的 `agentScope` | 预设保存原 ID，普通 API Key 经确认加入 `custom:<id>`。历史 `gateway:<id>` 保持独占，只有明确选为默认才能生效 |

旧版 V3 将授权存放在 `gatewayAgents[].grants`。升级读取时兼容旧格式，Web 和独立代理共用 `src/proxy/gateway-config.ts`。下次保存只写身份、公共关联和逐模型协议限制。`grants` 仅在内存中由有效关系生成，避免两套授权数据不一致。上游密钥明文仍由系统凭据库管理，不进入 V3。配置结构有变化，升级及回滚须配套处理 Web、代理与配置版本。

### 2.2 保存及热加载

```mermaid
sequenceDiagram
  actor U as 管理者
  participant UI as 统一接入
  participant API as 本地配置 API
  participant S as V3 配置服务
  participant K as 凭据元数据
  participant P as 独立代理
  U->>UI: 选择身份、目标、模型、密钥和默认项
  opt 新建身份
    UI->>UI: 生成随机 Key 和摘要
  end
  UI->>API: 提交 agentAccessPatch、nonce 和 expectedRevision
  API->>S: 检查本机同源、请求预算，锁内读取最新版本
  S->>K: 读取目标下真实凭据与适用范围
  S->>S: 在独立草稿校验全部关系和实际价格
  alt 版本冲突或任一关系非法
    S-->>UI: 整批拒绝，重新读取后修正
  else 校验通过
    S->>K: 比较更新前的元数据后写入新范围
    S->>S: 原子替换 V3 文件，版本递增
    alt 配置写入失败
      S->>K: 仅在元数据仍匹配时回退
      S-->>UI: 报告失败
    else 保存成功
      S-->>P: 触发重新加载
      P-->>API: 已应用版本
      API-->>UI: 区分保存、网关加载和预设 CLI 同步结果
    end
  end
```

- `PUT /api/proxy-config` 沿用回环 Host、同源、JSON、一次性 nonce 与版本校验。`agentAccessPatch` 提交可选创建与整批关联，关联替换精确到一组 Agent 和供应商。`gatewayAgentPatch` 负责资料、轮换、停启，兼容旧命令。两种命令互斥。自定义操作不触发 CLI 同步，预设同步失败单独提示。
- `src/lib/agent-bindings.ts` 先确定整批后的关系，再逐组验证。草稿与旧配置隔离，避免撤销时丢失旧权限依据。只在关系存续时允许从仍有适用权的资源中修复默认项。最后一项被移除时解除关联。目标地址改变、供应商停用、协议收窄或模型删除会收回不再满足条件的授权。
- 故障转移要求主备至少存在相同身份和协议。既有链随自定义授权撤销失去最后一个共同协议时清理对应条目，其他身份可用的链保持原顺序。停用 Agent 只停访问，不删除关系。每次代理决策仍对当前身份逐个检查候选。
- 身份 ID 采用小写字母开头，后续允许小写字母、数字和连字符，共 1～32 位。禁止占用内置路由、语义名、保留路径和原型键。最多 64 个自定义身份、每身份 16 个目标、每组 128 个模型协议对。单次最多提交 64 组、正文不超过 64 KiB，V3 文件不超过 1 MiB。
- 浏览器生成带 `daa_gw_` 前缀的随机 Key，配置写入只提交 SHA-256 摘要。创建和轮换成功后临时显示，关闭后无法重新读取。轮换影响该身份的所有目标。复制完整配置会将 Key 写入本机剪贴板，应妥善保管。旧课堂专用配置不能隐式转成有效授权。
- 本地单用户信任边界不变。Web 与代理使用配套版本，本机网关不可公开到不可信网络。配置服务和元数据文件分别执行受控写入，属于两个文件，进程异常退出时仍需核对版本与引用，不能视为跨文件数据库事务。

### 2.3 按需观测

| 入口 | 查询与限制 |
| --- | --- |
| `POST /api/gateway-agents/check` | 只向配置中的回环地址发送已认证目录请求，拒绝重定向，3.5 秒及 256 KiB 预算。核对最多 200 项，受限时报告实际数量，不发起模型请求 |
| `GET /api/gateway-agents/labels` | 返回最多 64 个 ID、名称、图标，展示失败回退至 ID。图标仅存本地 48 像素缩略图 |
| `GET /api/gateway-agents/overview` | 点击自定义 Agent 时按全局时区取今日范围，最大 26 小时。小时索引读取 2048 行加一条探针，超过时提示受限。额外通过最多 16 次最新会话索引查询获取最近活动 |
| `GET /api/gateway-agents/status` | 按 Agent、目标查看网关应用版本和最近会话。版本状态与连接成功分别判断 |
| 会话追踪、交互内容、Token 价格 | 显示名称和图标，公共筛选与深链仍使用原始 ID。交互内容首屏读取最多 25 条摘要，切换范围取消旧分页和导出确认，正文仅按步骤加载 |

计费沿用账本和小时汇总。模型请求及 Token 包含失败请求，费用采用成功、取消和补差口径，套餐待估算和未定价单独提示。最近活动可能早于本次小时汇总刷新。无需扫描历史 Raw、迁移 SQLite 或重算存量费用。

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
  H --> I{"目标、模型、wire、默认凭据均可用？"}
  I -->|否| X
  I -->|是| J["转发，备份候选逐个同权复核"]
  C --> J
  J --> K["每次实际尝试一份 Raw v2"]
  K --> L["Registrar 事务登记与游标推进"]
  L --> M["Worker 解析协议、会话、工具和用量"]
  M --> N["按捕获时间冻结价格与写入账本"]
  N --> O["脏桶、会话聚合、仪表盘与明细"]
```

三种 POST 路径均为 /{id}/v1 下的 responses、chat/completions、messages。GET /{id}/v1/models 可按 wireApi 过滤。复用网关模型编码函数。自定义身份只用显式有协议支持的已配置模型，禁止订阅透传。访问令牌通过 Bearer 或 x-api-key 提交。在读取正文、写 Raw、选择内置转发路径前，检查任何误投内置路径的本地令牌前缀（包括过期令牌和重复认证头），拒绝且零出站，G2 验证 Bearer 和 x-api-key 两种误投。私有 X-DeepAA-* 头只在本地消费，不把令牌、Cookie 和跟踪身份作为上游认证。模型内容仍按原网关语义落本机 Raw，传入真实业务正文前应确认本机存储策略。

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
