import * as core from "@actions/core";
import { emptyToUndefined, parseBoolean } from "@baltamatica-actions/common-utils";
import { setupBaltamatica, SetupInputs } from "./install";

function readInputs(): SetupInputs {
  const archiveType = emptyToUndefined(core.getInput("archive-type")) as SetupInputs["archiveType"];
  return {
    version: core.getInput("version") || "latest",
    manifestUrl: core.getInput("manifest-url", { required: true }),
    downloadUrl: emptyToUndefined(core.getInput("download-url")),
    sha256: emptyToUndefined(core.getInput("sha256")),
    archiveType,
    installCommand: emptyToUndefined(core.getInput("install-command")),
    executableName: emptyToUndefined(core.getInput("executable-name")) ?? "baltamatica",
    rootPath: emptyToUndefined(core.getInput("root-path")),
    binPath: emptyToUndefined(core.getInput("bin-path")) ?? "bin",
    cache: parseBoolean(core.getInput("cache"), false),
    installDir: emptyToUndefined(core.getInput("install-dir")),
    installSystemDependencies: core.getInput("install-system-dependencies") || "auto"
  };
}

async function run(): Promise<void> {
  try {
    await setupBaltamatica(readInputs());
  } catch (error) {
    core.setFailed(error instanceof Error ? error.message : String(error));
  }
}

void run();
