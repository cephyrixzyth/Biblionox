# Biblionox

A self-hosted library for everything you read and listen to: ebooks, audiobooks, comics, manga,
podcasts, magazines and the physical books on your shelves. It runs on your own server in one
container, and you reach it from a browser, the iOS and Android apps, a Kobo or KOReader
e-reader, or any reading app that opens OPDS catalogues.

> Status: alpha. Every planned feature is in and it runs day to day on a home server; expect
> rough edges, and back up before you upgrade.

## What it does

- **Reads and plays in the browser.** Ebook, PDF and comic readers (CBZ, CBR, CB7, CBT), an
  audiobook and podcast player with chapters, bookmarks, sleep timer, speed and Up Next, and
  read-along that highlights the text as the narrator speaks. PDFs can be marked up with
  highlights, pinned notes and handwriting, in the browser and in the phone apps, and saved as
  a copy with the marks in it.
- **Reads your folders where they are.** Point a library at a folder and Biblionox finds the
  books, covers and series in it, reads the details inside EPUB and CBZ files, and rescans on a
  schedule. Nothing is moved or renamed unless
  you drop files into the inbox to be filed.
- **Phone apps** for iOS and Android with offline downloads, CarPlay, Android Auto, casting,
  widgets and shortcuts. The web app can also be installed from the browser.
- **Syncs with your devices.** Kobo e-readers, KOReader, OPDS apps and e-readers that take books
  by email. Your place follows you between all of them.
- **Podcasts and periodicals.** Follow feeds, download new episodes automatically, keep only what
  you want, import and export OPML, read transcripts; magazines and newspapers by issue.
- **Your reading journal.** Want to read, reading and finished; ratings, reviews, read history,
  yearly goals and stats, with tracker sync and history import from other apps.
- **Shelves and search.** Manual shelves, smart shelves that fill themselves from a filter, and
  one search across titles, people, series and the text inside your books.
- **A Home of your own.** Each person chooses the rows they see, with deals in shops and free
  books alongside their own library.
- **Housekeeping.** Metadata for books, audiobooks, comics and manga, written back into the files
  if you like; duplicate and health checks; highlights and notes; scanned-PDF OCR; physical books
  with barcode scanning, loans and shelf locations.
- **Everyone in the house.** Accounts with single sign-on, two-step codes, proxy sign-in and API
  keys; per-person library access, age ratings and a kids mode; notifications by push, webhook,
  ntfy or Apprise; the interface in your language.
- **Reading with others.** People on the same server can share what they read, follow each other,
  like and comment, recommend books, read a book together and earn achievements. Nothing leaves
  the server.
- **Recaps and a book guide** (optional, with an AI service set up): the story so far and the
  book's characters and terms, for ebooks, PDFs and audiobooks, holding back what is past your
  place.
- **Works with other apps.** Comic reader apps, book manager tools and AI assistants (over MCP)
  can use your library, with the same accounts, API keys and limits as everything else.
- **Getting new books** (optional): follows, a wanted list, requests from other people, comic
  and manga sources, and your own indexers and download clients. Backing up your Audible and
  Kobo purchases is there too, off by default.
- **Plugins** for anything else, kept in a folder of your own.

Coming from Listening Room or Audiobookshelf? The importers bring your library and listening
progress across without touching the old server or your files.

## Install

```sh
docker compose -f deploy/docker-compose.yml up -d
```

Then open `http://<your server>:3333` and create the first admin. The full steps, including
Unraid, are in [docs/install.md](docs/install.md). Coming from another app? See
[Upgrade from Listening Room](docs/upgrade-from-listening-room.md) or
[Import from Audiobookshelf](docs/upgrade-from-audiobookshelf.md).

| | |
| --- | --- |
| Image | `ghcr.io/cephyrixzyth/biblionox` |
| Port | `3333` |
| App data | `/data` (database, settings, covers and cache: back this up) |
| Book folders | mount them anywhere, for example `/books`, `/audiobooks`, `/comics` |
| Databases | SQLite built in; PostgreSQL, MySQL, MariaDB or SQL Server with `DB_DIALECT` |

Every setting is in [docs/configuration.md](docs/configuration.md), and the whole manual starts at
[docs/README.md](docs/README.md).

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
| `deploy/` | Docker Compose files, Unraid template, demo server |
| `docs/` | Documentation and its site ([docs/README.md](docs/README.md)) |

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
