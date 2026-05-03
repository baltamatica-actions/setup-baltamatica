# Set up Baltamatica

Use this GitHub Action to install Baltamatica on Linux, macOS, or Windows
runners and add the `baltamatica` executable to `PATH`.

```yaml
steps:
  - uses: actions/checkout@v6
  - uses: baltamatica-actions/setup-baltamatica@v1
    with:
      version: latest
      cache: true
  - uses: baltamatica-actions/run-command@v1
    with:
      command: "disp('hello from Baltamatica')"
```

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `version` | `latest` | Version to install, such as `latest`, `1.2.0`, or `nightly`. |
| `manifest-url` | Release manifest in this repository | URL or local path to the release manifest. |
| `download-url` | empty | Direct archive URL or local path override, useful for private mirrors and testing. |
| `sha256` | empty | SHA-256 checksum for `download-url`. |
| `archive-type` | inferred | Package type for `download-url`: `tar`, `zip`, `7z`, `deb`, `dmg`, `exe`, `msi`, or `pkg`. |
| `install-command` | empty | Custom native installer command. Use `{installer}` and `{install-dir}` placeholders. |
| `executable-name` | `baltamatica` | Executable name to find after installation. |
| `root-path` | empty | Relative path inside the extracted archive that contains the install root. |
| `bin-path` | `bin` | Relative path from the install root to the executable directory. |
| `cache` | `false` | Store the installation in GitHub Actions cache. |
| `install-dir` | runner tool cache | Directory where Baltamatica is installed. |
| `install-system-dependencies` | `auto` | Reserved for Linux dependency installation policy. |

## Release Manifest

The action resolves `version + os + arch` through a JSON manifest:

```json
{
  "latest": "1.2.0",
  "versions": {
    "1.2.0": {
      "linux-x64": {
        "url": "https://www.baltamatica.com/software/baltamatica_Linux/x86/baltamatica_2025_linux_amd64.deb",
        "archiveType": "deb"
      }
    }
  }
}
```

Keep the manifest in this repository or point `manifest-url` at an internal
mirror. This lets Baltamatica release new runtime packages without changing
Action code.

The current public Baltamatica 2025 manifest uses upstream native installers:

| Platform | Upstream package |
| --- | --- |
| Linux x64 | `.deb` |
| Linux arm64 | `.deb` |
| macOS x64 | `.dmg` |
| macOS arm64 | `.dmg` |
| Windows x64 | `.exe` |

Linux `.deb` packages are installed with `dpkg` by default. macOS `.dmg`
packages are mounted and the first `.app` bundle is copied into the tool cache;
if a `baltamatica` CLI is found inside the app bundle, the action links it into
the cached `bin` directory. Windows `.exe` installers are treated as NSIS
installers by default and run silently with `/S /D=<install-dir>`; Windows
`.msi` packages run through `msiexec /qn /norestart`. The public Baltamatica
Windows installer requires administrator privileges, so use an elevated Windows
runner or a package that supports per-user installation. Use `install-command`
only when a private mirror publishes a different installer technology.

Validate manifest structure and public links with:

```bash
npm run validate:manifest
npm run validate:links
```

See [PLATFORM-VALIDATION.md](PLATFORM-VALIDATION.md) for the current native
installer validation matrix and the exact Baltamatica 2025 CLI flags verified
on macOS and Windows package metadata.

## Licensing

For private repositories or commercial features, set a CI license token as an
environment secret:

```yaml
env:
  BALTAMATICA_LICENSE_TOKEN: ${{ secrets.BALTAMATICA_LICENSE_TOKEN }}
```

Do not pass license tokens as regular action inputs.
