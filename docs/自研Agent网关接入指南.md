# 自研 Agent 网关接入指南

适用阶段为 v1.3 自研网关。已有 OpenAI 或 Anthropic 兼容客户端时，只需要在页面创建身份、明确授权并更换连接参数。每个身份可以使用多个供应商，管理配置不会写入任何 CLI 文件。无需为每个新客户端重新构建或重启已支持这项能力的代理。

## 一次接入

1. 在 **供应商管理** 选择已保存目标。在「密钥与模型」添加所需模型，检查价格中心映射和协议。自研接入要求显式支持相应协议，订阅与登录透传目标不可用。
2. 打开 **自研 Agent**，填写显示名称和永久 ID，例如 testagent 或 research-agent。ID 以小写字母开头，只含小写字母、数字和连字符，最多 32 个字符。品牌、内置语义名、原型键及保留路径不得复用。
3. 创建后立即把一次性显示的本地访问令牌保存到客户端的安全凭据存储，随后隐藏。浏览器只把校验摘要发给 DeepAA。令牌遗失可轮换，轮换影响该身份在所有供应商上的访问。禁止填入真实供应商密钥作为客户端访问令牌。
4. 在当前供应商选择或新建专用 API Key。即使目标尚未启用也可先建密钥，随后启用目标。选择模型与协议，收起多选框，点击「保存授权」。同一目标下的再次保存将替换该身份在此目标的整组权限，其他目标保持原样。新建密钥本身不授权。
5. 等待页面显示网关已加载配置，复制连接配置。OpenAI SDK 的 Base URL 包含末尾的 /v1，Anthropic SDK 使用去掉末尾 /v1 的地址。模型必须复制完整的网关模型串。显示名称仅用于管理，观测按 ID 分组。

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
- X-DeepAA-Turn-Id 在线程内稳定。工具回传、追问模型与重试共用当前轮次，下一轮新用户输入换新 ID。相同字符串在不同自研身份下独立。没有明确轮次时沿用内容推断，不能保证完全准确。
- 例如根请求用会话 S、轮次 T1。检索分支增加线程 R，摘要分支若由 R 发起则传线程 A 和父线程 R。三个分支共用同一个 Agent ID 和 S。每个线程分别组织自己的轮次，可在「会话追踪」展开。不同 Agent ID 间的协作关联属于后续运行链路版本。

## 验证与排错

| 现象 | 核查项 |
| --- | --- |
| 401 | 令牌是否对应当前 Agent、是否已轮换或停用、是否误投内置路径 |
| 404 | 当前代理版本是否支持自研客户端，ID 与路径是否正确 |
| 400 | 检查模型串、顶层 model 唯一性、协议、身份头与授权范围 |
| 502 | 检查系统密钥是否可读取、上游及网络状态 |
| 目录为空 | 登记成功后仍需显式授权，确认供应商启用、协议、凭据和价格映射 |
| 已保存但尚未确认 | 查看应用版本，刷新状态；跨页面并发修改后刷新管理页并重新核对 |
| 费用为估算或缺失 | 检查响应是否有真实 usage 和有效价格，套餐估算与站点实扣分开理解 |

点「查看会话追踪」或「查看 Token 价格」按目标与身份下钻。时间按右上角全局时区显示。工具声明、调用和结果仅表示模型协议中的证据。此版无法直接测量外部工具执行耗时、审批等待或跨应用工作流。

## 撤销与数据边界

撤销只影响当前供应商，停用影响全部供应商。旧请求、已冻结价格和历史账本保留。上游地址改变或权限收窄会移除对应授权，恢复条件后请再次显式授权。换上游密钥请新建专用密钥、更新授权，再在「密钥与模型」删除旧密钥。被引用或目标仅剩一把密钥时禁止删除。

系统仍按本地单用户使用，内置 CLI 的信任边界没有变化。不得把代理公开到不可信网络。不要在消息、工具参数、普通请求头、URL 中写入令牌或业务秘密。认证头与本地私有头的处理不能替代正文脱敏。交互正文按已有 Raw 存储和保留策略写到本机。

## 开发分支隔离验收

在已安装依赖的独立工作树内运行以下命令。浏览器测试要求本机 Chrome。使用模拟供应商、测试凭据、随机端口和隔离数据库，不消耗真实模型额度，运行结束后清理临时服务与数据。

```sh
pnpm test:gateway-agents
pnpm build
pnpm test:gateway-browser
```

原课堂专用实现不随本版发布，已经使用旧实验配置的客户端需经通用入口重新登记并更换访问令牌。新能力需要匹配的 Web 与代理产物，禁止把线上老代理当作本分支测试实例。
