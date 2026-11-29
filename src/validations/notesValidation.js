import { Joi, Segments } from 'celebrate';
import { isValidObjectId } from 'mongoose';
import { TAGS } from '../constants/tags.js';

const noteId = Joi.string()
  .custom((value, helpers) => {
    return isValidObjectId(value) ? value : helpers.error('any.invalid');
  }, 'MongoDB ObjectId validation')
  .required();

export const getAllNotesSchema = {
  [Segments.QUERY]: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    perPage: Joi.number().integer().min(5).max(20).default(10),
    tag: Joi.string().valid(...TAGS),
    search: Joi.string().allow(''),
  }),
};

export const noteIdSchema = {
  [Segments.PARAMS]: Joi.object({ noteId }),
};

const noteFields = {
  title: Joi.string().trim().min(1),
  content: Joi.string().trim().allow(''),
  tag: Joi.string().valid(...TAGS),
};

export const createNoteSchema = {
  [Segments.BODY]: Joi.object({
    ...noteFields,
    title: noteFields.title.required(),
  }).required(),
};

export const updateNoteSchema = {
  ...noteIdSchema,
  [Segments.BODY]: Joi.object(noteFields).min(1).required(),
};
