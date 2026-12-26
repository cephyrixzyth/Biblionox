# Backup and rollback

Keep an off-host copy of the application data, Compose files, environment configuration, and plugins. Preserve the original `SECRETS_KEY` separately in protected storage. A different key can leave the database readable while making stored connector credentials unusable. Keep your media backed up separately and record the paths where each library is mounted inside the container.

## Backups from the app (SQLite)

With the built-in SQLite database, the server makes backups itself while it runs. Open
**Admin → Backups**:

- **Back up now**, or choose every day or every Sunday and the hour. Pick a quiet hour: on a big
  library, saving can wait a moment while the copy is made.
- **Backups to keep** (7 by default): once a new backup is made, older ones past that number are
  deleted.
- **Check** unpacks a scratch copy, opens the database in it, tests it and counts what is there. Every
  new backup is checked right away, and admins are told when one fails.
- **Download** saves one to your computer. A backup next to the database doesn't survive a broken
  disk, so download one now and then, or set `BACKUP_DIR` to a folder on another disk.

Backups are kept in `backups` beside the database (`/data/backups` in Docker). Each is one
`.tar.gz` file holding:

- `biblionox.db`: books, accounts, progress, highlights, ratings and every setting made in the app
- `covers/`: the covers people uploaded

**Not included:** your book files, plugins, searchable PDFs, environment settings and the Compose file,
and `SECRETS_KEY`. Keep those yourself. Without the same `SECRETS_KEY`, saved passwords for
connected services and two-step sign-in must be set up again. When you never set a `SECRETS_KEY`,
the key is in the database, and so in the backup. Treat a backup as you would a password: it holds
everyone's accounts and sessions.

### Restore one

1. Check the backup in the app if you still can, and have the file at hand.
2. Stop Biblionox: `docker compose down`.
3. Go to the folder mounted at `/data`. Move `biblionox.db` and `covers` aside, and any
   `biblionox.db-journal` beside them. Don't delete them until all is well.
4. Unpack the backup there: `tar -xzf biblionox-20260101-030000.tar.gz`.
5. Give the files to the user the container runs as, for example `chown -R 1000:1000 biblionox.db covers`.
6. Start Biblionox with the same version as before or a newer one, never an older one, and the same
   `SECRETS_KEY`: `docker compose up -d`.
7. Sign in and look at a few books. Under **Admin → Accounts**, sign people out everywhere if the
   backup was ever out of your hands: sessions from that day work again.

Moving to a new server goes the same way: install it, stop it, and unpack the backup into its data folder.

## The whole data folder (SQLite)

1. Record the current Biblionox image digest and render the Compose configuration for your own records. The rendered configuration may contain secrets, so store it with the same protections as your environment file.
2. Stop Biblionox and wait for it to exit. Copy the entire host folder mounted at `/data` to a separate backup location. Include any SQLite sidecar files. For a named volume, mount it read-only in a trusted helper and archive the whole volume while the app is stopped.
3. Restart the current instance or proceed with the upgrade. Keep the original snapshot intact.
4. To check the backup, copy it to a fresh data folder, restore ownership for the container user, and start an isolated instance with the recorded image and key. Mount the media at the original container paths. Use a different Compose project, service name, and host port from the running instance.

## Other databases

The app doesn't back up PostgreSQL, MySQL, MariaDB or SQL Server. Use the tools that come with them:
`pg_dump`, `mysqldump`, `mariadb-dump` or `BACKUP DATABASE`, and copy the data folder (uploaded
covers) at the same time.

## PostgreSQL

Stop Biblionox to freeze writes across its database and mounted application data. Take a custom-format PostgreSQL dump with `pg_dump -Fc` using the database connection for your installation. Back up the application data and configuration at the same point. Restore the dump with `pg_restore` into a new empty database on a PostgreSQL server compatible with the dump. Use a restore role with permission to create the objects and restore ownership as appropriate for your installation.

Point an isolated Biblionox instance at the new database, with the matching data folder and original secrets. Verify the restore before changing the connection used by the live instance.

## Verify and roll back

- Sign in as an admin and as a restricted user. Verify library grants, a known reading or listening position, and playback or download of a known local item.
- Check a connector that uses an encrypted credential if the installation has one. A healthy database endpoint covers connectivity and does not verify credentials.
- If the upgraded instance fails, stop it. Start the prior image with a fresh copy of the **pre-upgrade** snapshot or database restore. Keep the failed upgrade's data available for investigation.
- Use your recorded image reference and configuration when starting the rollback. Confirm the snapshot contents before exposing the restored service to users.

The repository's Docker fixture exercises this SQLite workflow with two local images:

```sh
node scripts/install-check.mjs --image biblionox:candidate --rollback-image biblionox:prior
```

The test starts isolated containers. It verifies fresh install, Listening Room migration, and recovery from a separate pre-upgrade snapshot. See [install](./install.md) for image overrides.
