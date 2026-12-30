# The Library page

## Acting on many books

Press **Select**, then click books to choose them. Shift-click takes every book between the last
one you clicked and this one, **Select all in this view** takes everything the filters match (up to
5000), and <kbd>Escape</kbd> leaves. Changing the search or a filter clears the choice.

Everyone can set a reading status and add books to, or take them off, their own shelves. Admins can
also:

- add or remove tags and genres;
- put the books in a series, numbered in the order you chose them (this replaces any series they
  were in);
- look their details up again, in the background;
- remove them from the library.

Removing asks first and never deletes files: they stay on disk and library scans skip them from then
on. The list of skipped files is on the Duplicates page, where you can bring them back. Reading
history, ratings and shelf places of removed books are lost. A copy at a connected store comes back
the next time the store is synced.

After each action the page says how many books it was done for and lists the ones it wasn't.

## Filters

Under **Filters** you can narrow the list by format, reading status, rating, favourites, when a book
was added, and also by genre, tag, publisher, language and the years it was published. Choosing
several genres (or tags, publishers or languages) shows books with any of them; different filters
must all match. The lists offer only what is on books you can see. Every filter that is on shows above
the books, with the fields open or closed: press one to take it off, or **Clear filters** for all of
them. The filters are part of the page address, so a filtered view can be bookmarked, and **Save as smart shelf** keeps them as a shelf.

## Author pages

An admin can add who an author is to their page: a picture, their dates, a short life and the prizes
they won. **Find their picture and life** does it for one author, and **Find pictures and lives** on the
Authors page for everyone not looked up yet, in the background. It asks Open Library and Wikidata, and
sends only the author's name. Since many people share a name, it takes only someone listed as the
writer of a book you have. If it still found the wrong person, **This is someone else** takes it off,
and it isn't added again by itself.

## Shelves inside shelves

A shelf can stand inside another: choose one under **Inside** when you make or edit it. The shelves
page then lists only the outer ones, and each shelf's page lists what stands in it. A shelf still shows
only its own books. Removing a shelf moves the shelves inside it up a level.

## A shelf in your own order

A shelf you fill yourself lists the newest first. **Put in order** lets you move its books up and down; books added
later go to the end, and **Newest first** goes back. A smart shelf goes by its rules.

**Play as a setlist** opens the PDFs on a shelf one after another, for sheet music: turning past the last page of a
piece opens the next one at its first page, and turning back goes to the end of the one before. The bar says which
piece comes next. A page-turning pedal that sends arrow keys works too.

## Storage

**Storage**, for admins, says how much room the books take up by library and by kind, and lists the 25
biggest. It counts the sizes the last scan read, without covers or saved copies.

## Dewey and Library of Congress numbers

A book can carry the numbers libraries shelve by: Dewey (823.912) and Library of Congress (PR6045
.O72). They come from Open Library when a book is matched, from inside EPUB files that name them, and
from an admin, who can type them in under **Book details**. Books matched before this existed get
theirs the next time their details are looked up; select them and choose **Look details up again**.

**Browse by class**, under **Filters**, goes through the library one level at a time. The filters
also take the start of a number: `82` is all of English literature, `QA76` is computing. Order the
list by either number to see it as it would stand on the shelves; books with no number come last.
Labels for print copies show the number too.

## Pick for me

**Pick for me** offers one book you haven't finished (and haven't given up on) from whatever the page
is filtered to, with a line saying why it might suit you. **Another one** tries again, without
repeating until it has to.

## Ask for a book

With an [AI service](recaps.md#setting-it-up) set up, **Ask for a book** takes a wish in your own words, such as "a
short, funny mystery I haven't read", and suggests up to six books you have, each with a line on why. It only
looks in libraries you can see, and not at books you have finished unless you ask for one to read again.

Your words go to the AI service with a list of books: title, author, year, kind, length, genres, the start of the
description, and whether you have read it. In a library of more than 120 books it first gets the names of your
genres, tags and languages to narrow things down, and then up to 120 of the books that fit. Nothing is kept.
Guest accounts can't use it.

## Series pages

A series page says how many of its books you have read and has a button for the next one. Missing
numbers show as greyed places (whole numbers only; series numbered by date or in the hundreds are
left alone), and anyone who can send a [request](acquisition.md) can ask for one there.

A series can be **part of a bigger one**, such as a trilogy set in a world with other books. An admin opens
**Part of a bigger series** on the smaller one's page and types the bigger one's name, and its number there.
The bigger one's page then lists the series in it, and it is in the list of series even if no book is in it
directly.

## Letters and cover size

A list in order of title or author (the Library page, Series and Authors) has a row of letters that
starts it at that letter; **Show earlier** goes back. The three buttons by the view switch set how
large the covers are, and the choice follows you between devices.

## Stories inside a book

For an anthology or a collection, an admin can write down the **Stories inside** on the book's page: one on
each line, with who wrote it after ` / `, or taken from the ebook's table of contents. Everyone then ticks off the
ones they have read, and a search for a story or its writer finds the book it is in.

For developers: `/api/v2/works/:id/parts` (GET, and PUT `{ parts: [{ title, authors }] }` for admins),
`/api/v2/works/:id/parts/found` and `/api/v2/parts/:id/read` (PUT `{ read }`).

## Tags with levels

A slash in a tag makes a level: `history/rome` sits under `history`. Picking `history` in the
filters or in a smart shelf also finds everything tagged with a level below it, and the levels above
a tag are listed as choices by themselves. A tag hidden from an account hides the levels below it
too. Every part has to start with a letter and be two or more long, so `24/7` stays one tag.

## Opening books from other apps

Install the web app first (**Install** or **Add to home screen** in the browser's menu). Then, in browsers that allow it:

- On a computer, **Open with → Biblionox** hands over an EPUB, PDF, comic, Kindle or audiobook file. Chrome and Edge do this.
- On an Android phone, choose **Biblionox** in another app's share menu. Web articles go the same way: see [From the web](./from-the-web).

The **Add books** page opens with the names of the files. Nothing is sent to the server until you press **Add to the library**; then they go to the inbox like any others. Safari and Firefox don't offer this, so there, choose or drop the files on that page.

## Tags and links that start a book

**Start with a tag or a link**, on a book's page, gives an address that goes straight on with the book from where you left it: an ebook opens, and an audiobook plays. Put it on a home-screen button, in a shortcut, or on an NFC tag.

In Chrome on an Android phone, **Write it to an NFC tag** writes it for you. On an iPhone, copy the link and write it with any NFC app. The address holds no password, so whoever taps the tag needs an account of their own here, and goes on from their own place. A browser may want one press before it plays sound.
