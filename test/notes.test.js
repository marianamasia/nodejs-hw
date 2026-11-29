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
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      assert.equal(response.headers.get('access-control-allow-origin'), '*');
      return { status: response.status, body: await response.json() };
    };

    try {
      const notes = JSON.parse(await readFile('notes.json', 'utf8'));
      await mongoose.connect(mongoUrl);
      await Note.insertMany(notes);
      await mongoose.disconnect();
      await startServer();
      let created;

      await t.test(
        'lists the course seed dataset as a JSON array',
        async () => {
          const response = await request('/notes');
          assert.equal(response.status, 200);
          assert.equal(response.body.length, notes.length);
          assert.ok(response.body.every((note) => note._id && note.title));
        },
      );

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
            createdAt: '2000-01-01',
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
        'schema enforces required title and the allowed tags',
        async () => {
          assert.equal((await request('/notes', 'POST', {})).status, 500);
          assert.equal(
            (await request('/notes', 'POST', { title: '   ' })).status,
            500,
          );
          assert.equal(
            (
              await request(`/notes/${created._id}`, 'PATCH', {
                tag: 'Invalid',
              })
            ).status,
            500,
          );
          assert.equal(
            (await request(`/notes/${created._id}`)).body.tag,
            'Ideas',
          );
        },
      );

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
        'unexpected errors use JSON 500 without crashing the server',
        async () => {
          const error = await request('/notes/not-an-object-id');
          assert.equal(error.status, 500);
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
