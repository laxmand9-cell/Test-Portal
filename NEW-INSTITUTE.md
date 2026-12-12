# Setting up the portal for a new institute

Every institute gets its **own copy**: its own website and its own database. One institute can never see another's students, questions or marks, because their data is kept in different databases.

All copies run the same code from this GitHub repository. When the code changes, every copy updates itself (see "Updating every copy" below).

## What you need for each institute

| Item | Where | Cost |
|---|---|---|
| A database | Supabase, Neon or Render Postgres | Free plans exist; paid plans give daily backups |
| A web service | Render | Starter plan, about $7 a month (the free plan sleeps when nobody uses it, which is bad during an exam) |
| A web address (optional) | Their own domain, e.g. `tests.abcacademy.in` | Their domain cost only |

## Steps (about 15 minutes)

1. **Make the database.** Create a new project in Supabase (or Neon). Copy its PostgreSQL **connection string**. In Supabase, use the **Session pooler** connection string, and put in the database password you chose.
2. **Make the web service.** On render.com choose **New > Web Service**, pick this repository, and set:
   - Branch: `main`
   - Build command: `npm install`
   - Start command: `npm start`
   - Health check path: `/api/health`
   - Region: Singapore (closest to India)
   - Name: something like `portal-abcacademy`
3. **Add the settings** (Render calls them Environment Variables):

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | the connection string from step 1 |
   | `ADMIN_USER` | the institute's first login, e.g. `admin` |
   | `ADMIN_PASSWORD` | a strong password you give the institute's owner |
   | `INSTITUTE_NAME` | the institute's name as it should appear, e.g. `ABC Academy` |
   | `INSTITUTE_TAGLINE` | optional line under the name |

4. **Create** the service. The first start makes all the tables in the empty database and creates the first admin.
5. **Log in** with `ADMIN_USER` and `ADMIN_PASSWORD`, then:
   - change the password under **Account**,
   - under **Account**, choose **Change logo and name** to add the logo,
   - add zones, campuses and batches,
   - import students from Excel.
6. **Optional:** in Render, under **Settings > Custom Domains**, add the institute's own web address.

If `ADMIN_PASSWORD` is left empty, the portal makes a random first password and prints it once in the Render log.

## Updating every copy

Every copy follows the `main` branch, so **one push to `main` updates all institutes at once**. New tables or columns are added to each database automatically when its copy restarts; nothing is deleted.

Because one push reaches everyone, try every change on the `test` branch first. Only push to `main` once it has been checked.

## Backups

Each institute's central admin can download a full backup under **Account**. Login sessions are left out of backups. Paid database plans also keep their own daily backups.

## Removing an institute

Delete its Render service and its database. Download a backup first if they may come back.
