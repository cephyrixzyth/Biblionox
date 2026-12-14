# Comic and manga sources

## Exchange a Comic Book List

Under **Story arcs**, choose **Import Comic Book List** and open a `.cbl` file with up to 500 issues and 500 KB. Review the matches in source order. Biblionox matches the series and issue label together. If more than one edition matches, choose an issue explicitly. After import, **Download original CBL** retrieves the uploaded list from the importing account, including skipped issues, source IDs, and the original ordering.

Open an arc and choose **Download reading list** to export a CBL. Visible issues need series metadata and an issue number. Re-importing the same selections preserves their order and does not create another arc.

Sources are places to browse and download comics and manga chapter by chapter.
Follow a series at a source and Biblionox checks it for new chapters, downloads
the ones you want, packs each into a CBZ with a `ComicInfo.xml`, and files it
into your manga or comics library like any other book.

Biblionox ships no site-specific sources and suggests none. It gives you two ways
to add them:

- **Source plugins** in the local `plugins/` folder (see below), written against
  the `source` extension point in `packages/sdk/src/source.ts`.
- **The extension host**: an optional, separate service that runs manga source
  extensions in the common Android extension format. The built-in *Extension
  host* source drives it.

Only use sources and extensions you have the right to use.

## Pages

- **Browse comic sources**: pick a source and catalogue, look at popular or
  latest series or search, open a series to see its chapters, and follow it.
  Admins add, test and change sources at the bottom of this page, and install,
  update and remove extensions for sources that host them.
- **Following**: every followed series with its next expected chapter, and each
  series' chapter list. Select chapters to download, ignore or stop ignoring
  them; check now; change what to download and which groups to prefer.
- **Pull list**: the week's chapters, series whose next chapter is expected that
  week, and wanted comic issues out that week (from the acquisition engine).
  Step back and forward a week at a time.
- **Story arcs**: reading orders across issues and series. Add issues by title,
  put them in order, and read them in that order.

## Following a series

When you follow a series you choose:

- **Download**: every chapter, only chapters that come out from now on, or
  nothing (keep track only). You can always download chapters by hand.
- **Library**: a manga or comics library. Left empty, the first manga library
  with a folder is used, then the first comics library.
- **Check quiet series less often** (smart checks, on by default). See below.
- **Groups**: preferred groups (best first), groups never to take, and how many
  days to wait for a preferred group before taking another group's release.
  Admins can also set groups for every series on the Following page; a series'
  own lists come first.

Chapters are filed as `<library>/<Series>/<Series> - Ch. 012 [Group].cbz`. Each
chapter is a book in the series, at its chapter number. When two groups release
the same chapter, only one is downloaded; a second copy downloaded by hand
becomes another copy of the same book.

The `ComicInfo.xml` holds the series, number, volume, chapter title, writers,
artists, the group (as translator and scan information), genres, language,
page count, release date, a link to the chapter, and the story arc when the
chapter is in one. Files in a manga library are marked as read right to left.

## When series are checked

A round runs every hour and checks each followed series whose next check is
due. A check asks the source for the chapter list, records new chapters,
applies the download and group rules, and queues what is wanted.

Without smart checks a series is checked every 6 hours. With smart checks:

- A series with a predictable schedule (at least four releases, mostly evenly
  spaced) is checked from a day before its next chapter is due.
- A series with no new chapter for 30 days, or that looks stopped, is checked
  every 3 days.
- No series waits more than 3 days.
- A source that fails is asked again after 6, 12, 24 hours and so on, up to a
  day.

## Release radar

The Following page shows when the next chapter is expected, for example "Next
chapter ~Mon, Dec 14 · usually Mondays". The guess needs at least four releases
that are mostly evenly spaced. It says "Due any day" from a day before, "Running
late" after the expected day has passed by a quarter of the usual gap (at least
a day), and stops guessing after three missed releases (at least two weeks) or
when the source marks the series finished. Chapters found together on the first
look at a series count as one release.

## The extension host

The extension host is a separate container. It needs about 1 to 1.5 GB of
memory, so it is off unless you run it. Example Docker Compose service (the
image is a third-party server, MPL-2.0):

```yaml
  extension-host:
    image: ghcr.io/suwayomi/suwayomi-server:stable # leak-scan:allow
    environment:
      AUTH_MODE: basic_auth
      AUTH_USERNAME: biblionox
      AUTH_PASSWORD: change-me
      # Repositories of extensions you have the right to use (JSON list of index URLs).
      EXTENSION_STORES: '[]'
      JAVA_TOOL_OPTIONS: -Xmx768m
    volumes:
      - ./extension-host:/home/suwayomi/.local/share/Tachidesk # leak-scan:allow
    restart: unless-stopped
```

Then, on Browse comic sources, add a source of kind *Extension host* with the
address `http://extension-host:4567` and the user name and password above. Use
**Test** to check it, and **Extensions** to install extensions from the
repositories you set up. The host's *Local source* catalogue reads CBZ files
and image folders from its `local` folder, which is handy for testing.

Only `basic_auth` (or no sign-in on a private network) is supported.

## Writing a source plugin

A source plugin is a folder in `plugins/` with a `manifest.json` that lists
`"provides": ["source"]` and an entry module that registers an object with
these methods (every call gets the connection's settings first):

| Method | Returns |
| --- | --- |
| `catalogues(settings)` | The catalogues it offers: id, name, language, adult flag, whether "latest" works |
| `browse(settings, { catalogue, mode, query, page })` | A page of series (`mode` is popular, latest or search) and whether there are more |
| `series(settings, catalogue, key)` | One series: title, cover, authors, artists, description, genres, status |
| `chapters(settings, catalogue, seriesKey)` | Every chapter: key, name, number, volume, group, upload date |
| `pages(settings, catalogue, chapterKey)` | The pages in order, each `{ url, headers }` or `{ dataBase64, mime }` |
| `test(settings)` | `{ ok, message }` |
| `image(settings, url)` (optional) | A cover image, when covers need the plugin's own sign-in |
| `extensions` / `manageExtension` (optional) | For sources that host extensions |

Declare `connectionSettings` in the manifest for addresses and passwords (mark
passwords `secret`; they are stored encrypted). Ask for the `network`
permission if the plugin fetches anything. Biblionox downloads the pages,
checks they are images (50 MB each at most), and does the packing and filing.
