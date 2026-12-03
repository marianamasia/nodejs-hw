# Node.js homework — MongoDB notes API

Module 5 of the GoIT Node.js course, implemented on branch `05-mail-and-img`. Previous homework remains on its original branches; `main` is preserved.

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

## Password reset and email

| Method | Path                        | Request                                               | Success                                       |
| ------ | --------------------------- | ----------------------------------------------------- | --------------------------------------------- |
| POST   | `/auth/request-reset-email` | JSON `{ "email": "user@example.com" }`                | 200, `Password reset email sent successfully` |
| POST   | `/auth/reset-password`      | JSON `{ "token": "...", "password": "new-password" }` | 200, `Password reset successfully`            |
| PATCH  | `/users/me/avatar`          | Authenticated multipart form, file field `avatar`     | 200, `{ "url": "https://..." }`               |

Reset requests return the same success message for known and unknown emails. Known users receive a Handlebars HTML email containing a signed HS256 JWT with `sub` and `email`, expiring in 15 minutes. Its link is `<FRONTEND_DOMAIN>/reset-password?token=<jwt>`. This backend does not implement the frontend reset page. SMTP delivery failures return 500 with `Failed to send the email, please try again later.`.

Reset validates the signature, expiration and claims before finding the user by both ID and email. Invalid or expired tokens return 401 `Invalid or expired token`; missing users return 404 `User not found`. The new password is hashed using bcrypt, previous sessions are revoked, and session cookies are cleared.

## Avatars

New users have the default avatar `https://ac.goit.global/fullstack/react/default-avatar.jpg`. The upload route requires matching access and session cookies before accepting the file. Multer uses memory storage, allows `image/*` MIME types, and limits each avatar to 2 MiB. Missing files return 400 `No file`, non-image files return 400 `Only images allowed`, and oversized files return 413. Cloudinary also validates uploaded image data.

`saveFileToCloudinary(buffer, userId)` wraps `cloudinary.uploader.upload_stream` in a Promise and stores avatars under `notehub-avatars/<userId>`. It replaces only that user's avatar. The returned `secure_url` is saved to their MongoDB record. A failed cloud upload leaves the database unchanged.

## External service setup

Create a Brevo account, confirm your email and verify the sender address. Its SMTP settings provide `SMTP_HOST`, `SMTP_USER` (SMTP login) and `SMTP_PASSWORD` (SMTP key, not the account password). Set `SMTP_FROM` to your verified sender email. Use `SMTP_PORT=2525` with STARTTLS for Render Free; its ports 25, 465 and 587 are blocked.

- [Brevo SMTP setup](https://help.brevo.com/hc/en-us/articles/7924908994450-Send-transactional-emails-using-Brevo-SMTP)
- [Brevo SMTP ports](https://help.brevo.com/hc/en-us/articles/10905415650322-Which-SMTP-port-should-I-use-Port-587-465-or-2525)
- [Render SMTP restrictions](https://render.com/articles/can-i-send-email-over-smtp-from-render)

Create a Cloudinary account and copy your cloud name, API key and API secret from its console to `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY` and `CLOUDINARY_API_SECRET`.

Also set `JWT_SECRET` to a long random secret and `FRONTEND_DOMAIN` to the intended frontend origin (for local development, `http://localhost:3001`). `.env.example` lists every variable; real credentials belong only in the ignored `.env` and Render environment settings. Do not send credentials in chat or commit them. SMTP and Cloudinary credentials are needed to verify real email delivery and avatar storage; automated tests replace only these external service boundaries.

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
  controllers/{authController,notesController,userController}.js
  db/connectMongoDB.js
  middleware/{authenticate,errorHandler,logger,multer,notFoundHandler}.js
  models/{note,user,session}.js
  routes/{authRoutes,notesRoutes,userRoutes}.js
  services/auth.js
  templates/reset-password-email.html
  utils/{sendMail,saveFileToCloudinary}.js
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

Tests start a real disposable MongoDB using `mongodb-memory-server`, import the course dataset and launch the actual HTTP server. They verify password hashing, secure cookies, login, refresh, expiration, logout, private note ownership, and CRUD, pagination boundaries, combined filters and searches, literal search punctuation, query and body validation, ID validation, default values, trimming, timestamps, persistence after an HTTP server restart, CORS, missing-note responses and startup failure without `MONGO_URL`. They also verify reset email rendering, JWT claims and expiration, password changes, SMTP errors, default avatars, multipart upload restrictions, Cloudinary streams and failed-upload behavior. They do not connect to Atlas or modify real notes, send real email, or upload real files to Cloudinary. On the first run the test tool downloads the official MongoDB binary.

## Render deployment

Configure the web service with:

- Branch: `05-mail-and-img`
- Build command: `npm ci --omit=dev`
- Start command: `npm start`
- Health check path: `/health` (public; `/notes` now requires authentication)
- Instance type: Free
- Environment variable: `MONGO_URL`, containing the real Atlas connection string

Render supplies `PORT`. Configure Atlas Network Access so the service can reach the cluster. Never commit `.env` or paste database credentials into public messages. The app uses the collection `notes` in the database named in `MONGO_URL`.

Keep MONGO_URL unchanged and configure all additional variables listed in .env.example before deploying this branch. Existing login session tokens are generated by Node.js crypto; password reset tokens use JWT_SECRET. Sessions remain stored in MongoDB. HTTP logs redact authentication cookies and authorization headers.

After deployment, verify authentication and all five notes routes and submit:

- https://github.com/marianamasia/nodejs-hw/tree/05-mail-and-img
- The deployed Render service URL

Wait at least five minutes after a GitHub push before submitting for review.
