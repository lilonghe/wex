"use strict";

const http = require("node:http");
const { collectTools, defaultDeps } = require("./cli");

function sendHtml(response, html) {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(html);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function countSection(list) {
  return Array.isArray(list) ? list.length : 0;
}

function formatCompactNumber(value) {
  const number = Number(value) || 0;
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: number >= 1000000 ? 1 : 0,
  }).format(number);
}

function formatDateTime(value) {
  const date = new Date(Number(value) || 0);
  if (Number.isNaN(date.getTime()) || date.getTime() <= 0) {
    return "unknown time";
  }

  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatToolVersion(version) {
  if (!version) {
    return "unknown version";
  }

  const matched = String(version).match(/(\d+\.\d+\.\d+(?:[-+._a-zA-Z0-9]*)?)/);
  if (matched) {
    return `v${matched[1]}`;
  }

  return String(version).trim();
}

function toolTotals(tool) {
  return {
    mcp: countSection(tool.global.mcp_servers),
    skills: countSection(tool.global.skills),
    usage: tool.usage ? 1 : 0,
  };
}

function summaryStats(data) {
  const totals = data.tools.reduce((acc, tool) => {
    const counts = toolTotals(tool);
    acc.tools += 1;
    acc.mcp += counts.mcp;
    acc.skills += counts.skills;
    return acc;
  }, { tools: 0, mcp: 0, skills: 0 });

  return [
    ["Tools", totals.tools],
    ["MCP Servers", totals.mcp],
    ["Skills", totals.skills],
  ];
}

function renderStatsHtml(data) {
  return summaryStats(data).map(([label, value]) => `
        <article class="stat">
          <p class="stat-label">${escapeHtml(label)}</p>
          <p class="stat-value">${escapeHtml(value)}</p>
        </article>
      `).join("");
}

function usageValue(tool, key) {
  if (!tool.usage) {
    return "N/A";
  }
  if (key === "total") {
    return formatCompactNumber(tool.usage.total_tokens || 0);
  }
  return formatCompactNumber(tool.usage.ranges?.[key]?.total_tokens || 0);
}

function renderUsagePanelHtml(data) {
  const trackedTools = data.tools.filter((tool) => tool.usage);

  return `
        <div class="usage-panel-head">
          <h2 class="usage-panel-title">Token Usage</h2>
          <p class="usage-panel-meta">tracked tools: ${trackedTools.length}</p>
        </div>
        ${trackedTools.length ? `
          <div class="usage-list">
            ${trackedTools.map((tool) => `
              <div class="usage-item">
                <div class="usage-item-name">${escapeHtml(tool.display_name)}</div>
                <div class="usage-item-values">
                  <div class="usage-metric">
                    <span class="usage-metric-label">1D</span>
                    <span class="usage-metric-value">${escapeHtml(usageValue(tool, "1d"))}</span>
                  </div>
                  <div class="usage-metric">
                    <span class="usage-metric-label">7D</span>
                    <span class="usage-metric-value">${escapeHtml(usageValue(tool, "7d"))}</span>
                  </div>
                  <div class="usage-metric">
                    <span class="usage-metric-label">30D</span>
                    <span class="usage-metric-value">${escapeHtml(usageValue(tool, "30d"))}</span>
                  </div>
                  <div class="usage-metric">
                    <span class="usage-metric-label">TOTAL</span>
                    <span class="usage-metric-value">${escapeHtml(usageValue(tool, "total"))}</span>
                  </div>
                </div>
              </div>
            `).join("")}
          </div>
        ` : '<div class="empty">没有找到可用的 token usage 数据。</div>'}
      `;
}

function renderMcpEntryHtml(entry) {
  const location = entry.url || [entry.command, ...(entry.args || [])].filter(Boolean).join(" ") || "unknown";
  const tags = [];
  tags.push(`type: ${escapeHtml(entry.type || (entry.url ? "http" : "stdio"))}`);
  tags.push(`source: ${escapeHtml(entry.source)}`);
  if (entry.env) {
    tags.push(`env: ${Object.keys(entry.env).length}`);
  }
  if (entry.headers) {
    tags.push(`headers: ${Object.keys(entry.headers).length}`);
  }

  return `
          <li class="entry">
            <strong>${escapeHtml(entry.name)}</strong>
            <p class="entry-meta">${escapeHtml(location)}</p>
            <div class="kv">${tags.map((tag) => `<span class="tag">${tag}</span>`).join("")}</div>
          </li>
        `;
}

function renderNamedEntryHtml(entry) {
  return `
          <li class="entry">
            <strong>${escapeHtml(entry.name)}</strong>
            <p class="entry-meta">${escapeHtml(entry.path)}</p>
          </li>
        `;
}

function renderSkillEntryHtml(entry) {
  const content = typeof entry.content === "string" ? entry.content : "";
  return `
          <li
            class="entry skill-entry"
            tabindex="0"
            role="button"
            data-skill-name="${escapeHtml(entry.name)}"
            data-skill-path="${escapeHtml(entry.path)}"
            data-skill-content="${escapeHtml(content)}"
          >
            <strong>${escapeHtml(entry.name)}</strong>
            <p class="entry-meta">${escapeHtml(entry.path)}</p>
          </li>
        `;
}

function renderRecentChatEntryHtml(entry) {
  const tags = [];
  if (entry.location_label) {
    tags.push(entry.location_label);
  }
  if (entry.tokens_used) {
    tags.push(`${formatCompactNumber(entry.tokens_used)} tokens`);
  }
  if (entry.message_count) {
    tags.push(`${entry.message_count} msgs`);
  }
  if (entry.git_branch) {
    tags.push(entry.git_branch);
  }

  return `
          <li class="entry">
            <strong>${escapeHtml(entry.title)}</strong>
            <p class="entry-meta">${escapeHtml(entry.location_path || "unknown")}</p>
            <div class="kv">
              <span class="tag">${escapeHtml(formatDateTime(entry.updated_at))}</span>
              ${tags.map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`).join("")}
            </div>
          </li>
        `;
}

function renderBlockHtml(title, entries, renderer) {
  return `
          <section class="block">
            <div class="block-title">
              <span>${escapeHtml(title)}</span>
              <span class="count">${entries.length}</span>
            </div>
            <div class="block-body">
              ${entries.length ? `<ul class="entries">${entries.map(renderer).join("")}</ul>` : '<div class="entry"><strong>none</strong><p class="entry-meta">当前范围下没有内容</p></div>'}
            </div>
          </section>
        `;
}

function renderToolsHtml(data) {
  if (!data.tools.length) {
    return '<article class="empty">没有发现支持的 AI CLI。当前只支持 codex 和 claude。</article>';
  }

  return data.tools.map((tool) => {
    const counts = toolTotals(tool);
    return `
          <article class="panel tool-card">
            <div class="tool-top">
              <div>
                <h2 class="tool-title">${escapeHtml(tool.display_name)}</h2>
                <p class="tool-subtitle">${escapeHtml(tool.name)} · ${escapeHtml(formatToolVersion(tool.version))}</p>
              </div>
              <span class="pill ${tool.installed ? "" : "dim"}">${tool.installed ? "installed" : "config-only"}</span>
            </div>
            <div class="tool-stats">
              <div class="mini">mcp: ${counts.mcp}</div>
              <div class="mini">skills: ${counts.skills}</div>
              <div class="mini">recent chats: ${(tool.recent_chats || []).length}</div>
            </div>
            <div class="block-grid">
              ${renderBlockHtml("MCP Servers", tool.global.mcp_servers || [], renderMcpEntryHtml)}
              ${renderBlockHtml("Skills", tool.global.skills || [], renderSkillEntryHtml)}
              ${renderBlockHtml("Recent Chats", tool.recent_chats || [], renderRecentChatEntryHtml)}
            </div>
          </article>
        `;
  }).join("");
}

function pageHtml(data) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Wex</title>
    <style>
      :root {
        --bg: #f3ede2;
        --ink: #16231f;
        --muted: #627168;
        --card: rgba(255, 251, 245, 0.84);
        --accent: #0f766e;
        --accent-soft: rgba(15, 118, 110, 0.1);
        --danger: #9f1239;
        --shadow: 0 16px 40px rgba(33, 36, 32, 0.08);
        --line: rgba(22, 35, 31, 0.1);
        --radius: 18px;
      }

      * {
        box-sizing: border-box;
      }

      body {
        margin: 0;
        font-family: "Avenir Next", "Segoe UI", sans-serif;
        color: var(--ink);
        background:
          radial-gradient(circle at top left, rgba(15, 118, 110, 0.12), transparent 30%),
          radial-gradient(circle at top right, rgba(194, 65, 12, 0.08), transparent 24%),
          linear-gradient(180deg, #faf5ea 0%, var(--bg) 100%);
        min-height: 100vh;
      }

      .shell {
        max-width: 1160px;
        margin: 0 auto;
        padding: 16px 16px 28px;
      }

      .panel {
        background: var(--card);
        border: 1px solid var(--line);
        border-radius: var(--radius);
        box-shadow: var(--shadow);
        backdrop-filter: blur(10px);
      }

      .topbar {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 12px;
        align-items: center;
        padding: 14px 16px;
      }

      .eyebrow {
        margin: 0;
        font-size: 0.72rem;
        letter-spacing: 0.14em;
        text-transform: uppercase;
        color: var(--accent);
      }

      .title-row {
        margin-top: 6px;
        display: flex;
        align-items: center;
      }

      h1 {
        margin: 0;
        font-size: 1.3rem;
        line-height: 1.05;
        font-weight: 700;
        letter-spacing: -0.03em;
      }

      .lead {
        margin: 8px 0 0;
        font-size: 0.9rem;
        line-height: 1.45;
        color: var(--muted);
      }

      input, button {
        border-radius: 12px;
        border: 1px solid var(--line);
        font: inherit;
      }

      button {
        height: 38px;
        padding: 0 14px;
        cursor: pointer;
        transition: transform 140ms ease, background 140ms ease, color 140ms ease;
        font-size: 0.9rem;
      }

      button.primary {
        background: var(--ink);
        color: #fff9f0;
      }

      button:hover {
        transform: translateY(-1px);
      }

      .stats {
        grid-column: 1 / -1;
        margin-top: 0;
        padding-top: 8px;
        border-top: 1px solid var(--line);
        display: flex;
        align-items: center;
        gap: 0;
      }

      .stat {
        display: flex;
        align-items: baseline;
        gap: 8px;
        padding: 0 14px;
        min-width: 0;
      }

      .stat + .stat {
        border-left: 1px solid var(--line);
      }

      .stat-label {
        margin: 0;
        color: rgba(98, 113, 104, 0.82);
        font-size: 0.68rem;
        line-height: 1.15;
        text-transform: uppercase;
        letter-spacing: 0.08em;
      }

      .stat-value {
        margin: 0;
        color: rgba(22, 35, 31, 0.66);
        font-size: 0.84rem;
        line-height: 1.1;
        font-weight: 600;
        letter-spacing: -0.01em;
      }

      .tools {
        margin-top: 10px;
        display: grid;
        gap: 10px;
      }

      .usage-panel {
        margin-top: 10px;
        padding: 12px 14px;
      }

      .usage-panel-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 8px;
      }

      .usage-panel-title {
        margin: 0;
        font-size: 0.95rem;
        line-height: 1.1;
      }

      .usage-panel-meta {
        margin: 0;
        color: var(--muted);
        font-size: 0.76rem;
        text-transform: uppercase;
        letter-spacing: 0.08em;
      }

      .usage-list {
        display: grid;
        gap: 6px;
      }

      .usage-item {
        display: grid;
        grid-template-columns: minmax(0, 180px) 1fr;
        gap: 10px;
        align-items: center;
        padding: 7px 8px;
        border-radius: 10px;
        background: rgba(15, 118, 110, 0.04);
      }

      .usage-item-name {
        font-size: 0.84rem;
        font-weight: 600;
        align-self: center;
      }

      .usage-item-values {
        justify-self: end;
        display: grid;
        grid-template-columns: repeat(4, minmax(56px, auto));
        gap: 10px;
        align-items: start;
      }

      .usage-metric {
        text-align: right;
      }

      .usage-metric-label {
        display: block;
        color: var(--muted);
        font-size: 0.68rem;
        line-height: 1.1;
        text-transform: uppercase;
        letter-spacing: 0.08em;
      }

      .usage-metric-value {
        display: block;
        margin-top: 4px;
        color: rgba(22, 35, 31, 0.78);
        font-size: 0.82rem;
        line-height: 1.1;
        font-weight: 700;
      }

      .tool-card {
        padding: 12px 14px 14px;
      }

      .tool-top {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 10px;
        align-items: center;
      }

      .tool-title {
        margin: 0;
        font-size: 1rem;
        line-height: 1.15;
      }

      .tool-subtitle {
        margin: 4px 0 0;
        color: var(--muted);
        font-size: 0.82rem;
      }

      .tool-stats {
        margin-top: 10px;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 6px;
      }

      .mini {
        padding: 6px 8px;
        border-radius: 12px;
        background: rgba(21, 33, 29, 0.05);
        font-size: 0.78rem;
      }

      .block-grid {
        margin-top: 10px;
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 8px;
      }

      .block {
        display: flex;
        flex-direction: column;
        padding: 10px;
        max-height: 360px;
        border-radius: 14px;
        background: rgba(255, 255, 255, 0.38);
        border: 1px solid var(--line);
        overflow: hidden;
      }

      .block-title {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin: 0 0 8px;
        font-size: 0.74rem;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--muted);
      }

      .count {
        color: var(--ink);
        font-size: 0.95rem;
        font-weight: 700;
      }

      .block-body {
        min-height: 0;
        overflow: auto;
        padding-right: 2px;
      }

      ul.entries {
        list-style: none;
        padding: 0;
        margin: 0;
        display: grid;
        gap: 6px;
      }

      .entry {
        padding: 8px 9px;
        border-radius: 11px;
        background: rgba(15, 118, 110, 0.05);
        border: 1px solid rgba(15, 118, 110, 0.1);
      }

      .skill-entry {
        cursor: pointer;
      }

      .skill-entry:hover {
        background: rgba(15, 118, 110, 0.1);
      }

      .skill-entry:focus-visible {
        outline: 2px solid rgba(15, 118, 110, 0.42);
        outline-offset: 2px;
      }

      .entry strong {
        display: block;
        font-size: 0.86rem;
        line-height: 1.25;
      }

      .entry-meta {
        margin: 3px 0 0;
        color: var(--muted);
        font-size: 0.77rem;
        line-height: 1.35;
        word-break: break-word;
      }

      .kv {
        margin-top: 5px;
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
      }

      .tag {
        padding: 2px 7px;
        border-radius: 999px;
        font-size: 0.72rem;
        background: rgba(22, 35, 31, 0.06);
      }

      .empty,
      .error {
        margin-top: 10px;
        padding: 14px;
        border-radius: 14px;
        border: 1px dashed var(--line);
        background: rgba(255, 250, 241, 0.7);
        color: var(--muted);
        font-size: 0.88rem;
      }

      .error {
        border-color: rgba(159, 18, 57, 0.24);
        color: var(--danger);
      }

      .loading {
        opacity: 0.72;
      }

      .modal-backdrop {
        position: fixed;
        inset: 0;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background: rgba(15, 23, 42, 0.36);
        backdrop-filter: blur(6px);
        z-index: 30;
      }

      .modal-backdrop.open {
        display: flex;
      }

      .modal-card {
        width: min(860px, 100%);
        max-height: min(78vh, 760px);
        overflow: hidden;
        padding: 14px;
      }

      .modal-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
      }

      .modal-title {
        margin: 0;
        font-size: 1rem;
        line-height: 1.15;
      }

      .modal-path {
        margin: 5px 0 0;
        color: var(--muted);
        font-size: 0.78rem;
        line-height: 1.4;
        word-break: break-word;
      }

      .modal-close {
        flex: 0 0 auto;
        background: rgba(22, 35, 31, 0.06);
        color: var(--ink);
      }

      .modal-body {
        margin-top: 12px;
        padding: 12px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: rgba(255, 255, 255, 0.62);
        max-height: calc(min(78vh, 760px) - 92px);
        overflow: auto;
      }

      .modal-body pre {
        margin: 0;
        white-space: pre-wrap;
        word-break: break-word;
        font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
        color: rgba(22, 35, 31, 0.9);
      }

      @media (max-width: 960px) {
        .topbar,
        .tool-stats,
        .block-grid {
          grid-template-columns: 1fr;
        }

        .stats {
          display: grid;
          grid-template-columns: 1fr;
          gap: 6px;
        }

        .stat {
          padding: 0;
        }

        .stat + .stat {
          border-left: 0;
          padding-top: 6px;
          border-top: 1px solid var(--line);
        }

        .usage-item {
          grid-template-columns: 1fr;
        }

        .usage-item-values {
          grid-template-columns: repeat(2, minmax(0, 1fr));
          justify-self: start;
        }

        .usage-metric {
          text-align: left;
        }
      }
    </style>
  </head>
  <body>
    <main class="shell">
      <section class="panel topbar">
        <div>
          <div class="title-row">
            <h1>Wex</h1>
          </div>
          <p class="lead">查看本机 AI CLI 的 MCP、skills。</p>
        </div>
        <button class="primary" id="refresh-button" type="button">刷新</button>
        <section class="stats" id="stats">${renderStatsHtml(data)}</section>
      </section>

      <section class="panel usage-panel" id="usage-panel">${renderUsagePanelHtml(data)}</section>
      <section id="feedback"></section>
      <section class="tools" id="tools">${renderToolsHtml(data)}</section>
    </main>

    <div class="modal-backdrop" id="skill-modal" hidden>
      <section class="panel modal-card" role="dialog" aria-modal="true" aria-labelledby="skill-modal-title">
        <div class="modal-head">
          <div>
            <h2 class="modal-title" id="skill-modal-title">Skill</h2>
            <p class="modal-path" id="skill-modal-path"></p>
          </div>
          <button class="modal-close" id="skill-modal-close" type="button">关闭</button>
        </div>
        <div class="modal-body">
          <pre id="skill-modal-content"></pre>
        </div>
      </section>
    </div>

    <script>
      const initialData = ${JSON.stringify(data)};
      const statsNode = document.getElementById("stats");
      const usagePanelNode = document.getElementById("usage-panel");
      const toolsNode = document.getElementById("tools");
      const feedbackNode = document.getElementById("feedback");
      const refreshButtonNode = document.getElementById("refresh-button");
      const skillModalNode = document.getElementById("skill-modal");
      const skillModalTitleNode = document.getElementById("skill-modal-title");
      const skillModalPathNode = document.getElementById("skill-modal-path");
      const skillModalContentNode = document.getElementById("skill-modal-content");
      const skillModalCloseNode = document.getElementById("skill-modal-close");

      function escapeHtml(value) {
        return String(value)
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll('"', "&quot;")
          .replaceAll("'", "&#39;");
      }

      function countSection(list) {
        return Array.isArray(list) ? list.length : 0;
      }

      function formatCompactNumber(value) {
        const number = Number(value) || 0;
        return new Intl.NumberFormat("en-US", {
          notation: "compact",
          maximumFractionDigits: number >= 1000000 ? 1 : 0,
        }).format(number);
      }

      function formatDateTime(value) {
        const date = new Date(Number(value) || 0);
        if (Number.isNaN(date.getTime()) || date.getTime() <= 0) {
          return "unknown time";
        }

        return new Intl.DateTimeFormat("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(date);
      }

      function formatToolVersion(version) {
        if (!version) {
          return "unknown version";
        }

        const matched = String(version).match(/(\\d+\\.\\d+\\.\\d+(?:[-+._a-zA-Z0-9]*)?)/);
        if (matched) {
          return \`v\${matched[1]}\`;
        }

        return String(version).trim();
      }

      function toolTotals(tool) {
        return {
          mcp: countSection(tool.global.mcp_servers),
          skills: countSection(tool.global.skills),
          usage: tool.usage ? 1 : 0,
        };
      }

      function summaryStats(data) {
        const totals = data.tools.reduce((acc, tool) => {
          const counts = toolTotals(tool);
          acc.tools += 1;
          acc.mcp += counts.mcp;
          acc.skills += counts.skills;
          return acc;
        }, { tools: 0, mcp: 0, skills: 0 });

        return [
          ["Tools", totals.tools],
          ["MCP Servers", totals.mcp],
          ["Skills", totals.skills],
        ];
      }

      function renderStats(data) {
        statsNode.innerHTML = summaryStats(data).map(([label, value]) => \`
          <article class="stat">
            <p class="stat-label">\${label}</p>
            <p class="stat-value">\${value}</p>
          </article>
        \`).join("");
      }

      function usageValue(tool, key) {
        if (!tool.usage) {
          return "N/A";
        }
        if (key === "total") {
          return formatCompactNumber(tool.usage.total_tokens || 0);
        }
        return formatCompactNumber(tool.usage.ranges?.[key]?.total_tokens || 0);
      }

      function renderUsagePanel(data) {
        const trackedTools = data.tools.filter((tool) => tool.usage);

        usagePanelNode.innerHTML = \`
          <div class="usage-panel-head">
            <h2 class="usage-panel-title">Token Usage</h2>
          </div>
          \${trackedTools.length ? \`
            <div class="usage-list">
              \${trackedTools.map((tool) => \`
                <div class="usage-item">
                  <div class="usage-item-name">\${escapeHtml(tool.display_name)}</div>
                  <div class="usage-item-values">
                    <div class="usage-metric">
                      <span class="usage-metric-label">1D</span>
                      <span class="usage-metric-value">\${usageValue(tool, "1d")}</span>
                    </div>
                    <div class="usage-metric">
                      <span class="usage-metric-label">7D</span>
                      <span class="usage-metric-value">\${usageValue(tool, "7d")}</span>
                    </div>
                    <div class="usage-metric">
                      <span class="usage-metric-label">30D</span>
                      <span class="usage-metric-value">\${usageValue(tool, "30d")}</span>
                    </div>
                    <div class="usage-metric">
                      <span class="usage-metric-label">TOTAL</span>
                      <span class="usage-metric-value">\${usageValue(tool, "total")}</span>
                    </div>
                  </div>
                </div>
              \`).join("")}
            </div>
          \` : '<div class="empty">没有找到可用的 token usage 数据。</div>'}
        \`;
      }

      function renderMcpEntry(entry) {
        const location = entry.url || [entry.command, ...(entry.args || [])].filter(Boolean).join(" ") || "unknown";
        const tags = [];
        tags.push(\`type: \${escapeHtml(entry.type || (entry.url ? "http" : "stdio"))}\`);
        tags.push(\`source: \${escapeHtml(entry.source)}\`);
        if (entry.env) {
          tags.push(\`env: \${Object.keys(entry.env).length}\`);
        }
        if (entry.headers) {
          tags.push(\`headers: \${Object.keys(entry.headers).length}\`);
        }

        return \`
          <li class="entry">
            <strong>\${escapeHtml(entry.name)}</strong>
            <p class="entry-meta">\${escapeHtml(location)}</p>
            <div class="kv">\${tags.map((tag) => \`<span class="tag">\${tag}</span>\`).join("")}</div>
          </li>
        \`;
      }

      function renderNamedEntry(entry) {
        return \`
          <li class="entry">
            <strong>\${escapeHtml(entry.name)}</strong>
            <p class="entry-meta">\${escapeHtml(entry.path)}</p>
          </li>
        \`;
      }

      function renderSkillEntry(entry) {
        const content = typeof entry.content === "string" ? entry.content : "";
        return \`
          <li
            class="entry skill-entry"
            tabindex="0"
            role="button"
            data-skill-name="\${escapeHtml(entry.name)}"
            data-skill-path="\${escapeHtml(entry.path)}"
            data-skill-content="\${escapeHtml(content)}"
          >
            <strong>\${escapeHtml(entry.name)}</strong>
            <p class="entry-meta">\${escapeHtml(entry.path)}</p>
          </li>
        \`;
      }

      function renderRecentChatEntry(entry) {
        const tags = [];
        if (entry.location_label) {
          tags.push(entry.location_label);
        }
        if (entry.tokens_used) {
          tags.push(\`\${formatCompactNumber(entry.tokens_used)} tokens\`);
        }
        if (entry.message_count) {
          tags.push(\`\${entry.message_count} msgs\`);
        }
        if (entry.git_branch) {
          tags.push(entry.git_branch);
        }

        return \`
          <li class="entry">
            <strong>\${escapeHtml(entry.title)}</strong>
            <p class="entry-meta">\${escapeHtml(entry.location_path || "unknown")}</p>
            <div class="kv">
              <span class="tag">\${escapeHtml(formatDateTime(entry.updated_at))}</span>
              \${tags.map((tag) => \`<span class="tag">\${escapeHtml(tag)}</span>\`).join("")}
            </div>
          </li>
        \`;
      }

      function renderBlock(title, entries, renderer) {
        return \`
          <section class="block">
            <div class="block-title">
              <span>\${title}</span>
              <span class="count">\${entries.length}</span>
            </div>
            <div class="block-body">
              \${entries.length ? \`<ul class="entries">\${entries.map(renderer).join("")}</ul>\` : '<div class="entry"><strong>none</strong><p class="entry-meta">当前范围下没有内容</p></div>'}
            </div>
          </section>
        \`;
      }

      function renderTools(data) {
        if (!data.tools.length) {
          toolsNode.innerHTML = '<article class="empty">没有发现支持的 AI CLI。当前只支持 codex 和 claude。</article>';
          return;
        }

        toolsNode.innerHTML = data.tools.map((tool) => {
          const counts = toolTotals(tool);
          return \`
            <article class="panel tool-card">
              <div class="tool-top">
                <div>
                  <h2 class="tool-title">\${escapeHtml(tool.display_name)}</h2>
                  <p class="tool-subtitle">\${escapeHtml(tool.name)} · \${escapeHtml(formatToolVersion(tool.version))}</p>
                </div>
              </div>
              <div class="block-grid">
                \${renderBlock("MCP Servers", tool.global.mcp_servers || [], renderMcpEntry)}
                \${renderBlock("Skills", tool.global.skills || [], renderSkillEntry)}
                \${renderBlock("Recent Chats", tool.recent_chats || [], renderRecentChatEntry)}
              </div>
            </article>
          \`;
        }).join("");
      }

      function openSkillModal(name, path, content) {
        skillModalTitleNode.textContent = name || "Skill";
        skillModalPathNode.textContent = path || "";
        skillModalContentNode.textContent = content || "没有读取到 skill 内容。";
        skillModalNode.hidden = false;
        skillModalNode.classList.add("open");
      }

      function closeSkillModal() {
        skillModalNode.hidden = true;
        skillModalNode.classList.remove("open");
      }

      function setFeedback(message, isError) {
        if (!message) {
          feedbackNode.innerHTML = "";
          return;
        }
        feedbackNode.innerHTML = \`<div class="\${isError ? "error" : "empty"}">\${escapeHtml(message)}</div>\`;
      }

      refreshButtonNode.addEventListener("click", () => {
        window.location.reload();
      });

      skillModalCloseNode.addEventListener("click", () => {
        closeSkillModal();
      });

      skillModalNode.addEventListener("click", (event) => {
        if (event.target === skillModalNode) {
          closeSkillModal();
        }
      });

      document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && !skillModalNode.hidden) {
          closeSkillModal();
        }
      });

      toolsNode.addEventListener("click", (event) => {
        const skillEntryNode = event.target.closest(".skill-entry");
        if (!skillEntryNode) {
          return;
        }

        openSkillModal(
          skillEntryNode.dataset.skillName,
          skillEntryNode.dataset.skillPath,
          skillEntryNode.dataset.skillContent,
        );
      });

      toolsNode.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") {
          return;
        }

        const skillEntryNode = event.target.closest(".skill-entry");
        if (!skillEntryNode) {
          return;
        }

        event.preventDefault();
        openSkillModal(
          skillEntryNode.dataset.skillName,
          skillEntryNode.dataset.skillPath,
          skillEntryNode.dataset.skillContent,
        );
      });

      document.body.classList.add("loading");
      try {
        setFeedback("", false);
        renderStats(initialData);
        renderUsagePanel(initialData);
        renderTools(initialData);
      } catch (error) {
        renderStats({ tools: [] });
        usagePanelNode.innerHTML = "";
        toolsNode.innerHTML = "";
        setFeedback(error.message || "加载失败", true);
      } finally {
        document.body.classList.remove("loading");
      }
    </script>
  </body>
</html>`;
}

function createAppHandler(options = {}) {
  const deps = options.deps || defaultDeps();
  const skillScope = options.skillScope || "custom";

  return (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      sendHtml(response, pageHtml(collectTools(deps, { skillScope })));
      return;
    }
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
  };
}

function createAppServer(options = {}) {
  return http.createServer(createAppHandler(options));
}

function startServer(options = {}) {
  const host = options.host || "127.0.0.1";
  const port = Number(options.port || 3210);
  const server = createAppServer(options);

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve({
        host,
        port,
        server,
        url: `http://${host}:${port}`,
      });
    });
  });
}

module.exports = {
  createAppHandler,
  createAppServer,
  pageHtml,
  startServer,
};
