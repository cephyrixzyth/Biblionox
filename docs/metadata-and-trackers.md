# Metadata, trackers and imports

## Where book details come from

Biblionox asks several metadata sources about each book, then keeps every
answer it gets. What a book page shows is chosen in this order:

1. Details an admin typed in by hand.
2. Each source, in the order set by `METADATA_PROVIDERS`. Sources not named
   there are asked after the named ones.
3. Details read from the book's own files.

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
| MangaUpdates | manga | username and password | list and chapter | no |
| Readwise | highlights | access token | highlights and notes | no |

For each account you can choose whether to send your reading, read it back,
include ratings, and send highlights.

Biblionox matches your books to the tracker by its IDs where it has them, then
by title and author. Books it isn't sure about are listed under the account as
needing a match: pick the right entry, search again, or choose not to sync it. Manga and comics are tracked by series.

Syncing runs every hour, and when you press **Sync now**. Set
`TRACKER_SYNC_MINUTES` to change how often (5 minutes at the least).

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

## Writing your own

Metadata sources and trackers are plugins. A tracker implements the `tracker`
extension point from `@biblionox/sdk`, a metadata source the
`metadata-provider` one, and either can list the kinds of book it handles.
