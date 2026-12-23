# Noctiflux

Biblionox can hand book files to a [Noctiflux](#what-noctiflux-is) server and take the results back. Use it to:

- turn MOBI and PDF ebooks into EPUB, so they open in the reader and sync to e-readers;
- turn CBR, CB7 and PDF comics into CBZ for good, instead of converting them on every read;
- shrink comic pages (WebP, with a height limit) to save space and load faster on phones;
- unpack zip, 7z and RAR downloads that land in the inbox, and convert comics (CBR, CB7) and ebooks (MOBI) in the inbox before they are added;
- with Noctiflux' Forge service: make searchable transcripts of audiobooks, find the spoken language, and even out the volume.

Noctiflux never works on the library itself. Biblionox copies each file into a staging folder first, checks what comes back (it must be a non-empty file of the expected type), and only then puts it in the book's place. The old file goes to the book's `.biblionox-originals` folder, like the audio tools do, unless you turn that off. The book keeps its details, progress, highlights and shelves.

## What Noctiflux is

Noctiflux is a separate file-processing server with a flow editor. A flow is a chain of steps run on a file; Noctiflux itself calls a flow a blueprint. Biblionox talks to three parts of it:

| Part | Used for | Address |
| --- | --- | --- |
| Processing desk, signed API | Listing and setting up flows, queuing a file, following it, downloading the result | Usually port 8787 |
| FileDrop portal | Uploading files when Noctiflux can't see Biblionox's folders | The port after the desk's |
| Forge | Speech to text, language detection, loudness | Usually port 8790 |

## Set it up

1. In Noctiflux, open **API settings**, enable the API and copy the token. Noctiflux only answers under addresses it knows: unless Biblionox reaches it as `localhost`, add the address Biblionox uses to `NOCTIFLUX_DESK_ORIGINS` on the Noctiflux server (for example `http://noctiflux:8787`).
2. In Biblionox, open **Settings → Noctiflux** (admins only). Fill in the Noctiflux address and token and tick **Use Noctiflux**.
3. Choose how files reach Noctiflux:
   - **Shared folders** (best): both servers see the staging folder. If Noctiflux sees it under another path (another container, another machine), add a path mapping: the folder as Biblionox sees it, then as Noctiflux sees it. Windows paths work on the Noctiflux side.
   - **Upload**: for a Noctiflux that can't see Biblionox's folders. Publish each flow in FileDrop, turn off FileDrop sign-in, and enter the FileDrop address and each flow's number. Unpacking isn't available this way.
4. Press **Save and test connection**.
5. Press **Set up flows in Noctiflux**. This adds four flows of Biblionox's own to Noctiflux and leaves every other flow there as it is:
   - **Biblionox: Book to EPUB** converts MOBI and PDF books. It needs Calibre's `ebook-convert` on the Noctiflux server; Noctiflux' Docker image doesn't include it.
   - **Biblionox: Comic to CBZ** converts CBR, CB7 and PDF comics.
   - **Biblionox: Shrink comic pages** rewrites pages as WebP at the quality and height you set. Change those settings, then press **Build Biblionox's flows again**.
   - **Biblionox: Unpack archive** unpacks into the folder Biblionox names in the `BiblionoxUnpackTo` variable. For this, Noctiflux must see the inbox folder (add a path mapping for it if the path differs) and be allowed to write there: list the folder, as Noctiflux sees it, in `NOCTIFLUX_NATIVE_PATH_MAP` on the Noctiflux server, for example `{"/inbox":"/inbox"}`.

   You can pick another flow for any action with **List Noctiflux flows**. A flow you pick must leave its result in Noctiflux' work folder, where Biblionox fetches it; a flow that ends by delivering to a Noctiflux library fails for files sent this way.
6. For Forge, fill in its address and worker key (Forge console: **Settings → Worker API key**).

## Use it

- On a book, open **Noctiflux** under the copy's buttons. Each file shows the actions that fit it. Members can run them; admins can also run any other Noctiflux flow. The list below shows how earlier runs went, and a running one can be stopped.
- **Settings → Noctiflux → Run on a whole library** sends every fitting file in a library, up to 1,000 at a time.
- **Inbox rules** send new inbox files to Noctiflux before they are added. Each file comes back into the inbox under its new name (or unpacked into a folder named after the archive) and the inbox is scanned again. The originals wait in the inbox's `.biblionox-originals` folder.
- **Recent work** lists every run, with the space saved so far.

### Forge actions

These work on a whole audiobook copy, every file in it.

- **Make a transcript**: Whisper turns speech into timed text. Search then finds words said in the audiobook, with the time they are said. The transcript can be downloaded as SRT from the book. Set a language under Forge to translate transcripts as they are made.
- **Detect spoken language**: fills in the book's language when it has none, and otherwise only reports what was heard.
- **Even out the volume**: Forge measures each file and Biblionox applies the measurement with ffmpeg, keeping chapters, tags and the cover. The target is −18 LUFS unless you change it.

## Environment variables

These set the starting values; the admin page can change them.

| Variable | Default | What it does |
| --- | --- | --- |
| `NOCTIFLUX_URL` | none | Address of the Noctiflux desk |
| `NOCTIFLUX_API_TOKEN` | none | Noctiflux API token |
| `NOCTIFLUX_STAGING_DIR` | `noctiflux` in the data folder (`/data` in Docker) | Where files are copied before Noctiflux gets them |
| `NOCTIFLUX_FORGE_URL` | none | Address of Forge |
| `NOCTIFLUX_FORGE_KEY` | none | Forge worker key |
| `NOCTIFLUX_TRANSCRIPTS_DIR` | `transcripts` in the data folder | Where transcripts are kept |

The token and Forge key are stored encrypted, like other connection secrets (see `SECRETS_KEY` in [Configuration](configuration.md)).

## When something goes wrong

- **Noctiflux doesn't answer on this address**: add the address to `NOCTIFLUX_DESK_ORIGINS` on the Noctiflux server and restart it.
- **Noctiflux didn't queue the file**: Noctiflux can't see the staging folder. Check the path mapping.
- **No operator path mapping**: unpacking writes into the inbox, and Noctiflux only writes to folders listed in `NOCTIFLUX_NATIVE_PATH_MAP`.
- **Unsupported input book format**: Noctiflux only reads MOBI, EPUB and PDF books and CBZ, CBR, CB7 and PDF comics.
- **Install Calibre's ebook-convert**: book conversion needs Calibre on the Noctiflux server.
- **Install the small Faster-Whisper model**: transcripts and language detection need that model in Forge's model folder.
- **Noctiflux refused the API token**: the token changed, or the clocks of the two servers are more than a few minutes apart (requests are signed with the time).
- **Noctiflux sent back a .x file, not .epub**: the chosen flow doesn't make that format. Pick another flow for the action. The book is left as it was.
- A failed or stopped run never changes the book. Its staging copy is removed.
