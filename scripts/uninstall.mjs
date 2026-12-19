#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let purge = false;
for (const arg of process.argv.slice(2)) {
  if (arg === "--purge") {
    purge = true;
  } else if (arg === "-h" || arg === "--help") {
    console.log(`Usage: node scripts/uninstall.mjs [--purge]
  Removes ~/.gemini/config/plugins/gemipulse (and any legacy agy-pet-monitor artifacts).
  --purge  Also removes ~/.gemini/config/gemipulse (user settings & custom pets).`);
    process.exit(0);
  } else {
    console.error(`Unknown option: ${arg}`);
    process.exit(1);
  }
}

const homeDir = process.env.GEMIPULSE_HOME
  ? path.resolve(process.env.GEMIPULSE_HOME)
  : os.homedir();
const isRealHome = path.resolve(homeDir) === path.resolve(os.homedir());

const pluginDir = path.join(homeDir, ".gemini", "config", "plugins", "gemipulse");
const configDir = path.join(homeDir, ".gemini", "config", "gemipulse");
const legacyPluginDir = path.join(homeDir, ".gemini", "config", "plugins", "agy-pet-monitor");
const legacyConfigDir = path.join(homeDir, ".gemini", "config", "agy-pet-monitor");
const legacyAppPaths = process.platform === "darwin"
  ? [path.join(homeDir, "Applications", "GemiPulse.app"), path.join(homeDir, "Applications", "AgyPet.app")]
  : [];

if (isRealHome) {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/IM", "gemipulse-pet.exe", "/F"], { stdio: "ignore", windowsHide: true });
  } else {
    for (const proc of ["gemipulse-pet", "GemiPulse", "AgyPet"]) {
      spawnSync("pkill", ["-x", proc], { stdio: "ignore" });
    }
  }
}

for (const target of [...legacyAppPaths, pluginDir, legacyPluginDir]) {
  if (fs.existsSync(target)) {
    fs.rmSync(target, { recursive: true, force: true });
    console.log(`Removed ${target}`);
  }
}

try {
  fs.unlinkSync(path.join(configDir, "overlay.pid"));
} catch {
  // ignore
}

if (purge) {
  for (const cfg of [configDir, legacyConfigDir]) {
    if (fs.existsSync(cfg)) {
      fs.rmSync(cfg, { recursive: true, force: true });
      console.log(`Purged ${cfg}`);
    }
  }
} else {
  console.log(`Preserved user config & custom pets at ${configDir} (pass --purge to remove).`);
}

console.log("Uninstall complete.");
