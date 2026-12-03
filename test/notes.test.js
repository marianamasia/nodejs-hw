import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Note } from '../src/models/note.js';

test(
  'Notes API with a disposable real MongoDB',
  { timeout: 120000 },
  async (t) => {
    const database = await MongoMemoryServer.create();
    const mongoUrl = database.getUri('notehub_test');
    let child;
    let baseUrl;
    let output = '';
    let cookies = '';

    const stopServer = async () => {
      if (child && child.exitCode === null) {
        const stopped = once(child, 'exit');
        child.kill('SIGTERM');
        await stopped;
      }
    };

    const startServer = async () => {
      child = spawn(process.execPath, ['src/server.js'], {
        env: { ...process.env, PORT: '0', MONGO_URL: mongoUrl },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let startup = '';
      child.stdout.on('data', (chunk) => {
        startup += chunk;
        output += chunk;
      });
      child.stderr.on('data', (chunk) => {
        output += chunk;
      });
      for (let attempt = 0; attempt < 200; attempt++) {
        const match = startup.match(/Server is running on port (\d+)/);
        if (match) {
          assert.ok(
            startup.indexOf('MongoDB connection established') < match.index,
          );
          baseUrl = `http://127.0.0.1:${match[1]}`;
          return;
        }
        if (child.exitCode !== null)
          throw new Error('Server exited before startup');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error('Server did not start');
    };

    const request = async (path, method = 'GET', body) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://example.com',
          Cookie: cookies,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.equal(response.headers.get('access-control-allow-origin'), '*');
      const setCookies = response.headers.getSetCookie();
      if (setCookies.length)
        cookies = setCookies.map((value) => value.split(';')[0]).join('; ');
      return { status: response.status, body: await response.json() };
    };

    try {
      const notes = JSON.parse(await readFile('notes.json', 'utf8'));
      await mongoose.connect(mongoUrl);
      await startServer();
      const registered = await request('/auth/register', 'POST', {
        email: 'notes-suite@example.com',
        password: 'Test-notes-password-123',
      });
      assert.equal(registered.status, 201);
      await Note.insertMany(
        notes.map((note) => ({ ...note, userId: registered.body._id })),
      );
      await mongoose.disconnect();
      let created;

      await t.test(
        'returns default pagination and numeric metadata',
        async () => {
          const response = await request('/notes');
          assert.equal(response.status, 200);
          assert.equal(response.body.page, 1);
          assert.equal(response.body.perPage, 10);
          assert.equal(response.body.totalNotes, notes.length);
          assert.equal(response.body.totalPages, Math.ceil(notes.length / 10));
          assert.equal(response.body.notes.length, 10);
          assert.ok(
            response.body.notes.every((note) => note._id && note.title),
          );
        },
      );

      await t.test(
        'pagination boundaries and pages do not overlap',
        async () => {
          const first = await request('/notes?page=1&perPage=5');
          const second = await request('/notes?page=2&perPage=5');
          assert.equal(first.status, 200);
          assert.equal(second.status, 200);
          assert.equal(second.body.page, 2);
          assert.equal(second.body.perPage, 5);
          assert.equal(first.body.totalPages, Math.ceil(notes.length / 5));
          assert.equal(first.body.notes.length, 5);
          assert.equal(second.body.notes.length, 5);
          const ids = new Set(first.body.notes.map((note) => note._id));
          assert.ok(second.body.notes.every((note) => !ids.has(note._id)));
          const beyond = await request('/notes?page=999');
          assert.deepEqual(beyond.body.notes, []);
          assert.equal(beyond.body.totalNotes, notes.length);
          assert.equal(
            (await request('/notes?perPage=20')).body.notes.length,
            20,
          );
        },
      );

      await t.test(
        'tag and case-insensitive title/content searches combine',
        async () => {
          for (const [tag, search] of [
            ['Work', ''],
            ['', 'MILK'],
            ['', 'meeting'],
            ['Work', 'project'],
          ]) {
            const expected = notes.filter(
              (note) =>
                (!tag || note.tag === tag) &&
                (!search ||
                  [note.title, note.content].some((text) =>
                    text.toLowerCase().includes(search.toLowerCase()),
                  )),
            );
            const query = new URLSearchParams({ perPage: '20', search });
            if (tag) query.set('tag', tag);
            const response = await request('/notes?' + query);
            assert.equal(response.status, 200);
            assert.equal(response.body.totalNotes, expected.length);
            assert.equal(
              response.body.totalPages,
              Math.ceil(expected.length / 20),
            );
            assert.deepEqual(
              response.body.notes.map((note) => note.title),
              expected.slice(0, 20).map((note) => note.title),
            );
          }
          const empty = await request(
            '/notes?search=definitely-no-matching-note-xyz',
          );
          assert.deepEqual(empty.body, {
            page: 1,
            perPage: 10,
            totalNotes: 0,
            totalPages: 0,
            notes: [],
          });
        },
      );

      await t.test('invalid query values are rejected with 400', async () => {
        for (const query of [
          'page=0',
          'page=-1',
          'page=1.5',
          'page=abc',
          'perPage=4',
          'perPage=21',
          'perPage=7.5',
          'tag=Unknown',
          'page=1&page=2',
          'search[]=hello',
        ]) {
          const response = await request('/notes?' + query);
          assert.equal(response.status, 400, query);
          assert.equal(response.body.error, 'Bad Request', query);
        }
      });

      await t.test(
        'creates a trimmed note with defaults and timestamps',
        async () => {
          const response = await request('/notes', 'POST', {
            title: '  Test note  ',
          });
          assert.equal(response.status, 201);
          created = response.body;
          assert.equal(created.title, 'Test note');
          assert.equal(created.content, '');
          assert.equal(created.tag, 'Todo');
          assert.ok(created._id && created.createdAt && created.updatedAt);
          const found = await request(`/notes/${created._id}`);
          assert.equal(found.status, 200);
          assert.deepEqual(found.body, created);
        },
      );

      await t.test(
        'patch returns the updated note and keeps other fields',
        async () => {
          const response = await request(`/notes/${created._id}`, 'PATCH', {
            content: '  Updated content  ',
            tag: 'Ideas',
          });
          assert.equal(response.status, 200);
          assert.equal(response.body.title, created.title);
          assert.equal(response.body.content, 'Updated content');
          assert.equal(response.body.tag, 'Ideas');
          assert.equal(response.body.createdAt, created.createdAt);
        },
      );

      await t.test(
        'data persists after restarting the HTTP server',
        async () => {
          await stopServer();
          await startServer();
          const found = await request(`/notes/${created._id}`);
          assert.equal(found.status, 200);
          assert.equal(found.body.content, 'Updated content');
        },
      );

      await t.test(
        'celebrate rejects invalid note bodies before writing to MongoDB',
        async () => {
          assert.equal((await request('/notes', 'POST', {})).status, 400);
          assert.equal(
            (await request('/notes', 'POST', { title: '   ' })).status,
            400,
          );
          assert.equal(
            (
              await request(`/notes/${created._id}`, 'PATCH', {
                tag: 'Invalid',
              })
            ).status,
            400,
          );
          assert.equal(
            (await request(`/notes/${created._id}`)).body.tag,
            'Ideas',
          );
        },
      );

      await t.test(
        'PATCH validates both the ID and a nonempty body',
        async () => {
          for (const method of ['GET', 'PATCH', 'DELETE']) {
            const response = await request(
              '/notes/not-an-id',
              method,
              method === 'PATCH' ? { title: 'Valid' } : undefined,
            );
            assert.equal(response.status, 400, method);
          }
          for (const body of [
            {},
            { createdAt: '2000-01-01' },
            { title: '' },
            { title: 123 },
            { content: null },
            { tag: 'Unknown' },
          ]) {
            assert.equal(
              (await request(`/notes/${created._id}`, 'PATCH', body)).status,
              400,
            );
          }
          assert.equal(
            (await request(`/notes/${created._id}`, 'PATCH')).status,
            400,
          );
          assert.equal((await request('/notes', 'POST')).status, 400);
          assert.equal(
            (
              await request('/notes', 'POST', {
                title: 'Valid',
                tag: 'Unknown',
              })
            ).status,
            400,
          );
          const update = await request(`/notes/${created._id}`, 'PATCH', {
            content: '',
          });
          assert.equal(update.status, 200);
          assert.equal(update.body.content, '');
          assert.equal(update.body.title, 'Test note');
        },
      );

      await t.test('regex punctuation in search is literal text', async () => {
        const title = 'Literal [query] (a+b).*';
        const note = await request('/notes', 'POST', { title });
        assert.equal(note.status, 201);
        try {
          const found = await request(
            '/notes?search=' + encodeURIComponent('[query] (a+b).*'),
          );
          assert.equal(found.status, 200);
          assert.equal(found.body.totalNotes, 1);
          assert.equal(found.body.notes[0]._id, note.body._id);
        } finally {
          await request('/notes/' + note.body._id, 'DELETE');
        }
      });

      await t.test(
        'deletes and returns the note; missing records are 404',
        async () => {
          const deleted = await request(`/notes/${created._id}`, 'DELETE');
          assert.equal(deleted.status, 200);
          assert.equal(deleted.body._id, created._id);
          for (const method of ['GET', 'PATCH', 'DELETE']) {
            const missing = await request(
              `/notes/${created._id}`,
              method,
              method === 'PATCH' ? { title: 'Missing' } : undefined,
            );
            assert.deepEqual(missing, {
              status: 404,
              body: { message: 'Note not found' },
            });
          }
        },
      );

      await t.test(
        'unknown routes and the removed test route are 404',
        async () => {
          for (const path of ['/', '/profile', '/test-error']) {
            assert.deepEqual(await request(path), {
              status: 404,
              body: { message: 'Route not found' },
            });
          }
        },
      );

      await t.test(
        'malformed IDs are validation errors without crashing the server',
        async () => {
          const error = await request('/notes/not-an-object-id');
          assert.equal(error.status, 400);
          assert.equal(typeof error.body.message, 'string');
          assert.equal((await request('/notes')).status, 200);
          assert.ok(output.includes('request completed'));
        },
      );

      await t.test(
        'missing MongoDB configuration fails before listening',
        () => {
          const result = spawnSync(process.execPath, ['src/server.js'], {
            env: { ...process.env, PORT: '0', MONGO_URL: '' },
            encoding: 'utf8',
            timeout: 10000,
          });
          assert.equal(result.status, 1);
          assert.ok(!result.stdout.includes('Server is running'));
        },
      );

      await t.test(
        'connection helper itself exits on missing or invalid configuration',
        () => {
          for (const url of ['', 'not-a-mongodb-uri']) {
            const result = spawnSync(
              process.execPath,
              [
                '--input-type=module',
                '-e',
                "import { connectMongoDB } from './src/db/connectMongoDB.js'; await connectMongoDB(); console.log('unexpected-success');",
              ],
              {
                env: { ...process.env, MONGO_URL: url },
                encoding: 'utf8',
                timeout: 10000,
              },
            );
            assert.equal(result.status, 1);
            assert.ok(result.stderr.includes('MongoDB connection failed'));
            assert.ok(!result.stdout.includes('unexpected-success'));
          }
        },
      );
    } finally {
      await stopServer();
      await mongoose.disconnect();
      await database.stop();
    }
  },
);
