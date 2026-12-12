# Upgrade from Listening Room

Biblionox replaces Listening Room. On its first start it can bring over everything from your
Listening Room server: libraries, accounts with their passwords, books and listening progress.
Your audio and book files stay where they are and are not changed.

The upgrade reads the Listening Room database and never writes to it, so your old server keeps
working until you are happy with Biblionox.

## What comes over

| From Listening Room | In Biblionox |
| --- | --- |
| Libraries and their folders | Libraries with the same folders |
| Users | Accounts with the same usernames, passwords and roles |
| Books and audiobooks | Books, with their files, chapters and details |
| Listening and reading progress | Progress, including finished books |
| Podcasts and their episodes | Shows and episodes, with downloads where they are, auto-download and the keep limit. Every account follows every show |
| Places in podcast episodes | Each person's place, including played episodes |

Playlists, collections and server settings are not brought over. Anything
skipped is listed in the log with the reason.

## 1. Stop Listening Room and copy its config folder

Stop the Listening Room container so its database is not changing, then copy its config folder
(the one mounted at `/config` in Listening Room). It holds a single `.sqlite` database file.

```sh
docker stop listening-room
cp -a /path/to/listening-room/config /path/to/listening-room-config-copy
```

Working from a copy means nothing can touch the original.

## 2. Set up Biblionox with the same media paths

Follow [Install](install.md) steps 1 and 2, with two differences:

- **Mount your book folders at the same paths inside the container as Listening Room used.**
  If Listening Room saw your audiobooks at `/audiobooks`, mount them at `/audiobooks` in
  Biblionox too. The libraries are brought over with those paths.
- **Mount the copied config folder read-only and point `LISTENING_ROOM_DB` at the database
  file in it.**

```yaml
services:
  biblionox:
    image: ghcr.io/cephyrixzyth/biblionox:latest
    container_name: biblionox
    restart: unless-stopped
    ports:
      - "3333:3333"
    environment:
      PUBLIC_URL: http://localhost:3333
      SECRETS_KEY: change-me-to-a-long-random-string
      # The Listening Room database file, as Biblionox sees it.
      LISTENING_ROOM_DB: /listening-room/database.sqlite
    volumes:
      - ./data:/data
      - /path/to/listening-room-config-copy:/listening-room:ro
      - /path/to/audiobooks:/audiobooks
      - /path/to/books:/books
```

Use the real name of the `.sqlite` file in your config folder.

## 3. Start Biblionox

```sh
docker compose up -d
docker compose logs -f biblionox
```

The log shows the upgrade:

```text
Upgrading from Listening Room: reading /listening-room/database.sqlite
Upgrade finished: 2 libraries, 3 accounts, 1840 books, 912 progress entries.
Biblionox listening on port 3333 (sqlite)
```

Open Biblionox and sign in with your Listening Room username and password. Skip the
first-admin screen: it only appears when there are no accounts, and the upgrade brought yours.

The upgrade runs once. Later starts only say that it is already done, so you can remove
`LISTENING_ROOM_DB` and the config mount whenever you like.

## 4. Check the libraries

Open **Admin**, **Libraries**. Each library should list the folders it had in Listening Room.
Choose **Look for new books** on each one to pick up anything added since.

If a library shows no books, its folders are probably mounted at a different path than in
Listening Room. Fix the volume lines, or edit the library's folders, then scan again.

## 5. Phones and apps

- **The Biblionox phone apps** sign in with the same server address and account.
- **Apps made for Listening Room** keep working: Biblionox answers the API they use, so they can
  sign in to Biblionox at its address with the same account. Point them at the new address if it
  changed.
- **E-readers** are set up fresh; see [E-readers and reading apps](devices.md).

## Importing by hand instead

To import into a server that is already running, or to see what would be imported first, use
the command-line importer. It uses the same database settings as the server.

```sh
# Show what would be imported, without writing anything
docker compose exec biblionox node server/dist/cli/import-listening-room.js /listening-room/database.sqlite --dry-run

# Import
docker compose exec biblionox node server/dist/cli/import-listening-room.js /listening-room/database.sqlite
```

Running it again skips what is already there, so it is safe to repeat after adding books in
Listening Room.

## Backups and going back

With SQLite, Biblionox copies its own database before the upgrade writes to it, and prints the
copy's name in the log. The Listening Room database is only read. To go back, stop Biblionox
and start Listening Room again.
