import express from 'express';
import { User } from '../models/User.js';
import { authenticate, signAuthToken } from '../middleware/auth.js';
import { AppError, asyncHandler } from '../utils/errors.js';

const router = express.Router();

const formatUser = (user) => ({
  id: user._id.toString(),
  name: user.name,
  email: user.email,
  role: user.role,
  createdAt: user.createdAt,
});

// POST /api/auth/register — Public registration (passengers only)
router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const { name, email, password, role } = req.body || {};

    if (role && role !== 'passenger') {
      throw new AppError(
        'Administrator accounts cannot be created through public registration',
        403,
        'ADMIN_REGISTRATION_FORBIDDEN'
      );
    }

    if (!name || String(name).trim().length < 2) {
      throw new AppError('Full name must be at least 2 characters', 400, 'VALIDATION_ERROR');
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      throw new AppError('Please provide a valid email address', 400, 'VALIDATION_ERROR');
    }
    if (!password || String(password).length < 6) {
      throw new AppError('Password must be at least 6 characters long', 400, 'VALIDATION_ERROR');
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      throw new AppError('An account with this email already exists', 409, 'EMAIL_EXISTS');
    }

    const user = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      password: String(password),
      role: 'passenger',
    });

    const token = signAuthToken(user);

    res.status(201).json({
      success: true,
      token,
      user: formatUser(user),
    });
  })
);

// POST /api/auth/login
router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      throw new AppError('Email and password are required', 400, 'VALIDATION_ERROR');
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail }).select('+password');

    if (!user || !(await user.comparePassword(String(password)))) {
      throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
    }

    const token = signAuthToken(user);

    res.json({
      success: true,
      token,
      user: formatUser(user),
    });
  })
);

// GET /api/auth/me
router.get(
  '/me',
  authenticate,
  asyncHandler(async (req, res) => {
    res.json({
      success: true,
      user: req.user,
    });
  })
);

export default router;
