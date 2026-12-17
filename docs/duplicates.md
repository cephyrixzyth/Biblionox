# Duplicates

A library scan adds every file or folder it hasn't seen as a new book. So the ebook and the
audiobook of one title, or two downloads of the same audiobook, can show up as separate books.
**Manage → Duplicates** (admins only) finds them and puts them back together.

## What counts as a duplicate

- **Same title and author.** Case, accents, punctuation, a leading "The/A/An" and labels like
  "(Unabridged)" don't count, and "Rowe, Ada" is the same person as "Ada Rowe". Books with
  different places in the same series, or in different languages, are kept apart.
- **Same ISBN or ASIN** on any edition, whatever the titles say. ISBN-10 and ISBN-13 match.
- **Identical files**, when the file's content hash is known (imports bring one).
- **Extra copies**: one book with two or more copies of the same file type, such as two EPUBs.

## Merging

Pick the book whose details (title, description, cover choice) you want to keep. Every format and
copy of the others moves to it, and so does everyone's progress, highlights, ratings, reviews,
shelves, playlists, play queue and reading history. Details the kept book is missing are filled in
from the others. Nothing on disk changes.

## Removing extra copies

Tick the copies to take out. The biggest file of each type is kept by default. Reading progress
and highlights on a removed copy move to the copy that stays.

- By default the files **stay on disk** and library scans skip them from then on. The list at the
  bottom of the page shows them; let one back in and the next scan adds it again.
- With **Also delete the files**, they move to `.biblionox-trash/<date>/` inside their library
  folder, keeping their folder layout, and are deleted after `TRASH_DAYS` (30 by default). A
  book's own folder goes whole, with its cover and other sidecar files; a folder shared with
  other books keeps everything but the removed files. To restore, move the files back and scan.

**Merge all as suggested** does every group at once with the suggested choices, and never deletes
files. **Not duplicates** hides a group for good (it comes back only if another copy joins it).
