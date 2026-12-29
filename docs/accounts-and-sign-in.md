# Accounts, sign-in and access

## Signing in

People sign in with a username and password, with single sign-on, or through a sign-in portal
in front of Biblionox. Admins choose which under **Admin → Sign-in**.

- **Password sign-in** can be limited to admins once single sign-on works. Admins can always
  sign in with a password, so a broken sign-on setup can be fixed.
- Accounts with no password (made by single sign-on or the portal, or imported without one) can't
  sign in with a password at all until an admin sets one. The Admin page marks them.
- After ten wrong passwords for one account, or fifty from one address, sign-in waits 15 minutes.

### A forgotten password

- **By mail.** When the server can send mail (`SMTP_URL`, `SMTP_FROM`) and `PUBLIC_URL` is set,
  **Forgot your password?** on the sign-in page sends a link to the account's email address. Each
  person sets that address on their **Account** page, or an admin does under **Admin → Accounts →
  Access**. The link works for an hour. The page never says whether an account exists.
- **Through an admin.** Under **Admin → Accounts → Access**, **Make a password reset link** shows a
  link to pass on. It works for 24 hours.

A link works once. Using it signs the account out everywhere and ends its API keys, assistant
sign-ins and passkeys, in case somebody else had one. Two-step sign-in stays on. Accounts that only sign in through single sign-on have no password here to reset.

### Inviting people

Under **Admin → Invitations**, choose a role, the libraries and how many days the link works, and
pass the link on. The person picks their own username and password and is signed in. A link works
once, can be withdrawn, and stops working when the admin who made it is no longer an admin. Set
`PUBLIC_URL` so the links carry the right address.

### Two-step sign-in

Anyone can turn on two-step sign-in on their **Account** page. After the password, Biblionox asks
for the 6-digit code from an authenticator app. Ten one-time recovery codes are shown once when it
is turned on; keep them somewhere safe. An admin can reset two-step sign-in for someone who lost
their phone.

Apps that only ask for a username and password (older listening apps, OPDS readers) can't ask for
a code. Make an API key and use it as their password.

### Passkeys

A passkey signs you in with your fingerprint, face or PIN, or with a security key, instead of a
password. Add one on your **Account** page, once for each device or password manager you use; the
sign-in screen then shows **Use a passkey**. You don't type a username, and since the device
checks it is you, the two-step code isn't asked for either. Your password keeps working.

- Browsers only allow passkeys on `https` and at a name, not at a plain IP address. A passkey works
  at the address it was made for, so set `PUBLIC_URL` to the one people use, and make a new
  passkey if it changes.
- The server keeps only the public half of the key, which is no use to anyone who copies the
  database.
- Lost the device? Remove its passkey from the same list. Signing out everywhere doesn't remove
  passkeys, and neither does changing your own password. All of them go when an admin sets a new
  password for you, resets your two-step sign-in or turns your account off.
- When password sign-in is limited to admins, so are passkeys.
- The phone apps can't use passkeys on a server of your own. Sign in there with a QR code, single
  sign-on or a password.

### Single sign-on (OpenID Connect)

1. At your sign-on provider, make a client for Biblionox with the redirect address shown under
   **Admin → Sign-in** (`https://<your server>/api/v2/auth/oidc/callback`). Set `PUBLIC_URL` so
   the address is right behind a reverse proxy.
2. Enter the provider's issuer URL, the client ID and the client secret, and turn it on.
3. Optionally map provider groups to roles. The groups come from the claim named under
   **Groups claim** (`groups` by default; nested claims are written with dots, such as
   `realm_access.roles`). The role is updated at every sign-in. With **Only let in people in one
   of the groups**, anyone in none of them is turned away.

The first sign-in makes an account, named from the **Username claim**, unless you turn that off.
An existing account is never taken over because a name matches: people link their account from
their Account page instead.

The phone apps offer the same button once they know the server's address. They open the provider in
the phone's browser and come back to the app; the redirect address at the provider stays the same.

The provider must use https. For a test provider on plain http, set `OIDC_ALLOW_HTTP=1`.

### Directory sign-in (LDAP, Active Directory)

People can sign in on the usual form with the name and password they have in a directory: OpenLDAP,
lldap, FreeIPA, Active Directory and others. Under **Admin → Sign-in**:

1. Give the directory's address. Use `ldaps://`, or `ldap://` with **Encrypt the connection**;
   otherwise passwords cross your network unprotected. If the directory has a certificate of your
   own making, give the server that authority with `NODE_EXTRA_CA_CERTS`, or turn off the
   certificate check on a network you trust.
2. Give a reading account and its password, if your directory needs one to look people up.
3. Say where people are, and how to find one. The filter `(&(objectClass=person)(uid={username}))`
   suits most directories. For Active Directory use
   `(&(objectClass=user)(sAMAccountName={username}))` and the username attribute `sAMAccountName`.
4. Save, then use **Ask the directory** to look someone up before you rely on it.

Roles can follow groups, by a group's short name or its full one, as for single sign-on. Groups are
read from the person (`memberOf`); if your directory only keeps the members with each group, say
where the groups are as well.

Passwords are checked by the directory each time and never kept here. A password set here is tried
first, so an admin account of your own still gets in while the directory is down. An existing
account is never taken over because a name matches: its owner links the directory account from their
Account page. Removing someone from the directory stops new sign-ins, but not the sessions they
have; turn their account off here to end those.

Apps that can only send a name and password (OPDS readers, older apps) can use the directory
password too. Turning off password sign-in only affects passwords kept here.

### Reverse proxy sign-in

If a sign-in portal in front of Biblionox already checks who people are, it can pass the username
in a header (`Remote-User` by default) and groups in another (`Remote-Groups`). List the proxy's
address or range under **Proxy addresses**: the header only counts on connections straight from
there, so no one else can send it. Turn on **Make an account for new usernames** to let the portal
add people, and map groups to roles as for single sign-on.

## Sessions and API keys

Every sign-in is a session. The Account page lists them with the app, address and last use, and
signs any of them out, every other one, or everything at once (which also removes API keys).
Sessions end after 90 days without use; admins can change that. Changing a password signs out
every other session. Admins can sign anyone out everywhere from the Admin page.

API keys are for scripts and other apps. Each has a name, can be read-only, and can expire. Send
one as `Authorization: Bearer bnx_…` or `X-Api-Key: bnx_…`. A key is shown once, when made.

## What each person can see

Under **Admin → Accounts → Access**, for each account other than admins:

- **Libraries**: every library, or only the ones ticked. Books with copies in other libraries
  show only the copies they may use.
- **Downloads**: when off, the download and save-offline buttons go, and e-reader sync (OPDS,
  Kobo) and sending to an e-reader are refused. Books still stream and open in the readers, so
  this stops casual copying, not a determined person.
- **Age rating**: the highest rating shown, with or without books that have no rating.
- **Hidden tags**: books with any of these tags don't show.

Admins set a book's age rating (the youngest age it suits) and its tags on the book's page. Tags
also come in from metadata (subjects and genres).

These limits apply everywhere books are listed or opened: the library, series and authors, shelves,
read-along, physical copies, OPDS and Kobo sync, and the API older apps use.

They also cover books that aren't in the library yet: the wanted list, downloads, followed series
and authors, the pull list, story arcs, and the release calendar with its private iCal address.
Such a book goes by the library it is meant for. People always see what they asked for themselves,
unless its rating or a tag hides it. Comic sources carry no age ratings, so an account that only
sees rated books can't browse them.

### Share links

A share link shows one book, one shelf or a page about your reading to anyone who has it, without an account. They are off:
an admin turns them on under **Admin → Share links**, and separately decides whether a link may
offer a book's files. Then members and admins get a **Share link** button on a book's page and on
their own shelves. Guests, people who can only request, and accounts in kids mode don't.

- A book's link shows its title, authors, cover and description. A shelf's link lists the books on
  it as it is now, with covers. Neither names you nor shows anything else in the library.
- **Stats → Page about my reading** makes a link to a page with what you're reading, what you have
  finished, your favourites and your stars. You choose the name it shows and tick each part; nothing is
  ticked to begin with. Books you marked private are never on it, and an account with an age limit
  can't make one.
- Choose how long it works: from a day to 90 days, or until you stop it. The link is shown once,
  when made; Biblionox keeps only a scrambled form of its key.
- A link shows only what the person who made it may see, checked at every visit. It stops when
  they lose access to the book, when their account goes, or when share links are turned off.
- The same panel lists your links with when each was last opened, and stops any of them. Admins see
  and can stop everyone's.

Set `PUBLIC_URL` so the links carry an address that works outside your home.

### Kids mode

Anyone, an admin included, can turn on kids mode from their Account page, optionally with a PIN.
In kids mode only books with an age rating up to the kids mode age (12 by default) show, the
menus keep only the reading pages, and nothing can be changed. Leaving it needs the PIN. An admin
can turn it off, or clear the PIN, from the Admin page.

### Download your data

**Account → Your data** gives you one JSON file with everything you made here: ratings, reviews, reading
dates and sittings, highlights and notes, places, shelves, playlists, goals and saved words. It holds no
books, passwords or keys, and nothing of anyone else's.

### Children's reading

An account with an age limit counts as a child's. For each one, **Family** shows an admin the minutes
read today and this week, the books open and the books finished. Accounts without an age limit are
never shown there, whoever is asking.

- **Minutes a day** and **Close the books at bedtime** limit when the child can read. Once the time is
  up the app covers the book and stops the player, and the server refuses to hand out books to any
  app signed in as the child. A book already saved on a phone or an e-reader can still be read there.
- **Stickers** are pictures with a few words, shown on the child's Home.
