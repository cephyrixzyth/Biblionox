# Books on another computer

If your books are in a cloud drive, on a NAS or on another machine, Biblionox can copy them from there
and keep looking for new ones. Admins set this up under **Admin, Books on another computer**.

If the server can mount the folder itself (a Docker volume, NFS or SMB), do that instead and add it to
a library as a normal folder. It takes no extra room.

## Adding a folder

1. Choose how it is reached:
   - **WebDAV**: Nextcloud, ownCloud and most NAS systems. Nextcloud shows the address under
     **Files, Files settings, WebDAV**; add the folder's name to the end of it, as in
     `https://cloud.example.org/remote.php/dav/files/name/Books`. With two-step sign-in, make an app
     password for Biblionox there.
   - **SFTP**: any computer you can reach over SSH, as in `sftp://nas/volume1/books`. Put a port after
     the name if it isn't 22. Sign in with a password or paste a private key.
2. Choose the library the books belong to. A new library can be made without any folder for this.
3. Choose **Add and start copying**. The folder is looked at first, so a wrong password or address
   shows straight away.

## What happens then

- Books, comics, audiobooks, covers and details files of the library's kind are copied; anything else
  is left alone, and so are hidden files and folders.
- Every hour Biblionox looks for files that are new or were changed there and copies those.
  **Look for new books now** does it at once.
- Nothing is ever changed, moved or deleted on the other computer.
- A copy you edit, move or delete here stays that way until its file is changed on the other computer.
- When a file goes from the other computer, its copy stays, unless **Remove a copy when its file is
  gone** is on. Even then nothing is removed when more than half of the files are gone at once, since
  that is usually a drive that isn't connected.
- Copying stops when less than 1 GB would be left on the disk.

The copies are kept in `remote` in the data folder unless you choose another place. They take as much
room as the originals, and reading works when the other computer is off. Removing the folder from the
list keeps the books copied so far.

## Safety

Passwords and keys are stored encrypted and are only sent to the address they were given for. For SFTP,
the other computer's key is remembered the first time. If another key shows up later, copying stops
until you save the password again, so check that you did set that computer up anew.
