# DeepAA

**Unify access to model providers. Trace agent calls. Understand usage and costs.**

DeepAA (Deep Agent Analytics) is a free, open source **AI agent gateway and observability tool** that runs locally. It brings model providers, models, API keys, and agent configuration into one place, traces calls between agents and models, and connects usage, costs, and calculation details to individual requests. It also inventories the skills, MCP servers, and tools each agent has locally, so capabilities can be compared and synced across agents. Configurable model failover helps reduce disruptions caused by model or service failures.

[Website & product preview](https://deepaa.dev/en-US) · [Installation & setup](https://deepaa.dev/en-US/docs) · [Changelog (Chinese)](https://github.com/AIAgentAndy/DeepAA/blob/main/CHANGELOG.md) · [中文文档](./README.md) · [MIT license](./LICENSE)

> 🔒 **This tool runs entirely on your machine and never uploads anything to the cloud — your data is known only to you. Install and use it with confidence!**

<p align="center">
  <img src="docs/screenshots/flow.gif" alt="DeepAA console walkthrough: unified providers → session tracing → peak/off-peak billing with formula → dashboard overview">
</p>
<p align="center"><sub>Console walkthrough: unified providers → session tracing → peak/off-peak billing with formula → dashboard overview</sub></p>

## Core Value

When you use multiple agents, models, and providers, you need to know how to manage access, what each task called, how much it consumed, and how its cost was calculated. DeepAA brings access configuration, call records, and cost analysis into one local workspace.

| Capability | What you get |
| --- | --- |
| **Unified provider and agent access** | Manage official and relay model services, models, and API keys centrally. Enable configuration sync to use compatible models from multiple providers in the same agent with less manual setup. |
| **Agent call tracing** | Follow call relationships across tasks, child threads, turns, and steps, with prompts, model outputs, tool interactions, token usage, and latency shown together. |
| **Context and capability evidence** | Inspect the tools, MCP tools, skills, and injected rules carried in a request and which of them each step actually used, along with estimated context composition, changes between steps, and compaction evidence. |
| **Agent capability inventory and cross-agent reuse** | Inventory each agent's local skills, MCP servers, plugins, rules, and system prompts, plus the tools observed in requests. Compare how the same skill differs across agents and sync it in one click. See declarations, calls, coverage, and execution time for each tool and skill, and trace them back to the conversation steps. |
| **Cost transparency for each request** | Break down input, cache read/write, and output charges. Inspect rates, multipliers, promotions, and calculation details; compare usage and costs by model, provider, agent, and time. |
| **Provider status and rule updates** | View balances and remaining plan quotas for supported providers, and learn about new models and changes to prices, plans, promotions, and capabilities in the published catalog. |
| **Model failover** | Configure an ordered chain of backup models. When the required conditions are met and no response content has been returned yet, switch to an available model to reduce coding disruptions from model or service failures. |

DeepAA includes integrations for **Codex, Claude Code, OpenCode, DeepSeek Harness, and ZCode**. You can also connect third-party tools and your own applications as **custom agents**. Choose which providers, models, and protocols each agent can use, then trace calls, token usage, and costs by session.

Custom agents need a configurable base URL, API key, and model ID. They must support OpenAI Responses, Chat Completions, or Anthropic Messages. They can use pay-as-you-go providers and plans with a provider API key. Subscription login passthrough is available only for compatible built-in agents.

For plans and subscriptions, the estimated cost of each request strictly follows the provider's credit conversion formula. If no explicit credit conversion formula is available, costs are estimated proportionally using usage over the plan's quota window. Supported relays can reconcile bills and apply adjustments. DeepAA itself is free; model services charge according to their providers' billing rules.

Observability and analytics data is kept strictly on your machine and never uploaded to any DeepAA cloud service.

## Screenshots

**Dashboard** — one-click agent launch, a unified view of provider balances and remaining plan quotas, and timely, accurate usage and cost analytics across multiple dimensions.

<p align="center">
  <a href="docs/screenshots/dashboard.png"><img src="docs/screenshots/dashboard-preview.png" alt="DeepAA dashboard" width="960"></a>
</p>
<p align="center"><sub>Click to view the full-size image</sub></p>

**Agent capabilities** — inventory each agent's local skills, MCP servers, tools, plugins, and rules, grouped by source; compare how a skill differs across agents and sync it; see usage and coverage based on call records.

<p align="center">
  <a href="docs/screenshots/agent-capabilities.png"><img src="docs/screenshots/agent-capabilities.png" width="960" alt="DeepAA agent capabilities"></a>
</p>
<p align="center"><sub>Click to view the full-size image</sub></p>

<table align="center">
  <tr>
    <td align="center" valign="top">
      <a href="docs/screenshots/sessions.png"><img src="docs/screenshots/sessions.png" width="340" alt="Session tracking"></a>
      <br><br><sub><b>Session tracking</b> · Session → Thread → Turn → Step</sub>
    </td>
    <td align="center" valign="top">
      <a href="docs/screenshots/token-pricing.png"><img src="docs/screenshots/token-pricing.png" width="340" alt="Token pricing"></a>
      <br><br><sub><b>Token pricing</b> · Costs for each request with step-by-step formulas</sub>
    </td>
    <td align="center" valign="top">
      <a href="docs/screenshots/proxy-management.png"><img src="docs/screenshots/proxy-management.png" width="340" alt="Provider management"></a>
      <br><br><sub><b>Provider management</b> · Targets, keys & models, agent access</sub>
    </td>
  </tr>
</table>

<p align="center"><sub>Click a thumbnail to view it full size</sub></p>

## Installation and Startup

Currently supported on **macOS and Windows**.

### One-line Installation (Recommended, No Repository Clone Required)

```bash
# macOS (Terminal)
curl -fsSL https://deepaa.dev/install.sh | bash
```

```powershell
# Windows (PowerShell)
irm https://deepaa.dev/install.ps1 | iex
```

The install scripts prepare Node.js as needed, automatically select the faster download channel between China's npmmirror and the official source, install DeepAA through npm, then start the services and open the console at `http://127.0.0.1:3210`.

### Install with npm

With Node.js 22.13+ already installed (23.x requires 23.4+), you can install directly; whether npm uses a China mirror or the official registry depends on your environment configuration:

```bash
npm install -g deepaa
```

Installation automatically starts DeepAA and opens the console (if it does not open, run `deepaa`).

### Install from Source

To run from source or contribute to development, you need Node.js 22.13+ (23.x requires 23.4+) and pnpm:

```bash
# 1. Clone the GitHub repository
git clone https://github.com/AIAgentAndy/DeepAA.git
cd DeepAA

# 2. Check dependencies and build the production version
pnpm build

# 3. Start DeepAA and open the console
pnpm start
```

Run `pnpm build` even on a fresh checkout. The full build checks runtime and development dependencies against the lockfile. It runs a frozen install only when needed and verifies the result before building. To install dependencies separately, run `pnpm install --frozen-lockfile`. Development, test, start and individual build commands do not run this check.

After a pnpm major version change, the build tries to reuse the previous version from the local Corepack cache to avoid clearing the dependency directory. If that version is unavailable, use the version shown in the error. The build does not start or restart services. Update running source installations during a maintenance window.

### Everyday Startup

If you installed with the one-line script or npm, search your computer for DeepAA to open the console (shortcut location: **Applications** on macOS or the **Start menu** on Windows). You can also use these commands:

```bash
deepaa          # Start services and open the console
deepaa status   # Check service status
deepaa stop     # Stop services

deepaa service install # Register system services: auto-start at login + crash recovery
```

For source installations, start with `pnpm start`. For auto-start at login and other startup options, see the [official documentation](https://deepaa.dev/en-US/docs).

## Connect an Agent and Trace Calls

Have your agent client ready, along with a provider API key or the corresponding subscription login.

### Configure a Provider

Open **Provider management** in the console. Select an official preset for providers such as DeepSeek or OpenAI. For a relay, choose a non-official preset and enter its upstream URL. Add models and a provider API key under **Keys and models**. For a supported subscription, follow the sign-in prompts.

### Connect a Built-in Agent

Select a preset under the provider's **Agent access** tab and confirm. Click the agent on the dashboard to choose a project directory, provider, model, and launch method. You can also start a configured client yourself.

### Connect a Custom Agent

1. In **Provider management**, choose **Connect agent** → **Add custom agent**. Enter a name and a permanent ID, then select the protocols your client uses.
2. Link one or more providers. For each provider, choose the allowed models and protocols, a default model, and a default provider key. Save the **DeepAA API Key** when it appears. It is shown only once and works across all providers you authorize for this agent.
3. Copy the base URL for your protocol, the full model ID, and the DeepAA API Key from **Connection settings** into your client. **Check connection** verifies local authentication and the list of authorized models. Sending a model request may incur provider charges.

Start the custom agent in your own client. To group requests in one session, reuse the same `X-DeepAA-Session-Id` header. Without a session identifier, each request appears separately. See the [custom agent guide and code examples (Chinese)](https://github.com/AIAgentAndy/DeepAA/blob/main/docs/自研Agent网关接入指南.md).

### Inspect Calls

Then start a normal conversation in your agent (select a DeepAA gateway model). DeepAA automatically records and analyzes calls within the connected scope. Open `http://127.0.0.1:3210` whenever you want to inspect them:

- **Dashboard**: view provider balances, remaining plan quotas, and usage and cost summaries.
- **Session tracking**: follow tasks and steps to inspect calls, context, and tool interactions.
- **Interaction content**: inspect prompts, model outputs, and tool results.
- **Token pricing**: inspect token usage, costs, and calculation details for each request.
- **Agent capabilities**: inventory each agent's skills, MCP servers, tools, and rules; compare and sync skills; view usage analysis, call tracing, and mechanism profiles.

### Read local files in assistant replies

Expand an assistant reply in **Interaction content** and follow a local Markdown link to open it in a new tab. Inline, full-screen and document views share table formatting, syntax highlighting and Mermaid diagrams. No extension is required. Relative links resolve from the current document. Previews show the current file on disk. DeepAA does not archive linked files.

Open a file once or use the system picker to allow a project folder and its subfolders. Manage or revoke access in the folder permissions dialog. Authorized PNG, JPEG and WebP images load on demand and can be enlarged. External images appear as links. The document limit is 1 MiB, with a plain-text fallback above 200,000 characters. The image limits are 8 MiB and 16 megapixels. Reopen the original step after a reference expires or the service restarts.

## More Documentation

For detailed agent setup, billing rules, failover, data management, runtime configuration, and troubleshooting, see the [official documentation](https://deepaa.dev/en-US/docs).

## Community and Feedback

[Report issues or share suggestions](https://github.com/AIAgentAndy/DeepAA/issues), or scan the QR code to follow our WeChat Official Account and send us a message:

<p align="center">
  <img src="docs/screenshots/mp.jpg" width="200" alt="DeepAA WeChat Official Account QR code">
</p>
<p align="center"><sub>Scan to follow the DeepAA WeChat Official Account</sub></p>

## ⭐ Star This Project

If DeepAA helps you, please consider giving it a free Star — **your Stars are what keep me motivated to maintain and update this project 🙏**

<p align="center">
  <a href="https://github.com/AIAgentAndy/DeepAA" title="Star this project">
    <img src="https://img.shields.io/github/stars/AIAgentAndy/DeepAA?style=for-the-badge&logo=github" alt="GitHub Stars">
  </a>
</p>

## Author

Created and maintained by AIAgentAndy.

Contact: AIAgentAndy001@gmail.com

## License

[MIT](./LICENSE)
