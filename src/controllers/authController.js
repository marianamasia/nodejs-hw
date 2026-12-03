import bcrypt from 'bcrypt';
import createHttpError from 'http-errors';
import { isValidObjectId } from 'mongoose';
import { User } from '../models/user.js';
import { Session } from '../models/session.js';
import {
  createSession,
  setSessionCookies,
  SESSION_COOKIE_OPTIONS,
} from '../services/auth.js';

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
