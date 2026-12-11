#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const isWin = process.platform === "win32";
const npmCmd = isWin ? "npm.cmd" : "npm";

function log(prefix, msg) {
  const lines = String(msg).replace(/\r\n/g, "\n").split("\n");
  for (const line of lines) {
    if (line.trim() !== "") {
      console.log(`[${prefix}] ${line}`);
    }
  }
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const result = {};
  const raw = fs.readFileSync(filePath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    result[key] = val;
  }
  return result;
}

function isPortOpen(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, host);
  });
}

async function waitForPort(host, port, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isPortOpen(host, port)) return true;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

function runNpmSync(args, label) {
  const cmd = isWin ? "cmd.exe" : "npm";
  const finalArgs = isWin ? ["/d", "/c", "npm.cmd", ...args] : args;
  const res = spawnSync(cmd, finalArgs, {
    cwd: rootDir,
    stdio: "inherit",
  });
  if (label && res.status !== 0) {
    throw new Error(`${label} failed with exit code ${res.status ?? 1}`);
  }
  return res.status ?? 1;
}

function runSyncOrThrow(cmd, args, label) {
  const res = spawnSync(cmd, args, {
    cwd: rootDir,
    stdio: "inherit",
  });
  if (res.status !== 0) {
    throw new Error(`${label} failed with exit code ${res.status ?? 1}`);
  }
}

function tryDockerComposeUp() {
  const v2 = spawnSync("docker", ["compose", "up", "-d"], {
    cwd: rootDir,
    stdio: "inherit",
  });
  if (v2.status === 0) return;

  const v1 = spawnSync("docker-compose", ["up", "-d"], {
    cwd: rootDir,
    stdio: "inherit",
  });
  if (v1.status !== 0) {
    throw new Error(
      "Could not start PostgreSQL with Docker. Ensure Docker Desktop is running."
    );
  }
}

async function ensureOllama(baseUrl, embedModel) {
  const tagsUrl = `${baseUrl.replace(/\/$/, "")}/api/tags`;
  let spawnedOllama = null;

  async function fetchTags() {
    try {
      const res = await fetch(tagsUrl, { signal: AbortSignal.timeout(2000) });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  let data = await fetchTags();
  if (!data) {
    log("boot", "Starting Ollama server...");
    spawnedOllama = spawn("ollama", ["serve"], {
      cwd: rootDir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    spawnedOllama.stdout.on("data", (d) => log("ollama", d));
    spawnedOllama.stderr.on("data", (d) => log("ollama", d));

    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      data = await fetchTags();
      if (data) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!data) {
      throw new Error(`Ollama did not become reachable at ${baseUrl}`);
    }
  } else {
    log("boot", `Ollama already running at ${baseUrl}`);
  }

  const models = (data.models || []).map((m) => m.name);
  const hasEmbed = models.some(
    (m) => m === embedModel || m.startsWith(`${embedModel}:`)
  );
  if (!hasEmbed) {
    log("boot", `Pulling Ollama embedding model "${embedModel}"...`);
    runSyncOrThrow("ollama", ["pull", embedModel], `ollama pull ${embedModel}`);
  } else {
    log("boot", `Ollama model "${embedModel}" ready`);
  }

  return spawnedOllama;
}

function ensureParserVenv() {
  const parserDir = path.join(rootDir, "apps", "parser");
  const venvDir = path.join(parserDir, ".venv");
  const uvicornPath = isWin
    ? path.join(venvDir, "Scripts", "uvicorn.exe")
    : path.join(venvDir, "bin", "uvicorn");
  const pipPath = isWin
    ? path.join(venvDir, "Scripts", "pip.exe")
    : path.join(venvDir, "bin", "pip");

  if (!fs.existsSync(uvicornPath)) {
    log("boot", "Creating Python parser virtual environment...");
    const pyCmd = isWin ? "python" : "python3";
    runSyncOrThrow(pyCmd, ["-m", "venv", venvDir], "Create Python venv");
    runSyncOrThrow(
      pipPath,
      ["install", "-r", path.join(parserDir, "requirements.txt")],
      "Install parser requirements"
    );
  }
  return uvicornPath;
}

function spawnPrefixed(name, cmd, args, opts = {}) {
  const useCmdWrapper = isWin && cmd.endsWith(".cmd");
  const finalCmd = useCmdWrapper ? "cmd.exe" : cmd;
  const finalArgs = useCmdWrapper ? ["/d", "/c", cmd, ...args] : args;
  const child = spawn(finalCmd, finalArgs, {
    cwd: opts.cwd || rootDir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => log(name, d));
  child.stderr.on("data", (d) => log(name, d));
  child.on("exit", (code, signal) => {
    if (signal !== "SIGTERM") {
      log(name, `exited (code=${code ?? "null"}, signal=${signal ?? "none"})`);
    }
  });
  return child;
}

async function main() {
  const envPath = path.join(rootDir, ".env");
  const examplePath = path.join(rootDir, ".env.example");
  if (!fs.existsSync(envPath) && fs.existsSync(examplePath)) {
    fs.copyFileSync(examplePath, envPath);
    log(
      "boot",
      "Created .env from .env.example. Set GEMINI_API_KEY (or LLM_PROVIDER=ollama) in .env for Q&A."
    );
  }

  const fileEnv = loadEnvFile(envPath);
  const cfg = { ...fileEnv, ...process.env };

  const pgPort = Number(cfg.POSTGRES_PORT || 5432);
  const apiPort = Number(cfg.API_PORT || 4000);
  const parserUrl = new URL(cfg.PARSER_URL || "http://127.0.0.1:8001");
  const parserPort = Number(parserUrl.port || 8001);
  const webUrl = new URL(cfg.CORS_ORIGIN?.split(",")[0]?.trim() || "http://localhost:3000");
  const webPort = Number(webUrl.port || 3000);
  const ollamaUrl = cfg.OLLAMA_BASE_URL || "http://127.0.0.1:11434";
  const embedModel = cfg.OLLAMA_EMBED_MODEL || "embeddinggemma";

  if (!cfg.GEMINI_API_KEY || cfg.GEMINI_API_KEY === "your-gemini-api-key-here") {
    if ((cfg.LLM_PROVIDER || "gemini") === "gemini") {
      log(
        "warn",
        "GEMINI_API_KEY is not set in .env. Uploads and embeddings will work, but Q&A requires a valid GEMINI_API_KEY or LLM_PROVIDER=ollama."
      );
    }
  }

  // 1. PostgreSQL + pgvector (only start local Docker if DATABASE_URL targets localhost)
  let dbHost = "127.0.0.1";
  try {
    if (cfg.DATABASE_URL) dbHost = new URL(cfg.DATABASE_URL).hostname;
  } catch {
    // Keep default localhost check
  }
  const isLocalDb = dbHost === "127.0.0.1" || dbHost === "localhost";
  if (!isLocalDb) {
    log("boot", `Using remote PostgreSQL (${dbHost})`);
  } else if (!(await isPortOpen("127.0.0.1", pgPort))) {
    log("boot", "Starting PostgreSQL + pgvector container...");
    tryDockerComposeUp();
    const pgReady = await waitForPort("127.0.0.1", pgPort, 45000);
    if (!pgReady) {
      throw new Error(`PostgreSQL did not become reachable on port ${pgPort}`);
    }
  } else {
    log("boot", `PostgreSQL already listening on port ${pgPort}`);
  }

  // 2. Ollama (only needed when EMBEDDING_PROVIDER=ollama or LLM_PROVIDER=ollama)
  const managedChildren = [];
  const needsOllama =
    (cfg.EMBEDDING_PROVIDER || "gemini") === "ollama" ||
    (cfg.LLM_PROVIDER || "gemini") === "ollama";
  if (needsOllama) {
    const ollamaProc = await ensureOllama(ollamaUrl, embedModel);
    if (ollamaProc) managedChildren.push(ollamaProc);
  } else {
    log("boot", "Using Gemini for embeddings & LLM (Ollama skipped)");
  }

  // 3. Python parser venv + Shared package build + DB migrations
  const uvicornPath = ensureParserVenv();
  log("boot", "Building @virallens/shared...");
  runNpmSync(["run", "build", "--workspace=packages/shared"], "Build shared package");

  log("boot", "Running database migrations...");
  let migrated = false;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const status = runNpmSync(["run", "db:migrate"]);
    if (status === 0) {
      migrated = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (!migrated) {
    throw new Error("Database migration failed after retries");
  }

  // 4. Launch Parser, API, and Web
  if (await isPortOpen("127.0.0.1", parserPort)) {
    log("warn", `Parser port ${parserPort} is already in use; skipping parser launch.`);
  } else {
    log("boot", `Starting Python parser on http://127.0.0.1:${parserPort}...`);
    managedChildren.push(
      spawnPrefixed("parser", uvicornPath, [
        "main:app",
        "--app-dir",
        path.join(rootDir, "apps", "parser"),
        "--host",
        "127.0.0.1",
        "--port",
        String(parserPort),
      ])
    );
  }

  if (await isPortOpen("127.0.0.1", apiPort)) {
    log("warn", `API port ${apiPort} is already in use; skipping API launch.`);
  } else {
    log("boot", `Starting Express API on http://localhost:${apiPort}...`);
    managedChildren.push(spawnPrefixed("api", npmCmd, ["run", "dev:api"]));
  }

  if (await isPortOpen("127.0.0.1", webPort)) {
    log("warn", `Web port ${webPort} is already in use; skipping Web launch.`);
  } else {
    log("boot", `Starting Next.js Web UI on http://localhost:${webPort}...`);
    managedChildren.push(spawnPrefixed("web", npmCmd, ["run", "dev:web"]));
  }

  log("ready", `ViralLens Web UI: http://localhost:${webPort}`);
  log("ready", `ViralLens API:    http://localhost:${apiPort}`);
  log("ready", `ViralLens Parser: http://127.0.0.1:${parserPort}`);
  log("ready", "Press Ctrl+C to stop services started by this launcher.");

  if (managedChildren.length === 0) {
    log("boot", "All services were already running externally.");
    return;
  }

  const shutdown = () => {
    log("boot", "Shutting down services...");
    for (const child of managedChildren) {
      if (!child.killed) {
        child.kill("SIGTERM");
      }
    }
    setTimeout(() => process.exit(0), 500);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await new Promise(() => {});
}

main().catch((err) => {
  console.error(`[error] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
