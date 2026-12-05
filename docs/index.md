---
okf_version: "0.2"
---

# Namzu documentation

This directory is an [OKF v0.2](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md) knowledge bundle. Every page is a concept with YAML frontmatter and a `type`; each directory lists itself in an `index.md`; `log.md` records what changed. Pages are written as the code they describe changes, and a page is added to this index when it is added to the bundle.

# Sections

* [cli](cli/) - The operator application.
* [sdk](sdk/) - The kernel.
* [postmortems](postmortems/) - Incidents the repository has paid for, and the failure classes they share.

# Pages

* [Namzu Project Security Report](security-report.md) - Source-based security assessment at f58a086f, its sixteen findings, and a status delta re-verified against a later main.
* [SDK and CLI test scratch directories](test-scratch-directories.md) - Temporary roots and the Unix socket path budget for test runs.
