# Biblionox

A self-hosted library for everything you read and listen to: ebooks, audiobooks, comics, manga,
podcasts, magazines and the physical books on your shelves. One container; reach it from a
browser, the iOS and Android apps, a Kobo or KOReader e-reader, or any OPDS reading app.

**Platforms:** linux/amd64, linux/arm64 · **Port:** 3333 · **Licence:** AGPL-3.0-only ·
**Status:** alpha

## What it does

- Ebook, PDF and comic readers (CBZ, CBR, CB7, CBT) and an audiobook and podcast player in the
  browser, with read-along that highlights the text as the narrator speaks. PDFs can be marked
  up with highlights, pinned notes and handwriting, and saved as a copy with the marks in it.
- Reads your folders where they are, takes titles, authors and series from inside EPUB and CBZ
  files, and rescans on a schedule. Nothing is moved or renamed
  unless you use the inbox.
- iOS and Android apps with offline downloads, CarPlay, Android Auto and casting.
- Kobo, KOReader, OPDS and send-to-e-reader, with your place kept in step everywhere.
- A web app you can make your own: colour themes, whole looks such as a card catalogue or a tape
  shelf, and a Home, book pages and player built from panels you move and resize.
- Podcasts, magazines, shelves (manual and smart), a reading journal with stats and goals, and
  search across everything, including the text inside your books.
- For the people sharing a server: activity with likes and comments, following,
  recommendations, reading a book together and achievements. Nothing leaves the server.
- Metadata for books, audiobooks, comics and manga; duplicate and health checks; scanned-PDF OCR;
  physical books with barcode scanning, loans and shelf locations.
- Backups by hand or on a schedule, on every supported database.
- Accounts with single sign-on, passkeys, two-step codes, invitation links and kids mode;
  notifications by push, webhook, ntfy or Apprise; plugins for anything else.
- Comic reader apps, book manager tools and AI assistants (over MCP) can use the library, with
  the same accounts, API keys and limits.
- Optional, with an AI service set up: recaps and a book guide for ebooks, PDFs and
  audiobooks that hold back what is past your place.
- Optional: follows, a wanted list, requests, comic and manga sources, your own indexers and
  download clients.

## Quick start

```yaml
services:
  biblionox:
    image: cephyrixzyth/biblionox:latest
    container_name: biblionox
    restart: unless-stopped
    ports:
      - "3333:3333"
    environment:
      PUBLIC_URL: http://localhost:3333              # the address devices use to reach it
      SECRETS_KEY: change-me-to-a-long-random-string # openssl rand -hex 32; keep a copy
      TZ: Etc/UTC
    volumes:
      - ./data:/data              # database, settings, covers and cache: back this up
      - ./plugins:/app/plugins    # your own plugins (optional)
      - /path/to/books:/books
      - /path/to/audiobooks:/audiobooks
      - /path/to/inbox:/inbox     # new files to sort (optional)
```

Run `mkdir data plugins` first (the container runs as user 1000), then `docker compose up -d`.
Open `http://<your server>:3333`, create the first admin, and add each mounted folder as a
library under **Admin**.

SQLite is built in. PostgreSQL, MySQL, MariaDB and SQL Server work too, including one you
already run: set `DATABASE_URL`, or `DB_DIALECT`, `DB_HOST`, `DB_NAME`, `DB_USER` and
`DB_PASSWORD`. A library can be moved from one database to another later.

## Tags

| Tag | What it is |
| --- | --- |
| `latest` | The newest stable release |
| `X.Y.Z`, `X.Y` | A specific release |

The read-along alignment service is a separate, optional image: `cephyrixzyth/biblionox-aligner`.

## More

Source, the manual and the phone apps: https://github.com/cephyrixzyth/Biblionox
