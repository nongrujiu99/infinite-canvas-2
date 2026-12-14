# Infinite Canvas Documentation Index

## Overview

- [Quick Start](/docs/overview/quick-start)
- [Features](/docs/overview/features)
- [Deploy on Render](/docs/overview/render)
- [Docker Deployment](/docs/overview/docker)
- [Third-party Prompt Sources](/docs/overview/third-party-prompt-repositories)

## Canvas Guide

- [Canvas Node Guide](/docs/canvas/canvas-node-manual)
- [Canvas Shortcuts](/docs/canvas/canvas-shortcuts)

## Development and Data

- [Local Development](/docs/development/local-development)
- [Canvas Data Structure](/docs/development/canvas-data-structure)

## Security

- [Report a Vulnerability](/docs/support/security)

## Project Progress

- [AI Engineering Memory & Pitfalls](./ai-memory.md)
- [Changelog](/docs/progress/changelog)
- [Pending Tests](/docs/progress/pending-test)
- [TODO](/docs/progress/todo)

## Notes

- Canvas projects and My Assets are primarily stored in the browser. WebDAV or Cloudflare D1/R2 shared sync (when deployed on Cloudflare Workers) can be used for cross-device synchronization.
- AI API keys stay strictly in the local browser, which sends requests directly to configured model endpoints and never syncs keys to shared cloud storage.
