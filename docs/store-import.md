# Store import

Store import backs up books you bought from an online store into your own
library: Audible audiobooks, and Kobo ebooks and audiobooks. It reads your
library at the store, downloads the titles you pick, removes the copy
protection with the keys the store issues to your account, and files each book
next to the record that you own it there.

It is for your own purchases and your own use. It never buys, borrows or
shares anything.

> **Off by default.** Store import is switched off until the server is started
> with `STORE_IMPORT=on`, and then only works once an admin has read and
> accepted the notice on the Store purchases page. It stays off by default
> until it has had a legal review.

## Before you turn it on

- Removing copy protection, even from books you bought, may be against the law
  where you live (in the United States and the European Union among others),
  and it is against the stores' terms of use. A store can suspend an account it
  thinks breaks its terms. Check that this is allowed for you.
- The server signs in to the store as one of your devices. Your password goes
  only to the store: for Audible you sign in on Amazon's own page, and for Kobo
  you enter a code on kobo.com. The server keeps the device sign-in encrypted
  with `SECRETS_KEY`, and never logs or shares it, the keys or the files.
- Set `SECRETS_KEY` before you link an account. If it changes later, the saved
  sign-ins can't be opened and each account has to be linked again.
- Nothing here runs on phones: the mobile apps only talk to your server.

## Linking an account

Open **Store purchases**, choose **Link a store account**, pick the store and,
for Audible, the region your account belongs to.

- **Audible.** Open the sign-in page, sign in to Amazon (with your one-time code
  if you use one), and you end on a page that says it can't be found. That is
  expected. Copy the whole address from the address bar and paste it in, or use
  **Paste and finish**. The code in that address only works for a few minutes.
  Amazon lists the server under your account's devices as an "Audible for
  iPhone".
- **Kobo.** The page shows a code. Open kobo.com/activate, sign in if asked,
  and enter the code. The page notices by itself when you are done.

Each person can link their own accounts; admins see all of them. Audible keeps a
separate library per region: an account can include extra regions in its syncs.

The account's library syncs straight away, and then twice a day for accounts
with **Include in the regular sync** ticked. Before each regular sync the server
runs a read-only check (sign-in and library) and sends a notification if the
store has changed something.

## What a sync does

Every title in the store library is listed on the page with its state. Each one
is matched to a book already in your library by ASIN or ISBN, then by title and
author; if there is no match, the book is added. The store copy shows on the
book's page as **Held in Audible** (or Kobo). Archived Kobo books, titles the
store won't let you download (for example some subscription titles) and titles
that have left your store library show as **Not available**, with the reason.

## Downloads

Pick **Download** on a title, **Download all** on an account, or tick
**Download new purchases by themselves**. Each download runs in four steps, and
a restart carries on from the last finished one:

1. **Licence**: the store is asked for the file and its key.
2. **Download**: the file is fetched, resuming a partial download.
3. **Prepare**: the protection is removed and the file is checked.
   Audiobooks become one M4B with the store's chapter names, without
   re-encoding (or an MP3 if you choose that). The result is decoded at the start
   and the end to catch a wrong key. Kobo ebooks become a plain EPUB.
4. **File**: the book goes into the library folder by the library's naming
   template, next to the store copy, with the companion PDF when there is one.

Limits keep the account in good standing:

- At most 30 downloads per account per day (change it under Settings).
- When the store says it is limiting downloads, the account is left alone for
  a day and its waiting titles try again after that.
- Other failures are tried again after 10 and then 20 minutes, then marked
  failed with the reason; **Try again** queues them once more.

## What it can't do yet

- Audible titles that are only offered with Widevine protection (for example
  Dolby Atmos editions) are not supported, and no third-party key services
  are used.
- Kobo books that Kobo only offers with Adobe DRM are reported, not imported.
- Listening progress and bookmarks are not synced back to the store.
- Removing an Audible account asks Amazon to remove the device; if that fails
  the page says so, and you can remove it under your Amazon devices.

## For plugin authors

Stores are plugins on the `store` extension point (`packages/sdk/src/store.ts`).
A store plugin signs in (`begin`, `finish`), lists the library page by page
(`library`), describes a download (`download`: the file addresses and how to
remove the protection), signs out and runs a read-only self-check (`test`). The
server keeps the plugin's sign-in data encrypted and hands it back on each
call; a call may return new sign-in data (a refreshed token) to store. Errors
that start with `THROTTLED:` or `SIGN_IN:` pause the account or ask for a new
sign-in. The server does the downloading, unlocking and filing, so a plugin only
talks to its store.
