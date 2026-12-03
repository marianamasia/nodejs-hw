import { Joi, Segments } from 'celebrate';

const email = Joi.string().trim().lowercase().email().required();

export const registerUserSchema = {
  [Segments.BODY]: Joi.object({
    email,
    password: Joi.string().min(8).required(),
  }).required(),
};

export const loginUserSchema = {
  [Segments.BODY]: Joi.object({
    email,
    password: Joi.string().required(),
  }).required(),
};
