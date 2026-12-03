import createHttpError from 'http-errors';
import { Note } from '../models/note.js';

export const getAllNotes = async (req, res) => {
  const { page, perPage, tag, search } = req.query;
  const filter = { userId: req.user._id };

  if (tag) filter.tag = tag;
  if (search) {
    // Search is text, so regex punctuation must be matched literally.
    const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { title: { $regex: escapedSearch, $options: 'i' } },
      { content: { $regex: escapedSearch, $options: 'i' } },
    ];
  }

  const [notes, totalNotes] = await Promise.all([
    Note.find(filter)
      .sort({ _id: 1 })
      .skip((page - 1) * perPage)
      .limit(perPage),
    Note.countDocuments(filter),
  ]);

  res.status(200).json({
    page,
    perPage,
    totalNotes,
    totalPages: Math.ceil(totalNotes / perPage),
    notes,
  });
};

export const getNoteById = async (req, res) => {
  const note = await Note.findOne({
    _id: req.params.noteId,
    userId: req.user._id,
  });
  if (!note) throw createHttpError(404, 'Note not found');
  res.status(200).json(note);
};

export const createNote = async (req, res) => {
  const { title, content, tag } = req.body ?? {};
  const note = await Note.create({ title, content, tag, userId: req.user._id });
  res.status(201).json(note);
};

export const updateNote = async (req, res) => {
  // Only note fields may be updated, never IDs, timestamps, or MongoDB operators.
  const updates = {};
  for (const field of ['title', 'content', 'tag']) {
    if (Object.hasOwn(req.body ?? {}, field)) updates[field] = req.body[field];
  }
  const note = await Note.findOneAndUpdate(
    { _id: req.params.noteId, userId: req.user._id },
    { $set: updates },
    { returnDocument: 'after', runValidators: true },
  );
  if (!note) throw createHttpError(404, 'Note not found');
  res.status(200).json(note);
};

export const deleteNote = async (req, res) => {
  const note = await Note.findOneAndDelete({
    _id: req.params.noteId,
    userId: req.user._id,
  });
  if (!note) throw createHttpError(404, 'Note not found');
  res.status(200).json(note);
};
