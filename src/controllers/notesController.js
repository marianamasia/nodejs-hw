import createHttpError from 'http-errors';
import { Note } from '../models/note.js';

export const getAllNotes = async (req, res) => {
  const notes = await Note.find();
  res.status(200).json(notes);
};

export const getNoteById = async (req, res) => {
  const note = await Note.findById(req.params.noteId);
  if (!note) throw createHttpError(404, 'Note not found');
  res.status(200).json(note);
};

export const createNote = async (req, res) => {
  const { title, content, tag } = req.body ?? {};
  const note = await Note.create({ title, content, tag });
  res.status(201).json(note);
};

export const updateNote = async (req, res) => {
  // Only note fields may be updated, never IDs, timestamps, or MongoDB operators.
  const updates = {};
  for (const field of ['title', 'content', 'tag']) {
    if (Object.hasOwn(req.body ?? {}, field)) updates[field] = req.body[field];
  }
  const note = await Note.findByIdAndUpdate(
    req.params.noteId,
    { $set: updates },
    { returnDocument: 'after', runValidators: true },
  );
  if (!note) throw createHttpError(404, 'Note not found');
  res.status(200).json(note);
};

export const deleteNote = async (req, res) => {
  const note = await Note.findByIdAndDelete(req.params.noteId);
  if (!note) throw createHttpError(404, 'Note not found');
  res.status(200).json(note);
};
