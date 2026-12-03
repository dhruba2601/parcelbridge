import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

export const apiRateLimiter = rateLimit({
  windowMs: env.rateLimitWindowMs,
  max: env.rateLimitMaxRequests,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many requests from this IP, please try again later.',
    code: 'RATE_LIMIT_EXCEEDED',
  },
});

export const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.authRateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many authentication attempts, please wait before retrying.',
    code: 'AUTH_RATE_LIMIT_EXCEEDED',
  },
});

export const registerRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.nodeEnv === 'test' ? 50 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many registration attempts, please try again later.',
    code: 'REGISTER_RATE_LIMIT_EXCEEDED',
  },
});

export const otpRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many OTP verification attempts, please wait before retrying.',
    code: 'OTP_RATE_LIMIT_EXCEEDED',
  },
});

export const publicTrackRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.nodeEnv === 'test' ? 50 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Too many tracking requests, please try again later.',
    code: 'TRACK_RATE_LIMIT_EXCEEDED',
  },
});
