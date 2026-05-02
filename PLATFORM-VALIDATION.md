# Platform Installation Validation

This document records real installer behavior verified for Baltamatica Actions.

## Baltamatica 2025 Public Packages

| Platform | Package | Silent install support in action | Validation status |
| --- | --- | --- | --- |
| Linux x64 | `baltamatica_2025_linux_amd64.deb` | `dpkg -i`, then `apt-get install -f -y` when needed | Link validated; install requires an Ubuntu runner. |
| Linux arm64 | `baltamatica_2025_linux_arm64.deb` | `dpkg -i`, then `apt-get install -f -y` when needed | Link validated; install requires an ARM64 Ubuntu runner. |
| macOS x64 | `baltamatica_2025_macos_x86_64.dmg` | Mount DMG, copy `.app`, link bundled CLI into `bin` | Link validated; install should match arm64 DMG layout. |
| macOS arm64 | `baltamatica_2025_macos_arm64.dmg` | Mount DMG, copy `.app`, link bundled CLI into `bin` | Fully validated on macOS arm64. |
| Windows x64 | `baltamatica_2025_win_x86_64.exe` | Requires `install-command` until official silent flags are confirmed | Link validated; silent flags still need a Windows runner. |

## macOS arm64 Results

Validated package:

```text
https://www.baltamatica.com/software/baltamatica_macOS/arm/baltamatica_2025_macos_arm64.dmg
sha256: 3a93b3807f86cbda89013ce9e9aa3bc4cd46353ebaca38d34c25beb53efd6280
```

DMG layout:

```text
Baltamatica.app
Applications
```

Bundled CLI executables found under `Baltamatica.app/Contents/MacOS`:

```text
baltamatica
baltamatica.sh
baltamaticaC.sh
bex
latex_renderer
```

Version metadata:

```text
CFBundleShortVersionString: 2025
CFBundleVersion: 2025
CFBundleExecutable: baltamatica.sh
```

The action installs this DMG by mounting it with `hdiutil`, copying
`Baltamatica.app` into the action install directory, and creating:

```text
<install-dir>/bin/baltamatica -> <install-dir>/Baltamatica.app/Contents/MacOS/baltamatica
```

## CLI Contract Verified

Baltamatica 2025 supports:

```bash
baltamatica -h
baltamatica -nodesktop -s "disp('hello from Baltamatica')"
baltamatica -nodesktop -m ci/check.m
baltamatica -nodesktop -r "disp('MATLAB-compatible command flag')"
```

Notes:

- `--batch` and `--script` are not supported by Baltamatica 2025.
- `--version` does not return promptly on the tested macOS build, so the setup
  action reads macOS bundle metadata before falling back to CLI probing.
- Script execution accepts `.m` files. A `.balt` script produced "only M files
  are supported" on the tested build.

## Remaining Platform Work

Run these checks on native CI runners before moving the `v1` tag:

```bash
npm run validate:manifest
npm run validate:links
```

Linux:

```yaml
runs-on: ubuntu-latest
steps:
  - uses: actions/checkout@v6
  - uses: baltamatica-actions/setup-baltamatica@v1
    with:
      version: latest
  - uses: baltamatica-actions/run-command@v1
    with:
      command: "disp('linux smoke')"
```

Windows requires confirmation of official silent installer flags. Until then,
use a custom installer command:

```yaml
- uses: baltamatica-actions/setup-baltamatica@v1
  with:
    download-url: https://www.baltamatica.com/software/baltamatica_Windows/baltamatica_2025_win_x86_64.exe
    archive-type: exe
    install-command: "{installer} /S /D={install-dir}"
```

Replace the example command above with the officially validated Baltamatica
Windows silent-install flags.
