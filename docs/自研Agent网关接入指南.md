# DeepAA 统一 Agent 接入指南

适用于第一阶段增强版。第三方工具和自建应用只要能指定服务地址、API Key、模型，并使用支持的协议，就能作为「自定义 Agent」接入。已有原生适配的客户端仍可选用预设。每个自定义 Agent 只保存一把 **DeepAA API Key**，全部已授权供应商共用。

## 接入前准备

- 确认客户端支持 OpenAI Responses、Chat Completions 或 Anthropic Messages 中至少一种，允许修改地址、Key 和模型串。
- 在「供应商管理 → 密钥与模型」准备上游 API Key，选好模型、明确协议及价格映射。已有普通 API Key 可以复用。自定义 Agent 目前支持普通密钥注入通道，订阅登录透传仍限支持该能力的预设。
- 想把多次模型请求合并成一个会话时，准备稳定的会话编号和每轮输入的轮次编号。无法设置自定义请求头也能调用，缺少会话标识时按请求分开显示。

## 从任一入口接入

1. **从 Agent 开始**。在仪表盘点击「接入更多 Agent」，或从供应商管理顶部点击「接入 Agent」。选择已有身份，或点击「新增自定义 Agent」。已有身份通过「关联更多供应商」添加一个或多个目标。
2. **从供应商开始**。例如在 bigmodel 的「Agent 接入 → 接入其他 Agent」里同时选择预设和已创建的自定义 Agent，也能现场新增。已接入的身份在现有卡片中管理。上述两步任选一个入口即可。
3. 新建时填写名称、协议和永久 ID，如 `research-agent`。ID 以小写字母开头，可使用小写字母、数字和连字符，最长 32 字符，避开预设及保留词。图标可选 PNG、JPEG 或 WebP，文件最大 1 MiB，边长不超过 4096 像素，在本机生成 48 像素缩略图。可先仅创建身份，稍后在供应商处关联。
4. 每组关联分别勾选模型与协议、可用密钥，并指定一个默认模型和一把默认密钥。选一个默认供应商。核对后确认。未勾选的其他目标不会随本次提交改变。若基础配置不全，先完善相应供应商再进入向导。
5. 新建成功时安全保存一次性显示的 DeepAA API Key。它用于本机认证，供应商的真实密钥继续由 DeepAA 管理。只改默认模型、密钥或增加供应商均无需改客户端的 Key。Key 遗失后可轮换，旧 Key 在新快照生效后对所有供应商失效。
6. 在「接入配置」复制 Base URL、完整模型串和 Key。OpenAI 的 Base URL 以 `/v1` 结尾，Anthropic 使用去掉末尾 `/v1` 的地址。点击「检查连接」只验证本机认证与授权目录，无法确认上游余额或模型是否实际可调用。确认允许计费后可发一条模型请求验证上游。

| 供应商 | Agent | 默认上游密钥 | 默认模型 | 客户端认证 |
| --- | --- | --- | --- | --- |
| 中转站 A | Codex | B | 模型 1 | 预设流程 |
| 中转站 A | Claude Code | B1 | 模型 2 | 预设流程 |
| 中转站 A | 研究助手 | B | 模型 1 | 研究助手的 DeepAA API Key |
| 中转站 B | 研究助手 | C | 模型 3 | 同一把 DeepAA API Key |

客户端可显式指定任一已授权模型。例如同名 `alpha` 在两个供应商上分别写成 `alpha_relay-a`、`alpha_relay-b`。默认值用于生成接入配置，请求中仍须携带完整模型串。切换默认上游密钥只影响该供应商与该 Agent 的新请求，历史金额不重算。

## 观测与调整

- 仪表盘顶部显示已接入的 Agent。点击自定义 Agent 的图标可查看今天的请求数、Token、消费、最近活动和各供应商的默认模型。统计使用页面所选时区，小时数据可能稍有延迟，截断或估算会显示提示。可继续进入会话追踪、交互内容、Token 价格或管理接入配置。
- 供应商管理顶部的图标可管理自定义 Agent 的名称、图标、协议和供应商。ID 固定，改名不拆分历史数据。「密钥与模型」的适用范围和「Agent 接入」卡片共用相同的授权。解除某个默认供应商前可先指定其他默认项。
- 最多登记 64 个自定义身份，每个最多关联 16 个供应商，每组最多 128 个模型协议对。一次提交最多 64 组，管理请求正文上限 64 KiB。大量选择可按供应商分批提交。

## 先检查目录，再进行业务调用

下例中的环境变量由客户端在本机安全注入。DEEPAA_BASE_URL 为界面的 OpenAI Base URL（例如 http://127.0.0.1:3211/testagent/v1），DEEPAA_ACCESS_TOKEN 为本地令牌，DEEPAA_MODEL 为已授权的模型串（例如 deepseek-flash_deepseek.com）。这些名称是示例客户端自己的环境变量。已运行旧版服务的开发机请按下文的隔离验收说明操作。

下例只读取本地模型目录，不调用供应商。一次最多列 200 项。若 limited 为 true，按 wireApi 查询更窄范围，并参考页面上已保存的完整授权。

```python
import json
import os
from urllib.request import Request, urlopen

base = os.environ["DEEPAA_BASE_URL"].rstrip("/")
request = Request(
    base + "/models?wireApi=responses",
    headers={"Authorization": "Bearer " + os.environ["DEEPAA_ACCESS_TOKEN"]},
)
with urlopen(request, timeout=5) as response:
    page = json.load(response)
print([item["id"] for item in page["data"]], page["limited"])
```

| 协议标识 | 模型路径（相对 /{id}/v1） | 常见客户端 |
| --- | --- | --- |
| responses | POST /responses | OpenAI Responses |
| chat_completions | POST /chat/completions | OpenAI Chat |
| messages | POST /messages | Anthropic Messages |

下例会调用真实模型，按所选供应商计费，仅在确认允许付费请求时使用。用具备超时的现有 HTTP 客户端即可，无需安装 DeepAA SDK。

```python
import json
import os
import uuid
from urllib.request import Request, urlopen

session = uuid.uuid4().hex  # 整段业务会话复用
turn = uuid.uuid4().hex     # 每轮新用户输入更新一次
request = Request(
    os.environ["DEEPAA_BASE_URL"].rstrip("/") + "/responses",
    data=json.dumps({"model": os.environ["DEEPAA_MODEL"], "input": "请简短问好"}).encode(),
    headers={
        "Content-Type": "application/json",
        "Authorization": "Bearer " + os.environ["DEEPAA_ACCESS_TOKEN"],
        "X-DeepAA-Session-Id": session,
        "X-DeepAA-Turn-Id": turn,
    },
)
with urlopen(request, timeout=60) as response:
    print(response.status)
```

## 让链路有准确的层级

- 认证头只选一种。Authorization 使用 Bearer，x-api-key 直接提供本地令牌。两者同时提交或重复认证头都会被拒绝。请求顶层必须有唯一的 model 字段，置于正文前 256 KiB 内。尽量将它放在首个字段。
- 四个可选身份头的值限定在 1～128 个 ASCII 字符，可用字母、数字、点、下划线、冒号和连字符。会话优先取 X-DeepAA-Session-Id，兼容 x-session-id。两者不要混用。缺少会话标识时，每个实际请求单独展示。
- X-DeepAA-Thread-Id 标识子分支，不传即根。X-DeepAA-Parent-Thread-Id 指明父分支，省略时子分支挂根。提供分支或轮次必须同时传会话标识，不得将分支指向自己。
- X-DeepAA-Turn-Id 在线程内稳定。工具回传、追问模型与重试共用当前轮次，下一轮新用户输入换新 ID。相同字符串在不同自定义身份下独立。没有明确轮次时沿用内容推断，不能保证完全准确。
- 例如根请求用会话 S、轮次 T1。检索分支增加线程 R，摘要分支若由 R 发起则传线程 A 和父线程 R。三个分支共用同一个 Agent ID 和 S。每个线程分别组织自己的轮次，可在「会话追踪」展开。不同 Agent ID 间的协作关联属于后续运行链路版本。

## 验证与排错

| 现象 | 核查项 |
| --- | --- |
| 401 | 令牌是否对应当前 Agent、是否已轮换或停用、是否误投内置路径 |
| 404 | 当前代理版本是否支持自定义客户端，ID 与路径是否正确 |
| 400 | 检查模型串、顶层 model 唯一性、协议、身份头与授权范围 |
| 502 | 检查系统密钥是否可读取、上游及网络状态 |
| 目录为空 | 登记成功后仍需显式授权，确认供应商启用、协议、凭据和价格映射 |
| 已保存但尚未确认 | 查看应用版本，刷新状态；跨页面并发修改后刷新管理页并重新核对 |
| 费用为估算或缺失 | 检查响应是否有真实 usage 和有效价格，套餐估算与站点实扣分开理解 |

点「查看会话追踪」或「查看 Token 价格」按目标与身份下钻。时间按右上角全局时区显示。工具声明、调用和结果仅表示模型协议中的证据。此版无法直接测量外部工具执行耗时、审批等待或跨应用工作流。

## 撤销与数据边界

撤销只影响当前供应商，停用影响全部供应商。旧请求、已冻结价格和历史账本保留。上游地址改变或权限收窄会移除对应授权，恢复条件后请再次显式授权。更换上游密钥可在「供应商与模型」选择已有密钥并设为默认。移除最后一把已选密钥或最后一个可用模型会解除相应关联。历史专用密钥仍归原身份，只有显式设置为默认才会生效，不能共享或自动接管。

系统仍按本地单用户使用，内置 CLI 的信任边界没有变化。不得把代理公开到不可信网络。不要在消息、工具参数、普通请求头、URL 中写入令牌或业务秘密。认证头与本地私有头的处理不能替代正文脱敏。交互正文按已有 Raw 存储和保留策略写到本机。

## 开发隔离验收

在已安装依赖的独立工作树内运行以下命令。浏览器测试要求本机 Chrome。使用模拟供应商、测试凭据、随机端口和隔离数据库，不消耗真实模型额度，运行结束后清理临时服务与数据。

```sh
pnpm test:gateway-agents
pnpm build
pnpm test:gateway-browser
```

旧版 V3 通用网关授权可读取，首次保存后使用统一结构。升级前备份配置和凭据元数据，Web 与代理必须配套更新。旧课堂特例仍需经通用入口重新登记。
