# Examples

Copy one to `.bello.json` at the root of your project, change it, and commit it.

| File | For |
|---|---|
| [node.json](node.json) | A Node server with Postgres in Docker Compose |
| [react.json](react.json) | A React app built with Vite, no services |
| [django.json](django.json) | Django with Postgres in Docker Compose |
| [phoenix.json](phoenix.json) | Phoenix with Postgres; replace `my_app` with your app's name |

## What your project needs

**The env file must be in `.gitignore`.** bello writes each worktree's ports to it.

**Docker Compose** must take its ports from the variables, and must not set `container_name`, which would clash between worktrees. `--wait` needs a health check:

```yaml
services:
  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_PASSWORD: postgres
    ports: ["127.0.0.1:${DB_PORT:-5432}:5432"]
    volumes: ["db:/var/lib/postgresql/data"]
    healthcheck:
      test: pg_isready -U postgres
      interval: 1s
      retries: 30
volumes:
  db:
```

**Your app** must read its port and database from the variables. `serve` gets the `ports` and `env` of `.bello.json` as variables. It must load anything else in the env file itself, as the Django and Phoenix examples do.

- **Node:** use `process.env.PORT`, and start with `node --env-file=.env server.js`.
- **React with Vite:** Vite doesn't use `PORT` by itself. In `vite.config.js`:

  ```js
  import { defineConfig, loadEnv } from 'vite'
  import react from '@vitejs/plugin-react'

  export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, process.cwd(), '')
    return {
      plugins: [react()],
      server: { port: Number(env.PORT) || 5173, strictPort: true },
    }
  })
  ```

- **Django:** read `DATABASE_URL` in `settings.py`, for example with `dj-database-url`. Django doesn't load `.env` or use `PORT` by itself, so start it with:

  ```bash
  set -a; . ./.env; set +a; .venv/bin/python manage.py runserver "$PORT"
  ```

  With SQLite, drop `DB_PORT`, `env`, `start` and `teardown`: each worktree already has its own database file.
