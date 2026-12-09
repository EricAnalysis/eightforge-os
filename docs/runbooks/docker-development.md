# Docker development

Use Docker Desktop and a current Docker Compose with support for Watch `include` and `initial_sync`. The image supplies Node 24.

1. Run an isolated local Supabase instance with its API on host port `54321`. Create `.env.docker-dev.local` in this checkout with the following settings and replace the two placeholders with keys from that local instance.

   ```dotenv
   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
   SUPABASE_URL=http://host.docker.internal:54321
   NEXT_PUBLIC_SUPABASE_ANON_KEY=REPLACE_WITH_LOCAL_PUBLISHABLE_OR_ANON_KEY
   SUPABASE_SERVICE_ROLE_KEY=REPLACE_WITH_LOCAL_LEGACY_SERVICE_ROLE_KEY
   ```

2. Run `docker compose up --build --watch` and open `http://127.0.0.1:3000/platform`. Use `docker compose up --build` when you do not need live source synchronization.

Compose mounts the gitignored config read-only under `/run/secrets`. Keep workstation and hosted configuration outside that file. The browser reaches Supabase on Windows loopback. Next.js server code reaches the same API on Docker Desktop’s host gateway. Startup accepts only these local URL pairs on port `54321` and requires the browser settings and a scoped server credential. For a local opaque key, use `SUPABASE_SECRET_KEY` and the [credential binding](supabase-server-credentials.md) for the container-side URL and `standalone` scope. Restart the app container after editing the dev config.

Compose Watch syncs app source without a checkout bind mount. Package or Next.js configuration changes trigger a rebuild. Build and watch rules exclude dotenv files and generated or private material.
