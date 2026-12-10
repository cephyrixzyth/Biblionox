# Biblionox

A self-hosted library for ebooks, audiobooks, comics, manga, podcasts and
physical books, with built-in readers, a player, device sync and a plugin
system for everything else.

> Status: early development (milestone M0). Not ready for use.

## Layout

| Path | What it is |
| --- | --- |
| `server/` | API server (Node.js, TypeScript, Express, Sequelize) |
| `web/` | Web app and installable PWA (React, Vite), served by the server |
| `mobile/` | iOS and Android apps (React Native with Expo) |
| `packages/sdk` | Plugin SDK: manifest, permissions, extension points |
| `packages/api-client` | Typed API client shared by web and mobile |
| `packages/ui` | Design tokens and shared components |
| `services/` | Optional heavy services that run as separate containers |
| `services/aligner` | Read-along alignment service ([docs/read-along.md](docs/read-along.md)) |
| `plugins/` | Your local plugins (gitignored) |
| `docs/` | Documentation, including [acquisition](docs/acquisition.md) (follows, downloads, requests) and [store import](docs/store-import.md) |

## Databases

SQLite is the default. PostgreSQL, MySQL, MariaDB and Microsoft SQL Server
can be chosen with `DB_DIALECT`; see `.env.example`. CI runs the server tests
against all five.

## Development

```sh
npm install      # also installs the git hooks in .githooks/
npm run build
npm test
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before your first commit.

## Licence

AGPL-3.0-only. If you run a modified Biblionox for others over a network,
you must offer them its source; set `BIBLIONOX_SOURCE_URL` so the app links
to it. Bundled dependencies and their licences are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). The phone apps carry one
extra permission, for linking Google's Cast and barcode-scanning libraries:
see [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md).
