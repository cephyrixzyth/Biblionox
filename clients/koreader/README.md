# Biblionox for KOReader

Two parts work together:

- **Progress sync** uses KOReader's built-in progress sync. In Biblionox, add a
  KOReader device under Devices; it shows a server address (`https://<your
  server>/kosync`), your user name and a sync password. In KOReader, open
  Tools > Progress sync > Custom sync server, enter the address, then log in
  with that user name and password. Registration is off on purpose.
- **This plugin** (`biblionox.koplugin`) adds a Biblionox menu: add your library
  to the OPDS catalogue, go to the newest position saved by any app (also from
  the audiobook or another edition of the same work), mark a book read or
  reading, and send highlights and notes (by hand, or each time a book closes).

## Install

Copy the `biblionox.koplugin` folder into KOReader's `plugins` folder and
restart KOReader. Then open Tools > Biblionox > Server and sign-in and enter
the server address, your user name and the same sync password.

## Notes

- Highlights are sent as the full set for the book, so deleting one in
  KOReader deletes it in Biblionox on the next send.
- Books are matched by KOReader's document id, which the server works out by
  itself when you connect KOReader, after scans and when a new book's position
  comes in. Books that still don't match are found by title and author.
