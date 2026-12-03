import bcrypt from 'bcrypt';
import createHttpError from 'http-errors';
import { isValidObjectId } from 'mongoose';
import jwt from 'jsonwebtoken';
import handlebars from 'handlebars';
import { readFile } from 'node:fs/promises';
import { sendEmail } from '../utils/sendMail.js';
import { User } from '../models/user.js';
import { Session } from '../models/session.js';
import {
  createSession,
  setSessionCookies,
  SESSION_COOKIE_OPTIONS,
} from '../services/auth.js';

export const requestResetEmail = async (req, res) => {
  const { email } = req.body;
  const user = await User.findOne({ email });
  if (user) {
    try {
      const token = jwt.sign(
        { sub: user._id.toString(), email: user.email },
        process.env.JWT_SECRET,
        { expiresIn: '15m', algorithm: 'HS256' },
      );
      const resetLink = new URL('/reset-password', process.env.FRONTEND_DOMAIN);
      resetLink.searchParams.set('token', token);
      const source = await readFile(
        new URL('../templates/reset-password-email.html', import.meta.url),
        'utf8',
      );
      const html = handlebars.compile(source)({
        username: user.username,
        resetLink: resetLink.toString(),
      });
      await sendEmail({
        from: process.env.SMTP_FROM,
        to: user.email,
        subject: 'Reset your NoteHub password',
        html,
      });
    } catch {
      throw createHttpError(
        500,
        'Failed to send the email, please try again later.',
      );
    }
  }
  res.status(200).json({ message: 'Password reset email sent successfully' });
};

export const resetPassword = async (req, res) => {
  const { token, password } = req.body;
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ['HS256'],
    });
    if (
      typeof payload !== 'object' ||
      !isValidObjectId(payload.sub) ||
      typeof payload.email !== 'string'
    ) {
      throw new Error('Invalid reset token claims');
    }
  } catch {
    throw createHttpError(401, 'Invalid or expired token');
  }
  const user = await User.findOne({ _id: payload.sub, email: payload.email });
  if (!user) throw createHttpError(404, 'User not found');
  user.password = await bcrypt.hash(password, 10);
  await user.save();
  // A password change revokes existing authenticated sessions.
  await Session.deleteMany({ userId: user._id });
  for (const name of ['sessionId', 'accessToken', 'refreshToken']) {
    res.clearCookie(name, SESSION_COOKIE_OPTIONS);
  }
  res.status(200).json({ message: 'Password reset successfully' });
};

export const registerUser = async (req, res) => {
  const { email, password } = req.body;
  if (await User.exists({ email })) throw createHttpError(400, 'Email in use');

  const hash = await bcrypt.hash(password, 10);
  let user;
  try {
    user = await User.create({ email, password: hash });
  } catch (error) {
    // The unique index also handles simultaneous registrations of one email.
    if (error.code === 11000) throw createHttpError(400, 'Email in use');
    throw error;
  }

  const session = await createSession(user._id);
  setSessionCookies(res, session);
  res.status(201).json(user);
};

export const loginUser = async (req, res) => {
  const { email, password } = req.body;
  const user = await User.findOne({ email });
  if (!user || !(await bcrypt.compare(password, user.password))) {
    throw createHttpError(401, 'Invalid credentials');
  }

  await Session.deleteMany({ userId: user._id });
  const session = await createSession(user._id);
  setSessionCookies(res, session);
  res.status(200).json(user);
};

export const refreshUserSession = async (req, res) => {
  const { sessionId, refreshToken } = req.cookies;
  if (
    typeof sessionId !== 'string' ||
    !isValidObjectId(sessionId) ||
    typeof refreshToken !== 'string'
  ) {
    throw createHttpError(401, 'Session not found');
  }

  const session = await Session.findOne({ _id: sessionId, refreshToken });
  if (!session) throw createHttpError(401, 'Session not found');
  if (session.refreshTokenValidUntil.getTime() <= Date.now()) {
    await Session.deleteOne({ _id: session._id });
    for (const name of ['sessionId', 'accessToken', 'refreshToken']) {
      res.clearCookie(name, SESSION_COOKIE_OPTIONS);
    }
    throw createHttpError(401, 'Session token expired');
  }

  // Consume the old session once, including if two refresh requests race.
  const removed = await Session.findOneAndDelete({
    _id: sessionId,
    refreshToken,
  });
  if (!removed) throw createHttpError(401, 'Session not found');
  const newSession = await createSession(session.userId);
  setSessionCookies(res, newSession);
  res.status(200).json({ message: 'Session refreshed' });
};

export const logoutUser = async (req, res) => {
  const { sessionId } = req.cookies;
  if (typeof sessionId === 'string' && isValidObjectId(sessionId)) {
    await Session.deleteOne({ _id: sessionId });
  }
  for (const name of ['sessionId', 'accessToken', 'refreshToken']) {
    res.clearCookie(name, SESSION_COOKIE_OPTIONS);
  }
  res.status(204).end();
};
