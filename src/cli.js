"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

function readJson(filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return {};
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return {};
  }
}

function readText(filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return null;
  }

  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function commandVersion(executable) {
  try {
    const completed = spawnSync(executable, ["--version"], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const output = (completed.stdout || completed.stderr || "").trim();
    return output || null;
  } catch {
    return null;
  }
}

function maskSecret(value) {
  if (typeof value !== "string") {
    return value;
  }
  if (value.length <= 8) {
    return "***";
  }
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function maskMapping(values) {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, maskSecret(value)]),
  );
}

function normalizeMcpServer(name, config, source) {
  const item = {
    name,
    type: config.type,
    command: config.command,
    args: Array.isArray(config.args) ? config.args : [],
    url: config.url,
    source,
  };

  if (config.env && typeof config.env === "object" && !Array.isArray(config.env)) {
    item.env = maskMapping(config.env);
  }
  if (config.headers && typeof config.headers === "object" && !Array.isArray(config.headers)) {
    item.headers = maskMapping(config.headers);
  }

  return item;
}

function walkFiles(root, matcher, entries = []) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return entries;
  }

  const dirents = fs.readdirSync(root, { withFileTypes: true });
  for (const dirent of dirents.sort((a, b) => a.name.localeCompare(b.name))) {
    const nextPath = path.join(root, dirent.name);
    if (dirent.isDirectory()) {
      walkFiles(nextPath, matcher, entries);
      continue;
    }
    if (matcher(nextPath)) {
      entries.push(nextPath);
    }
  }

  return entries;
}

function skillEntries(root) {
  return walkFiles(root, (filePath) => path.basename(filePath) === "SKILL.md").map((skillPath) => {
    const name = path.posix.dirname(path.relative(root, skillPath).split(path.sep).join(path.posix.sep));
    return {
      name,
      path: skillPath,
      content: readText(skillPath),
      scope: name === ".system" || name.startsWith(".system/") ? "system" : "custom",
    };
  });
}

function displayPathLabel(targetPath) {
  if (!targetPath || typeof targetPath !== "string") {
    return "unknown";
  }

  const normalized = targetPath.replace(/[\\/]+$/, "");
  return path.basename(normalized) || normalized;
}

function normalizeSkillScope(value) {
  return value === "all" || value === "system" ? value : "custom";
}

function resolveSkillScope(args = {}) {
  if (args.onlySystemSkills) {
    return "system";
  }
  if (args.includeSystemSkills) {
    return "all";
  }
  return normalizeSkillScope(args.skillScope);
}

function filterSkills(skills, skillScope) {
  const normalizedScope = normalizeSkillScope(skillScope);
  if (normalizedScope === "all") {
    return skills;
  }

  return skills.filter((entry) => (entry.scope || "custom") === normalizedScope);
}

function slashCommandEntries(root) {
  return walkFiles(root, (filePath) => path.extname(filePath) === ".md").map((commandPath) => {
    const relativePath = path.relative(root, commandPath).split(path.sep).join(path.posix.sep);
    const parsed = path.posix.parse(relativePath);
    const name = parsed.dir ? `${parsed.dir}/${parsed.name}` : parsed.name;
    return {
      name,
      path: commandPath,
    };
  });
}

function parseSimpleTomlValue(raw) {
  const value = raw.trim();
  if (!value) {
    return null;
  }
  if (value === "true" || value === "false") {
    return value === "true";
  }
  if (value.startsWith("[") && value.endsWith("]")) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1);
  }
  return value;
}

function parseCodexMcpServers(configPath) {
  if (!fs.existsSync(configPath) || !fs.statSync(configPath).isFile()) {
    return [];
  }

  const lines = fs.readFileSync(configPath, "utf8").split(/\r?\n/);
  const servers = new Map();
  let currentName = null;

  for (const line of lines) {
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#")) {
      continue;
    }

    if (stripped.startsWith("[") && stripped.endsWith("]")) {
      const section = stripped.slice(1, -1);
      if (section.startsWith("mcp_servers.")) {
        const remainder = section.slice("mcp_servers.".length);
        if (remainder && !remainder.includes(".")) {
          currentName = remainder;
          if (!servers.has(currentName)) {
            servers.set(currentName, {});
          }
        } else {
          currentName = null;
        }
      } else {
        currentName = null;
      }
      continue;
    }

    if (!currentName || !stripped.includes("=")) {
      continue;
    }

    const index = stripped.indexOf("=");
    const key = stripped.slice(0, index).trim();
    const rawValue = stripped.slice(index + 1);
    servers.get(currentName)[key] = parseSimpleTomlValue(rawValue);
  }

  return [...servers.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, config]) => normalizeMcpServer(name, config, configPath));
}

function parseClaudeMcpConfig(configPath) {
  const data = readJson(configPath);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return [];
  }

  let servers;
  if (data.mcpServers && typeof data.mcpServers === "object" && !Array.isArray(data.mcpServers)) {
    servers = data.mcpServers;
  } else if (!Object.prototype.hasOwnProperty.call(data, "projects")) {
    servers = data;
  } else {
    return [];
  }

  return Object.entries(servers)
    .filter(([, config]) => config && typeof config === "object" && !Array.isArray(config))
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, config]) => normalizeMcpServer(name, config, configPath));
}

function sumNumbers(values) {
  return values.reduce((total, value) => total + (Number.isFinite(value) ? value : 0), 0);
}

function parseNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatLocalDate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildRecentDateSet(days, nowMs) {
  const dates = new Set();
  const current = new Date(nowMs);
  current.setHours(0, 0, 0, 0);

  for (let index = 0; index < days; index += 1) {
    const next = new Date(current);
    next.setDate(current.getDate() - index);
    dates.add(formatLocalDate(next));
  }

  return dates;
}

function usageRangesFromTotals(totalByDay, nowMs) {
  const definitions = [
    ["1d", 1],
    ["7d", 7],
    ["30d", 30],
  ];

  return Object.fromEntries(definitions.map(([key, days]) => {
    const dateSet = buildRecentDateSet(days, nowMs);
    const total = Object.entries(totalByDay).reduce((sum, [date, value]) => (
      dateSet.has(date) ? sum + parseNumber(value) : sum
    ), 0);
    return [key, { total_tokens: total }];
  }));
}

function collectClaudeUsage(home, deps) {
  const statsPath = path.join(home, ".claude", "stats-cache.json");
  const stats = readJson(statsPath);
  if (!stats || typeof stats !== "object" || Array.isArray(stats)) {
    return null;
  }

  const modelUsage = stats.modelUsage;
  if (!modelUsage || typeof modelUsage !== "object" || Array.isArray(modelUsage)) {
    return null;
  }

  const models = Object.entries(modelUsage).filter(([, usage]) => usage && typeof usage === "object" && !Array.isArray(usage));
  if (!models.length) {
    return null;
  }

  const inputTokens = sumNumbers(models.map(([, usage]) => parseNumber(usage.inputTokens)));
  const outputTokens = sumNumbers(models.map(([, usage]) => parseNumber(usage.outputTokens)));
  const cacheReadTokens = sumNumbers(models.map(([, usage]) => parseNumber(usage.cacheReadInputTokens)));
  const cacheCreationTokens = sumNumbers(models.map(([, usage]) => parseNumber(usage.cacheCreationInputTokens)));
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens;
  const costUsd = sumNumbers(models.map(([, usage]) => parseNumber(usage.costUSD)));
  const dailyModelTokens = Array.isArray(stats.dailyModelTokens) ? stats.dailyModelTokens : [];
  const totalByDay = Object.fromEntries(dailyModelTokens
    .filter((entry) => entry && typeof entry === "object" && typeof entry.date === "string" && entry.tokensByModel)
    .map((entry) => [
      entry.date,
      sumNumbers(Object.values(entry.tokensByModel || {}).map((value) => parseNumber(value))),
    ]));

  return {
    source: statsPath,
    total_tokens: totalTokens,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_read_tokens: cacheReadTokens,
    cache_creation_tokens: cacheCreationTokens,
    cost_usd: costUsd,
    model_count: models.length,
    session_count: parseNumber(stats.totalSessions),
    last_computed_date: typeof stats.lastComputedDate === "string" ? stats.lastComputedDate : null,
    ranges: usageRangesFromTotals(totalByDay, typeof deps.nowMs === "function" ? deps.nowMs() : Date.now()),
    range_mode: "exact_daily",
  };
}

function collectClaudeRecentChats(home) {
  const projectsRoot = path.join(home, ".claude", "projects");
  const indexFiles = walkFiles(projectsRoot, (filePath) => path.basename(filePath) === "sessions-index.json");
  const sessions = [];

  for (const indexPath of indexFiles) {
    const data = readJson(indexPath);
    const entries = Array.isArray(data.entries) ? data.entries : [];

    for (const entry of entries) {
      if (!entry || typeof entry !== "object" || entry.isSidechain) {
        continue;
      }

      const projectPath = typeof entry.projectPath === "string" ? entry.projectPath : data.originalPath;
      const title = typeof entry.summary === "string" && entry.summary.trim()
        ? entry.summary.trim()
        : (typeof entry.firstPrompt === "string" ? entry.firstPrompt.trim() : "");
      const modifiedAt = typeof entry.modified === "string"
        ? Date.parse(entry.modified)
        : parseNumber(entry.fileMtime);

      sessions.push({
        id: entry.sessionId || entry.fullPath || indexPath,
        title: title || "Untitled chat",
        updated_at: Number.isFinite(modifiedAt) ? modifiedAt : 0,
        location_path: projectPath || "unknown",
        location_label: displayPathLabel(projectPath),
        message_count: parseNumber(entry.messageCount),
        git_branch: typeof entry.gitBranch === "string" ? entry.gitBranch : "",
      });
    }
  }

  return sessions
    .sort((left, right) => right.updated_at - left.updated_at)
    .slice(0, 10);
}

function collectCodexUsage(home, deps) {
  const databasePath = path.join(home, ".codex", "state_5.sqlite");
  if (!fs.existsSync(databasePath) || !fs.statSync(databasePath).isFile()) {
    return null;
  }
  if (typeof deps.runSqliteQuery !== "function") {
    return null;
  }

  const output = deps.runSqliteQuery(
    databasePath,
    "select coalesce(sum(tokens_used), 0), count(*), coalesce(max(updated_at), 0) from threads;",
  );
  if (!output) {
    return null;
  }

  const [tokensUsedRaw, threadCountRaw, lastUpdatedRaw] = output.trim().split("\t");
  const nowSeconds = Math.floor((typeof deps.nowMs === "function" ? deps.nowMs() : Date.now()) / 1000);
  const rangeDefinitions = [
    ["1d", 1],
    ["7d", 7],
    ["30d", 30],
  ];
  const ranges = Object.fromEntries(rangeDefinitions.map(([key, days]) => {
    const cutoff = nowSeconds - (days * 24 * 60 * 60);
    const row = deps.runSqliteQuery(
      databasePath,
      `select coalesce(sum(tokens_used), 0), count(*) from threads where updated_at >= ${cutoff};`,
    );
    const [rangeTokensRaw, rangeThreadCountRaw] = (row || "0\t0").trim().split("\t");
    return [key, {
      total_tokens: parseNumber(rangeTokensRaw),
      thread_count: parseNumber(rangeThreadCountRaw),
    }];
  }));

  return {
    source: databasePath,
    total_tokens: parseNumber(tokensUsedRaw),
    thread_count: parseNumber(threadCountRaw),
    last_updated_at: parseNumber(lastUpdatedRaw),
    ranges,
    range_mode: "thread_updated_at",
  };
}

function collectCodexRecentChats(home, deps) {
  const databasePath = path.join(home, ".codex", "state_5.sqlite");
  if (!fs.existsSync(databasePath) || !fs.statSync(databasePath).isFile()) {
    return [];
  }
  if (typeof deps.runSqliteQuery !== "function") {
    return [];
  }

  const output = deps.runSqliteQuery(
    databasePath,
    "select id, title, cwd, updated_at, tokens_used from threads where archived = 0 order by updated_at desc limit 10;",
  );
  if (!output) {
    return [];
  }

  return output
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => line.split("\t"))
    .map(([id, title, cwd, updatedAtRaw, tokensUsedRaw]) => ({
      id: id || "",
      title: title || "Untitled chat",
      updated_at: parseNumber(updatedAtRaw) * 1000,
      location_path: cwd || "unknown",
      location_label: displayPathLabel(cwd),
      tokens_used: parseNumber(tokensUsedRaw),
    }));
}

function isExecutable(filePath) {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function which(executable) {
  const pathEntries = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  const extensions = process.platform === "win32"
    ? (process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";")
    : [""];

  for (const directory of pathEntries) {
    for (const extension of extensions) {
      const candidate = path.join(directory, `${executable}${extension}`);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile() && isExecutable(candidate)) {
        return candidate;
      }
    }
  }

  return null;
}

function codexAdapter(deps, options = {}) {
  const executable = deps.which("codex");
  const home = deps.homeDir();
  const codexDir = path.join(home, ".codex");

  if (!executable && !fs.existsSync(codexDir)) {
    return null;
  }

  return {
    name: "codex",
    display_name: "OpenAI Codex CLI",
    installed: Boolean(executable),
    executable,
    version: executable ? deps.commandVersion("codex") : null,
    usage: collectCodexUsage(home, deps),
    recent_chats: collectCodexRecentChats(home, deps),
    global: {
      mcp_servers: parseCodexMcpServers(path.join(codexDir, "config.toml")),
      skills: filterSkills(skillEntries(path.join(codexDir, "skills")), options.skillScope),
      slash_commands: [],
    },
  };
}

function claudeAdapter(deps, options = {}) {
  const executable = deps.which("claude");
  const home = deps.homeDir();
  const claudeDir = path.join(home, ".claude");
  const claudeState = path.join(home, ".claude.json");

  if (!executable && !fs.existsSync(claudeDir) && !fs.existsSync(claudeState)) {
    return null;
  }

  return {
    name: "claude",
    display_name: "Anthropic Claude Code",
    installed: Boolean(executable),
    executable,
    version: executable ? deps.commandVersion("claude") : null,
    usage: collectClaudeUsage(home, deps),
    recent_chats: collectClaudeRecentChats(home),
    global: {
      mcp_servers: parseClaudeMcpConfig(claudeState),
      skills: filterSkills(skillEntries(path.join(claudeDir, "skills")), options.skillScope),
      slash_commands: slashCommandEntries(path.join(claudeDir, "commands")),
    },
  };
}

function collectTools(deps = defaultDeps(), options = {}) {
  const skillScope = resolveSkillScope(options);
  const tools = [codexAdapter(deps, { skillScope }), claudeAdapter(deps, { skillScope })].filter(Boolean);
  const usageTools = tools.filter((tool) => tool.usage && Number.isFinite(tool.usage.total_tokens));
  const rangeKeys = ["1d", "7d", "30d"];

  return {
    skill_scope: skillScope,
    tools,
    usage: {
      total_tokens: sumNumbers(usageTools.map((tool) => parseNumber(tool.usage.total_tokens))),
      tracked_tools: usageTools.length,
      ranges: Object.fromEntries(rangeKeys.map((key) => [key, {
        total_tokens: sumNumbers(usageTools.map((tool) => parseNumber(tool.usage.ranges?.[key]?.total_tokens))),
      }])),
    },
  };
}

function count(items) {
  return items.length;
}

function renderServer(server) {
  let location = "unknown";
  if (server.url) {
    location = server.url;
  } else if (server.command) {
    location = [server.command, ...(server.args || [])].join(" ").trim();
  }

  const serverType = server.type || (server.url ? "http" : "stdio");
  return `- ${server.name} [${serverType}] ${location}`;
}

function renderNamedEntry(entry) {
  return `- ${entry.name} (${entry.path})`;
}

function renderSection(lines, title, entries, renderer) {
  lines.push(title);
  if (!entries.length) {
    lines.push("  none");
    return;
  }
  for (const entry of entries) {
    lines.push(`  ${renderer(entry)}`);
  }
}

function renderText(data) {
  const lines = ["Scope: global"];

  for (const tool of data.tools) {
    lines.push("");
    lines.push(`${tool.display_name} (${tool.name})`);
    lines.push(`  installed: ${tool.installed ? "yes" : "config-only"}`);
    lines.push(`  executable: ${tool.executable || "not found"}`);
    lines.push(`  version: ${tool.version || "unknown"}`);
    lines.push(`  usage tokens: ${tool.usage ? tool.usage.total_tokens : "unavailable"}`);
    if (tool.usage?.ranges) {
      lines.push(`  usage ranges: 1d=${tool.usage.ranges["1d"].total_tokens}, 7d=${tool.usage.ranges["7d"].total_tokens}, 30d=${tool.usage.ranges["30d"].total_tokens}`);
    }
    lines.push(
      `  global counts: mcp=${count(tool.global.mcp_servers)}, skills=${count(tool.global.skills)}, slash_commands=${count(tool.global.slash_commands || [])}`,
    );

    renderSection(lines, "  global mcp:", tool.global.mcp_servers, renderServer);
    renderSection(lines, "  global skills:", tool.global.skills, renderNamedEntry);
    renderSection(lines, "  global slash commands:", tool.global.slash_commands || [], renderNamedEntry);
  }

  if (!data.tools.length) {
    lines.push("");
    lines.push("No supported AI CLI tools found. Currently supported: codex, claude.");
  }

  return lines.join("\n");
}

function parseArgs(argv = []) {
  const args = {
    format: "text",
    json: false,
    web: true,
    host: "127.0.0.1",
    port: "3210",
    includeSystemSkills: false,
    onlySystemSkills: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--format") {
      const format = argv[index + 1];
      if (format === "text" || format === "json") {
        args.format = format;
        args.web = false;
      } else {
        throw new Error("--format only supports text or json");
      }
      index += 1;
      continue;
    }
    if (value === "--json") {
      args.json = true;
      args.web = false;
      continue;
    }
    if (value === "--web") {
      args.web = true;
      continue;
    }
    if (value === "--host") {
      args.host = argv[index + 1] || "127.0.0.1";
      index += 1;
      continue;
    }
    if (value === "--port") {
      args.port = argv[index + 1] || "3210";
      index += 1;
      continue;
    }
    if (value === "--include-system-skills") {
      args.includeSystemSkills = true;
      continue;
    }
    if (value === "--only-system-skills") {
      args.onlySystemSkills = true;
      continue;
    }
    if (value === "--help" || value === "-h") {
      args.help = true;
      continue;
    }
    throw new Error(`Unknown argument: ${value}`);
  }

  return args;
}

function helpText() {
  return [
    "Inspect globally installed AI CLI tools, MCP servers, skills, usage, and recent chats.",
    "",
    "Usage:",
    "  wex",
    "  wex --web [--host <host>] [--port <port>]",
    "  wex --format text|json",
    "  wex --json",
    "",
    "Skill scope:",
    "  default                 show custom skills only",
    "  --include-system-skills show custom + system skills",
    "  --only-system-skills    show system skills only",
  ].join("\n");
}

function defaultDeps() {
  return {
    which,
    commandVersion,
    homeDir: () => process.env.HOME || os.homedir(),
    nowMs: () => Date.now(),
    runSqliteQuery(databasePath, sql) {
      try {
        const completed = spawnSync("sqlite3", ["-separator", "\t", databasePath, sql], {
          encoding: "utf8",
          timeout: 5000,
          stdio: ["ignore", "pipe", "pipe"],
        });
        return (completed.stdout || "").trim() || null;
      } catch {
        return null;
      }
    },
  };
}

async function main(argv = [], deps = defaultDeps()) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error("");
    console.error(helpText());
    return 1;
  }

  if (args.help) {
    console.log(helpText());
    return 0;
  }

  if (args.web) {
    const { startServer } = require("./server");
    const port = Number(args.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      console.error("--port must be an integer between 1 and 65535");
      return 1;
    }

    try {
      const result = await startServer({
        deps,
        host: args.host,
        port,
        skillScope: resolveSkillScope(args),
      });
      console.log(`Wex web UI is running at ${result.url}`);
      return await new Promise((resolve) => {
        const closeServer = () => {
          result.server.close(() => resolve(0));
        };

        result.server.on("close", () => resolve(0));
        process.once("SIGINT", closeServer);
        process.once("SIGTERM", closeServer);
      });
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  }

  const outputFormat = args.json ? "json" : args.format;
  const data = collectTools(deps, { skillScope: resolveSkillScope(args) });

  if (outputFormat === "json") {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(renderText(data));
  }

  return 0;
}

module.exports = {
  collectTools,
  commandVersion,
  defaultDeps,
  helpText,
  main,
  maskMapping,
  maskSecret,
  normalizeMcpServer,
  parseArgs,
  parseClaudeMcpConfig,
  parseCodexMcpServers,
  resolveSkillScope,
  renderText,
  skillEntries,
  slashCommandEntries,
  which,
};
