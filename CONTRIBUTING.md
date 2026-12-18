# Contributing

Use the [local setup](LOCAL.md) and read the [architecture overview](docs/architecture.md). Keep reports and fixtures synthetic. Report security problems [privately](SECURITY.md).

- Explain the user-visible behavior and include a focused regression test.
- Run npm ci, npm run client:pack, npm test and npm run test:portal-ui. Check the Windows UI for connector changes. Keep production credentials and local build outputs out of Git.
- After a runtime dependency change, run node scripts/notices.mjs and review changes to licenses and corresponding sources.
- For a release, update package.json and package-lock.json together, refresh version references in guides, update CHANGELOG.md and verify a clean build. Tag the reviewed commit with v followed by the package version. The release workflow publishes a Windows ZIP, a source ZIP, SHA-256 checksums and a versioned GHCR image when a matching tag is pushed to a configured remote.

Contributions are accepted under the [MIT License](LICENSE). Submit only material you have permission to distribute.
