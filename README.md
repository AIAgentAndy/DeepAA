# DeepAA

**统一接入多家模型供应商，追踪 Agent 调用，看清用量与成本。**

DeepAA（Deep Agent Analytics）是开源免费、本地运行的 **AI Agent 网关与可观测分析工具**。它统一管理模型供应商、模型、密钥与 Agent 配置，追踪 Agent 与模型之间的调用链路，把用量、费用和计算依据关联到具体请求；盘点各 Agent 本机的 Skills、MCP 服务与工具等能力，支持跨 Agent 对比与同步；支持配置模型故障转移，降低模型或通道异常对工作会话的影响。

[官网与产品预览](https://deepaa.dev/zh-CN) · [安装与接入指南](https://deepaa.dev/zh-CN/docs) · [更新日志](https://github.com/AIAgentAndy/DeepAA/blob/main/CHANGELOG.md) · [English](./README_en.md) · [MIT 许可证](./LICENSE)

> 🔒 **咱们这个工具纯本地运行，绝不上传云端，你的数据只有你自己知道，可放心安装使用！**

<p align="center">
  <img src="docs/screenshots/flow.gif" alt="DeepAA 真实控制台演示：供应商统一管理 → 会话链路追踪 → 高峰/闲时账单与公式 → 仪表盘总览">
</p>
<p align="center"><sub>真实控制台操作：供应商统一管理 → 会话链路追踪 → 高峰/闲时账单与公式 → 仪表盘总览</sub></p>

## 核心价值

使用多个 Agent、模型和供应商时，你需要知道：如何统一接入，一次任务调用了什么，以及消耗了多少、费用如何得出。DeepAA 把接入配置、调用记录与成本分析放到同一个本地工作台。

| 核心能力 | 你能得到什么 |
| --- | --- |
| **统一供应商与 Agent 接入** | 集中管理官方与中转站的模型服务、模型和密钥；启用配置同步后，在同一 Agent 中使用多家供应商的兼容模型，减少手动配置。 |
| **Agent 调用链路追踪** | 沿任务、子线程、轮次与步骤查看调用关系，将提示词、模型输出、工具交互、Token 和耗时关联起来。 |
| **上下文与能力证据** | 查看请求携带的工具、MCP、Skills 与规则注入，以及每一步实际使用了哪些能力；检查上下文构成估算、步间变化和压缩证据。 |
| **Agent 能力盘点与跨 Agent 复用** | 盘点各 Agent 本机的 Skills、MCP 服务、插件、规则与系统提示词，以及请求中观测到的工具；对比同一 Skill 在不同 Agent 间的内容差异并一键同步；按工具与 Skill 查看声明、调用、覆盖率与执行耗时，反查到对应对话步骤。 |
| **逐请求的成本透明** | 拆解输入、缓存读写与输出费用，查看单价、倍率、优惠规则和计算依据；按模型、供应商、Agent 与时间比较用量和成本。 |
| **供应商状态与规则更新** | 查看支持的供应商余额与套餐余量，了解已发布目录中的新模型，以及价格、套餐、活动与能力规则变更。 |
| **模型级故障转移** | 为模型配置有序备份链，在符合条件且尚未返回响应内容时切换可用模型，降低模型或通道异常对编码工作的影响。 |

DeepAA 内置 **Codex、Claude Code、OpenCode、DeepSeek Harness、ZCode** 五种编码 Agent 的适配。也可以把第三方工具或自研应用接入为**自定义 Agent**，为每个 Agent 分别授权供应商、模型和协议，并按会话追踪调用、Token 用量与费用。

自定义 Agent 需要能设置 Base URL、API Key 和模型 ID，支持 OpenAI Responses、Chat Completions 或 Anthropic Messages 中的任一种协议。可使用普通 API Key 接入按量或套餐供应商。订阅登录透传仅适用于支持该功能的预设 Agent。

套餐与订阅的逐请求成本按照各供应商的积分折算公式严格估算（无明确积分折算公式的，使用套餐窗口周期用量按比例估算），支持的中转站可核对账单并补差。DeepAA 本身免费，模型服务按供应商规则计费。

观测及分析数据严格在本机保存，绝不上传 DeepAA 云端。

## 界面一览

**仪表盘** —— Agent 一键启动、供应商余额与套餐余量聚合统一查看、多维用量与成本及时准确分析。

<p align="center">
  <a href="docs/screenshots/dashboard.png"><img src="docs/screenshots/dashboard-preview.png" alt="DeepAA 仪表盘" width="960"></a>
</p>
<p align="center"><sub>点击可查看完整大图</sub></p>

**Agent 能力** —— 盘点本机各 Agent 的 Skills、MCP 服务、工具、插件与规则，按来源分组查看；对比同一 Skill 在不同 Agent 间的内容差异并同步；结合调用记录查看使用与覆盖率。

<p align="center">
  <a href="docs/screenshots/agent-capabilities.png"><img src="docs/screenshots/agent-capabilities.png" width="960" alt="DeepAA Agent 能力"></a>
</p>
<p align="center"><sub>点击可查看完整大图</sub></p>

<table align="center">
  <tr>
    <td align="center" valign="top">
      <a href="docs/screenshots/sessions.png"><img src="docs/screenshots/sessions.png" width="340" alt="会话追踪"></a>
      <br><br><sub><b>会话追踪</b> · Session → Thread → Turn → Step 调用链</sub>
    </td>
    <td align="center" valign="top">
      <a href="docs/screenshots/token-pricing.png"><img src="docs/screenshots/token-pricing.png" width="340" alt="Token 价格"></a>
      <br><br><sub><b>Token 价格</b> · 逐请求费用与逐步计算公式</sub>
    </td>
    <td align="center" valign="top">
      <a href="docs/screenshots/proxy-management.png"><img src="docs/screenshots/proxy-management.png" width="340" alt="供应商管理"></a>
      <br><br><sub><b>供应商管理</b> · 目标、密钥与模型、Agent 接入</sub>
    </td>
  </tr>
</table>

<p align="center"><sub>点击缩略图可查看大图</sub></p>

## 安装与运行

当前支持 **macOS 和 Windows**。

### 一键安装（推荐，无需克隆仓库）

```bash
# macOS（Terminal）
curl -fsSL https://deepaa.dev/install.sh | bash
```

```powershell
# Windows（PowerShell）
irm https://deepaa.dev/install.ps1 | iex
```

一键安装脚本会按需准备 Node.js，自动选择国内 npmmirror / 官方源中更快的下载渠道，通过 npm 安装 DeepAA 后启动服务，并打开控制台 `http://127.0.0.1:3210`。

### npm 安装

已经安装 Node.js 22.13+（23.x 需 23.4+）时，也可以直接安装（走国内还是官方镜像源，依赖用户自己环境配置）：

```bash
npm install -g deepaa
```

安装完成后自动启动并打开控制台（未自动打开时，可运行 `deepaa` 打开）。

### 源码安装

适合希望从源码运行或参与开发的用户，需要 Node.js 22.13+（23.x 需 23.4+）与 pnpm：

```bash
# 1. 克隆 GitHub 源码
git clone https://github.com/AIAgentAndy/DeepAA.git
cd DeepAA

# 2. 检查依赖并构建生产版本
pnpm build

# 3. 启动并打开控制台
pnpm start
```

首次构建可以直接运行 `pnpm build`。完整构建会检查运行和开发依赖，缺失或版本与锁文件不符时才执行冻结安装，复检通过后继续构建。依赖已齐时跳过安装。若只想安装依赖，可单独执行 `pnpm install --frozen-lockfile`。开发、测试、启动和子构建命令不触发这项检查。

切换 pnpm 大版本后如需补装，构建会尝试通过 Corepack 复用本机已缓存的原版本，避免清空依赖目录。若原版本不可用，请按提示使用原版本。构建不启动或重启服务，运行中的源码实例请在维护时段更新。

### 日常启动

一键或者npm安装的，电脑中可快捷搜索deepaa（对应图标位置：macOS的「应用程序」或 Windows「开始菜单」）打开控制台，也可以使用命令：

```bash
deepaa          # 启动服务并打开控制台
deepaa status   # 查看服务状态
deepaa stop     # 停止服务

deepaa service install # 注册系统服务——开机自启 + 崩溃自动恢复
```

源码安装的使用 `pnpm start` 启动。登录自启等更多运行方式见[官网文档](https://deepaa.dev/zh-CN/docs)。

## 接入 Agent 并开始观测

请先准备好你要使用的 Agent 客户端，以及供应商 API 密钥或相应的订阅登录态。

### 配置供应商

在控制台打开「供应商管理」。使用 DeepSeek、OpenAI 等官方服务时选择官方预设，使用中转站时选择非官方预设并填写上游地址。在「密钥与模型」中添加模型和供应商 API Key，使用订阅的预设 Agent 可按提示登录。

### 接入预设 Agent

在供应商的「Agent 接入」中选择预设并确认。点击仪表盘上的 Agent 即可选择项目目录、供应商、模型和启动方式，也可以自行启动已配置的客户端。

### 接入自定义 Agent

1. 在「供应商管理」顶部点击「接入 Agent」→「新增自定义 Agent」，填写名称和固定 ID，选择客户端使用的协议。
2. 关联一个或多个供应商，分别选择允许访问的模型、协议、默认模型和默认密钥。保存后妥善保管仅显示一次的 **DeepAA API Key**。同一个 Agent 访问已授权的不同供应商时共用这把 Key。
3. 将「接入配置」中对应协议的 Base URL、完整模型 ID 和 DeepAA API Key 填入客户端。「检查连接」只验证本机认证和模型目录。实际发送模型请求时，供应商可能收取费用。

自定义 Agent 由你在客户端启动。希望把多次请求归入同一会话时，在这些请求中复用同一个 `X-DeepAA-Session-Id`。不提供会话标识时，每个请求单独显示。参见[自定义 Agent 接入指南和代码示例](https://github.com/AIAgentAndy/DeepAA/blob/main/docs/自研Agent网关接入指南.md)。

### 查看调用记录

随后在 Agent 中正常发起对话（选择 DeepAA 网关模型），DeepAA 会自动记录与分析已接入范围内的调用数据。需要查看时打开 `http://127.0.0.1:3210`：

- **仪表盘**：看供应商余额、套餐余量，以及用量与成本汇总。
- **会话追踪**：沿任务与步骤查看调用过程、上下文和工具交互。
- **交互内容**：查看提示词、模型输出与工具结果。
- **Token 价格**：查看每次请求的 Token、费用及计算依据。
- **Agent 能力**：盘点各 Agent 的 Skills、MCP 服务、工具与规则，对比和同步 Skill，查看使用分析、调用反查与底层机制剖析。

### 阅读 Agent 输出的本地文档和图片

在「交互内容」展开 assistant 文本，点击本机 Markdown 链接即可在新标签页阅读。正文、全屏和独立页面共用表格、语法高亮及 Mermaid 渲染，无需安装扩展。文档中的相对链接从当前文件所在目录解析。预览显示磁盘上的当前版本，移动或删除文件后，历史对话不会保留文件副本。

首次访问可选「仅本次打开」，或通过系统选择器授权一个常用项目父目录，之后子目录也可访问。使用「授权目录」添加或撤销范围。已授权的 PNG、JPEG、WebP 图片在可见时按需显示，点击放大。外部图片保留为链接。Markdown 文件最多 1 MiB，超过 20 万字符显示纯文本。单图最多 8 MiB、1600 万像素。引用过期或服务重启后，请回到原记录重新展开。

## 更多文档

详细的 Agent 接入、计费口径、故障转移、数据管理、运行配置和问题排查，请查看[官网使用文档](https://deepaa.dev/zh-CN/docs)。

## 交流与反馈

[提交问题与建议](https://github.com/AIAgentAndy/DeepAA/issues)，或扫码关注微信公众号，发消息与我们互动沟通：

<p align="center">
  <img src="docs/screenshots/mp.jpg" width="200" alt="DeepAA 微信公众号二维码">
</p>
<p align="center"><sub>扫码关注 DeepAA 微信公众号</sub></p>

## ⭐ 点个 Star 支持一下

欢迎大家点个免费的 Star —— **你的 Star，是我持续维护更新的动力来源 🙏**

<p align="center">
  <a href="https://github.com/AIAgentAndy/DeepAA" title="点个 Star 支持一下">
    <img src="https://img.shields.io/github/stars/AIAgentAndy/DeepAA?style=for-the-badge&logo=github" alt="GitHub Stars">
  </a>
</p>

## 作者

由 AIAgentAndy 创建与维护。

联系：AIAgentAndy001@gmail.com

## 许可证

[MIT](./LICENSE)
