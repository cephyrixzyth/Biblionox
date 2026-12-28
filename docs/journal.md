# Your reading journal and stats

Biblionox keeps a private journal of what you read and listen to. It fills itself in from your
progress on every device (the web app, the phone apps, KOReader, Kobo and the Listening Room
apps), and you can add to it by hand.

## On a book's page

Under **Your reading** you can:

- **Set a status.** Want to read, Reading, Paused, Finished or Didn't finish. Leave it on
  *From my progress* and Biblionox works it out: a book you've opened is Reading, one you
  finished is Finished. Starting a book clears *Want to read*, and finishing one clears
  *Reading* and *Paused*.
- **Rate it** from half a star to five stars. Ratings brought in from other services can be in
  quarter stars.
- **Mark it as a favourite**, and write a review or notes. Tick *Has spoilers* to fold the
  review away for other people.
- **Keep it private.** Other people on your server see your rating and review on the book's
  page unless you tick *Keep this book private*.
- **Log past reads.** Each read-through has a start date, an end date and how it went. Opening a
  book starts one for you; finishing it closes it. Reading a book again after finishing it
  starts a new one, so the page shows how many times you've read it.
- **See your reading history**: each sitting with its date, time spent, how far you got and the
  device. Remove a sitting if it shouldn't count.
- **Read incognito.** While it's on, nothing about that book is saved: not your place, not your
  history, not your stats. It lasts until you turn it off or close the browser tab.

## Time left

The readers and the book page show how long is left, such as “About 3 h 10 min left”. It comes from your own reading sessions in that book. With too few yet, your average pace across other books is used, which needs the book to have been read for [search](./search) or to have a page count. An audiobook goes by its remaining length at your playback speed.

The book page also gives a likely finish date, from how much you have read in the last two weeks. When there is too little to go on, nothing is shown.

## More like this

Lower on a book's page are up to twelve others from your library that are most like it, each with
what they share: an author, or tags. A tag that few books have counts for more than one that many
do, no author gets more than four places, and other books of the same series are left out, since the
series lists them. It is worked out from your library alone; nothing is sent anywhere. The phone app
shows the first six.

## Stats

The **Stats** page shows reading and listening time per day over the last week, month, quarter
or year, your current and longest streaks, a calendar of your year, and the books you spent the
longest with. Days follow your own time zone.

Time counts while you read or listen: each saved position adds the time since the one before,
and a break longer than ten minutes starts a new sitting rather than counting the gap.

### Goals

Set a number of books to finish this year and a number of minutes a day. Home shows how far you
are with both, along with your streak, and can show the year's goal as a [wall of covers](./home).

### Year in review

Each year has its own page: books finished month by month, total time, your busiest month,
longest streak, most-read authors and your average rating.

## Filters and shelves

The library and smart shelves can filter by any status (including Want to read, Paused and
Didn't finish), by minimum rating and by favourites, and can sort by your rating.

## For developers

The journal is under `/api/v2/journal`: `works/:workId` (GET and PATCH),
`works/:workId/reads` (POST), `reads/:id` (PATCH and DELETE), `sessions`, `stats`,
`year/:year` and `goals`. `stats`, `year` and `goals` take a `tz` time zone name. Sending
`X-Incognito: 1` (or `"incognito": true`) with a progress save stores nothing.
