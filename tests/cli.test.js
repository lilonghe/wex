"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");

const { collectTools, main, parseArgs, resolveSkillScope } = require("../src/cli");
const { createAppHandler } = require("../src/server");

async function withTempDir(run) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-cli-inspector-"));
  try {
    await run(tempDir);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

test("collectTools collects codex and claude data", async () => {
  await withTempDir(async (tempDir) => {
    const home = path.join(tempDir, "home");

    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(home, ".codex", "skills", ".system", "imagegen"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "skills", "review"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "commands"), { recursive: true });
    fs.mkdirSync(path.join(home, ".claude", "projects", "-Users-llh-code-demo"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codex", "state_5.sqlite"), "", "utf8");

    fs.writeFileSync(
      path.join(home, ".codex", "config.toml"),
      '[mcp_servers.demo]\ncommand = "npx"\nargs = ["demo-mcp"]\n\n[mcp_servers.demo.tools.new_page]\napproval_mode = "approve"\n',
      "utf8",
    );
    fs.writeFileSync(path.join(home, ".codex", "skills", ".system", "imagegen", "SKILL.md"), "# imagegen\n", "utf8");
    fs.writeFileSync(
      path.join(home, ".claude.json"),
      JSON.stringify({ mcpServers: { ctx: { type: "http", url: "https://example.com/mcp" } } }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(home, ".claude", "stats-cache.json"),
      JSON.stringify({
        lastComputedDate: "2026-04-03",
        dailyModelTokens: [
          { date: "2026-04-03", tokensByModel: { "claude-sonnet": 11 } },
          { date: "2026-04-02", tokensByModel: { "claude-sonnet": 22 } },
          { date: "2026-03-29", tokensByModel: { "claude-sonnet": 33 } },
        ],
        modelUsage: {
          "claude-sonnet": {
            inputTokens: 100,
            outputTokens: 25,
            cacheReadInputTokens: 50,
            cacheCreationInputTokens: 10,
            costUSD: 1.25,
          },
        },
        totalSessions: 3,
      }),
      "utf8",
    );
    fs.writeFileSync(path.join(home, ".claude", "skills", "review", "SKILL.md"), "# review\n", "utf8");
    fs.writeFileSync(path.join(home, ".claude", "commands", "review.md"), "review\n", "utf8");
    fs.writeFileSync(
      path.join(home, ".claude", "projects", "-Users-llh-code-demo", "sessions-index.json"),
      JSON.stringify({
        version: 1,
        originalPath: "/Users/llh/code/demo",
        entries: [
          {
            sessionId: "claude-session-1",
            summary: "Fix dashboard layout",
            firstPrompt: "fix dashboard layout",
            messageCount: 12,
            modified: "2026-04-03T10:00:00.000Z",
            projectPath: "/Users/llh/code/demo",
            gitBranch: "main",
            isSidechain: false,
          },
        ],
      }),
      "utf8",
    );

    const data = collectTools({
      which: (name) => (name === "codex" || name === "claude" ? `/usr/bin/${name}` : null),
      commandVersion: () => "1.0.0",
      homeDir: () => home,
      nowMs: () => new Date("2026-04-03T12:00:00Z").getTime(),
      runSqliteQuery: (_databasePath, sql) => {
        if (sql.includes("order by updated_at desc limit 10")) {
          return "codex-thread-1\tBuild usage panel\t/Users/llh/code/personal/wex\t1775184964\t88";
        }
        if (sql.includes("where updated_at >=") && sql.includes("1775131200")) {
          return "10\t1";
        }
        if (sql.includes("where updated_at >=") && sql.includes("1774612800")) {
          return "70\t2";
        }
        if (sql.includes("where updated_at >=") && sql.includes("1772625600")) {
          return "180\t2";
        }
        return "240\t2\t1234567890";
      },
    }, { skillScope: "all" });

    assert.equal(data.tools.length, 2);

    const codex = data.tools.find((tool) => tool.name === "codex");
    const claude = data.tools.find((tool) => tool.name === "claude");

    assert.equal(codex.global.mcp_servers[0].name, "demo");
    assert.equal(codex.global.mcp_servers.length, 1);
    assert.equal(codex.global.skills[0].name, ".system/imagegen");
    assert.equal(codex.global.skills[0].content, "# imagegen\n");
    assert.equal(codex.global.skills[0].scope, "system");
    assert.equal(codex.recent_chats[0].title, "Build usage panel");
    assert.equal(codex.usage.total_tokens, 240);
    assert.equal(codex.usage.ranges["1d"].total_tokens, 10);
    assert.equal(codex.usage.ranges["7d"].total_tokens, 70);
    assert.equal(claude.global.mcp_servers[0].name, "ctx");
    assert.equal(claude.global.skills[0].name, "review");
    assert.equal(claude.global.skills[0].content, "# review\n");
    assert.equal(claude.global.skills[0].scope, "custom");
    assert.equal(claude.global.slash_commands[0].name, "review");
    assert.equal(claude.recent_chats[0].title, "Fix dashboard layout");
    assert.equal(claude.usage.total_tokens, 185);
    assert.equal(claude.usage.ranges["1d"].total_tokens, 11);
    assert.equal(claude.usage.ranges["7d"].total_tokens, 66);
    assert.equal(data.usage.total_tokens, 425);
    assert.equal(data.usage.ranges["1d"].total_tokens, 21);
    assert.equal(data.usage.ranges["7d"].total_tokens, 136);
  });
});

test("collectTools hides system skills by default", async () => {
  await withTempDir(async (tempDir) => {
    const home = path.join(tempDir, "home");

    fs.mkdirSync(path.join(home, ".codex", "skills", ".system", "imagegen"), { recursive: true });
    fs.mkdirSync(path.join(home, ".codex", "skills", "frontend-skill"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codex", "skills", ".system", "imagegen", "SKILL.md"), "# imagegen\n", "utf8");
    fs.writeFileSync(path.join(home, ".codex", "skills", "frontend-skill", "SKILL.md"), "# frontend\n", "utf8");

    const data = collectTools({
      which: () => null,
      commandVersion: () => null,
      homeDir: () => home,
      runSqliteQuery: () => null,
    });

    const codex = data.tools.find((tool) => tool.name === "codex");
    assert.deepEqual(codex.global.skills.map((entry) => entry.name), ["frontend-skill"]);
    assert.equal(data.skill_scope, "custom");
  });
});

test("collectTools ignores claude project-only state", async () => {
  await withTempDir(async (tempDir) => {
    const home = path.join(tempDir, "home");
    const project = path.join(tempDir, "project");

    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(
      path.join(home, ".claude.json"),
      JSON.stringify({
        projects: {
          [path.resolve(project)]: {
            mcpServers: {
              workspace: {
                command: "node",
                args: ["server.js"],
                env: { API_KEY: "secret-value-1234" },
              },
            },
          },
        },
      }),
      "utf8",
    );

    const data = collectTools({
      which: () => null,
      commandVersion: () => null,
      homeDir: () => home,
      runSqliteQuery: () => null,
    });
    const claude = data.tools.find((tool) => tool.name === "claude");

    assert.equal(claude.global.mcp_servers.length, 0);
    assert.equal(claude.usage, null);
  });
});

test("parseArgs supports json shortcut", () => {
  assert.deepEqual(parseArgs(["--json"]), {
    format: "text",
    json: true,
    web: false,
    host: "127.0.0.1",
    port: "3210",
    includeSystemSkills: false,
    onlySystemSkills: false,
  });
});

test("parseArgs supports web mode", () => {
  assert.deepEqual(parseArgs(["--web", "--host", "0.0.0.0", "--port", "9000"]), {
    format: "text",
    json: false,
    web: true,
    host: "0.0.0.0",
    port: "9000",
    includeSystemSkills: false,
    onlySystemSkills: false,
  });
});

test("parseArgs defaults to web mode", () => {
  assert.deepEqual(parseArgs([]), {
    format: "text",
    json: false,
    web: true,
    host: "127.0.0.1",
    port: "3210",
    includeSystemSkills: false,
    onlySystemSkills: false,
  });
});

test("resolveSkillScope supports include and system-only flags", () => {
  assert.equal(resolveSkillScope({}), "custom");
  assert.equal(resolveSkillScope({ includeSystemSkills: true }), "all");
  assert.equal(resolveSkillScope({ onlySystemSkills: true }), "system");
});

test("main returns 1 for invalid arguments", async () => {
  const errors = [];
  const originalError = console.error;
  const originalLog = console.log;
  console.error = (message) => {
    errors.push(message);
  };
  console.log = () => {};

  try {
    const exitCode = await main(["--bad-flag"]);
    assert.equal(exitCode, 1);
    assert.match(errors[0], /Unknown argument/);
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
});

function createResponseCapture() {
  return {
    statusCode: null,
    headers: null,
    body: "",
    writeHead(statusCode, headers) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(chunk = "") {
      this.body += chunk;
    },
  };
}

test("web handler returns html and inspector json", async () => {
  await withTempDir(async (tempDir) => {
    const home = path.join(tempDir, "home");

    fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codex", "state_5.sqlite"), "", "utf8");
    fs.writeFileSync(
      path.join(home, ".codex", "config.toml"),
      '[mcp_servers.demo]\ncommand = "npx"\nargs = ["demo-mcp"]\n',
      "utf8",
    );

    const handler = createAppHandler({
      deps: {
        which: (name) => (name === "codex" ? "/usr/bin/codex" : null),
        commandVersion: () => "1.0.0",
        homeDir: () => home,
        nowMs: () => new Date("2026-04-03T12:00:00Z").getTime(),
        runSqliteQuery: (_databasePath, sql) => (sql.includes("order by updated_at desc limit 10")
          ? "codex-thread-1\tBuild usage panel\t/Users/llh/code/personal/wex\t1775184964\t99"
          : "99\t1\t123"),
      },
    });

    const htmlResponse = createResponseCapture();
    handler({ method: "GET", url: "/" }, htmlResponse);

    const missingResponse = createResponseCapture();
    handler({ method: "GET", url: "/api/inspect" }, missingResponse);

    assert.equal(htmlResponse.statusCode, 200);
    assert.match(htmlResponse.body, /Wex/);
    assert.match(htmlResponse.body, /codex · v1\.0\.0/);
    assert.match(htmlResponse.body, /usage-panel/);
    assert.match(htmlResponse.body, /Token Usage/);
    assert.match(htmlResponse.body, /Recent Chats/);
    assert.match(htmlResponse.body, /usage-metric-label">1D/);
    assert.match(htmlResponse.body, /usage-metric-label">7D/);
    assert.match(htmlResponse.body, /usage-metric-label">30D/);
    assert.match(htmlResponse.body, /usage-metric-label">TOTAL/);
    assert.match(htmlResponse.body, /id="skill-modal"/);
    assert.match(htmlResponse.body, /class="entry skill-entry"/);
    assert.doesNotMatch(htmlResponse.body, /Current Project Context/);
    assert.match(htmlResponse.body, /"total_tokens":99/);
    assert.match(htmlResponse.body, /"recent_chats":\[\{"id":"codex-thread-1"/);
    assert.match(htmlResponse.body, /"ranges":\{"1d":\{"total_tokens":99/);
    assert.match(htmlResponse.body, /"7d":\{"total_tokens":99/);
    assert.match(htmlResponse.body, /"30d":\{"total_tokens":99/);
    assert.equal(missingResponse.statusCode, 404);
  });
});
