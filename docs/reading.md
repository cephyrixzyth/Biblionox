# Reading extras

## Export highlights and notes

Open **Highlights** and select the entries to include. Download Markdown, Readwise CSV, or versioned JSON. With no selections, the download includes all annotations you can currently access, up to 5,000. A selection can contain up to 100 entries. JSON preserves the work, edition when available, locator, highlighted text, and note.

These work in the browser reader for EPUB books, and most of them for PDFs and comics too. Your choices are kept on the server under **Preferences**, so they follow you to every browser you sign in on.

## Look up a word

Select a word and press **Define** (or `d`). Biblionox looks in:

1. The dictionaries in `DICT_DIR`. Put StarDict dictionaries there, each as its `.ifo`, `.idx` and `.dict` (or compressed `.dict.dz`) files, plus `.syn` if it has one. Name the folder or files with the language at the end, such as `wordnet-en` or `diccionario-es-en`, and the book's own language is tried first.
2. Wiktionary, only if you set `DICTIONARY_ONLINE=on`. The word is then sent to Wiktionary.

Plural and past forms of English words are tried too, so "lanterns" finds "lantern".

## Translate

Select some text and press **Translate** (or `l`). This needs a LibreTranslate-compatible server in `TRANSLATE_URL`, which you can run yourself so nothing leaves your network. Pick the language to translate into under **Preferences**.

## Vocabulary and flashcards

From a word's look-up panel, **Save to vocabulary** keeps the word, its definition and the sentence you found it in. The **Vocabulary** page lists them; mark each one new, learning or known, and add a note. Export them as:

- **Anki deck (.apkg)**: open it in Anki to get a deck with the word on the front and the definition and sentence on the back.
- **Tab-separated text**: for Anki's text import or any flashcard app.
- **CSV**: for a spreadsheet.

## Footnotes

Footnote links open the note in a pop-up instead of jumping to the end of the book. Press **Go to the note** to jump there anyway.

## Fonts

Upload your own fonts (TTF, OTF, WOFF or WOFF2, up to 5 MB each and 20 each person) under **Preferences**, then pick them in the reader's settings. They are only shown to you.

## E-ink mode

For browsers on e-ink tablets: black on white, no animations, page by page instead of scrolling, and an optional full-screen flash every few page turns to clear ghosting.

## Reading ruler

A bar that highlights the lines you're reading and dims the rest of the page. Turn it on with `u`, move it with the arrow keys or by tapping, and set its height and dimming under **Preferences**.

## Keys

Every reader action can be bound to other keys under **Preferences**. The defaults:

| Action | Keys |
| --- | --- |
| Next page | Right arrow, Page Down, Space |
| Previous page | Left arrow, Page Up, Shift+Space |
| Contents | `t` |
| Search | `/` |
| Highlight | `h` |
| Define | `d` |
| Translate | `l` |
| Read aloud | `r` |
| Reading ruler | `u` (then Up and Down arrows move it) |
| Full screen | `f` |
| Settings | `s` |
| Back | Escape |

In right-to-left comics, the arrow keys follow the reading direction.

## Read aloud

Press **Read aloud** (or `r`) to hear the book from where you are, sentence by sentence, with the sentence being read highlighted. It uses:

- **This device's voices** by default, which need no setup and work offline.
- **Server voices** when `TTS_URL` points at an OpenAI-compatible speech server. Pick the voice and speed under **Preferences**.

Read-aloud can be paused from the lock screen or headphones like other audio.

The phone apps read EPUB, FB2 and MOBI books aloud with the phone's own voices. Press the speaker button in the reader, then pick a voice and speed. The screen stays on while it reads, and it stops when you leave the book.

## Make an audiobook from an ebook

With `TTS_URL` set, an EPUB's book page has **Make an audiobook with read-aloud voices**. Pick a voice and speed and press **Make audiobook**. Biblionox reads the whole book with the speech server in the background and saves an M4B with chapters, marked as a synthetic voice. It goes into your audiobook library if you have one, otherwise next to the EPUB. A long book takes a while and many requests; if the server restarts, it carries on from where it stopped.

## Recaps and the book guide

With an AI service set up, the reader can show the story so far and a guide to the book's characters and terms, without giving away anything past your place. See [Recaps and the book guide](./recaps).
