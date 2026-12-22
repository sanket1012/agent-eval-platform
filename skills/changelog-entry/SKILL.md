---
name: changelog-entry
description: Use when adding an entry to CHANGELOG.md; defines section, wording and link format.
---
# Changelog entries
- New entries go under `## [Unreleased]`, in the matching subsection (`### Added`, `### Changed`, `### Fixed`), never in a released version.
- Entry format, exactly: `- <Past-tense sentence starting with a verb>. ([#<PR>](https://git.example.com/pr/<PR>)) @<author>`
  Example: `- Fixed the crash on empty carts. ([#311](https://git.example.com/pr/311)) @dana`
- Newest entries first inside a subsection. Do not modify existing entries (older ones use a legacy format; leave them as they are).
