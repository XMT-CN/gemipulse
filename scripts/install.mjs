#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

function printHelp() {
  console.log(`Usage: node scripts/install.mjs [options]
  Cross-platform installer for GemiPulse (Windows 11, macOS, Linux).

Options:
  --skip-tests         Skip pre-install unit test gate (tests/telemetry.test.mjs)
  --skip-build-helper  Skip compiling native desktop pet helper binary
  --with-app           (Deprecated) Kept for CLI backwards compatibility
  -h, --help           Show this help message

Environment:
  GEMIPULSE_HOME       Override target home directory (useful for isolated tests)
  GEMIPULSE_NO_OVERLAY Set to 1 to skip launching desktop pet after install`);
}

function parseArgs(argv) {
  const opts = { skipTests: false, skipBuildHelper: false };
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else if (arg === "--skip-tests") {
      opts.skipTests = true;
    } else if (arg === "--skip-build-helper") {
      opts.skipBuildHelper = true;
    } else if (arg === "--with-app") {
      console.error("Note: --with-app is deprecated; GemiPulse embeds desktop pet binaries inside the plugin.");
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    }
  }
  return opts;
}

function assertNodeVersion() {
  const major = Number(String(process.versions.node || "0").split(".")[0]);
  if (!Number.isFinite(major) || major < 22) {
    console.error(`Error: Node.js >= 22.0.0 is required (found v${process.versions.node}).`);
    process.exit(1);
  }
}

function runChecked(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    windowsHide: true,
    ...options,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (exit ${res.status}): ${cmd} ${args.join(" ")}`);
  }
}

function copyTreeClean(srcDir, dstDir, { excludeFiles = new Set() } = {}) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === ".DS_Store") continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    const relFromRepo = path.relative(REPO_ROOT, srcPath).replace(/\\/g, "/");
    if (excludeFiles.has(entry.name) || excludeFiles.has(relFromRepo)) continue;
    if (entry.isDirectory()) {
      copyTreeClean(srcPath, dstPath, { excludeFiles });
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    } else if (entry.isSymbolicLink()) {
      const target = fs.readlinkSync(srcPath);
      try {
        fs.unlinkSync(dstPath);
      } catch {
        // ignore
      }
      fs.symlinkSync(target, dstPath);
    }
  }
}

function writeInstalledMcpConfig(stagingDir, nodeExecPath) {
  const mcpConfigPath = path.join(stagingDir, "mcp_config.json");
  if (!fs.existsSync(mcpConfigPath)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(mcpConfigPath, "utf8"));
    if (parsed?.mcpServers?.gemipulse && parsed.mcpServers.gemipulse.command === "node" && nodeExecPath) {
      // Pin to the validated Node.js >=22 absolute binary in the installed copy so GUI-launched
      // Antigravity (macOS Homebrew PATH or Windows nvm/Volta) always resolves the right runtime.
      parsed.mcpServers.gemipulse.command = nodeExecPath;
      fs.writeFileSync(mcpConfigPath, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    }
  } catch (err) {
    console.warn(`Warning: failed to update installed mcp_config.json: ${err?.message || err}`);
  }
}

function stopRunningOverlayProcesses(dataConfigDir) {
  const pidFile = path.join(dataConfigDir, "overlay.pid");
  if (fs.existsSync(pidFile)) {
    try {
      const pid = Number.parseInt(fs.readFileSync(pidFile, "utf8").trim(), 10);
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        if (process.platform === "win32") {
          spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        } else {
          try {
            process.kill(pid, "SIGTERM");
          } catch {
            // ignore
          }
        }
      }
    } catch {
      // ignore
    }
  }

  if (process.platform === "win32") {
    spawnSync("taskkill", ["/IM", "gemipulse-pet.exe", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    for (const proc of ["GemiPulse", "AgyPet", "gemipulse-pet"]) {
      spawnSync("pkill", ["-x", proc], { stdio: "ignore" });
    }
  }

  try {
    fs.unlinkSync(pidFile);
  } catch {
    // ignore
  }
}

function tryDarwinAtomicSwap(stagingDir, pluginDir) {
  if (process.platform !== "darwin" || !fs.existsSync(pluginDir) || !fs.existsSync("/usr/bin/python3")) {
    return false;
  }
  const pyCode = [
    "import ctypes, sys",
    "libc = ctypes.CDLL(None)",
    "RENAME_SWAP = 0x00000002",
    "rc = libc.renamex_np(sys.argv[1].encode('utf-8'), sys.argv[2].encode('utf-8'), RENAME_SWAP)",
    "sys.exit(0 if rc == 0 else 1)",
  ].join("\n");
  const res = spawnSync("/usr/bin/python3", ["-c", pyCode, stagingDir, pluginDir], { stdio: "ignore" });
  if (res.status === 0) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
    return true;
  }
  return false;
}

function syncDirectoryInPlace(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  const srcEntries = new Map();
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    srcEntries.set(entry.name, entry);
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      syncDirectoryInPlace(srcPath, dstPath);
    } else if (entry.isFile()) {
      try {
        fs.copyFileSync(srcPath, dstPath);
      } catch (err) {
        if (err?.code === "EBUSY" || err?.code === "EPERM") {
          const tmp = `${dstPath}.new.${process.pid}`;
          fs.copyFileSync(srcPath, tmp);
          try {
            fs.renameSync(tmp, dstPath);
          } catch {
            fs.rmSync(tmp, { force: true });
            throw err;
          }
        } else {
          throw err;
        }
      }
    }
  }
  for (const existing of fs.readdirSync(dstDir, { withFileTypes: true })) {
    if (!srcEntries.has(existing.name)) {
      try {
        fs.rmSync(path.join(dstDir, existing.name), { recursive: true, force: true });
      } catch {
        // ignore locked stale file
      }
    }
  }
}

function swapPluginDir(stagingDir, pluginDir, backupDir) {
  if (tryDarwinAtomicSwap(stagingDir, pluginDir)) {
    return "atomic_swap";
  }

  fs.rmSync(backupDir, { recursive: true, force: true });
  const hadExisting = fs.existsSync(pluginDir);
  try {
    if (hadExisting) {
      fs.renameSync(pluginDir, backupDir);
    }
    fs.renameSync(stagingDir, pluginDir);
    fs.rmSync(backupDir, { recursive: true, force: true });
    return "rename_swap";
  } catch (err) {
    // Roll back backup if pluginDir was moved out before failure
    if (hadExisting && fs.existsSync(backupDir) && !fs.existsSync(pluginDir)) {
      try {
        fs.renameSync(backupDir, pluginDir);
      } catch {
        // ignore
      }
    }
    if (process.platform === "win32" && (err?.code === "EPERM" || err?.code === "EBUSY" || err?.code === "EACCES")) {
      // On Windows, an active Antigravity Sidecar can hold the directory handle open; fall back
      // to in-place file sync so WATCHED_CODE_FILES triggers a clean Sidecar reload.
      console.log("  Target directory is held open by a running process; falling back to safe in-place sync...");
      syncDirectoryInPlace(stagingDir, pluginDir);
      fs.rmSync(stagingDir, { recursive: true, force: true });
      return "inplace_sync";
    }
    throw err;
  }
}

function touchFileBestEffort(filePath) {
  if (!fs.existsSync(filePath)) return;
  try {
    const now = new Date();
    fs.utimesSync(filePath, now, now);
  } catch {
    // ignore
  }
}

function isRunningOnHome(homeDir) {
  return path.resolve(homeDir) === path.resolve(os.homedir());
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  assertNodeVersion();

  const homeDir = process.env.GEMIPULSE_HOME
    ? path.resolve(process.env.GEMIPULSE_HOME)
    : os.homedir();
  const pluginDir = path.join(homeDir, ".gemini", "config", "plugins", "gemipulse");
  const pluginsParent = path.dirname(pluginDir);
  const stagingDir = path.join(pluginsParent, `.gemipulse.staging.${process.pid}`);
  const backupDir = path.join(pluginsParent, `.gemipulse.backup.${process.pid}`);
  const dataConfigDir = path.join(homeDir, ".gemini", "config", "gemipulse");
  const legacyPluginDir = path.join(homeDir, ".gemini", "config", "plugins", "agy-pet-monitor");
  const legacyConfigDir = path.join(homeDir, ".gemini", "config", "agy-pet-monitor");

  const cleanupTmp = () => {
    try {
      if (fs.existsSync(stagingDir)) fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(backupDir)) fs.rmSync(backupDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };

  try {
    // [1/5] Unit test gate
    if (opts.skipTests) {
      console.log("[1/5] Skipping pre-install test gate (--skip-tests).");
    } else {
      console.log("[1/5] Running pre-install test gate (tests/telemetry.test.mjs)...");
      runChecked(process.execPath, ["--no-warnings", "--test", "tests/telemetry.test.mjs"], {
        cwd: REPO_ROOT,
      });
    }

    // [2/5] Build platform helper + MCP dashboard bundle
    console.log(`[2/5] Building assets for ${process.platform} & bundling MCP dashboard...`);
    if (process.platform === "darwin" && !opts.skipBuildHelper) {
      runChecked("bash", [path.join(REPO_ROOT, "macos", "build-helper.sh")], { cwd: REPO_ROOT });
      runChecked("codesign", ["--verify", "--strict", path.join(REPO_ROOT, "plugin", "bin", "gemipulse-pet")]);
    } else if (process.platform === "win32") {
      const winBuilder = path.join(REPO_ROOT, "windows", "build-helper.ps1");
      const winBin = path.join(REPO_ROOT, "plugin", "bin", "gemipulse-pet.exe");
      if (!opts.skipBuildHelper && fs.existsSync(winBuilder)) {
        runChecked("powershell", ["-ExecutionPolicy", "Bypass", "-File", winBuilder], { cwd: REPO_ROOT });
      } else if (fs.existsSync(winBin)) {
        console.log("  Found prebuilt Windows overlay binary (plugin/bin/gemipulse-pet.exe).");
      } else {
        console.log("  Windows 11 dashboard & MCP mode (native WebView2 desktop pet overlay binary not present yet).");
      }
    } else {
      console.log(`  Skipping macOS helper build on ${process.platform}.`);
    }

    runChecked(
      process.execPath,
      ["--no-warnings", path.join(REPO_ROOT, "plugin", "mcp", "app-bundle-builder.mjs"), "--write"],
      { cwd: REPO_ROOT }
    );

    // [3/5] Migrate legacy config, preserve user pets, and stage plugin payload
    console.log(`[3/5] Staging plugin in ${stagingDir} & preparing ${pluginDir}...`);
    fs.mkdirSync(pluginsParent, { recursive: true });
    if (fs.existsSync(legacyConfigDir) && !fs.existsSync(dataConfigDir)) {
      fs.mkdirSync(path.dirname(dataConfigDir), { recursive: true });
      fs.renameSync(legacyConfigDir, dataConfigDir);
      console.log(`  Migrated config ${legacyConfigDir} -> ${dataConfigDir}`);
    }
    fs.mkdirSync(path.join(dataConfigDir, "pets"), { recursive: true });

    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });

    const excludeFiles = new Set(["plugin/bin/launch-pet"]);
    if (process.platform === "win32") {
      // Do not copy macOS Mach-O binary into Windows install directory
      excludeFiles.add("plugin/bin/gemipulse-pet");
    }
    copyTreeClean(path.join(REPO_ROOT, "plugin"), stagingDir, { excludeFiles });

    for (const dir of ["core", "ui", "pets"]) {
      const src = path.join(REPO_ROOT, dir);
      if (fs.existsSync(src)) {
        copyTreeClean(src, path.join(stagingDir, dir));
      } else if (dir !== "pets") {
        throw new Error(`Required directory missing: ${src}`);
      }
    }

    for (const entry of fs.readdirSync(REPO_ROOT)) {
      if (/^README.*\.md$/i.test(entry)) {
        const srcReadme = path.join(REPO_ROOT, entry);
        if (fs.statSync(srcReadme).isFile()) {
          fs.copyFileSync(srcReadme, path.join(stagingDir, entry));
        }
      }
    }

    writeInstalledMcpConfig(stagingDir, process.execPath);

    if (process.platform !== "win32") {
      const runMcpSh = path.join(stagingDir, "bin", "run-mcp.sh");
      if (fs.existsSync(runMcpSh)) fs.chmodSync(runMcpSh, 0o755);
      const macBin = path.join(stagingDir, "bin", "gemipulse-pet");
      if (fs.existsSync(macBin)) {
        fs.chmodSync(macBin, 0o755);
        if (process.platform === "darwin") {
          runChecked("codesign", ["--verify", "--strict", macBin]);
        }
      }
    }

    // [4/5] Stop old overlay process (only for real home install) & swap plugin dir
    console.log(`[4/5] Installing plugin into ${pluginDir}...`);
    const realHome = isRunningOnHome(homeDir);
    if (realHome && process.platform === "win32") {
      stopRunningOverlayProcesses(dataConfigDir);
    }

    const swapMode = swapPluginDir(stagingDir, pluginDir, backupDir);
    console.log(`  Swap mode: ${swapMode}`);

    if (realHome) {
      if (process.platform !== "win32") {
        stopRunningOverlayProcesses(dataConfigDir);
      }
      if (fs.existsSync(legacyPluginDir)) {
        fs.rmSync(legacyPluginDir, { recursive: true, force: true });
        console.log(`  Removed legacy ${legacyPluginDir}`);
      }
      touchFileBestEffort(path.join(dataConfigDir, "pet_settings.json"));
    }

    // [5/5] Verify installed files
    console.log("[5/5] Verifying installed plugin layout...");
    const required = [
      "plugin.json",
      "mcp_config.json",
      path.join("mcp", "server.mjs"),
      path.join("mcp", "dashboard.html"),
      path.join("sidecars", "gemipulse", "main.mjs"),
      path.join("core", "platform.mjs"),
      path.join("core", "telemetry.mjs"),
    ];
    for (const rel of required) {
      const full = path.join(pluginDir, rel);
      if (!fs.existsSync(full)) {
        throw new Error(`Post-install verification failed: missing ${full}`);
      }
    }

    const installedMeta = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), "utf8"));
    console.log("");
    console.log(`GemiPulse v${installedMeta.version || "3.5.0"} installed successfully!`);
    console.log(`  Platform     : ${process.platform} (${process.arch})`);
    console.log(`  Node runtime : ${process.execPath} (v${process.versions.node})`);
    console.log(`  Plugin dir   : ${pluginDir}`);
    console.log(`  User data    : ${dataConfigDir} (preserved)`);
    if (process.platform === "win32") {
      console.log("  Next step    : Restart or reload Antigravity, then open GemiPulse from the side pane or Plugins sidebar.");
    } else if (process.platform === "darwin" && realHome) {
      // Let active Sidecar respawn gemipulse-pet cleanly (same behavior as install.sh).
      console.log("  Next step    : Sidecar will auto-reload on file change; desktop pet helper refreshes automatically.");
    }
  } finally {
    cleanupTmp();
  }
}

main().catch((err) => {
  console.error(`[gemipulse install] Failed: ${err?.message || err}`);
  process.exit(1);
});
