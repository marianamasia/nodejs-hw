import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import express from 'express';
import cookieParser from 'cookie-parser';
import { errors } from 'celebrate';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import nodemailer from 'nodemailer';
import jwt from 'jsonwebtoken';
import { v2 as cloudinary } from 'cloudinary';
import bcrypt from 'bcrypt';
import authRoutes from '../src/routes/authRoutes.js';
import userRoutes from '../src/routes/userRoutes.js';
import notesRoutes from '../src/routes/notesRoutes.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { handleUploadError } from '../src/middleware/multer.js';
import { User } from '../src/models/user.js';
import { Session } from '../src/models/session.js';

// Only the external SMTP and Cloudinary network boundaries are replaced.
// Real HTTP, multipart parsing, JWT, bcrypt and MongoDB exercise the application.
test(
  'Password reset email and authenticated avatars',
  { timeout: 120000 },
  async (t) => {
    const database = await MongoMemoryServer.create();
    let server;
    const env = {
      JWT_SECRET: 'test-only-reset-signing-key-not-used-in-production',
      FRONTEND_DOMAIN: 'https://frontend.example.com',
      SMTP_HOST: 'smtp.example.com',
      SMTP_PORT: '2525',
      SMTP_USER: 'smtp-test-user',
      SMTP_PASSWORD: 'smtp-test-password',
      SMTP_FROM: 'sender@example.com',
      CLOUDINARY_CLOUD_NAME: 'test-cloud',
      CLOUDINARY_API_KEY: 'test-key',
      CLOUDINARY_API_SECRET: 'test-secret',
    };
    const previous = Object.fromEntries(
      Object.keys(env).map((key) => [key, process.env[key]]),
    );
    Object.assign(process.env, env);
    let emailFailure = false;
    let cloudFailure = false;
    const messages = [];
    const uploads = [];
    const transports = [];
    t.mock.method(nodemailer, 'createTransport', (options) => {
      transports.push(options);
      return {
        sendMail: async (message) => {
          if (emailFailure) throw new Error('SMTP service unavailable');
          messages.push(message);
          return { accepted: [message.to] };
        },
      };
    });
    t.mock.method(cloudinary.uploader, 'upload_stream', (options, callback) => {
      const chunks = [];
      return new Writable({
        write(chunk, encoding, done) {
          chunks.push(chunk);
          done();
        },
        final(done) {
          uploads.push({ options, buffer: Buffer.concat(chunks) });
          if (cloudFailure) callback(new Error('Cloud upload failed'));
          else
            callback(null, {
              secure_url: `https://res.cloudinary.com/test-cloud/image/upload/${options.public_id}.png`,
            });
          done();
        },
      });
    });
    try {
      await mongoose.connect(database.getUri('mail_avatar_test'));
      await User.init();
      const app = express();
      app.use(
        express.json(),
        cookieParser(),
        authRoutes,
        userRoutes,
        notesRoutes,
        errors(),
        handleUploadError,
        errorHandler,
      );
      server = app.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const base = `http://127.0.0.1:${server.address().port}`;
      const request = async (
        path,
        { method = 'POST', body, cookies = '', form } = {},
      ) => {
        const response = await fetch(base + path, {
          method,
          headers: {
            Cookie: cookies,
            ...(form ? {} : { 'Content-Type': 'application/json' }),
          },
          body: form || (body === undefined ? undefined : JSON.stringify(body)),
        });
        const raw = await response.text();
        return {
          status: response.status,
          body: raw ? JSON.parse(raw) : null,
          cookies: response.headers.getSetCookie(),
        };
      };
      const cookieHeader = (result) =>
        result.cookies.map((c) => c.split(';')[0]).join('; ');
      const register = await request('/auth/register', {
        body: { email: 'reset@example.com', password: 'Original-password-123' },
      });
      assert.equal(register.status, 201);
      const userId = register.body._id;
      let cookies = cookieHeader(register);
      let resetToken;
      await t.test('new users receive the required default avatar', () => {
        assert.equal(
          register.body.avatar,
          'https://ac.goit.global/fullstack/react/default-avatar.jpg',
        );
        assert.equal(register.body.username, 'reset@example.com');
        assert.ok(!Object.hasOwn(register.body, 'password'));
      });
      await t.test(
        'reset routes validate required email, token and password',
        async () => {
          for (const body of [
            {},
            { email: 'invalid' },
            { email: 'reset@example.com', extra: true },
          ]) {
            assert.equal(
              (await request('/auth/request-reset-email', { body })).status,
              400,
            );
          }
          for (const body of [
            {},
            { token: 'bad' },
            { password: 'new-password' },
            { token: 'bad', password: '' },
            { token: 'bad', password: '1' },
            { token: 'bad', password: '1234567' },
          ]) {
            assert.equal(
              (await request('/auth/reset-password', { body })).status,
              400,
            );
          }
          // Eight characters pass body validation and reach JWT verification.
          const boundary = await request('/auth/reset-password', {
            body: { token: 'bad', password: '12345678' },
          });
          assert.equal(boundary.status, 401);
          assert.deepEqual(boundary.body, {
            message: 'Invalid or expired token',
          });
        },
      );
      await t.test(
        'unknown email returns the success response without sending mail',
        async () => {
          const result = await request('/auth/request-reset-email', {
            body: { email: 'unknown@example.com' },
          });
          assert.deepEqual(result.body, {
            message: 'Password reset email sent successfully',
          });
          assert.equal(result.status, 200);
          assert.equal(messages.length, 0);
        },
      );
      await t.test(
        'email contains escaped username and signed 15-minute frontend link',
        async () => {
          await User.updateOne(
            { _id: userId },
            { username: '<script>unsafe</script>' },
          );
          const result = await request('/auth/request-reset-email', {
            body: { email: 'reset@example.com' },
          });
          assert.equal(result.status, 200);
          assert.equal(messages.length, 1);
          const message = messages[0];
          assert.equal(message.from, env.SMTP_FROM);
          assert.equal(message.to, 'reset@example.com');
          assert.ok(
            message.html.includes('&lt;script&gt;unsafe&lt;/script&gt;'),
          );
          assert.ok(!message.html.includes('<script>'));
          // Decode HTML attribute entities as an email client/browser does.
          const link = new URL(
            message.html
              .match(/href="([^"]+)"/)[1]
              .replaceAll('&#x3D;', '=')
              .replaceAll('&amp;', '&'),
          );
          assert.equal(link.origin, env.FRONTEND_DOMAIN);
          assert.equal(link.pathname, '/reset-password');
          resetToken = link.searchParams.get('token');
          const payload = jwt.verify(resetToken, env.JWT_SECRET, {
            algorithms: ['HS256'],
          });
          assert.equal(payload.sub, userId);
          assert.equal(payload.email, 'reset@example.com');
          assert.equal(payload.exp - payload.iat, 900);
          assert.equal(transports[0].host, env.SMTP_HOST);
          assert.equal(transports[0].port, 2525);
          assert.equal(transports[0].secure, false);
          assert.equal(transports[0].requireTLS, true);
          assert.deepEqual(transports[0].auth, {
            user: env.SMTP_USER,
            pass: env.SMTP_PASSWORD,
          });
        },
      );
      await t.test(
        'SMTP failure returns the required generic 500 response',
        async () => {
          emailFailure = true;
          const result = await request('/auth/request-reset-email', {
            body: { email: 'reset@example.com' },
          });
          assert.equal(result.status, 500);
          assert.deepEqual(result.body, {
            message: 'Failed to send the email, please try again later.',
          });
          emailFailure = false;
        },
      );
      await t.test(
        'invalid, expired, wrong-signature and malformed-claims tokens return 401',
        async () => {
          const claims = { sub: userId, email: 'reset@example.com' };
          for (const token of [
            'bad',
            jwt.sign(claims, 'another-key'),
            jwt.sign(claims, env.JWT_SECRET, { expiresIn: -1 }),
            jwt.sign(
              { sub: 'bad', email: 'reset@example.com' },
              env.JWT_SECRET,
            ),
            jwt.sign({ sub: userId, email: { $ne: null } }, env.JWT_SECRET),
          ]) {
            const result = await request('/auth/reset-password', {
              body: { token, password: 'New-password-123' },
            });
            assert.equal(result.status, 401);
            assert.deepEqual(result.body, {
              message: 'Invalid or expired token',
            });
          }
        },
      );
      await t.test(
        'valid tokens for missing users or mismatched email return 404',
        async () => {
          for (const claims of [
            {
              sub: new mongoose.Types.ObjectId().toString(),
              email: 'unknown@example.com',
            },
            { sub: userId, email: 'someone@example.com' },
          ]) {
            const result = await request('/auth/reset-password', {
              body: {
                token: jwt.sign(claims, env.JWT_SECRET),
                password: 'New-password-123',
              },
            });
            assert.equal(result.status, 404);
            assert.deepEqual(result.body, { message: 'User not found' });
          }
        },
      );
      await t.test(
        'password reset stores a hash, revokes sessions and permits only the new password',
        async () => {
          const result = await request('/auth/reset-password', {
            body: { token: resetToken, password: 'New-password-123' },
          });
          assert.equal(result.status, 200);
          assert.deepEqual(result.body, {
            message: 'Password reset successfully',
          });
          const user = await User.findById(userId);
          assert.notEqual(user.password, 'New-password-123');
          assert.ok(await bcrypt.compare('New-password-123', user.password));
          assert.equal(await Session.countDocuments({ userId }), 0);
          assert.equal(
            (await request('/notes', { method: 'GET', cookies })).status,
            401,
          );
          assert.equal(
            (
              await request('/auth/login', {
                body: { email: user.email, password: 'Original-password-123' },
              })
            ).status,
            401,
          );
          const login = await request('/auth/login', {
            body: { email: user.email, password: 'New-password-123' },
          });
          assert.equal(login.status, 200);
          cookies = cookieHeader(login);
        },
      );
      const form = (data, type = 'image/png', field = 'avatar') => {
        const value = new FormData();
        value.append(field, new Blob([data], { type }), 'avatar.png');
        return value;
      };
      await t.test(
        'avatar route requires authentication before parsing files',
        async () => {
          assert.equal(
            (
              await request('/users/me/avatar', {
                method: 'PATCH',
                form: form('image'),
              })
            ).status,
            401,
          );
          assert.equal(uploads.length, 0);
        },
      );
      await t.test('missing file returns 400 No file', async () => {
        const result = await request('/users/me/avatar', {
          method: 'PATCH',
          cookies,
          body: {},
        });
        assert.equal(result.status, 400);
        assert.deepEqual(result.body, { message: 'No file' });
      });
      await t.test(
        'non-images, oversized uploads, wrong fields and multiple files are rejected',
        async () => {
          const text = await request('/users/me/avatar', {
            method: 'PATCH',
            cookies,
            form: form('text', 'text/plain'),
          });
          assert.equal(text.status, 400);
          assert.deepEqual(text.body, { message: 'Only images allowed' });
          assert.equal(
            (
              await request('/users/me/avatar', {
                method: 'PATCH',
                cookies,
                form: form(Buffer.alloc(2 * 1024 * 1024 + 1)),
              })
            ).status,
            413,
          );
          assert.equal(
            (
              await request('/users/me/avatar', {
                method: 'PATCH',
                cookies,
                form: form('image', 'image/png', 'wrong'),
              })
            ).status,
            400,
          );
          const double = form('first');
          double.append(
            'avatar',
            new Blob(['second'], { type: 'image/png' }),
            'second.png',
          );
          assert.equal(
            (
              await request('/users/me/avatar', {
                method: 'PATCH',
                cookies,
                form: double,
              })
            ).status,
            400,
          );
          assert.equal(uploads.length, 0);
        },
      );
      await t.test(
        'image buffer streams to Cloudinary and only the authenticated user is updated',
        async () => {
          const other = await User.create({
            email: 'other@example.com',
            password: 'already-hashed-test-value',
          });
          const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA1sAAAAASUVORK5CYII=',
            'base64',
          );
          const result = await request('/users/me/avatar', {
            method: 'PATCH',
            cookies,
            form: form(png),
          });
          assert.equal(result.status, 200);
          assert.deepEqual(result.body, {
            url: `https://res.cloudinary.com/test-cloud/image/upload/${userId}.png`,
          });
          assert.equal((await User.findById(userId)).avatar, result.body.url);
          assert.equal(
            (await User.findById(other._id)).avatar,
            register.body.avatar,
          );
          assert.deepEqual(uploads[0].buffer, png);
          assert.equal(uploads[0].options.public_id, userId);
          assert.equal(uploads[0].options.resource_type, 'image');
          assert.equal(
            cloudinary.config().cloud_name,
            env.CLOUDINARY_CLOUD_NAME,
          );
        },
      );
      await t.test(
        'failed cloud upload leaves the stored avatar unchanged',
        async () => {
          const old = (await User.findById(userId)).avatar;
          cloudFailure = true;
          const result = await request('/users/me/avatar', {
            method: 'PATCH',
            cookies,
            form: form('image'),
          });
          assert.equal(result.status, 500);
          assert.equal((await User.findById(userId)).avatar, old);
        },
      );
    } finally {
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      await mongoose.disconnect();
      await database.stop();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  },
);
