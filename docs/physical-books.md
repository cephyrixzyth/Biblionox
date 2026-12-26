# Physical books

The **Physical** page catalogues the print books on your shelves: scan a barcode (or type an ISBN)
to add a copy, sort copies into rooms and shelves, lend them out with a due date and reminders,
print QR labels that open the copy's page, and import or export the list as CSV.

## Scanning many in a row

Tick **Scan many in a row** (on a phone, press the button of the same name), choose the shelf, and
hold up one barcode after another. The camera stays open and each book is added as it is read. If
you already have a printed copy it says so, and only adds another if you ask. The same barcode twice
running counts once. **Undo the last one** takes the last book back, along with anything that scan
created.

## Where you are in a print book

Each print copy has a **Where I am** box, on the book's page and on the copy's card. Type the page
you've reached and save. The first time, it also asks how many pages the book has; that is kept
for the next time. The place counts toward your reading journal and stats like any other book,
and the copy shows as finished when you reach the last page.

**Snap the page** reads the page number from a photo instead. On a phone it opens the camera.
The photo is read on the server and not kept. Only numbers at the top or bottom of the page are
taken (of two facing pages, the later one), and you check the number before saving. This needs
`tesseract` on the server: the OCR image (`deploy/ocr`) includes it; elsewhere install it or set
`TESSERACT_PATH`. Without it the button isn't shown.

## Wishlist

**Want in print** on a book's page (shown when the library has no print copy of it) puts the book
on your wishlist, which is listed on the Physical page with its ISBN. Each person has their own
list. When a print copy of the book is added, it comes off everyone's list.
