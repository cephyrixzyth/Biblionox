# Books in another format

Biblionox can turn an ebook into another format by itself, with nothing else to install.

On a book's page, open **Convert the EPUB** (or whichever format the file has), choose a format, and
either **Download a copy** or **Add it to the library**. The second is offered to people who may add
books. It puts the new file beside the original and lists it as one more copy of the same book; the
original is never changed.

| From | To |
| --- | --- |
| EPUB | KEPUB, MOBI, plain text |
| KEPUB (it is an EPUB already) | MOBI, plain text |
| MOBI, AZW3 | EPUB, KEPUB, MOBI, plain text |
| FB2 | EPUB, KEPUB, MOBI, plain text |
| Text, Markdown, web pages, Word, OpenDocument, RTF | EPUB, KEPUB, MOBI, plain text |

Sending to an e-reader uses the same converters, so a Kindle book can go to a Kobo and a FictionBook
to anything that reads EPUB.

## What a converted book keeps

- **AZW3 to EPUB** puts the book back as it was made: its style sheets, fonts, pictures, links and
  contents.
- **MOBI and FB2 to EPUB** keep the text, headings, emphasis, tables, pictures, notes, links and
  contents. Old MOBI files have no style sheets, so spacing and alignment follow your reader.
- **To MOBI** keeps the same, for Kindles too old to open anything newer from USB. Newer Kindles take
  EPUB through Send to Kindle, which looks better. Pictures in WebP or SVG are left out, because the
  format has no place for them.
- **To plain text** keeps the words.

Books that are locked by a store can't be converted, and neither can KFX files.

## PDF and other formats

PDF books, and turning a book into a PDF or AZW3, need a converter program. If you have calibre
installed where Biblionox runs, set `EBOOK_CONVERT_PATH` to its `ebook-convert`, and those formats
appear in the list too. The Docker image doesn't include it. [Noctiflux](noctiflux.md) is another way.
