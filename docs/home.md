# Home

Home is a set of rows. Most come from your own library; three come from outside it: deals in
shops and free books you can download. Each person chooses which rows they see and in what
order with **Customise Home**, which can also [make them narrower, fold them and save whole
layouts](./arranging-pages). Rows with nothing in them are left out.

## Rows from your library

| Row | What's in it |
| --- | --- |
| Continue | Books you're partway through, last read first |
| Up next in your series | The next book in each series you've finished a book of, when you haven't started it |
| Time to read | Pick 15 minutes to 2 hours to see which books you are part way through you could finish, and how far you would get in the others. Uses [your reading pace](./journal) |
| Your week | The last seven days: the books you read on each, how long for, and how that compares with the seven before |
| Your year in books | A cover for each book finished this year, an empty place for each one left of your [goal](./journal#goals), and where your pace would end the year. Shows once you set a goal of books a year |
| Highlight of the day | One of your own highlights, the same all day. Open it at its place, share it as a picture, or choose never to show it here again |
| Recently added | The newest books in the library |
| Want to read | Books you marked "want to read" |
| More from authors you love | Unread books by the authors of books you finished, rated 4 stars or more, or marked favourite |
| Because you read … | Unread books most like the last one you finished, by the tags they share. A tag few books have counts for more than one that many do |
| Missing from your series | Up to four series you read from that have numbers missing, with dashed places where the books would go. Open the series to ask for one |
| Something from your shelves | A different handful of unread books each day |
| Quick listens | Unread audiobooks under five hours |
| Your favourites | Books you marked favourite, best rated first |
| Read again | Books you finished, last finished first |
| Your libraries | A tile for each library |
| Shelf: … | Any of your own shelves. They start hidden; turn them on in Customise Home |

## Deals and free books

| Row | Sources that ship with Biblionox |
| --- | --- |
| Ebook and audiobook deals | Apple Books, Google Books (needs an API key), Deal feeds |
| Free books to download | Project Gutenberg, Standard Ebooks, LibriVox, Apple Books' top free chart, Deal feeds |
| Popular right now | Apple Books' best sellers in your shop country, Open Library trending |
| Printed book deals | eBay (needs a free developer key), Deal feeds |

Admins set these up in **Admin → Home page sources**: turn each source on or off, fill in its
settings, choose the shop country, and choose how big a discount must be to count as a deal
(50% by default).

How deals are found:

- When a shop gives the normal price next to the sale price, the discount is worked out from
  the two.
- Otherwise Biblionox remembers the highest price it has seen for each book and shows the book
  when the price falls far enough below it. Sources are checked every six hours, so price drops
  start showing after the first day or two.
- Deal searches use the authors with the most books in your libraries.
- Digital deals on books you already have are left out. Free books you already have are marked
  "In your library".

**Popular right now** keeps each chart's own order and takes turns between them. Books you have link to your copy;
for the others, **Ask for it** sends a [request](./acquisition). The charts are fetched as they are, so
nothing about your library is sent.

Free books with a downloadable file (Project Gutenberg, Standard Ebooks and LibriVox) have an
**Add to library** button for admins. The EPUB goes into the first book library with a folder;
a LibriVox audiobook is unpacked into the first audiobook library. Files are named by the
library's naming template, and details and a cover are looked up as for any new book.

**Deal feeds** take any RSS or Atom feed of book deals: a deals newsletter, blog or forum you
follow. Paste the feed addresses into the source's settings, separated by spaces or commas,
one field each for digital deals, printed books and free books. Prices like "$1.99 (was
$12.99)" are read from each post's title.

People with an age limit, and anyone in kids mode, don't see the shop rows, since shops don't
rate their books the way your library does.

To turn the shop rows off for everyone, untick **Show deals and free books on Home**, or set
`DISCOVERY=off`.

## For plugin authors

A plugin that provides the `discovery` extension point lists the rows it fills in
`discoveryShelves` (`deals-digital`, `deals-print`, `free`, `popular`) and implements `items(query)`,
returning `DiscoveryItem`s. The query carries the row, the shop country, the library's main
languages and its most-held authors. See `packages/sdk/src/discovery.ts`.
