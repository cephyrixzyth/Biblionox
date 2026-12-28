# Notifications

The bell in the top bar shows what happened while you were away. Open it to read, mark read or
clear notifications, and use **Settings** to choose what reaches you and where.

## What you can be told about

| Event | Who gets it |
| --- | --- |
| Someone asked for a book | Admins |
| Your request was approved, is ready, or was declined | The person who asked |
| A new book was added | Everyone who wants it |
| New chapters in followed comic or manga series | Everyone who wants it |
| A lent book is due back | Admins |
| A store purchase was added, or store import needs attention | Admins |
| Your account signed in from a new browser or app | The person whose account it is |
| A background job failed | Admins |
| Someone recommended you a book, invited you to read together, or liked or commented on your activity | The person it is for |
| Someone started following you, or someone you follow finished a book | The person it is for |

A sign-in counts as new when that browser hasn't signed in to the account before. Browsers are
remembered with a cookie, so clearing cookies or using a private window counts as new. Apps that keep
no cookies are known by their name and address. The first sign-in of an account isn't reported. The
notification opens the Account page at that session, with a button to sign it out. Send this event to
your phone or email as well: whoever got in could clear the list in the app.

Each person picks, per event, whether it shows in the app and whether it goes to their phones.

## Phones

The Biblionox phone app asks for permission to send notifications after you sign in, and stops
when you sign out. Tapping a notification opens the book or page it is about. Phones are listed
under **Settings → Phones**, where you can stop sending to one.

Pushes go through Expo's push service, which hands them to Apple or Google. If you'd rather no
book titles leave your server, set `PUSH_NOTIFICATIONS=private`: phones then only show “You have
a new notification”, and the details wait in the app. `PUSH_NOTIFICATIONS=off` stops pushes.

Push needs the app to be built with an Expo project id (`EXPO_PROJECT_ID` when building the app).

## Other places to send them

Copies can go to:

- **Webhook**: a JSON `POST` with `event`, `title`, `body`, `level`, `url` and `at`. Give a signing
  secret and each request carries `X-Biblionox-Signature: sha256=<HMAC-SHA256 of the body>`.
- **ntfy**: a topic on ntfy.sh or your own server, with an access token for protected topics.
- **Apprise**: an Apprise API server, with a configuration key or the Apprise URLs to notify.
  This reaches the dozens of services Apprise supports.
- **Discord**: a channel webhook.
- **Gotify**: your server's address and an application token.
- **Email**: when the server's mail settings (`SMTP_URL`, `SMTP_FROM`) are set.

Each one can take every event or only the ones you tick. **Test** sends one straight away and shows
what the other end answered; the last error stays on the list until a send works. Failed sends
are tried again a few times over the next minutes.

Addresses, tokens and secrets are stored encrypted (see `SECRETS_KEY`) and never shown again.

Sending to an outside service means the server makes the request, so only admins can add these
at first. An admin can let everyone add them under **Settings → For everyone on this server**.
Email is always allowed.

Plugins that provide a notifier still hear admin events, as before.

## Desktop alerts

In the web app, tick **Show desktop alerts while Biblionox is open in this browser** to get a
browser notification when something new arrives.
