# E-readers and reading apps

Biblionox talks to e-readers and reading apps directly. Each person connects their own devices
under **E-readers and apps** in the menu. Every device gets its own link or password, so one
can be disconnected without touching the others.

Before you start, make sure `PUBLIC_URL` is set to an address the device can reach (see
[Configuration](configuration.md)). A device on your home Wi-Fi can't use `localhost`.

## Kobo

Your Biblionox books show up on the Kobo next to your store books, and reading positions sync
both ways. Store books keep working.

1. Under **E-readers and apps**, choose **Kobo e-reader** and **Connect a device**.
2. Connect the Kobo to a computer with a USB cable.
3. Open the file `.kobo/Kobo/Kobo eReader.conf` on the Kobo (the `.kobo` folder may be hidden).
4. In the `[OneStoreServices]` section, set `api_endpoint` to the address Biblionox shows, and
   save the file.
5. Eject the Kobo and choose sync.

To undo it, put back the original `api_endpoint` line, which is `https://storeapi.kobo.com`.

## KOReader

KOReader sends its reading position to Biblionox, and several KOReader devices stay in step with each
other. The web and phone readers open at the place KOReader saved, and KOReader's own progress sync
offers the place you reached on the web or the phone. For EPUBs that is the same paragraph and
character, and for PDFs and comics the same page. Other formats, and positions from a Kobo or an
audiobook, go by how far through the book you are. To continue in KOReader from a Kobo or from the
audiobook of the same book, add the
[Biblionox plugin](https://github.com/cephyrixzyth/Biblionox/tree/main/clients/koreader).

The exact place is worked out from the book's file, so it needs the same file on both sides. In a
book whose style sheet lays its text out in an unusual way, KOReader can land a line or two away.

Highlights and notes sent by the plugin are drawn in the same place in the web and phone readers for
EPUBs. In a PDF they are listed with their page.

1. Under **E-readers and apps**, choose **KOReader**.
2. In KOReader, open **Tools**, **Progress sync**, **Custom sync server**, and enter the server
   address Biblionox shows.
3. Sign in with the username and password Biblionox shows. They are for this device only.

KOReader names a book by its contents, so use the copy from your library (downloaded or sent from
Biblionox, or the same file). A position for a new book can take a minute to show up the first time.

To download books in KOReader as well, add the OPDS catalogue below.

## Reading apps (OPDS)

Any app that opens OPDS catalogues can browse and download your books.

1. Under **E-readers and apps**, choose **Reading app (OPDS)**.
2. In the app, add a catalogue with one of the two addresses shown. Use OPDS 2 if the app
   supports it, OPDS 1.2 otherwise. The address carries its own key, so no password is needed.

Comic apps that support page streaming (OPDS-PSE, such as Chunky, Panels or KOReader) can read
a CBZ in the OPDS 1.2 catalogue a page at a time without downloading it first.

## Copying over a USB cable

In Chrome or Edge on a computer, with Biblionox on an `https` address:

1. Plug the e-reader in, and choose on its screen to connect to the computer.
2. Press **Copy to an e-reader** on a book's page, or choose **Select** on the Library page, pick
   several and press it there.
3. Choose the e-reader's drive, and allow the browser to change files on it.

A Kobo gets KEPUB files in a folder called Biblionox, and a Kindle that shows up as a drive gets AZW3 or
MOBI in its documents folder. On any other e-reader the books go into the folder you choose, as EPUB where there is
one. A book without the right format is converted for the copy. Books already there are left alone.
Newer Kindles don't show up as a drive, so a browser can't copy to them; send books by email instead.

## Sending by email

For e-readers with their own email address. The server needs `SMTP_URL` and `SMTP_FROM` set.

1. Under **E-readers and apps**, choose **Send by email** and enter the device's address.
2. Add the server's sending address (`SMTP_FROM`) to the e-reader's list of approved senders.
3. Send books from any book's page.

Tick **Make pictures smaller before sending** for a device that is short of room: pictures in EPUBs are brought
down to the size of an e-reader's screen in the copy that is sent. An EPUB over 50 MB, more than e-reader mail
takes, gets this without asking. It needs ffmpeg, which the Docker image has.

Amazon's Kindle service refuses some EPUBs that other readers open, usually with error E999. Before an
EPUB is emailed, the usual causes are mended in the copy that is sent: pages that don't say they are
UTF-8, contents entries that point at a whole page by its id, a missing or made-up language, and
pictures with no source. The book in your library stays as it was, and a locked book is sent
untouched.

## Lost a link or password?

They are only shown once. Choose **Make a new link** on the device to get a new one; the old
one stops working straight away.
