import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isSameResolvedPath } from "./platform.mjs";

export const DEFAULT_CONFIG_DIR = path.join(os.homedir(), ".gemini", "config", "gemipulse");
export const LEGACY_CONFIG_DIR = path.join(os.homedir(), ".gemini", "config", "agy-pet-monitor");

const MIGRATED_FILES = Object.freeze([
  "pet_settings.json",
  "quota_config.json",
  "quota_snapshot.json",
  "pricing.json",
]);

/**
 * One-time non-destructive migration from legacy ~/.gemini/config/agy-pet-monitor
 * to ~/.gemini/config/gemipulse when the new default config dir does not exist yet.
 */
export function ensureMigratedConfigDir(configDir = DEFAULT_CONFIG_DIR, options = {}) {
  try {
    const targetDir = options.targetDir || DEFAULT_CONFIG_DIR;
    const legacyDir = options.legacyDir || LEGACY_CONFIG_DIR;

    if (!configDir || !isSameResolvedPath(configDir, targetDir)) {
      return false;
    }
    if (fs.existsSync(targetDir) || !fs.existsSync(legacyDir)) {
      return false;
    }

    fs.mkdirSync(targetDir, { recursive: true });

    for (const fileName of MIGRATED_FILES) {
      const src = path.join(legacyDir, fileName);
      const dst = path.join(targetDir, fileName);
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        try {
          if (fs.statSync(src).isFile()) {
            fs.copyFileSync(src, dst);
          }
        } catch {
          // Best-effort per-file copy
        }
      }
    }

    const srcPetsDir = path.join(legacyDir, "pets");
    const dstPetsDir = path.join(targetDir, "pets");
    if (fs.existsSync(srcPetsDir) && !fs.existsSync(dstPetsDir)) {
      try {
        if (fs.statSync(srcPetsDir).isDirectory()) {
          fs.cpSync(srcPetsDir, dstPetsDir, { recursive: true });
        }
      } catch {
        // Best-effort directory copy
      }
    }

    return true;
  } catch {
    return false;
  }
}
