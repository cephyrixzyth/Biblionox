# Hellfiles

Biblionox can hand book files to a [Hellfiles](#what-hellfiles-is) server and take the results back. Use it to:

- turn MOBI, AZW3, FB2 and other ebooks into EPUB, so they open in the reader and sync to e-readers;
- turn CBR, CB7 and PDF comics into CBZ for good, instead of converting them on every read;
- shrink comic pages (WebP, with a height limit) to save space and load faster on phones;
- unpack zip, 7z and RAR downloads that land in the inbox, and convert comics and ebooks in the inbox before they are added;
- with Hellfiles' Forge service: make searchable transcripts of audiobooks, find the spoken language, and even out the volume.

Hellfiles never works on the library itself. Biblionox copies each file into a staging folder first, checks what comes back (it must be a non-empty file of the expected type), and only then puts it in the book's place. The old file goes to the book's `.biblionox-originals` folder, like the audio tools do, unless you turn that off. The book keeps its details, progress, highlights and shelves.

## What Hellfiles is

Hellfiles is a separate file-processing server with a flow editor. A flow is a chain of steps run on a file. Biblionox talks to three parts of it:

| Part | Used for | Address |
| --- | --- | --- |
| Processing desk, signed API | Listing and setting up flows, queuing a file, following it, downloading the result | Usually port 8787 |
| FileDrop portal | Uploading files when Hellfiles can't see Biblionox's folders | The port after the desk's |
| Forge | Speech to text, language detection, loudness | Usually port 8790 |

## Set it up

1. In Hellfiles, open **API settings**, enable the API and copy the token.
2. In Biblionox, open **Settings → Hellfiles** (admins only). Fill in the Hellfiles address and token and tick **Use Hellfiles**.
3. Choose how files reach Hellfiles:
   - **Shared folders** (best): both servers see the staging folder. If Hellfiles sees it under another path (another container, another machine), add a path mapping: the folder as Biblionox sees it, then as Hellfiles sees it. Windows paths work on the Hellfiles side.
   - **Upload**: for a Hellfiles that can't see Biblionox's folders. Publish each flow in FileDrop, turn off FileDrop sign-in, and enter the FileDrop address and each flow's number. Unpacking isn't available this way.
4. Press **Save**, then **Test connection**.
5. Press **Set up flows in Hellfiles**. This adds Hellfiles' bundled flows if they are missing (Convert eBook to EPUB, Convert Comic to CBZ), turns them on, and builds two Biblionox flows from the comic flow:
   - **Biblionox: Shrink comic pages** rewrites pages as WebP at the quality and height you set. Change those settings, then press **Build Biblionox's flows again**.
   - **Biblionox: Unpack archive** unpacks into the folder Biblionox names in the `BiblionoxUnpackTo` variable.

   You can pick another flow for any action with **List Hellfiles flows**.
6. For Forge, fill in its address and worker key (Forge console: **Settings → Worker API key**).

## Use it

- On a book, open **Hellfiles** under the copy's buttons. Each file shows the actions that fit it. Members can run them; admins can also run any other Hellfiles flow. The list below shows how earlier runs went, and a running one can be stopped.
- **Settings → Hellfiles → Run on a whole library** sends every fitting file in a library, up to 1,000 at a time.
- **Inbox rules** send new inbox files to Hellfiles before they are added. Each file comes back into the inbox under its new name (or unpacked into a folder named after the archive) and the inbox is scanned again. The originals wait in the inbox's `.biblionox-originals` folder.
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
| `HELLFILES_URL` | none | Address of the Hellfiles desk |
| `HELLFILES_API_TOKEN` | none | Hellfiles API token |
| `HELLFILES_STAGING_DIR` | `data/hellfiles` | Where files are copied before Hellfiles gets them |
| `HELLFILES_FORGE_URL` | none | Address of Forge |
| `HELLFILES_FORGE_KEY` | none | Forge worker key |
| `HELLFILES_TRANSCRIPTS_DIR` | `data/transcripts` | Where transcripts are kept |

The token and Forge key are stored encrypted, like other connection secrets (see `SECRETS_KEY` in [Configuration](configuration.md)).

## When something goes wrong

- **Hellfiles didn't queue the file**: Hellfiles can't see the staging folder. Check the path mapping.
- **Hellfiles refused the API token**: the token changed, or the clocks of the two servers are more than a few minutes apart (requests are signed with the time).
- **Hellfiles sent back a .x file, not .epub**: the chosen flow doesn't make that format. Pick another flow for the action. The book is left as it was.
- A failed or stopped run never changes the book. Its staging copy is removed.
