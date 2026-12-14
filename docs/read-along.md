# Read-along

EPUB Media Overlays export accepts MP3 and MP4-container audio, including M4A and M4B. You can still align other audio formats for the built-in reader. To export those, keep the original, convert its audio to a supported format, and align the converted copy. If an alignment is stale or missing sentence anchors, run alignment again before exporting.

Read-along highlights each sentence of an ebook while its audiobook plays, turns
the page with the narration, and lets you tap a sentence to hear it. It needs an
EPUB and an audiobook of the same book, and a one-off alignment that works out
when each sentence is spoken.

## How it works

1. An admin presses **Make read-along** on the book page.
2. The server sends the file paths to the **alignment service**, a separate
   container that listens to the audio with a small speech model and matches
   it to the text. The server never runs speech models itself.
3. The result is a **sync map**: every sentence with its chapter, text, audio
   track and start and end time. The server stores it in the database, so a
   database backup keeps it.
4. The web reader finds the sentences in the original book (it is not
   rewritten, so positions and highlights stay valid) and follows the player.

The book page can also download an **EPUB 3 with media overlays**: the book with
the narration inside, for reading apps that play read-alongs (Apple Books,
Thorium and others). It is built on request from the stored map and the
library's audio files.

If the EPUB or any audio file changes, the read-along shows as out of date and
can be made again; the old one keeps working meanwhile.

## Running the alignment service

Build and run it next to the server. The library folders must be mounted at the
same paths in both containers, because the server sends paths, not files.

```yaml
services:
  biblionox:
    image: biblionox
    environment:
      ALIGNER_URL: http://aligner:3334
      ALIGNER_TOKEN: change-me-to-a-long-random-string
    volumes:
      - /srv/books:/srv/books
  aligner:
    build:
      context: .
      dockerfile: services/aligner/Dockerfile
    environment:
      ALIGNER_TOKEN: change-me-to-a-long-random-string
    volumes:
      - /srv/books:/srv/books:ro
      - aligner-work:/work
      - aligner-models:/home/node/.local/share
volumes:
  aligner-work:
  aligner-models:
```

| Setting | Where | What it does |
| --- | --- | --- |
| `ALIGNER_URL` | server | Address of the alignment service. Empty turns read-along off. |
| `ALIGNER_TOKEN` | both | Shared secret. Set it whenever the service port is reachable by others. |
| `ALIGNER_DEVICE` | service | `auto` (default), `cpu`, `cuda`, `webgpu`, `dml` or `mlx`. |
| `ALIGNER_CTC_SERVER_URL` | service | Send the listening step to a speech model server on another machine, for example one with a GPU. |
| `ALIGNER_WORK_DIR` | service | Working files, about 4 × the audio size while a book runs. Freed when the map is stored. |

The service runs one book at a time. Each stage (prepare, listen, find
sentences, line up, save) leaves a marker, so after a restart of either side the
book continues from the stage it reached.

## Speed and languages

English and 15 other languages (Arabic, Catalan, Chinese, Faroese, French,
German, Icelandic, Armenian, Japanese, Kazakh, Maltese, Polish, Portuguese,
Russian, Spanish) use a small, fast model; on a CPU a 10-hour book takes in the
region of tens of minutes. Other languages use a larger multilingual model that
is much slower on a CPU and whose licence is non-commercial. The language comes
from the ebook's metadata and falls back to English.

## Limits

- Sentence highlighting only; word by word is not offered yet.
- Abridged audiobooks, or a different edition of the text, align partly: the
  book page shows how many sentences matched.
- The browser reader needs the CSS Custom Highlight API (current Chrome, Edge,
  Safari and Firefox); older browsers fall back to an overlay.
