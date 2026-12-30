# Acquisition: follows, wanted books, downloads and requests

Biblionox can watch for books you want, find them through indexers you set
up, hand them to your download client, check what comes back, and file it
into a library. It is off until an admin adds at least one indexer and one
download client under **Download sources**.

Only use it for material you have the right to download.

## Pieces

| Piece | What it does |
| --- | --- |
| Indexer | Searches for releases. Built in: Torznab (torrents), Newznab (Usenet), Soulseek through slskd. Prowlarr's indexers can be copied in with one button. |
| Download client | Fetches a release. Built in: qBittorrent, Transmission, Deluge, SABnzbd, NZBGet, slskd and Real-Debrid. |
| Quality profile | Formats in order of preference, sizes, seeders, languages, required and forbidden words, custom formats, a delay per protocol, the lowest score to grab automatically. One default per kind (ebook, audiobook, comic); without one, built-in defaults apply. |
| Follow | An author, a series or a [magazine](#magazines). New books are looked up through the metadata providers once a day (or on **Check now**). |
| Wanted | One format of one book. **Upcoming** books turn into wanted ones on their release day. |
| Request | A reader asks for a book. Admins approve or decline; roles on the auto-approve list skip that step. Each person has a quota (default 10 every 7 days; admins have none). |

Indexers and download clients are plugins, so a plugin in the local
`plugins/` folder can add a new kind of either (see below).

## What a follow sets aside

A follow wants books by the author or in the series. Summaries and study
guides, box sets and omnibuses, adaptations (unless it follows comics), books
in a language its quality profiles don't accept and second listings of a book
are kept in an **Other** list under the follow, each with the reason. **Want
anyway** puts one on the wanted list. A book already in the library or already
wanted is never set aside, and one you stopped wanting stays stopped.

## Magazines

Follow a magazine by its name on the **Wanted** page to get its new issues. It needs a
[periodicals library](./periodicals) with a folder; the first one is used.

No catalogue lists a magazine's issues ahead of time, so once a day (or on **Check now**) your
indexers are asked what is out under that name. Each issue found that you don't have is added to
the wanted list, and from there it is searched for, downloaded and retried like a book.

- An issue is told by the date in the release's name: a day, a month, two months together or a
  season, in English, German, French, Spanish, Italian or Dutch. When no release of a magazine has a
  date, its issue number is used.
- Say whether it comes out **more than once a month**. If so, releases that name only a month are
  passed over, since they don't say which issue they are.
- Specials, annuals and packs of several issues are left out.
- The name must match. "Moon Review UK" is not taken for "Moon Review"; it is listed under
  **Other** instead, where **Follow this too** follows it.
- Only issues dated from the day you follow are fetched, unless you pick an earlier date or empty
  the box. At most 24 are added at each check, newest first.
- Files go to `Publication/2026-03-01.pdf` in the periodicals library, with the issue number when
  the release gives one. An issue you delete later is not fetched again.
- The ebook quality profile applies, so its formats must include PDF, as the built-in one does.

Torznab and Newznab sources have a **Magazine categories** setting (7010 unless you change it).
When nothing is found there, the ebook categories are tried. Other indexer plugins get
`magazine: true` with the search.

## What happens automatically

1. A wanted book is searched for when it is added, every 6 hours while it
   stays wanted, and whenever an indexer's feed (checked every 15 minutes)
   shows a release that fits.
2. Each release is scored. The best format in the profile earns 100 points and
   each step down costs 15; how well the name fits the book adds up to 50;
   seeders (up to 20), retail (10), unabridged and bitrate (5 each) and the
   profile's preferred words add the rest. A release is passed over when it is
   on the blocklist, the wrong kind, an unwanted format or language, the wrong
   size, has too few seeders, misses a required word or has a forbidden one, or
   its name does not match the book.

   A release is also passed over when it looks like a box set or omnibus, a
   summary, study guide or sample, another number of the series, another book
   whose title fits better, only the series name, or an author with a similar
   name. A book whose own title says "Collection" or "Omnibus" is not held
   against it.

   **Pick a release** on the Wanted page shows every result with its score and
   reasons, and you can still download one that was passed over.

   **Custom formats** are named patterns (regular expressions, case ignored)
   matched against the release name. Each match adds its score, which can be
   negative to push a kind of release down (say `graphic\s*audio` at -30), or
   rejects the release outright (say `\bsample\b`).
3. With a **delay** in the profile, an automatic grab waits that many minutes
   after the best release was posted (counted per protocol, so Usenet can go at
   once while torrents wait), giving a better release time to turn up. A
   release scoring at least the profile's **grab at once** score skips the wait.
   Releases with no posting date, and searches you run yourself, never wait.
4. The best release goes to the first download client (by priority) that
   handles its protocol. Clients are checked every 30 seconds while anything is
   downloading.
5. A finished download is checked before it is filed:
   - **title**: an EPUB's own title and author, or the audio tags, must fit the book;
   - **language**: an EPUB's language must be one the profile accepts;
   - **runtime**: an audiobook's total length must be within 10% (or 10 minutes) of the known length.
     The length comes from an audiobook edition already in the library, or else from the Audible
     catalogue (when that metadata provider is on). A catalogue length may belong to another
     edition, so against it only a download under half the length fails; other differences are
     shown on the download for you to judge;
   - **decode**: the first and last seconds of every audio file must decode cleanly;
   - **archive**: a CBZ must open and contain pages.
   Runtime and decode checks need ffmpeg (included in the Docker image).
   A failed check puts the release on the blocklist and searches again.
6. The book is filed into the library's folder by the library's naming
   template (the same one Rename and undo uses). Files are **hard-linked**, so a
   torrent keeps seeding from the same data; across drives they are copied.
   With **Join MP3 audiobooks into one M4B** on, MP3 tracks become one tagged
   M4B with a chapter per track instead.

   Tracks are ordered by their disc and track tags when every file has its
   own, else by disc folder (CD 2 before CD 10) and number. Chapters are named
   from the title tags or file names. The narrator, year and ISBN are read from
   the files or the catalogue, for the naming template and the new edition.
7. The book gets a new edition and copy, the request (if any) turns
   **In the library**, and notifier plugins are told.

## Requests that answer themselves

A request turns **In the library**, and the person is told, when the book
arrives in the asked format by any route: a download, a folder scan, the inbox
or an upload. It is matched by ISBN, or by the same title and author (a leading
article, brackets and a subtitle only one side gives are ignored), and only if
the person can see that copy. When the names are too different, an admin can
use **Link to a book** on the Requests page.

## One format first, the other if it does not turn up

On the **Wanted** page an audiobook can fall back to the ebook, and an ebook to
the audiobook, after a number of hours. The second format is not searched for
until the first has been searched for, is not downloading and has had its
hours, counted from when you chose this or from the release day. When the first
format arrives, the second stops being wanted. Releases you pick yourself are
never held back.

## Reading lists

Under **Wanted → Add from a reading list**, paste or upload a list: one book a
line as an ISBN or `Title - Author`, or a Goodreads or StoryGraph export (its
to-read books are taken). **Preview** shows what was found, what is already
here or wanted, and what was not found. Only the books you then pick are added,
and each line is added once, so pasting the list again brings nothing back.

Lists go up to 2000 lines or 2 MB. Each preview asks the metadata providers
about at most 60 books; **Check more** carries on. Accounts with age or tag
limits can't use lists.

## When a download fails or sticks

- A release the download client refuses is followed at once by the next best.
  After three refusals in a row the book waits.
- A download that fails is put on the blocklist and the next best release is
  taken. Further failures of the same book wait longer each time: 30 minutes,
  2 hours, 8 hours, then a day.
- A download with no progress for 6 hours (not counting time it is paused or queued) counts as failed, is removed from the
  client with its unfinished files and is blocklisted. Time in the client's
  queue, and time the server or client was off, is not counted.
- A book is downloaded automatically at most 3 times a week.

The hours and the weekly limit are under **Download sources → Import and request
settings**. **Search now** and releases you pick yourself are never held back.

## Paths

The download client reports where it put files as *it* sees them. If it runs
in another container or machine, set **Download folder as the client sees it**
and **The same folder as this server sees it** on the client. Hard links need
both the download folder and the library on the same drive inside this server.

## Secrets

Passwords and API keys of connections are encrypted in the database. Set
`SECRETS_KEY` to any long random string to keep the key outside the database;
without it a key is generated and stored in the settings table. The API never
returns a stored secret; it shows `••••••••`, and sending that back keeps the
stored value.

## Release calendar

**Wanted → Calendar** lists release dates. **Subscribe in your calendar app**
gives a private iCal address; anyone who has it can read the list.

## Writing an indexer or download-client plugin

Manifest fields beyond the usual ones:

```json
{
  "provides": ["indexer"],
  "protocols": ["torrent"],
  "permissions": ["network"],
  "connectionSettings": {
    "type": "object",
    "properties": {
      "url": { "type": "string", "title": "Address" },
      "apiKey": { "type": "string", "title": "API key", "secret": true }
    },
    "required": ["url"]
  }
}
```

`connectionSettings` describes one connection; admins can add several
connections that use the same plugin. Fields marked `secret` are encrypted.
Every call gets the connection's settings as its first argument.

- `indexer`: `search(settings, query)`, `recent(settings, kind)` and
  `test(settings)`. `query` has `term`, `title`, `author`, `isbn`, `kind`
  (`ebook`, `audiobook` or `comic`). Return releases: `guid`, `title`,
  `protocol`, and whichever of `downloadUrl`, `magnet`, `infoHash`, `size`,
  `seeders`, `publishedAt`, `files` and `extra` you know.
- `download-client`: `add(settings, { release, category, fileBase64 })`
  returning `{ ref }`, `status(settings, refs)` returning one status per ref
  (`queued`, `downloading`, `paused`, `completed`, `failed` or `missing`, with
  `outputPath` once completed and `seeding` while seeding), `remove(settings,
  ref, deleteData)` and `test(settings)`.

The types are in `packages/sdk/src/acquisition.ts`. Put your plugin in the
local `plugins/` folder (gitignored) or install it from a URL; it starts off
until an admin approves its permissions.

A plugin you add yourself runs in a process of its own, apart from the server,
and is held to what an admin granted it:

- It can read its own folder and nothing else, and write nothing. `files:read`
  opens reading files and `files:write` opens writing them.
- Without `network` it cannot open connections of any kind.
- It can never start other programs, and it does not see the server's
  settings, such as the database password or `SECRETS_KEY`.

This rests on Node's permission model, which guards against a plugin
overreaching but is not proof against one written to break out, so still
install plugins only from people you trust. A plugin with `network` can reach
anything the server can reach, your home network included. The plugins that
ship with Biblionox are part of the server and are not confined this way.
`PLUGIN_ISOLATION=off` runs your own plugins the old way, inside the server
with only `fetch` closed, if one of them cannot work otherwise.
