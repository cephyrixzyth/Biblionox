# Books on another computer

If your books are in Google Drive, Dropbox, OneDrive or another cloud drive, on a NAS or on another machine, Biblionox can copy them from there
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
   - **Google Drive**, **Dropbox** or **OneDrive**: see [the next part](#google-drive-dropbox-and-onedrive) for
     what each needs first.
2. Choose the library the books belong to. A new library can be made without any folder for this.
3. Choose **Add and start copying**. The folder is looked at first, so a wrong password or address
   shows straight away.

## Google Drive, Dropbox and OneDrive

These let a program in only when it is registered with them, so you do that once, for your own server. It is
free. The names on their pages change now and then. Biblionox asks for the right to read and nothing more.

**Google Drive**

1. In the [Google Cloud console](https://console.cloud.google.com/), make a project and turn on the
   **Google Drive API** for it.
2. Under **IAM & Admin, Service Accounts**, make a service account. It needs no roles.
3. Open it, choose **Keys, Add key, Create new key, JSON**, and keep the file that is downloaded.
4. In Google Drive, share the folder with your books with the service account's email address, as a viewer.
5. In Biblionox, choose Google Drive, paste the folder's link and all of the key file.

Google Docs, Sheets and the like aren't files, so they are left out. When two files in one folder have the same
name, one of them is copied.

**Dropbox**

1. In the [Dropbox App Console](https://www.dropbox.com/developers/apps), create an app with **Scoped access**
   and **Full Dropbox**. With **App folder** it sees only a folder of its own.
2. Under **Permissions**, tick `files.metadata.read` and `files.content.read`, and submit.
3. In Biblionox, choose Dropbox, enter the app key and secret from the app's **Settings**, and choose **Get a
   sign-in link**. Sign in, allow it, and paste the code that Dropbox shows.

**OneDrive**

1. In [Microsoft Entra](https://entra.microsoft.com/), under **App registrations**, register an app. For a
   personal account, choose the account type that includes personal Microsoft accounts. It needs no redirect
   address.
2. Under **Authentication**, turn on **Allow public client flows**. Under **API permissions**, check that
   Microsoft Graph has `Files.Read`, or add it as a delegated permission.
3. In Biblionox, choose OneDrive, enter the **Application (client) ID**, and choose **Get a sign-in link**. Type
   the code on Microsoft's page, sign in, and come back to save.

If one of them stops letting Biblionox in, choose **Change** on the folder and sign in again.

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
