# Contributing to Ruru Chess

Thank you for your interest in contributing. Ruru Chess is a solo open-source project, so small, focused pull requests are the easiest to review and merge.

## Local setup

Requires Node.js 24.11 or newer:

```sh
npm install
npm run dev
```

Before opening a pull request, run `npm run typecheck` and `npm test`.

## Pull requests and style

- Target the `main` branch with small, single-purpose changes.
- For bug fixes and small improvements, a direct PR is fine. For larger features or UI changes, opening a quick issue first helps avoid wasted or duplicate work.
- Follow the existing TypeScript/React style, keep English comments in code, and use LF line endings (configured in `.gitattributes`).
- Do not include copyrighted books, commercial databases, or book titles/publishers in code comments or tests.
- All contributions are licensed under GPL-3.0-or-later (matching the repository license).
