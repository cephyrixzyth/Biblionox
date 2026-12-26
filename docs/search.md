# Search

The search box at the top of every page (press <kbd>/</kbd> to jump to it) looks through:

- **Books**: titles, subtitles, authors, narrators, series names and ISBNs.
- **Authors and series**, with how many books each has.
- **Inside books**: the words in your EPUB, FB2 and plain text books.
- **Your highlights and notes**, and **your shelves**. Nobody else sees yours.

Every word you type must match somewhere. Put a phrase in quotes, such as `"harbor bell"`, to find
those words together. Case and accents don't matter: `elodie` finds *Élodie*.

A word can be told where to look: `author:`, `title:`, `series:`, `tag:` and `year:` (one year or a
span, `year:1960-1969`). Use quotes for several words, as in `author:"le guin"`. With any of these,
only books are listed. They work in the search box of the Library page too, and in smart shelves
saved from it.

When nothing matches as written, small typing mistakes are forgiven: one wrong, missing, extra or
swapped letter in a word of four or more, two in a long one. The page says what it searched for
instead.

A match inside a book opens the reader at that chapter with the matches listed, so you can step
through them. The command palette (<kbd>Ctrl</kbd>+<kbd>K</kbd>) also offers “Search everything”.
The phone app has the same search under **Search the library** on the home screen.

## How searching inside books works

Biblionox reads the text of each EPUB, FB2, plain text book and PDF once and keeps it in the database
in short passages. It catches up every six hours and soon after a library scan finds new books;
a changed file is read again. A scanned PDF has no text to read until it has been through
[text recognition](./pdf-ocr). PDFs over 100 MB, comics and audiobooks are not read.

Under **Admin → Search inside books** you can see how many books have been read, which files
couldn't be read and why, start a run now, read every book again, or switch the feature off.
Switching it off deletes the stored text.

The stored text takes roughly as much space as the books' text itself, which is usually a small
part of the library (an EPUB is mostly images and compression). Searches inside books look
through every passage, so on very large libraries they can take a moment.
