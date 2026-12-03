import { Joi, Segments } from 'celebrate';

const email = Joi.string().trim().lowercase().email().required();

export const requestResetEmailSchema = {
  [Segments.BODY]: Joi.object({ email }).required(),
};

export const resetPasswordSchema = {
  [Segments.BODY]: Joi.object({
    token: Joi.string().required(),
    password: Joi.string().min(8).required(),
  }).required(),
};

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
