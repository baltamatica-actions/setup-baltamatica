# Release Checklist

1. Publish Baltamatica runtime archives for every supported platform.
2. Compute SHA-256 checksums.
3. Update `manifest.json` and validate it.
4. Run the local validation suite:

```bash
npm ci
npm run build
npm test
npm run lint
npm run validate:manifest
npm run validate:links
git diff --exit-code -- dist
```

5. Run the `Installer Smoke` workflow on each platform being promoted.
6. Create an immutable semantic version tag such as `v1.0.0`.
7. Move the major tag, such as `v1`, only after the versioned tag passes CI.

The release manifest is the contract between Baltamatica runtime publishing and
this setup action. Avoid changing action code for ordinary Baltamatica runtime
releases.
