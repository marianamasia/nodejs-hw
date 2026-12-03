# Node.js homework — MongoDB notes API

Module 4 of the GoIT Node.js course, implemented on branch `04-auth`. Previous homework remains on its original branches; `main` is preserved.

## Local setup

```bash
npm ci
cp .env.example .env
```

Set `MONGO_URL` in `.env` to your MongoDB connection string, including the database name (for example `notehub`). Keep the real value private. `PORT` defaults to `3000`.

```bash
npm run dev
```

`npm start` runs the server without nodemon. The HTTP server starts only after MongoDB connects successfully. Missing or invalid database configuration prevents startup.

## Authentication

Register with `POST /auth/register` or log in with `POST /auth/login`, sending a JSON body containing `email` and `password`. Registration requires at least eight password characters. Passwords are hashed with bcrypt and excluded from user responses. A new user's username defaults to their email.

| Method | Path             | Success response                          |
| ------ | ---------------- | ----------------------------------------- |
| POST   | `/auth/register` | 201, user without password                |
| POST   | `/auth/login`    | 200, user without password                |
| POST   | `/auth/refresh`  | 200, `{ "message": "Session refreshed" }` |
| POST   | `/auth/logout`   | 204, no body                              |
| GET    | `/health`        | 200, `{ "status": "ok" }`                 |

Registration, login and refresh set three cookies: `accessToken` (15 minutes), `refreshToken` and `sessionId` (one day). All use `HttpOnly`, `Secure` and `SameSite=None`. Use HTTPS for deployed requests and preserve cookies between requests in your API client. Refresh and logout take their credentials from cookies, without a request body. Login replaces previous sessions, refresh rotates credentials, and logout deletes the session and clears all three cookies. An expired refresh token also deletes its session and clears all three cookies before returning 401.

All notes routes require both accessToken and sessionId cookies matching the same session. Each user can list, read, create, update and delete only their own notes. Foreign notes return the same 404 as nonexistent notes. Existing course notes without `userId` remain in the database but are not exposed to users; a newly registered account starts with an empty list. No migration or automatic seeding modifies existing data.

## API

| Method | Path             | Success response      |
| ------ | ---------------- | --------------------- |
| GET    | `/notes`         | 200, paginated notes  |
| GET    | `/notes/:noteId` | 200, a note object    |
| POST   | `/notes`         | 201, the created note |
| PATCH  | `/notes/:noteId` | 200, the updated note |
| DELETE | `/notes/:noteId` | 200, the deleted note |

POST accepts a required `title`, optional `content` (default `""`) and optional `tag` (default `"Todo"`). Title and content are trimmed. Allowed tags: Work, Personal, Meeting, Shopping, Ideas, Travel, Finance, Health, Important and Todo. Mongoose maintains `createdAt` and `updatedAt`.

PATCH accepts those same fields without replacing omitted values. At least one of `title`, `content` or `tag` is required. Unknown fields are rejected. It cannot update IDs or timestamps.

### Pagination, filters and search

`GET /notes?page=1&perPage=10&tag=Work&search=project` returns:

```json
{
  "page": 1,
  "perPage": 10,
  "totalNotes": 0,
  "totalPages": 0,
  "notes": []
}
```

This example shows an empty result; otherwise `notes` contains the matching documents. `totalNotes` and `totalPages` count the filtered results.

- `page`: integer, minimum 1, default 1.
- `perPage`: integer from 5 to 20, default 10.
- `tag`: an optional member of `TAGS`.
- `search`: optional text, including an empty string; case-insensitive matching against both title and content with `$regex`. Regex punctuation is escaped so text such as `[` works literally.

Tag and search filters combine. Pagination is performed in MongoDB with `skip` and `limit`, with stable ordering by `_id`. Empty results return `totalNotes: 0`, `totalPages: 0`, and `notes: []`. The tag and userId fields each have a separate MongoDB index.

### Validation

`celebrate(schema)` middleware validates each route before the controller runs. Schemas live in `src/validations/notesValidation.js`: `getAllNotesSchema`, `noteIdSchema`, `createNoteSchema`, and `updateNoteSchema`. The PATCH schema combines route parameters and body validation. ID validation uses Mongoose `isValidObjectId`.

`errors()` from celebrate is installed before the generic error handler. Invalid query parameters, malformed IDs, missing POST titles, invalid tags, and empty PATCH bodies return HTTP 400 with celebrate validation details.

Missing notes return `404 { "message": "Note not found" }`. Unknown routes, including `/` and the removed `/test-error`, return `404 { "message": "Route not found" }`. The error handler preserves status codes only for instances of `HttpError` from `http-errors`. All other errors, including Mongoose validation errors, return 500 as required by this homework. All errors have a JSON `message`.

## Structure

```text
src/
  constants/{tags,time}.js
  controllers/{authController,notesController}.js
  db/connectMongoDB.js
  middleware/{authenticate,errorHandler,logger,notFoundHandler}.js
  models/{note,user,session}.js
  routes/{authRoutes,notesRoutes}.js
  services/auth.js
  validations/{authValidation,notesValidation}.js
  server.js
```

Express 5 automatically forwards errors from asynchronous controllers to the final error-handling middleware. Routes contain their full `/notes` paths as required by the assignment.

## Verification

```bash
npm run lint
npm run format:check
npm test
```

Tests start a real disposable MongoDB using `mongodb-memory-server`, import the course dataset and launch the actual HTTP server. They verify password hashing, secure cookies, login, refresh, expiration, logout, private note ownership, and CRUD, pagination boundaries, combined filters and searches, literal search punctuation, query and body validation, ID validation, default values, trimming, timestamps, persistence after an HTTP server restart, CORS, missing-note responses and startup failure without `MONGO_URL`. They do not connect to Atlas or modify real notes. On the first run the test tool downloads the official MongoDB binary.

## Render deployment

Configure the web service with:

- Branch: `04-auth`
- Build command: `npm ci --omit=dev`
- Start command: `npm start`
- Health check path: `/health` (public; `/notes` now requires authentication)
- Instance type: Free
- Environment variable: `MONGO_URL`, containing the real Atlas connection string

Render supplies `PORT`. Configure Atlas Network Access so the service can reach the cluster. Never commit `.env` or paste database credentials into public messages. The app uses the collection `notes` in the database named in `MONGO_URL`.

No new environment variables are required for authentication. Tokens are generated by Node.js crypto and sessions are stored in MongoDB. HTTP logs redact authentication cookies and authorization headers.

After deployment, verify authentication and all five notes routes and submit:

- https://github.com/marianamasia/nodejs-hw/tree/04-auth
- The deployed Render service URL

Wait at least five minutes after a GitHub push before submitting for review.
