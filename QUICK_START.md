# Quick Start Guide

Runs the app from its source with Docker, on your own machine. The README has the rest:
the first sign-in, one machine without a cluster, staging and releases.

## Prerequisites

- Docker and Docker Compose
- Optional: a Last.fm API key ([get here](https://www.last.fm/api/account/create)) and a
  Fanart.tv key for artist images ([get here](https://fanart.tv/get-an-api-key/))

## Setup (3 steps)

### 1. Create `.env` File

```bash
cp .env.example .env
```

Edit `.env`. **Change these:**

```env
MYSQL_ROOT_PASSWORD=your_password
MYSQL_PASSWORD=your_password
AUTH_SECRET=a_long_random_secret      # openssl rand -base64 32
INGEST_TOKEN=a_long_random_token      # openssl rand -hex 32, the agent needs the same one
```

`.env.example` explains every other option. Docker compose makes `DATABASE_URL` from the
`MYSQL_*` values: leave it out.

### 2. Start the Application

```bash
docker compose -f docker-compose.dev.yml up
```

**First run:** ~2-3 minutes | **Subsequent:** ~30 seconds

It installs the dependencies, waits for MariaDB, applies the migrations, creates the first
admin and the first countries, and starts the dev server. Doing it again never deletes data.

### 3. Open Browser

**http://localhost:3000**, user `admin`. Its password is `ADMIN_INITIAL_PASSWORD`, or the
random one in the log (README "First sign-in").

## Usage

- **Fetch concerts:** start the agent (`agent/README.md`) with this app's address and the
  `INGEST_TOKEN`. Its pages arrive at http://localhost:3000/admin/ingest
- **Follow artists:** by hand on the Artists page, or with a Last.fm user in the settings
- **Stop:** `docker compose -f docker-compose.dev.yml down`
- **Hot reload:** edit files in `concert-tracker/` - changes apply instantly

## Troubleshooting

**Port already in use:**
```bash
sudo lsof -i :3000  # or :3306
```

**Startup hangs:** see what the database says: `docker compose -f docker-compose.dev.yml logs db`
