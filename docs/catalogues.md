# Other book catalogues

Many free-book sites, publishers and library servers offer their books as a catalogue that apps can
read, called OPDS. Biblionox can browse such a catalogue and add books from it to your library, so you
don't have to download a file in one place and upload it in another.

The page is **Catalogues**, in the menu under **Get books**.

## Adding a catalogue

An admin adds catalogues, for everyone on the server. Give the OPDS address:

- Free-book sites usually list it on their page about apps and e-readers.
- For a calibre content server it is the server's address with `/opds` after it.
- For another Biblionox it is `https://that-server/opds`.

If the catalogue needs a name and password, give those too. The password is stored encrypted, is only
sent to that server, and is never shown again. The address is tried before it is saved. Both versions
in use, OPDS 1.2 and OPDS 2.0, work.

The server fetches the pages, not your browser. A catalogue on your home network therefore works from
anywhere you can reach Biblionox.

## Browsing and adding

Open a catalogue, follow its lists or search it, and press **Add** with the format you want: EPUB,
Kindle files, FB2, PDF, plain text, comics (CBZ, CBR, CB7) and single-file audiobooks. The book is
downloaded, filed by your library's naming rule, and gets its details filled in like any new book. If
the book is in your library already, the new file is added to it as another copy.

- Books that are only sold or lent have no file to add; a link leads to their page.
- Adding needs an account that may upload: admins, and members when an admin allows it.
- Accounts with an age limit, and kids mode, don't see catalogues, since nobody has rated what is in
  them.
- Library loans protected with DRM can't be added.

To offer *your* library to other apps as a catalogue, see [E-readers and devices](devices.md).
