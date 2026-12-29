# Metadata, trackers and imports

## Import articles and references

Open **Admin**, then **Articles and references**. Choose a books library with a writable folder, a format, and a local file. The preview accepts Wallabag JSON, RSS XML, RIS, and a JSON array with `title`, `authors`, `url`, `doi`, `date`, `text`, and optional `attachment` fields. Each file may contain up to 100 publications and 500 KB. Apply the selected rows after reviewing the preview.

Text imports become readable EPUBs. An explicitly supplied PDF or EPUB attachment must be a relative path within the selected library's first folder. Inputs are left intact. When an already imported publication has changed, the preview reports a conflict and preserves the prior copy.

For hourly RSS intake, opt in with `REFERENCE_FEEDS_FILE`. Point it at a server-side JSON file containing an array of `{"libraryId":"<books library ID>","file":"inbox/issues.rss"}` entries. Each feed is a local file relative to that library's first folder, up to 500 KB. A changed issue is reported as a conflict. Removing a configuration entry stops future imports and leaves imported issues in the library.

## Physical book CSV

Download the physical copy inventory from **Physical books**. Admins can preview and import selected rows. The CSV uses `copy_id,isbn,barcode,title,authors,room,shelf,condition`. Supply a stable copy ID or barcode for each copy and use `|` between author names. Use an existing room and shelf to place the copy. The same ISBN can appear in multiple rows with different copy IDs. Re-importing a known ID leaves that copy and its loans untouched. Loan and borrower records are not included in the inventory export.

## Where book details come from

Biblionox asks several metadata sources about each book, then keeps every
answer it gets. What a book page shows is chosen in this order:

1. Details an admin typed in by hand.
2. Each source, in the order set by `METADATA_PROVIDERS`. Sources not named
   there are asked after the named ones.
3. Details read from the book's own files.

### Details from the files themselves

A library scan opens each file and takes what it says about itself:

| File | What is read |
| --- | --- |
| EPUB, `.kepub.epub` | Title, authors, series and number, description, publisher, date, language, ISBN, subjects |
| MOBI, AZW3 | Title, authors, description, publisher, date, language, ISBN, ASIN, subjects |
| PDF | Title, author, publisher and ISBN, only when the title and author look like someone filled them in on purpose |
| CBZ, CBR, CB7, CBT | From `ComicInfo.xml`: title, series and number, writers, artists and other credits, summary, publisher, date, genres, tags, right-to-left reading |
| Audiobooks | From the tags: title, authors, narrators, series and number, description, publisher, date, language, ISBN |

An audiobook in several tracks goes by its album tag, and only when the first and last track agree.
A `metadata.opf` or `metadata.json` next to a book still wins, and the file fills only what it leaves
out. Folder and file names are used for whatever is still missing. The inbox reads files the same way
before you review them.

Books that were added before this, from their names alone, are brought in line on the next scan.
A file is read once, and again only when it changes on disk, so retagging a book in another
app shows up after the next scan.

The scan never replaces a detail someone has had a say in. A detail is updated only while it has
no hand edit and no match from a metadata source, and it still reads as the scan left it. Empty
details are filled in. Clearing a hand edit goes back to what the file says. Books you accepted from
the inbox, downloaded or imported keep the title, authors and series they were added with.

### Undoing a change

**Book details** on a book's page lists what was changed in its details: hand edits, matches picked
by someone, and matches made on their own. **Undo** puts the newest one back as it was, title,
people, series, genres and tags included, and then the one before it can be undone too. The last 20
changes to each book are kept. A picture uploaded as the cover is not part of this list.

To keep a library on folder and file names only, turn off **Take titles, authors and series from
inside the files** for it under **Admin**, **Libraries**.

### Folders of pictures

Some comics come as a folder of loose pictures. For a comics or manga library, turn on **make a CBZ
beside each folder of loose pictures** under **Admin**, **Libraries**, and the next scan makes a
comic from every folder with three pictures or more and nothing else to read in it. A
`ComicInfo.xml` among the pictures goes in too. The pictures stay where they are, so this takes as
much room again. A folder changed in the last two minutes waits for the next scan, in case it is
still being copied. To make a comic again after changing its pictures, delete its CBZ and scan.

### Covers

A picture next to the book comes first, then the cover inside the file (EPUB, MOBI, AZW3, audiobook)
or the first page of a comic, then the one from a matched source. A PDF with none of these shows its
first page.

An admin can pick another one with **Change cover** on the book's page. **Find other covers** shows
every cover the book's files and the metadata sources offer; choose one, upload a picture or give its
address.

### Metadata sources

Sources only answer for the kinds of book they know:

| Source | Books | Audiobooks | Comics | Manga | Notes |
| --- | --- | --- | --- | --- | --- |
| Open Library | yes | yes | | | |
| Google Books | yes | yes | | | |
| Audible catalogue | | yes | | | Narrators, length, chapters. Set the store region in the plugin settings |
| AniList | | | | yes | |
| MangaUpdates | | | | yes | |
| Comic Vine | | | yes | | Needs a free API key in the plugin settings. Without one it stays quiet |

Turn a source off, or change its settings, under **Admin**, **Plugins**.

### Fixing a book by hand

Admins see **Book details** on a book page. From there you can:

- see each field with where it came from,
- edit the title, authors, narrators, series, description and other fields
  (your edits win over every source until you clear them),
- search the sources again and apply a different match,
- write the details into the book's files.

## Writing details into the files

Under **Admin**, tick **Write book details into the files** for a library,
and Biblionox writes a book's details into its files each time
they change:

- EPUB: the package metadata (title, authors, series, description, ISBN and so
  on). Anything else in the book is left alone.
- CBZ: a `ComicInfo.xml` file.
- Audiobooks (M4B, MP3 and others): tags and chapter names, without
  re-encoding the audio. Needs `ffmpeg` (`FFMPEG_PATH`), which the Docker
  image includes.

An EPUB or audiobook file with no cover also gets the one from the book's
source. A cover the file came with is never replaced.

PDF and other formats are skipped. You can also write a single book with
**Write details into the files** on its page, without turning the setting on.
The admin API can write or re-match many books at once
(`POST /api/v2/metadata/write` and `POST /api/v2/metadata/match`, each given
`{ "workIds": [...] }`).

Writing changes your files. Keep a backup, and don't turn it on for a library
that another program also manages.

## Trackers

Open **Trackers and imports** to link your accounts on reading trackers. Each
person links their own accounts.

| Tracker | Kinds | Sign-in | Sends | Reads back |
| --- | --- | --- | --- | --- |
| Hardcover | books, audiobooks | API token from your Hardcover account settings | status, progress, dates, rating | yes |
| AniList | manga | AniList app client id, then paste the token | status, chapters, dates, score | yes |
| MyAnimeList | manga | MyAnimeList app client id, then sign in | status, chapters, dates, score | yes |
| MangaUpdates | manga | username and password | list, chapter, rating | yes |
| Readwise | highlights | access token | highlights and notes | no |

For each account you can choose whether to send your reading, read it back,
include ratings, and send highlights.

Biblionox matches your books to the tracker by its IDs where it has them, then
by title and author. Books it isn't sure about are listed under the account as
needing a match: pick the right entry, search again, or choose not to sync it. Manga and comics are tracked by series.

Syncing runs every hour, and when you press **Sync now**. Set
`TRACKER_SYNC_MINUTES` to change how often (5 minutes at the least). Reading or
listening also starts a sync of your accounts 10 minutes later, so a finished
book shows up soon. Set `TRACKER_PROGRESS_MINUTES` to change that wait, or to 0
to turn it off.

For manga, only new chapters are sent. Chapters you marked read on the service
are never taken back, and a series you finished or paused there stays so until
you read further.

Sign-ins are kept encrypted with `SECRETS_KEY`, like download-client passwords.

## Importing your reading history

Export your library as CSV from Goodreads or StoryGraph, then upload the file on
**Trackers and imports**. Biblionox brings in:

- want to read, currently reading, read and did not finish,
- ratings (quarter stars are kept) and reviews,
- read dates and re-reads,
- your other shelves or tags, as manual shelves.

Details you already set are kept unless you tick **Replace ratings, statuses
and reviews I already set here**. Books that aren't in your library yet wait
under **Waiting for these books** and are filled in when the book arrives, or
when you press **Check again now**.

To move audiobooks, tracks, chapters, and per-account listening positions from
an existing Audiobookshelf library, see [Import from Audiobookshelf](upgrade-from-audiobookshelf.md).

## Writing your own

Metadata sources and trackers are plugins. A tracker implements the `tracker`
extension point from `@biblionox/sdk`, a metadata source the
`metadata-provider` one, and either can list the kinds of book it handles.
