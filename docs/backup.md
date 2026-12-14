# Backup and rollback

Keep an off-host copy of the application data, Compose files, environment configuration, and plugins. Preserve the original `SECRETS_KEY` separately in protected storage. A different key can leave the database readable while making stored connector credentials unusable. Keep your media backed up separately and record the paths where each library is mounted inside the container.

## SQLite

1. Record the current Biblionox image digest and render the Compose configuration for your own records. The rendered configuration may contain secrets, so store it with the same protections as your environment file.
2. Stop Biblionox and wait for it to exit. Copy the entire host folder mounted at `/data` to a separate backup location. Include any SQLite sidecar files. For a named volume, mount it read-only in a trusted helper and archive the whole volume while the app is stopped.
3. Restart the current instance or proceed with the upgrade. Keep the original snapshot intact.
4. To check the backup, copy it to a fresh data folder, restore ownership for the container user, and start an isolated instance with the recorded image and key. Mount the media at the original container paths. Use a different Compose project, service name, and host port from the running instance.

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
