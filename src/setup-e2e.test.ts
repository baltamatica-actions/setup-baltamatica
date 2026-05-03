import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as tar from "tar";
import { setupBaltamatica } from "./install";

describe("setup-baltamatica E2E", () => {
  let server: http.Server | undefined;

  beforeEach(() => {
    delete process.env.GITHUB_PATH;
    delete process.env.GITHUB_OUTPUT;
    process.env.RUNNER_TEMP = os.tmpdir();
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
    server = undefined;
  });

  it("downloads, extracts, adds PATH, and reads version from a runtime archive", async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "setup-baltamatica-"));
    const packageRoot = path.join(tempRoot, "package", "Baltamatica");
    const bin = path.join(packageRoot, "bin");
    await fs.mkdir(bin, { recursive: true });
    const executableName = process.platform === "win32" ? "node" : "baltamatica";
    if (process.platform === "win32") {
      await fs.copyFile(process.execPath, path.join(bin, "node.exe"));
    } else {
      await fs.writeFile(
        path.join(bin, "baltamatica"),
        "#!/usr/bin/env sh\nif [ \"$1\" = \"--version\" ]; then echo 'Baltamatica 9.9.9'; else echo ok; fi\n",
        { mode: 0o755 }
      );
    }

    const archivePath = path.join(tempRoot, "baltamatica.tgz");
    await tar.create(
      {
        gzip: true,
        cwd: path.join(tempRoot, "package"),
        file: archivePath
      },
      ["Baltamatica"]
    );

    server = http.createServer(async (_request, response) => {
      response.setHeader("content-type", "application/gzip");
      response.end(await fs.readFile(archivePath));
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected TCP server address");
    }

    const installDir = path.join(tempRoot, "install");
    const result = await setupBaltamatica({
      version: "9.9.9",
      manifestUrl: "unused",
      downloadUrl: `http://127.0.0.1:${address.port}/baltamatica.tgz`,
      archiveType: "tar",
      rootPath: "Baltamatica",
      binPath: "bin",
      executableName,
      cache: false,
      installDir,
      installSystemDependencies: "auto"
    });

    expect(result.root).toBe(path.join(installDir, "Baltamatica"));
    if (process.platform === "win32") {
      expect(result.version).toContain(process.version.replace(/^v/, "").split(".")[0]);
    } else {
      expect(result.version).toBe("Baltamatica 9.9.9");
    }
  }, 20_000);
});
