# File tools

Biblionox can convert, shrink and unpack book files by itself. An admin finds the settings under
**Manage → File tools**. To work on one book, open **File tools** on its page.

| Action | Files | What happens |
| --- | --- | --- |
| Convert to EPUB | MOBI, AZW3, FB2 | The book opens in the reader and syncs to e-readers |
| Convert to CBZ | CBR, CB7, CBT | The comic is stored in the format every reader app opens |
| Shrink comic pages | CBZ, CBR, CB7, CBT | Pages are saved again as WebP, no taller than the height you set |
| Unpack archive | zip, RAR, 7z | Only for files in the inbox |

The new file takes the old one's place, and the book keeps its details, progress, highlights and
shelves. The old file goes to the book's `.biblionox-originals` folder, unless you turn that off.
If anything goes wrong, the book is left as it was.

PDF books and comics can't be converted this way. Connect [Noctiflux](noctiflux.md) for those.

## Files that land in the inbox

Under **Inbox rules**, choose what happens to new files before they wait for review:

- **Unpack zip, 7z and RAR files.** The files go into a folder named after the archive. An archive
  that holds only the pages of a comic becomes one CBZ instead.
- **Turn CBR and CB7 comics into CBZ.**
- **Turn MOBI ebooks into EPUB.**

The file that came in is kept in the inbox's `.biblionox-originals` folder. A file that can't be done
stays where it is, and is tried again when it changes or when you save the settings.

Archives that need a password, or are split over several files, can't be unpacked. RAR and 7z archives
can be up to 1 GB, because they are held in memory while they are read. Zips can be any size.

## Smaller comic pages

Set the tallest a page may be, and the quality from 1 to 100. The usual 2400 pixels and quality 80 suit
a tablet. A height of 0 keeps the size and only changes the format. These pages are left as they are:

- pages that wouldn't get smaller;
- moving pictures;
- photos that are stored on their side;
- the size of long strips that are read by scrolling (they are still saved as WebP).

Shrinking loses a little detail for good, so keep the originals until you have looked at the result.

## A whole library

Under **Run on a whole library**, choose a library and an action. Up to 200 files are taken at a time;
press **Start** again for the next ones. **Recent work** shows how each file went and the space saved.

## With Noctiflux connected

Noctiflux does an action when a flow is set for it, and Biblionox does the rest. Under **Who does the
work** you can give any of them back to Biblionox. While Noctiflux is turned off, Biblionox does
everything it can by itself.
