# Physical books

The **Print books** page catalogues the print books on your shelves: scan a barcode (or type an ISBN)
to add a copy, sort copies into rooms and shelves, lend them out with a due date and reminders,
print QR labels that open the copy's page, and import or export the list as CSV.

## Scanning many in a row

Tick **Scan many in a row** (on a phone, press the button of the same name), choose the shelf, and
hold up one barcode after another. The camera stays open and each book is added as it is read. If
you already have a print copy it says so, and only adds another if you ask. The same barcode twice
running counts once. **Undo the last one** takes the last book back, along with anything that scan
created.

## Many from one photo

With an [AI service](./recaps) that can look at pictures, **Scan many in a row** also takes a photo of a whole
shelf or pile. It lists the titles it could read; put right what it misread, untick what you don't want, and add
the rest to the chosen shelf at once. Books you have in print already start unticked, and one you have only as an
ebook gets its print copy. The photo goes to the AI service, made smaller and without the place and time phones
write into photos, and the server doesn't keep it. A model that can't see pictures answers with an error.

## Checking a shelf

Under **Check a shelf**, choose the shelf and scan every book on it, then press **Compare with the shelf**.
It lists the books that are missing, those that belong somewhere else (with a button to move each to this
shelf) and barcodes the library doesn't know. Copies you have lent out are listed apart, not as missing. Two
copies of one book need two scans, or their own QR labels. What you have scanned is kept until you close the
browser tab, so you can leave the page and come back.

## About a copy

A copy's card has **About this copy**: the day it was bought, the price and its currency, whether it
is signed or a first edition, and a note. Anyone who can see the copy can see these. They are in the
CSV export too, as `bought_on`, `price`, `currency`, `signed`, `first_edition` and `note`; a file
being imported may leave any of those columns out, and copies already there are not changed by it.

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

## Quotes from a print book

**Quotes** on a book's page keeps a passage you type in, with its page and a note of your own. Quotes
sit with your highlights, so they can be searched, exported and shared the same way.

**Read it from a photo** fills in the words from a picture of the page. Check them, and to keep only
part of the page select it and press **Keep only what I selected**. The photo is read on the server
and not kept. Like the page number, this needs `tesseract`; the OCR image reads English, and other
languages when their tesseract data is installed.

## Wishlist

**Want in print** on a book's page (shown when the library has no print copy of it) puts the book
on your wishlist, which is listed on the Print books page with its ISBN. Each person has their own
list. When a print copy of the book is added, it comes off everyone's list.

## What your books cost

**What your print books cost**, at the end of the **Print books** page, adds up the prices saved with your
copies, by currency and by the year each was bought. Guests don't see it.

## Books you borrowed

**Borrowed**, under **Your reading** in the menu, keeps the books you have out from a public library,
a school or a friend: the title, where it is from, a note, and the day it is due back. The soonest
due comes first. **Renew** sets a new date and counts the renewals; **Returned** moves a book to the
list below. Each person has their own list, and nobody else sees it.

You get a notification three days before a book is due and one more if it is late. Turn it off, or
send it to your phone, under **Notifications**. Biblionox does not sign in to a library's website,
so you type the dates in yourself.
