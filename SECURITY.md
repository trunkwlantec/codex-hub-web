# Reporting security concerns

Use the repository's private vulnerability reporting channel if enabled, or contact a maintainer privately. If no private channel is available, open a public issue requesting a confidential contact address without describing the vulnerability. Do not post credentials, session content, database dumps, unredacted screenshots or exploit details in public.

Include the affected version, deployment type, expected behavior, observed behavior and a minimal reproduction using a disposable local instance. Never test against another person's server. For suspected compromise, isolate the instance, revoke affected bindings and grants, rotate exposed credentials and review backups.

See the [operator checklist](docs/security.md). Security reports are reviewed against the most recent release. Older versions have no guaranteed backports.
