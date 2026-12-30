# Install

Biblionox runs as a Docker container. These steps take you from nothing to a working library.
You need a machine with Docker and Docker Compose, and the folders that hold your books.

## 1. Create the compose file

Make a folder for Biblionox, and in it a file called `docker-compose.yml`:

```yaml
services:
  biblionox:
    image: ghcr.io/cephyrixzyth/biblionox:latest
    container_name: biblionox
    restart: unless-stopped
    ports:
      - "3333:3333"
    environment:
      # Where people reach the server; used in links for e-readers.
      PUBLIC_URL: http://localhost:3333
      # Encrypts download-client and store passwords. Any long random string; keep a copy.
      SECRETS_KEY: change-me-to-a-long-random-string
      TZ: Etc/UTC
    volumes:
      - ./data:/data            # database, settings and cache: back this up
      - ./plugins:/app/plugins  # your own plugins (optional)
      - /path/to/books:/books
      - /path/to/audiobooks:/audiobooks
      - /path/to/inbox:/inbox   # new files to sort (optional)
```

Change these before you start:

- **`PUBLIC_URL`**: the address other devices use to reach the server, such as
  `http://books.local:3333` or `https://books.example.org`. E-readers and phone apps get links
  built from it.
- **`SECRETS_KEY`**: a long random string. You can make one with `openssl rand -hex 32`.
- **The book folders**: the part before the colon is the folder on your machine; the part after
  is where Biblionox sees it. Add a line for each folder.

The same file is in the repository as `deploy/docker-compose.yml`, with variants for
PostgreSQL (`deploy/docker-compose.postgres.yml`) and for the read-along service
(`deploy/docker-compose.read-along.yml`).

The repository's Compose files accept `BIBLIONOX_IMAGE` and
`BIBLIONOX_ALIGNER_IMAGE` from the shell or the Compose environment file. Set
these to a published tag or digest to pin an installation, or to the image
reference for a registry mirror. For images already built or loaded locally,
set the corresponding references and run Compose with `up -d --pull never`.

Before upgrading, follow [Backup and rollback](./backup.md).

::: tip The data folder
The container runs as user 1000. If Docker creates `./data` for you as root, the server can't
write to it. Create it first with `mkdir data plugins`, or `chown 1000:1000 data plugins`.
:::

## 2. Start it

```sh
docker compose up -d
docker compose logs -f biblionox
```

When the log says the server is listening, open `http://<your server>:3333` in a browser.

### Build from source

If the registry image is unavailable, use the source checkout. Set the media paths,
`PUBLIC_URL` and `SECRETS_KEY` in `deploy/docker-compose.yml` as described above,
then run this from the repository root:

```sh
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.build.yml up -d --build
```

## 3. Create the first admin

The first time you open Biblionox it asks for the username and password of its first admin.
That account can do everything; you add other people afterwards.

## 4. Add your libraries

Open **Admin** in the menu, then **Libraries**:

1. Give the library a name and choose its type: books (ebooks and audiobooks together),
   audiobooks, comics, manga or podcasts.
2. Add its folders using the path **inside the container**, such as `/books`. The **Browse**
   button (Browse the server's folders) shows the folders the server can see.
3. Choose **Add library**. Biblionox starts reading the books in the folders straight away;
   they appear in the library as they are found. A large library can take a while the first
   time. Later scans skip files they already know.

Use **Look for new books** on a library to scan it again after adding files. The line under each library says when it was last looked over and lists any files it left out, with the reason.

### Moving and renaming files yourself

You can rename book files or sort them into other folders, also from one library into another. The
next scan sees that a file it knew is gone and that the same file is there under a new name, and
keeps the book as it was, with everyone's place, highlights and ratings. The activity log says
which files it followed.

- This works once Biblionox has taken a mark of each file (its size and a hash of its two ends).
  New files get theirs when they are added. For a library that was there before, scans fill them in,
  2000 files at a time.
- When two files are exactly alike, Biblionox can't tell which is which, and adds the new one as a
  new book.
- When a library folder is missing or empty, or nearly everything in it is gone at once, the drive is
  probably not mounted. Scans then change nothing about its books.
- A magazine put under another date or publication counts as another issue.

## 5. Add the people who use it

Under **Admin**, **Accounts**, add an account for each person:

| Role | Can |
| --- | --- |
| Admin | Everything, including libraries, accounts and settings |
| Member | Read and listen, edit book details, tidy the library |
| Requester | Read and listen, and ask for books |
| Guest | Read and listen only |

## 6. Optional extras

- **Inbox**: under **Admin**, **Server**, set the inbox folder (for example `/inbox`). Files
  dropped there wait in the Inbox for you to check the match, then are filed into a library.
- **Add books in the browser**: on the Inbox page, drag files or folders in or choose them; they go
  to the inbox for review. Under **Admin**, **Adding books in the browser**, choose whether members
  may add books too (they get an **Add books** button on the Library page) and the biggest file
  taken. Only the book, comic and audio files Biblionox reads are accepted, and nothing in the inbox
  is ever written over: a second file of the same name gets a number. Big files are sent in parts of
  8 MB. If a reverse proxy allows less, smaller parts are tried by themselves, down to 256 KB. After a
  broken connection, choose the same files again and they go on from where they stopped. Files left
  half-way are cleared after a week.
- **E-readers and reading apps**: open **E-readers and apps** in the menu; see [E-readers and reading apps](devices.md).
- **Phone apps**: install Biblionox on your phone, enter the address from `PUBLIC_URL` and sign
  in with your account. The Android app is the `.apk` file on the
  [releases page](https://github.com/cephyrixzyth/Biblionox/releases/latest): download it on the
  phone and open it. The iPhone app there has no signature; you sign it yourself with your own
  Apple account. To reach the server directly at home and through its outside address everywhere
  else, sign in with the outside address, then on your home Wi-Fi enter the other one under
  **More**, **Address at home**. On Wi-Fi the app asks the server at that address to prove it is
  yours before it sends your sign-in, and otherwise keeps to the usual address. If the home address
  starts with `http://`, what the app sends there is not encrypted, so use it only on a network
  you trust. If your server is behind a gateway that asks for headers, such as a service token, add
  them under **Extra headers** when you sign in. Audiobooks can't stream through such a gateway, so save
  them on the phone first, and single sign-on doesn't send the headers.
- **Install the web app**: in Chrome, Edge or Safari, use "Install" or "Add to Home Screen".
- **Read-along**: needs the separate alignment service; see [Read-along](read-along.md).
- **Getting new books**: see [Getting books](acquisition.md).
- **Another database**: SQLite is built in. PostgreSQL, MySQL, MariaDB and SQL Server each have a ready-made compose file in `deploy/`, and `deploy/docker-compose.external-db.yml` uses a database server you already run. You can also start on SQLite and move later. See [Configuration](configuration.md#database).

## Checking the setup

Admins can open **Manage, Server check** to check everything the server needs around it in one go: the database and its schema, each library folder (can it be read and written, how much space is free), the inbox, cover and cache folders, ffmpeg, ffprobe and OCRmyPDF, comic archive support, every download client and indexer (each is tested), and background jobs that failed or have run for a long time. It also looks at what matters once the server can be reached from the internet: whether `PUBLIC_URL` is an https address, whether proxies are trusted too widely (`TRUST_PROXY` and reverse proxy sign-in), admins without two-step sign-in, and whether there is a backup from the last week or so. Each problem comes with a line on what to do about it. Read-only library folders are flagged as worth a look rather than a problem, since reading works without write access.

## Unraid

A template is in the repository at `deploy/unraid/biblionox.xml`. Copy it to
`/boot/config/plugins/dockerMan/templates-user/` on the Unraid server, then choose
**Add Container** and pick **biblionox** from the template list. Fill in the paths and
`PUBLIC_URL`, then carry on from step 3 above.

## Updating

```sh
docker compose pull
docker compose up -d
```

Database changes are applied when the server starts. With SQLite, copy the `data` folder
somewhere safe before an update; with another database, make a backup under **Admin → Backups**, or
use the database's own backup tools.

## Backups

The easy way is **Admin → Backups**: choose every day or every Sunday, and the server makes them by
itself. [Backup](backup.md) has the details, and how to put one back.

Everything Biblionox knows lives in the database (by default `data/biblionox.db`). Stop the
container, or use `sqlite3 data/biblionox.db ".backup backup.db"`, and keep the copy with your
`SECRETS_KEY`. Your book files are never changed by Biblionox, except when the inbox files new
books into a library.
