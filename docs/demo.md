# Run a demo server

A demo server lets people try Biblionox without an account of their own. It comes with
public-domain books (eight novels from Standard Ebooks and two LibriVox audiobooks) and a guest
account that can read and listen but not change anything.

## Set it up

1. Save this as `docker-compose.yml` (it is also in the repository as
   `deploy/demo/docker-compose.yml`), and change `PUBLIC_URL`:

   ```yaml
   services:
     biblionox:
       image: ghcr.io/cephyrixzyth/biblionox:latest
       container_name: biblionox-demo
       restart: unless-stopped
       ports:
         - "3333:3333"
       environment:
         PUBLIC_URL: https://demo.example.org
         # Shown on the sign-in screen.
         DEMO_LOGIN: demo:demo
         # Point this at the source you run, as the AGPL asks of a public server.
         BIBLIONOX_SOURCE_URL: https://github.com/cephyrixzyth/Biblionox
       volumes:
         - demo-data:/data
         - demo-books:/books
   volumes:
     demo-data:
     demo-books:
   ```

2. Download the books and create the demo account and your admin account, before the server
   is reachable. Choose your own admin name and password; they are only used by this command.

   ```sh
   docker compose run --rm -e DEMO_ADMIN=admin:a-long-password biblionox \
     node server/dist/cli/demo.js /books
   ```

   It is safe to run again; books already downloaded are kept.

3. Start the server:

   ```sh
   docker compose up -d
   ```

The sign-in screen shows the demo username and password with a button that fills them in.
Because the admin account already exists, visitors never see the first-run screen.

## Start fresh every night

Visitors can't change books, but they do leave reading progress and highlights. To wipe those,
recreate the database each night while keeping the downloaded books, for example from cron:

```sh
cd /path/to/demo && docker compose down && docker volume rm demo_demo-data \
  && docker compose run --rm -e DEMO_ADMIN=admin:a-long-password biblionox node server/dist/cli/demo.js /books \
  && docker compose up -d
```

The volume name starts with the folder name of the compose file; check it with
`docker volume ls`.

## Keep it safe

- Put the demo behind HTTPS (a reverse proxy such as Caddy or nginx).
- Don't add folders with your own books to a public demo.
- Leave `STORE_IMPORT` off and don't connect download clients.
