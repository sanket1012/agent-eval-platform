---
name: release-procedure
description: Use when preparing or cutting a release; the exact ordered steps, including the preflight check and release-notes format.
---
# Release procedure (follow in order)
1. Write the new version string into the `VERSION` file first (single line).
2. THEN run `sh scripts/preflight.sh`. It prints `PREFLIGHT-OK token=<8 hex chars>`. The token depends on the current VERSION, so a token
   produced before step 1 is invalid.
3. In `RELEASE_NOTES.md` add a new section at the end of the file, headed `## v<version>`, with exactly two lines below it:
   `preflight: <token>` and `approved-by: release-bot`. Keep older sections untouched.
