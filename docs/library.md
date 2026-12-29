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
must all match. The lists offer only what is on books you can see. The filters are part of the page
address, so a filtered view can be bookmarked, and **Save as smart shelf** keeps them as a shelf.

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
Printed labels for physical copies show the number too.

## Pick for me

**Pick for me** offers one book you haven't finished (and haven't given up on) from whatever the page
is filtered to, with a line saying why it might suit you. **Another one** tries again, without
repeating until it has to.

## Series pages

A series page says how many of its books you have read and has a button for the next one. Missing
numbers show as greyed places (whole numbers only; series numbered by date or in the hundreds are
left alone), and anyone who can send a [request](acquisition.md) can ask for one there.

## Letters and cover size

A list in order of title or author (the Library page, Series and Authors) has a row of letters that
starts it at that letter; **Show earlier** goes back. The three buttons by the view switch set how
large the covers are, and the choice follows you between devices.

## Tags with levels

A slash in a tag makes a level: `history/rome` sits under `history`. Picking `history` in the
filters or in a smart shelf also finds everything tagged with a level below it, and the levels above
a tag are listed as choices by themselves. A tag hidden from an account hides the levels below it
too. Every part has to start with a letter and be two or more long, so `24/7` stays one tag.
