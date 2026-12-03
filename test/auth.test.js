import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { User } from '../src/models/user.js';
import { Session } from '../src/models/session.js';
import { Note } from '../src/models/note.js';
import { FIFTEEN_MINUTES, ONE_DAY } from '../src/constants/time.js';

const cookiesFrom = (response) =>
  response.cookies.map((value) => value.split(';')[0]).join('; ');
const cookieValue = (cookieHeader, name) =>
  cookieHeader
    .split('; ')
    .find((value) => value.startsWith(`${name}=`))
    ?.slice(name.length + 1);

test(
  'Cookie authentication and private notes',
  { timeout: 120000 },
  async (t) => {
    const database = await MongoMemoryServer.create();
    let child;
    let output = '';
    try {
      const mongoUrl = database.getUri('auth_test');
      await mongoose.connect(mongoUrl);
      await User.init();
      await Note.init();
      child = spawn(process.execPath, ['src/server.js'], {
        env: { ...process.env, PORT: '0', MONGO_URL: mongoUrl },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (data) => {
        output += data;
      });
      child.stderr.on('data', (data) => {
        output += data;
      });
      let port;
      for (let attempt = 0; attempt < 400; attempt++) {
        const match = output.match(/Server is running on port (\d+)/);
        if (match) {
          port = match[1];
          break;
        }
        if (child.exitCode !== null)
          throw new Error('Server exited before startup');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(port);

      const request = async (
        path,
        { method = 'GET', body, cookies = '' } = {},
      ) => {
        const response = await fetch(`http://127.0.0.1:${port}${path}`, {
          method,
          headers: { 'Content-Type': 'application/json', Cookie: cookies },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        return {
          status: response.status,
          body: text ? JSON.parse(text) : null,
          cookies: response.headers.getSetCookie(),
        };
      };
      const expectError = (response, status, message) => {
        assert.equal(response.status, status);
        assert.deepEqual(response.body, { message });
      };
      const assertCookieOptions = (response) => {
        assert.equal(response.cookies.length, 3);
        for (const name of ['accessToken', 'refreshToken', 'sessionId']) {
          const value = response.cookies.find((cookie) =>
            cookie.startsWith(name + '='),
          );
          assert.ok(value, name);
          assert.match(value, /; HttpOnly/i);
          assert.match(value, /; Secure/i);
          assert.match(value, /; SameSite=None/i);
          const maxAge = Number(/Max-Age=(\d+)/i.exec(value)?.[1]);
          assert.equal(
            maxAge,
            (name === 'accessToken' ? FIFTEEN_MINUTES : ONE_DAY) / 1000,
          );
        }
      };

      const password = 'Test-password-123';
      const email = 'alice@example.com';
      let alice;
      let aliceCookies;
      let bobCookies;
      let privateNote;

      await t.test(
        'notes have separate tag and userId indexes in MongoDB',
        async () => {
          const indexes = await Note.collection.indexes();
          for (const field of ['tag', 'userId']) {
            assert.ok(
              indexes.some(
                ({ key }) => Object.keys(key).length === 1 && key[field] === 1,
              ),
            );
          }
        },
      );

      await t.test('health check stays public without a session', async () => {
        const response = await request('/health');
        assert.equal(response.status, 200);
        assert.deepEqual(response.body, { status: 'ok' });
      });

      await t.test(
        'celebrate validates registration and login bodies',
        async () => {
          for (const body of [
            {},
            { email, password: 'short' },
            { email: 'invalid', password },
            { email },
          ]) {
            assert.equal(
              (await request('/auth/register', { method: 'POST', body }))
                .status,
              400,
            );
          }
          assert.equal(
            (await request('/auth/login', { method: 'POST', body: { email } }))
              .status,
            400,
          );
          assert.equal(
            (await request('/auth/login', { method: 'POST' })).status,
            400,
          );
        },
      );

      await t.test(
        'registration hashes passwords, defaults username and sets secure cookies',
        async () => {
          const response = await request('/auth/register', {
            method: 'POST',
            body: { email: ' Alice@example.com ', password },
          });
          assert.equal(response.status, 201);
          alice = response.body;
          aliceCookies = cookiesFrom(response);
          assert.equal(alice.email, email);
          assert.equal(alice.username, email);
          assert.ok(alice.createdAt && alice.updatedAt);
          assert.ok(!Object.hasOwn(alice, 'password'));
          assertCookieOptions(response);
          const stored = await User.findById(alice._id);
          assert.notEqual(stored.password, password);
          assert.ok(await bcrypt.compare(password, stored.password));
          assert.ok(!Object.hasOwn(stored.toJSON(), 'password'));
          const session = await Session.findById(
            cookieValue(aliceCookies, 'sessionId'),
          );
          assert.equal(session.userId.toString(), alice._id);
          assert.equal(
            session.accessToken,
            cookieValue(aliceCookies, 'accessToken'),
          );
          assert.equal(
            session.refreshToken,
            cookieValue(aliceCookies, 'refreshToken'),
          );
          assert.ok(
            Math.abs(
              session.accessTokenValidUntil -
                session.createdAt -
                FIFTEEN_MINUTES,
            ) < 1000,
          );
          assert.ok(
            Math.abs(
              session.refreshTokenValidUntil - session.createdAt - ONE_DAY,
            ) < 1000,
          );
        },
      );

      await t.test(
        'duplicate email is 400 and invalid credentials are 401',
        async () => {
          expectError(
            await request('/auth/register', {
              method: 'POST',
              body: { email, password },
            }),
            400,
            'Email in use',
          );
          for (const body of [
            { email, password: 'wrong-password' },
            { email: 'missing@example.com', password },
          ]) {
            expectError(
              await request('/auth/login', { method: 'POST', body }),
              401,
              'Invalid credentials',
            );
          }
        },
      );

      await t.test(
        'all notes operations require a valid access cookie',
        async () => {
          for (const [path, method, body] of [
            ['/notes', 'GET'],
            ['/notes', 'POST', { title: 'Private' }],
            ['/notes/000000000000000000000000', 'GET'],
            ['/notes/000000000000000000000000', 'PATCH', { title: 'Changed' }],
            ['/notes/000000000000000000000000', 'DELETE'],
          ])
            expectError(
              await request(path, { method, body }),
              401,
              'Missing access token',
            );
          expectError(
            await request('/notes', { cookies: 'accessToken=invalid' }),
            401,
            'Session not found',
          );
          expectError(
            await request('/notes', {
              cookies: 'accessToken=j:%7B%22%24ne%22%3Anull%7D',
            }),
            401,
            'Missing access token',
          );
        },
      );

      await t.test(
        'authentication requires a valid sessionId matching the access token',
        async () => {
          const accessToken = cookieValue(aliceCookies, 'accessToken');
          for (const cookies of [
            `accessToken=${accessToken}`,
            `accessToken=${accessToken}; sessionId=invalid`,
            `accessToken=${accessToken}; sessionId=000000000000000000000000`,
            `accessToken=${accessToken}; sessionId=j:%7B%22%24ne%22%3Anull%7D`,
          ]) {
            expectError(
              await request('/notes', { cookies }),
              401,
              'Session not found',
            );
          }
          assert.equal(
            (await request('/notes', { cookies: aliceCookies })).status,
            200,
          );
        },
      );

      await t.test(
        'notes belong to the authenticated user and pagination remains private',
        async () => {
          const response = await request('/notes', {
            method: 'POST',
            cookies: aliceCookies,
            body: {
              title: 'Alice secret',
              content: 'Unique private content',
              tag: 'Work',
            },
          });
          assert.equal(response.status, 201);
          privateNote = response.body;
          assert.equal(privateNote.userId, alice._id);
          assert.equal(
            (
              await request('/notes', {
                method: 'POST',
                cookies: aliceCookies,
                body: {
                  title: 'Forged owner',
                  userId: new mongoose.Types.ObjectId().toString(),
                },
              })
            ).status,
            400,
          );
          const bob = await request('/auth/register', {
            method: 'POST',
            body: { email: 'bob@example.com', password },
          });
          assert.equal(bob.status, 201);
          bobCookies = cookiesFrom(bob);
          const own = await request('/notes?tag=Work&search=secret', {
            cookies: aliceCookies,
          });
          assert.equal(own.body.totalNotes, 1);
          assert.equal(own.body.notes[0]._id, privateNote._id);
          const other = await request('/notes?tag=Work&search=secret', {
            cookies: bobCookies,
          });
          assert.equal(other.body.totalNotes, 0);
          assert.equal(other.body.totalPages, 0);
          assert.deepEqual(other.body.notes, []);
        },
      );

      await t.test(
        'GET, PATCH and DELETE hide foreign notes with the same 404',
        async () => {
          for (const method of ['GET', 'PATCH', 'DELETE']) {
            expectError(
              await request(`/notes/${privateNote._id}`, {
                method,
                cookies: bobCookies,
                body: method === 'PATCH' ? { title: 'Hacked' } : undefined,
              }),
              404,
              'Note not found',
            );
          }
          const own = await request(`/notes/${privateNote._id}`, {
            cookies: aliceCookies,
          });
          assert.equal(own.status, 200);
          assert.equal(own.body.title, 'Alice secret');
        },
      );

      await t.test('legacy notes with no owner stay hidden', async () => {
        const old = await mongoose.connection.db
          .collection('notes')
          .insertOne({ title: 'Legacy unowned note', tag: 'Todo' });
        const list = await request('/notes', { cookies: aliceCookies });
        assert.equal(list.body.totalNotes, 1);
        expectError(
          await request(`/notes/${old.insertedId}`, { cookies: aliceCookies }),
          404,
          'Note not found',
        );
      });

      await t.test(
        'login replaces old sessions and never returns the password',
        async () => {
          const previous = aliceCookies;
          const response = await request('/auth/login', {
            method: 'POST',
            body: { email, password },
          });
          assert.equal(response.status, 200);
          assert.ok(!Object.hasOwn(response.body, 'password'));
          assertCookieOptions(response);
          aliceCookies = cookiesFrom(response);
          assert.notEqual(
            cookieValue(aliceCookies, 'accessToken'),
            cookieValue(previous, 'accessToken'),
          );
          assert.equal(await Session.countDocuments({ userId: alice._id }), 1);
          expectError(
            await request('/notes', { cookies: previous }),
            401,
            'Session not found',
          );
          assert.equal(
            (await request('/notes', { cookies: aliceCookies })).status,
            200,
          );
        },
      );

      await t.test(
        'expired access is rejected and refresh rotates all credentials',
        async () => {
          const sessionId = cookieValue(aliceCookies, 'sessionId');
          await Session.findByIdAndUpdate(sessionId, {
            accessTokenValidUntil: new Date(Date.now() - 1000),
          });
          expectError(
            await request('/notes', { cookies: aliceCookies }),
            401,
            'Access token expired',
          );
          const previous = aliceCookies;
          const refreshed = await request('/auth/refresh', {
            method: 'POST',
            cookies: previous,
          });
          assert.equal(refreshed.status, 200);
          assert.deepEqual(refreshed.body, { message: 'Session refreshed' });
          assertCookieOptions(refreshed);
          aliceCookies = cookiesFrom(refreshed);
          for (const name of ['accessToken', 'refreshToken', 'sessionId'])
            assert.notEqual(
              cookieValue(previous, name),
              cookieValue(aliceCookies, name),
            );
          assert.equal(await Session.findById(sessionId), null);
          assert.equal(
            (await request('/notes', { cookies: aliceCookies })).status,
            200,
          );
          expectError(
            await request('/auth/refresh', {
              method: 'POST',
              cookies: previous,
            }),
            401,
            'Session not found',
          );
        },
      );

      await t.test(
        'missing, malformed and mismatched refresh cookies are 401',
        async () => {
          for (const cookies of [
            '',
            'sessionId=bad; refreshToken=bad',
            `sessionId=${cookieValue(aliceCookies, 'sessionId')}; refreshToken=wrong`,
          ]) {
            expectError(
              await request('/auth/refresh', { method: 'POST', cookies }),
              401,
              'Session not found',
            );
          }
        },
      );

      await t.test(
        'a refresh token can be consumed only once in concurrent requests',
        async () => {
          const results = await Promise.all([
            request('/auth/refresh', { method: 'POST', cookies: aliceCookies }),
            request('/auth/refresh', { method: 'POST', cookies: aliceCookies }),
          ]);
          assert.deepEqual(
            results.map((result) => result.status).sort(),
            [200, 401],
          );
          aliceCookies = cookiesFrom(
            results.find((result) => result.status === 200),
          );
          assert.equal(await Session.countDocuments({ userId: alice._id }), 1);
        },
      );

      await t.test(
        'expired refresh deletes the session and expires all three cookies before 401',
        async () => {
          await Session.findByIdAndUpdate(
            cookieValue(aliceCookies, 'sessionId'),
            { refreshTokenValidUntil: new Date(Date.now() - 1000) },
          );
          const expired = await request('/auth/refresh', {
            method: 'POST',
            cookies: aliceCookies,
          });
          expectError(expired, 401, 'Session token expired');
          assert.equal(
            await Session.findById(cookieValue(aliceCookies, 'sessionId')),
            null,
          );
          assert.equal(expired.cookies.length, 3);
          for (const name of ['sessionId', 'accessToken', 'refreshToken']) {
            const cookie = expired.cookies.find((value) =>
              value.startsWith(`${name}=`),
            );
            assert.ok(cookie?.startsWith(`${name}=;`));
            assert.match(cookie, /Expires=Thu, 01 Jan 1970/i);
            assert.match(cookie, /HttpOnly/i);
            assert.match(cookie, /Secure/i);
            assert.match(cookie, /SameSite=None/i);
          }
          expectError(
            await request('/notes', { cookies: aliceCookies }),
            401,
            'Session not found',
          );
          const login = await request('/auth/login', {
            method: 'POST',
            body: { email, password },
          });
          assert.equal(login.status, 200);
          aliceCookies = cookiesFrom(login);
        },
      );

      await t.test(
        'sessions whose user no longer exists cannot authenticate',
        async () => {
          const orphan = await request('/auth/register', {
            method: 'POST',
            body: { email: 'orphan@example.com', password },
          });
          assert.equal(orphan.status, 201);
          await User.deleteOne({ _id: orphan.body._id });
          assert.equal(
            (await request('/notes', { cookies: cookiesFrom(orphan) })).status,
            401,
          );
        },
      );

      await t.test(
        'logout deletes the session and expires every cookie',
        async () => {
          const previous = aliceCookies;
          const response = await request('/auth/logout', {
            method: 'POST',
            cookies: previous,
          });
          assert.equal(response.status, 204);
          assert.equal(response.body, null);
          assert.equal(response.cookies.length, 3);
          for (const name of ['sessionId', 'accessToken', 'refreshToken']) {
            const value = response.cookies.find((cookie) =>
              cookie.startsWith(`${name}=`),
            );
            assert.ok(value.startsWith(`${name}=;`));
            assert.match(value, /Expires=Thu, 01 Jan 1970/i);
            assert.match(value, /HttpOnly/i);
            assert.match(value, /Secure/i);
            assert.match(value, /SameSite=None/i);
          }
          assert.equal(
            await Session.findById(cookieValue(previous, 'sessionId')),
            null,
          );
          expectError(
            await request('/notes', { cookies: previous }),
            401,
            'Session not found',
          );
          assert.equal(
            (await request('/auth/logout', { method: 'POST' })).status,
            204,
          );
          assert.equal(
            (
              await request('/auth/logout', {
                method: 'POST',
                cookies: 'sessionId=invalid',
              })
            ).status,
            204,
          );
        },
      );

      await t.test('HTTP logs redact session cookies', async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.ok(output.includes('request completed'));
        assert.ok(!output.includes(cookieValue(aliceCookies, 'accessToken')));
        assert.ok(!output.includes(cookieValue(bobCookies, 'refreshToken')));
      });
    } finally {
      if (child && child.exitCode === null) {
        const stopped = once(child, 'exit');
        child.kill('SIGTERM');
        await stopped;
      }
      await mongoose.disconnect();
      await database.stop();
    }
  },
);
