import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as cache from "@actions/cache";
import * as core from "@actions/core";
import * as exec from "@actions/exec";
import * as io from "@actions/io";
import {
  DownloadEntry,
  downloadAndVerify,
  extractArchive,
  getDownloadEntry,
  getPlatformInfo,
  inferArchiveType,
  readJsonFromFileOrUrl,
  ReleaseManifest,
  resolveBinPath,
  resolveInstalledRoot,
  resolveVersion
} from "@baltamatica-actions/common-utils";

export interface SetupInputs {
  version: string;
  manifestUrl: string;
  downloadUrl?: string;
  sha256?: string;
  archiveType?: DownloadEntry["archiveType"];
  installCommand?: string;
  executableName?: string;
  rootPath?: string;
  binPath?: string;
  cache: boolean;
  installDir?: string;
  installSystemDependencies: string;
}

export interface SetupResult {
  root: string;
  version: string;
  cacheHit: boolean;
}

function hashKey(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 16);
}

function defaultInstallDir(version: string, platformKey: string): string {
  const toolCache = process.env.RUNNER_TOOL_CACHE;
  if (toolCache) {
    return path.join(toolCache, "baltamatica", version, platformKey);
  }
  return path.join(os.homedir(), ".baltamatica-actions", version, platformKey);
}

function executableFileName(executableName: string): string {
  return process.platform === "win32" && !executableName.endsWith(".exe")
    ? `${executableName}.exe`
    : executableName;
}

async function executableExists(binPath: string, executableName: string): Promise<boolean> {
  const executable = path.join(binPath, executableFileName(executableName));
  try {
    await fs.access(executable);
    return true;
  } catch {
    return false;
  }
}

async function queryVersion(binPath: string, executableName: string): Promise<string> {
  const executable = path.join(binPath, executableFileName(executableName));
  const realExecutable = await fs.realpath(executable).catch(() => executable);
  const macInfoPlist = path.resolve(path.dirname(realExecutable), "..", "Info.plist");
  try {
    await fs.access(macInfoPlist);
    const output = await exec.getExecOutput(
      "/usr/libexec/PlistBuddy",
      ["-c", "Print :CFBundleShortVersionString", macInfoPlist],
      { ignoreReturnCode: true, silent: true }
    );
    const plistVersion = output.stdout.trim();
    if (output.exitCode === 0 && plistVersion) {
      return plistVersion;
    }
  } catch {
    // Fall through to CLI probing on non-macOS layouts.
  }

  const output = await exec.getExecOutput(executable, ["--version"], {
    ignoreReturnCode: true,
    silent: true
  });

  const firstLine = output.stdout.trim().split(/\r?\n/)[0]?.trim();
  return firstLine || "unknown";
}

async function resolveDownload(inputs: SetupInputs, platformKey: ReturnType<typeof getPlatformInfo>["key"]): Promise<{ version: string; entry: DownloadEntry }> {
  if (inputs.downloadUrl) {
    return {
      version: inputs.version || "custom",
      entry: {
        url: inputs.downloadUrl,
        sha256: inputs.sha256,
        archiveType: inputs.archiveType,
        rootPath: inputs.rootPath,
        binPath: inputs.binPath
      }
    };
  }

  const manifest = await readJsonFromFileOrUrl<ReleaseManifest>(inputs.manifestUrl);
  const version = resolveVersion(inputs.version, manifest);
  const entry = getDownloadEntry(manifest, inputs.version, platformKey);
  return { version, entry };
}

function quoteForShell(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function renderInstallCommand(template: string, installer: string, installDir: string): string {
  return template
    .replaceAll("{installer}", quoteForShell(installer))
    .replaceAll("{install-dir}", quoteForShell(installDir));
}

function isExtractablePackage(archiveType: NonNullable<DownloadEntry["archiveType"]>): boolean {
  return archiveType === "tar" || archiveType === "zip" || archiveType === "7z";
}

async function installDebPackage(installer: string): Promise<void> {
  const command = [
    "set -e",
    "if command -v sudo >/dev/null 2>&1; then",
    `  sudo dpkg -i ${quoteForShell(installer)} || (sudo apt-get update && sudo apt-get install -f -y)`,
    "else",
    `  dpkg -i ${quoteForShell(installer)} || (apt-get update && apt-get install -f -y)`,
    "fi"
  ].join("\n");
  const exitCode = await exec.exec("bash", ["-c", command], { ignoreReturnCode: true });
  if (exitCode !== 0) {
    throw new Error(`Failed to install Debian package ${installer}.`);
  }
}

async function installDmgPackage(installer: string, installDir: string): Promise<void> {
  const command = [
    "set -e",
    "mount_dir=$(mktemp -d)",
    `hdiutil attach ${quoteForShell(installer)} -mountpoint "$mount_dir" -nobrowse -quiet`,
    "trap 'hdiutil detach \"$mount_dir\" -quiet || true; rm -rf \"$mount_dir\"' EXIT",
    "app_path=$(find \"$mount_dir\" -maxdepth 2 -name '*.app' -type d | head -n 1)",
    "if [ -z \"$app_path\" ]; then echo 'No .app bundle found in DMG' >&2; exit 1; fi",
    `mkdir -p ${quoteForShell(installDir)}`,
    `cp -R "$app_path" ${quoteForShell(installDir)}/`,
    `copied_app=${quoteForShell(installDir)}/"$(basename "$app_path")"`,
    "cli_path=$(find \"$copied_app\" -type f -name baltamatica | head -n 1)",
    "if [ -n \"$cli_path\" ]; then",
    `  mkdir -p ${quoteForShell(path.join(installDir, "bin"))}`,
    `  ln -sf "$cli_path" ${quoteForShell(path.join(installDir, "bin", "baltamatica"))}`,
    "else",
    "  echo 'No baltamatica CLI executable found inside copied .app bundle' >&2",
    "  exit 1",
    "fi"
  ].join("\n");
  const exitCode = await exec.exec("bash", ["-c", command], { ignoreReturnCode: true });
  if (exitCode !== 0) {
    throw new Error(`Failed to install DMG package ${installer}.`);
  }
}

async function installNativePackage(
  archiveType: NonNullable<DownloadEntry["archiveType"]>,
  installer: string,
  installDir: string,
  installCommand?: string
): Promise<void> {
  if (installCommand?.trim()) {
    const rendered = renderInstallCommand(installCommand, installer, installDir);
    const shell = process.platform === "win32" ? "pwsh" : "bash";
    const args = process.platform === "win32" ? ["-NoProfile", "-Command", rendered] : ["-c", rendered];
    const exitCode = await exec.exec(shell, args, { ignoreReturnCode: true });
    if (exitCode !== 0) {
      throw new Error(`Custom install-command failed with exit code ${exitCode}.`);
    }
    return;
  }

  if (archiveType === "deb") {
    await installDebPackage(installer);
    return;
  }

  if (archiveType === "dmg") {
    await installDmgPackage(installer, installDir);
    return;
  }

  if (archiveType === "exe" || archiveType === "msi" || archiveType === "pkg") {
    throw new Error(
      `Package type ${archiveType} requires a silent installer command. Set install-command using {installer} and {install-dir}.`
    );
  }

  throw new Error(`Unsupported native package type: ${archiveType}`);
}

async function findExecutableBinPath(
  configuredBinPath: string,
  executableName: string
): Promise<string | undefined> {
  if (await executableExists(configuredBinPath, executableName)) {
    return configuredBinPath;
  }

  const fromPath = await io.which(executableName, false);
  return fromPath ? path.dirname(fromPath) : undefined;
}

export async function setupBaltamatica(inputs: SetupInputs): Promise<SetupResult> {
  const platform = getPlatformInfo();
  const { version, entry } = await resolveDownload(inputs, platform.key);
  const installRoot = path.resolve(inputs.installDir || defaultInstallDir(version, platform.key));
  const executableName = inputs.executableName ?? "baltamatica";
  const configuredBinPath = resolveBinPath(resolveInstalledRoot(installRoot, entry.rootPath ?? inputs.rootPath), entry.binPath ?? inputs.binPath);
  const cacheKey = `baltamatica-${platform.key}-${version}-${hashKey(entry.url + (entry.sha256 ?? ""))}`;

  core.info(`Setting up Baltamatica ${version} for ${platform.key}`);
  if (inputs.installSystemDependencies !== "auto" && inputs.installSystemDependencies !== "false") {
    core.warning("Automatic system dependency installation is reserved for Baltamatica runtime packages that publish dependency metadata.");
  }

  let cacheHit = false;
  if (inputs.cache && cache.isFeatureAvailable()) {
    cacheHit = (await cache.restoreCache([installRoot], cacheKey)) === cacheKey;
    core.info(cacheHit ? `Restored Baltamatica from cache key ${cacheKey}` : "No Baltamatica cache entry found");
  }

  if (!(await executableExists(configuredBinPath, executableName))) {
    await fs.rm(installRoot, { recursive: true, force: true });
    await fs.mkdir(installRoot, { recursive: true });
    const archive = await downloadAndVerify(entry);
    const archiveType = inferArchiveType(entry.url, entry.archiveType);
    if (isExtractablePackage(archiveType)) {
      const extractedRoot = await extractArchive(archive, installRoot, archiveType);
      const actualRoot = resolveInstalledRoot(extractedRoot, entry.rootPath ?? inputs.rootPath);
      const actualBinPath = resolveBinPath(actualRoot, entry.binPath ?? inputs.binPath);

      if (!(await executableExists(actualBinPath, executableName))) {
        throw new Error(`The Baltamatica executable was not found in ${actualBinPath}. Check root-path and bin-path.`);
      }
    } else {
      await installNativePackage(archiveType, archive, installRoot, inputs.installCommand);
    }

    if (inputs.cache && cache.isFeatureAvailable()) {
      await cache.saveCache([installRoot], cacheKey);
    }
  }

  const binPath = await findExecutableBinPath(configuredBinPath, executableName);
  if (!binPath) {
    throw new Error(
      `The ${executableName} executable was not found after installation. Configure root-path/bin-path or provide install-command that places it on PATH.`
    );
  }

  core.addPath(binPath);
  const installedVersion = await queryVersion(binPath, executableName);
  core.setOutput("baltamatica-root", resolveInstalledRoot(installRoot, entry.rootPath ?? inputs.rootPath));
  core.setOutput("baltamatica-version", installedVersion);
  core.setOutput("cache-hit", cacheHit ? "true" : "false");

  return {
    root: resolveInstalledRoot(installRoot, entry.rootPath ?? inputs.rootPath),
    version: installedVersion,
    cacheHit
  };
}
