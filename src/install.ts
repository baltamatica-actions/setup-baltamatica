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

  if (process.platform === "win32") {
    const shell = await getPowerShellExecutable();
    const output = await exec.getExecOutput(
      shell,
      [
        "-NoProfile",
        "-Command",
        `(Get-Item -LiteralPath ${quoteForPowerShell(realExecutable)}).VersionInfo.ProductVersion`
      ],
      { ignoreReturnCode: true, silent: true }
    );
    const productVersion = output.stdout.trim();
    if (output.exitCode === 0 && productVersion) {
      return productVersion;
    }
    return "unknown";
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
        installCommand: inputs.installCommand,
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

function quoteForBash(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function quoteForPowerShell(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function renderInstallCommand(
  template: string,
  installer: string,
  installDir: string,
  platform = process.platform
): string {
  const quote = platform === "win32" ? quoteForPowerShell : quoteForBash;
  return template
    .replaceAll("{installer}", quote(installer))
    .replaceAll("{install-dir}", quote(installDir));
}

async function getPowerShellExecutable(): Promise<string> {
  return (await io.which("pwsh", false)) || (await io.which("powershell", true));
}

async function isWindowsElevated(): Promise<boolean> {
  if (process.platform !== "win32") {
    return true;
  }

  const shell = await getPowerShellExecutable();
  const output = await exec.getExecOutput(
    shell,
    [
      "-NoProfile",
      "-Command",
      "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"
    ],
    { ignoreReturnCode: true, silent: true }
  );

  return output.exitCode === 0 && output.stdout.trim().toLowerCase() === "true";
}

function isExtractablePackage(archiveType: NonNullable<DownloadEntry["archiveType"]>): boolean {
  return archiveType === "tar" || archiveType === "zip" || archiveType === "7z";
}

async function ensureNativeInstallerExtension(
  installer: string,
  archiveType: NonNullable<DownloadEntry["archiveType"]>
): Promise<string> {
  if (isExtractablePackage(archiveType)) {
    return installer;
  }

  const extension = `.${archiveType}`;
  if (path.extname(installer).toLowerCase() === extension) {
    return installer;
  }

  const executableInstaller = `${installer}${extension}`;
  await fs.copyFile(installer, executableInstaller);
  return executableInstaller;
}

async function installDebPackage(installer: string): Promise<void> {
  const command = [
    "set -e",
    "if command -v sudo >/dev/null 2>&1; then",
    `  sudo dpkg -i ${quoteForBash(installer)} || (sudo apt-get update && sudo apt-get install -f -y)`,
    "else",
    `  dpkg -i ${quoteForBash(installer)} || (apt-get update && apt-get install -f -y)`,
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
    `hdiutil attach ${quoteForBash(installer)} -mountpoint "$mount_dir" -nobrowse -quiet`,
    "trap 'hdiutil detach \"$mount_dir\" -quiet || true; rm -rf \"$mount_dir\"' EXIT",
    "app_path=$(find \"$mount_dir\" -maxdepth 2 -name '*.app' -type d | head -n 1)",
    "if [ -z \"$app_path\" ]; then echo 'No .app bundle found in DMG' >&2; exit 1; fi",
    `mkdir -p ${quoteForBash(installDir)}`,
    `cp -R "$app_path" ${quoteForBash(installDir)}/`,
    `copied_app=${quoteForBash(installDir)}/"$(basename "$app_path")"`,
    "cli_path=$(find \"$copied_app\" -type f -name baltamatica | head -n 1)",
    "if [ -n \"$cli_path\" ]; then",
    `  mkdir -p ${quoteForBash(path.join(installDir, "bin"))}`,
    `  ln -sf "$cli_path" ${quoteForBash(path.join(installDir, "bin", "baltamatica"))}`,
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

async function installWindowsNsisPackage(installer: string, installDir: string): Promise<void> {
  if (!(await isWindowsElevated())) {
    throw new Error(
      [
        "The Baltamatica Windows installer requires administrator privileges.",
        "The current process is not elevated, so Windows will block the NSIS installer before silent installation can start.",
        "Run this action on an elevated Windows runner, or provide a custom install-command/package that supports per-user installation."
      ].join(" ")
    );
  }

  await fs.mkdir(installDir, { recursive: true });
  const exitCode = await exec.exec(installer, ["/S", `/D=${installDir}`], {
    ignoreReturnCode: true
  });
  if (exitCode !== 0) {
    throw new Error(`Failed to install NSIS package ${installer} with exit code ${exitCode}.`);
  }
}

async function installWindowsMsiPackage(installer: string, installDir: string): Promise<void> {
  await fs.mkdir(installDir, { recursive: true });
  const exitCode = await exec.exec(
    "msiexec",
    ["/i", installer, "/qn", "/norestart", `INSTALLDIR=${installDir}`, `TARGETDIR=${installDir}`],
    { ignoreReturnCode: true }
  );
  if (exitCode !== 0) {
    throw new Error(`Failed to install MSI package ${installer} with exit code ${exitCode}.`);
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
    const shell = process.platform === "win32" ? await getPowerShellExecutable() : "bash";
    const command = process.platform === "win32" && rendered.trimStart().startsWith("'")
      ? `& ${rendered}`
      : rendered;
    const args = process.platform === "win32" ? ["-NoProfile", "-Command", command] : ["-c", command];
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

  if (process.platform === "win32" && archiveType === "exe") {
    await installWindowsNsisPackage(installer, installDir);
    return;
  }

  if (process.platform === "win32" && archiveType === "msi") {
    await installWindowsMsiPackage(installer, installDir);
    return;
  }

  if (archiveType === "exe" || archiveType === "msi" || archiveType === "pkg") {
    throw new Error(`Package type ${archiveType} is not supported on ${process.platform} without install-command.`);
  }

  throw new Error(`Unsupported native package type: ${archiveType}`);
}

async function findExecutableBinPath(
  installRoot: string,
  configuredBinPath: string,
  executableName: string
): Promise<string | undefined> {
  if (await executableExists(configuredBinPath, executableName)) {
    return configuredBinPath;
  }

  const installedBinPath = await findExecutableInInstallRoot(installRoot, executableName);
  if (installedBinPath) {
    return installedBinPath;
  }

  const fromPath = await io.which(executableName, false);
  return fromPath ? path.dirname(fromPath) : undefined;
}

async function findExecutableInInstallRoot(
  installRoot: string,
  executableName: string,
  maxDepth = 6
): Promise<string | undefined> {
  const executable = executableFileName(executableName).toLowerCase();
  const candidateDirs = [
    installRoot,
    path.join(installRoot, "bin"),
    path.join(installRoot, "Baltamatica"),
    path.join(installRoot, "Baltamatica", "bin")
  ];

  for (const dir of candidateDirs) {
    if (await executableExists(dir, executableName)) {
      return dir;
    }
  }

  async function visit(directory: string, depth: number): Promise<string | undefined> {
    if (depth > maxDepth) {
      return undefined;
    }

    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isFile() && entry.name.toLowerCase() === executable) {
        return directory;
      }
      if (entry.isDirectory()) {
        const result = await visit(fullPath, depth + 1);
        if (result) {
          return result;
        }
      }
    }

    return undefined;
  }

  return await visit(installRoot, 0);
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
  let installed = false;
  if (inputs.cache && cache.isFeatureAvailable()) {
    cacheHit = (await cache.restoreCache([installRoot], cacheKey)) === cacheKey;
    core.info(cacheHit ? `Restored Baltamatica from cache key ${cacheKey}` : "No Baltamatica cache entry found");
  }

  if (!(await findExecutableInInstallRoot(installRoot, executableName))) {
    await fs.rm(installRoot, { recursive: true, force: true });
    await fs.mkdir(installRoot, { recursive: true });
    const archive = await downloadAndVerify(entry);
    const archiveType = inferArchiveType(entry.url, entry.archiveType);
    if (isExtractablePackage(archiveType)) {
      const extractedRoot = await extractArchive(archive, installRoot, archiveType);
      const actualRoot = resolveInstalledRoot(extractedRoot, entry.rootPath ?? inputs.rootPath);
      const actualBinPath = resolveBinPath(actualRoot, entry.binPath ?? inputs.binPath);

      if (!(await executableExists(actualBinPath, executableName)) && !(await findExecutableInInstallRoot(actualRoot, executableName))) {
        throw new Error(`The Baltamatica executable was not found under ${actualRoot}. Check root-path and bin-path.`);
      }
    } else {
      const installer = await ensureNativeInstallerExtension(archive, archiveType);
      await installNativePackage(archiveType, installer, installRoot, inputs.installCommand ?? entry.installCommand);
    }
    installed = true;
  }

  const binPath = await findExecutableBinPath(installRoot, configuredBinPath, executableName);
  if (!binPath) {
    throw new Error(
      `The ${executableName} executable was not found after installation. Configure root-path/bin-path or provide install-command that places it on PATH.`
    );
  }

  if (installed && inputs.cache && cache.isFeatureAvailable()) {
    await cache.saveCache([installRoot], cacheKey);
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
