# Node.js homework — MongoDB notes API

Module 3 of the GoIT Node.js course, implemented on branch `03-validation`. Accepted homework remains on `01-express` and `02-mongodb`; `main` is preserved.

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

## Import course notes

The root `notes.json` is the dataset supplied in the assignment:
https://gist.github.com/luxplanjay/835b2118f9beb74e2479bf49133806c3

Import this JSON array into your `notehub` database, collection **`notes`**, using MongoDB Compass or the Atlas data explorer. In Compass, select the collection, then **Add Data → Import JSON or CSV file**. Import once to avoid duplicates. The app never automatically seeds or replaces an existing database.

## API

| Method | Path             | Success response       |
| ------ | ---------------- | ---------------------- |
| GET    | `/notes`         | 200, an array of notes |
| GET    | `/notes/:noteId` | 200, a note object     |
| POST   | `/notes`         | 201, the created note  |
| PATCH  | `/notes/:noteId` | 200, the updated note  |
| DELETE | `/notes/:noteId` | 200, the deleted note  |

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

Tag and search filters combine. Pagination is performed in MongoDB with `skip` and `limit`, with stable ordering by `_id`. Empty results return `totalNotes: 0`, `totalPages: 0`, and `notes: []`. The tag field has a MongoDB index.

### Validation

`celebrate(schema)` middleware validates each route before the controller runs. Schemas live in `src/validations/notesValidation.js`: `getAllNotesSchema`, `noteIdSchema`, `createNoteSchema`, and `updateNoteSchema`. The PATCH schema combines route parameters and body validation. ID validation uses Mongoose `isValidObjectId`.

`errors()` from celebrate is installed before the generic error handler. Invalid query parameters, malformed IDs, missing POST titles, invalid tags, and empty PATCH bodies return HTTP 400 with celebrate validation details.

Missing notes return `404 { "message": "Note not found" }`. Unknown routes, including `/` and the removed `/test-error`, return `404 { "message": "Route not found" }`. The error handler preserves status codes only for instances of `HttpError` from `http-errors`. All other errors, including Mongoose validation errors, return 500 as required by this homework. All errors have a JSON `message`.

## Structure

```text
src/
  constants/tags.js
  controllers/notesController.js
  db/connectMongoDB.js
  middleware/errorHandler.js
  middleware/logger.js
  middleware/notFoundHandler.js
  models/note.js
  routes/notesRoutes.js
  validations/notesValidation.js
  server.js
```

Express 5 automatically forwards errors from asynchronous controllers to the final error-handling middleware. Routes contain their full `/notes` paths as required by the assignment.

## Verification

```bash
npm run lint
npm run format:check
npm test
```

Tests start a real disposable MongoDB using `mongodb-memory-server`, import the course dataset and launch the actual HTTP server. They verify CRUD, pagination boundaries, combined filters and searches, literal search punctuation, query and body validation, ID validation, default values, trimming, timestamps, persistence after an HTTP server restart, CORS, missing-note responses and startup failure without `MONGO_URL`. They do not connect to Atlas or modify real notes. On the first run the test tool downloads the official MongoDB binary.

## Render deployment

Configure the web service with:

- Branch: `03-validation`
- Build command: `npm ci --omit=dev`
- Start command: `npm start`
- Health check path: `/notes`
- Instance type: Free
- Environment variable: `MONGO_URL`, containing the real Atlas connection string

Render supplies `PORT`. Configure Atlas Network Access so the service can reach the cluster. Never commit `.env` or paste database credentials into public messages. The app uses the collection `notes` in the database named in `MONGO_URL`.

After deployment, verify all five routes and submit:

- https://github.com/marianamasia/nodejs-hw/tree/03-validation
- The deployed Render service URL

Wait at least five minutes after a GitHub push before submitting for review.
