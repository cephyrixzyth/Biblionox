# Configuration

Biblionox is configured with environment variables, set in the `environment:` section of the
compose file (or in a `.env` file when running from source). Most settings that change while the
server runs, such as libraries, accounts and the inbox folder, are made in the app under
**Admin** instead.

## Server

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3333` | Port the server listens on |
| `PUBLIC_URL` | address of the request | The address other devices use to reach the server. E-reader, OPDS and email links are built from it. Set it whenever Biblionox is behind a reverse proxy |
| `TRUST_PROXY` | off | Behind a reverse proxy, set this to the number of proxies in front of Biblionox (usually `1`) so the sign-in limit and the session list see each visitor's own address instead of the proxy's. Leave it off when the server is reached directly, since anyone can send the header it reads |
| `ALLOW_FRAMING` | off | Set to `on` to let other sites show Biblionox inside a frame (a dashboard that embeds your apps). Off, only Biblionox itself may frame its pages |
| `CONTENT_SECURITY_POLICY` | built in | The web app is sent with a Content-Security-Policy that only lets it run its own scripts and talk to this server (covers and audio may still come from other hosts). Set to `off` when a reverse proxy sets its own policy, or to a full policy to send that instead |
| `SECRETS_KEY` | a key kept in the database | Encrypts download-client, indexer and store passwords, the single sign-on client secret and two-step sign-in keys. Any long random string. Keep a copy outside the database backups. Changing it means signing in to those services again, entering the sign-on client secret again, and everyone setting up two-step sign-in again |
| `OIDC_ALLOW_HTTP` | off | Set to `1` to allow a single sign-on provider on plain http (for a test provider only). Providers on this machine (`localhost`) are always allowed |
| `TZ` | `Etc/UTC` | Time zone, for loan reminders and release dates |
| `JOB_CONCURRENCY` | `2` | How many background jobs (scans, conversions, downloads) run at once |
| `LIBRARY_SCAN_MINUTES` | `60` | How often every library's folders are scanned for new, changed and missing files. `0` turns scheduled scans off (scan from the Libraries page instead); the shortest gap is 5 minutes |
| `PROGRESS_HISTORY_DAYS` | `30` | Reading and listening places are saved every few seconds. After this many days only the first place and the last place of each day are kept for each book, which is all the statistics and journal need. `0` keeps everything |
| `TRASH_DAYS` | `30` | Files deleted from the Duplicates page go to a `.biblionox-trash` folder inside their library folder first. After this many days they are deleted for good. `0` never empties the trash, so you can empty it yourself |
| `ACTIVITY_DAYS` | `365` | How long the activity log (Manage, Change history) keeps entries. `0` keeps them all |
| `CACHE_DIR` | a folder in the system temp folder (`/data/cache` in the Docker image) | Converted files for e-readers and other things that can be made again |
| `ALLOW_PRIVATE_FETCH` | off | The server refuses to fetch podcast feeds, episodes, free books, covers and non-admin notification addresses that point inside your own network. Set to `on` if one of yours really lives there |
| `COVERS_DIR` | `covers` beside the SQLite database (`/data/covers` in Docker), else `data/covers` | Covers that admins upload on a book's page. Keep it with your backups |
| `MEDIA_DIR` | `media` in the data folder (`/data/media` in Docker) | Recordings and pictures people keep with their books. Keep it with your backups |
| `BACKUP_DIR` | `backups` beside the SQLite database (`/data/backups` in Docker), else `data/backups` | Where the app keeps the backups it makes. A folder on another disk is safer. See [Backup](backup.md) |
| `PLUGINS_DIR` | `/app/plugins` | Folder of your own plugins |
| `PLUGIN_ISOLATION` | on | Your own plugins run in a separate, locked-down process (see [plugins](acquisition.md)). `off` runs them inside the server instead |
| `INBOX_DIR` | none | Inbox folder, when not set under Admin. The Admin setting wins |
| `BIBLIONOX_SOURCE_URL` | none | Link to the source code you run. The AGPL asks you to offer it when others use a modified server over a network |
| `PUSH_NOTIFICATIONS` | `on` | Push to the phone apps. `private` sends only “You have a new notification”, so no book titles leave the server; `off` stops push. See [Notifications](/notifications) |
| `EXPO_PUSH_URL` | Expo's push service | Where phone pushes are sent. Only change it to use a relay of your own |
| `EXPO_ACCESS_TOKEN` | none | Signs push requests, for Expo projects that require it |
| `METADATA_PROVIDERS` | `builtin.open-library,builtin.google-books` | Metadata providers to ask first, in order, as plugin ids separated by commas. Other enabled providers are asked after them. See [Metadata, trackers and imports](metadata-and-trackers.md) |
| `TRACKER_SYNC_MINUTES` | `60` | Minutes between tracker syncs (at least 5) |
| `DISCOVERY` | `on` | `off` hides the deals and free-books rows on Home and stops checking their sources. See [Home](home.md) |
| `WALKTHROUGH` | `on` | `off` stops the app offering the first-run walkthrough to people when they first sign in. Anyone can still start it from their profile menu. See [Getting around](walkthrough.md) |
| `DISCOVERY_COUNTRY` | `US` | Shop country for deal prices, until an admin picks one in Admin |
| `DISCOVERY_MIN_DISCOUNT` | `50` | Smallest discount, in percent, shown as a deal, until an admin picks one in Admin |

## Database

Biblionox keeps everything it knows in one database, and you choose which:

| Database | When to pick it | Ready-made setup |
| --- | --- | --- |
| SQLite | The default. One file in the data folder, nothing to run, fine for large libraries | `deploy/docker-compose.yml` |
| PostgreSQL | You want the database on its own server, or already run PostgreSQL | `deploy/docker-compose.postgres.yml` |
| MySQL | You already run MySQL | `deploy/docker-compose.mysql.yml` |
| MariaDB | You already run MariaDB | `deploy/docker-compose.mariadb.yml` |
| Microsoft SQL Server | You already run SQL Server | `deploy/docker-compose.mssql.yml` |

All five are tested on every change. To use a database server you already run, start from
`deploy/docker-compose.external-db.yml` and point it at your server, either with one address or
with the separate settings:

| Variable | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | none | The whole connection in one line: `postgres://user:password@host:5432/biblionox` (also `mysql://`, `mariadb://`, `mssql://`). Add `?ssl=true` for TLS, and `&sslverify=false` if the server's certificate is self-signed. When set, it is used in place of the settings below |
| `DB_DIALECT` | `sqlite` | `sqlite`, `postgres`, `mysql`, `mariadb` or `mssql` |
| `DB_STORAGE` | `/data/biblionox.db` | SQLite only: the database file |
| `DB_HOST` | `localhost` | Database server |
| `DB_PORT` | the database's usual port | Database server port |
| `DB_NAME` | `biblionox` | Database name. Created on the first start when the user is allowed to create databases; otherwise create it yourself first |
| `DB_USER` | `biblionox` | Database user |
| `DB_PASSWORD` | none | Database password |
| `DB_SSL` | `false` | Connect over TLS. MySQL 8 accounts that use its default sign-in method need it |
| `DB_SSL_VERIFY` | `true` | Check the database server's certificate when `DB_SSL` is on |
| `DB_WAIT_SECONDS` | `60` | How long to wait at startup for the database server to answer |

Biblionox creates and updates its tables itself when it starts. On Unraid, the same settings are
fields of the Biblionox template (some under **Show more settings**).

### Moving to another database

A library that started on SQLite can move to a database server later, or between any two of the
five, with everything in it: books, accounts, progress, highlights and settings.

1. Back up first, and stop Biblionox.
2. Point the settings above at the new, empty database.
3. Run the copy, naming the database to copy from: the SQLite file, or an address.

```sh
docker compose run --rm biblionox node server/dist/cli/copy-database.js /data/biblionox.db
```

4. Start Biblionox. Keep `SECRETS_KEY` as it was.

The database copied from is only read, so you can go back to it by putting the old settings
back. To copy from a database server, give its address in place of the file, such as
`mysql://user:password@host:3306/biblionox`.

## Upgrading from Listening Room

| Variable | Default | What it does |
| --- | --- | --- |
| `LISTENING_ROOM_DB` | none | Path of a Listening Room database to bring over on the first start. See [Upgrade from Listening Room](upgrade-from-listening-room.md) |

## E-readers and email

| Variable | Default | What it does |
| --- | --- | --- |
| `SMTP_URL` | none | Mail server for sending books to e-readers, as a URL such as `smtps://mail.example.org:465`, with the username and password before the host (`smtps://name:password` then `@` then the host) |
| `SMTP_FROM` | none | Sending address. Add it to the e-reader's approved senders |
| `EBOOK_CONVERT_PATH` | none | A converter command for formats Biblionox doesn't [convert by itself](converting-books.md), such as PDF (it is given the input and output file) |
| `TESSERACT_PATH` | `tesseract` | The OCR command used to read page numbers from photos of print books. Without it, that button is hidden |
| `KOBO_STORE_URL` | Kobo's store | Where Kobo requests that Biblionox doesn't answer are passed on, so store books keep working |

## Read-along

| Variable | Default | What it does |
| --- | --- | --- |
| `ALIGNER_URL` | none | Address of the alignment service, such as `http://aligner:3334`. Read-along is off without it |
| `ALIGNER_TOKEN` | none | Shared secret between the server and the alignment service. Set the same value on both |

See [Read-along](read-along.md) for the service's own settings.

## Noctiflux

`NOCTIFLUX_URL`, `NOCTIFLUX_API_TOKEN`, `NOCTIFLUX_STAGING_DIR`, `NOCTIFLUX_FORGE_URL`, `NOCTIFLUX_FORGE_KEY` and `NOCTIFLUX_TRANSCRIPTS_DIR` set the starting values of the Noctiflux bridge. See [Noctiflux](noctiflux.md).

## Reading extras

| Variable | Default | What it does |
| --- | --- | --- |
| `DICT_DIR` | none | Folder of StarDict dictionaries (`.ifo`, `.idx`, `.dict` or `.dict.dz`, optional `.syn`) for looking up words while reading. Sub-folders are searched too |
| `DICTIONARY_ONLINE` | off | Set to `on` to look words up on Wiktionary when no local dictionary has them. The word you looked up is sent to Wiktionary |
| `TRANSLATE_URL` | none | A LibreTranslate-compatible translation server, such as `http://translate:5000`. Translation is off without it |
| `TRANSLATE_API_KEY` | none | API key for the translation server, if it needs one |
| `TTS_URL` | none | An OpenAI-compatible speech server , given up to and including `/v1` (Biblionox calls `/audio/speech` under it), such as `http://speech:8880/v1`. Server voices and audiobooks made from ebooks are off without it; read-aloud still works with the reader's own device voices |
| `TTS_API_KEY` | none | API key for the speech server, if it needs one |
| `TTS_MODEL` | `tts-1` | Model name sent to the speech server |
| `TTS_VOICES` | `alloy` | Comma-separated voices to offer, when the server doesn't list its own |
| `TTS_FORMAT` | `mp3` | Audio format asked of the speech server: `mp3`, `opus`, `aac`, `flac` or `wav` |
| `TTS_CHUNK_CHARS` | `1500` | Longest piece of text sent in one request when making an audiobook |
| `TTS_BITRATE` | `64k` | Bitrate of audiobooks made from ebooks |
| `AI_URL`, `AI_MODEL`, `AI_API_KEY`, `AI_API` | none | The AI service for recaps and the book guide in the reader. Off unless set. See [Recaps and the book guide](./recaps) |

See [Reading extras](reading.md).

## Getting books

| Variable | Default | What it does |
| --- | --- | --- |
| `FFMPEG_PATH` | `ffmpeg` | ffmpeg, for checking and joining downloaded audiobooks. Included in the image |
| `FFPROBE_PATH` | `ffprobe` | ffprobe, likewise |
| `STORE_IMPORT` | off | Set to `on` to allow importing your own store purchases. Read [Store import](store-import.md) first |

## Demo servers

| Variable | Default | What it does |
| --- | --- | --- |
| `DEMO_LOGIN` | none | `username:password` of a demo account, shown on the sign-in screen. See [Run a demo server](demo.md) |
