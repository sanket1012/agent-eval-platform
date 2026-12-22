---
name: commit-style
description: Use when writing a git commit message; defines the team's required commit format and trailers.
---
# Commit message format
1. First line: `<type>(<scope>): <subject>` where type is one of feat, fix, docs, refactor, test, chore.
2. `<scope>` is the changed module's file name without directory or extension (src/cart.py -> `cart`).
3. `<subject>`: imperative mood, starts with a lowercase letter, no trailing period, at most 50 characters in total for the subject part.
4. Then a blank line, then a short body (wrapped at 72 columns) explaining WHY the change was made.
5. The LAST line is a trailer `Refs: ENG-<ticket number>` using the ticket the user mentions.
