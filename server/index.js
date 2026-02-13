import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';

// Prisma client generated to ../generated/prisma by prisma/schema.prisma
// Import from the generated output to avoid relying on @prisma/client path
import { PrismaClient } from '../generated/prisma/index.js';

const app = express();

// Basic in-memory rate limiter
const requestCounts = new Map(); // Stores { ip: { count: number, firstRequestTime: number } }
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_REQUESTS = 100; // 100 requests per IP per window
const prisma = new PrismaClient();

const PORT = process.env.PORT || 5000;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

app.use(cors({
  origin: CLIENT_ORIGIN,
  credentials: true,
}));
app.use(cookieParser());
app.use(express.json({ limit: '1mb' }));

// Rate limiting middleware
app.use((req, res, next) => {
  const ip = req.ip;
  const now = Date.now();

  if (!requestCounts.has(ip)) {
    requestCounts.set(ip, { count: 1, firstRequestTime: now });
    return next();
  }

  const ipData = requestCounts.get(ip);

  if (now - ipData.firstRequestTime > WINDOW_MS) {
    // Window expired, reset count and time
    ipData.count = 1;
    ipData.firstRequestTime = now;
    requestCounts.set(ip, ipData);
    return next();
  } else {
    // Within current window
    ipData.count++;
    requestCounts.set(ip, ipData);

    if (ipData.count > MAX_REQUESTS) {
      // Calculate time until reset for better user experience
      const timeRemainingMs = WINDOW_MS - (now - ipData.firstRequestTime);
      const retryAfterSeconds = Math.ceil(timeRemainingMs / 1000);

      res.set('Retry-After', retryAfterSeconds.toString());
      return res.status(429).json({ error: 'Too many requests, please try again later.', retryAfterSeconds });
    }
    return next();
  }
});

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'rxdecode-server' });
});

// Register with email & password
app.post('/auth/register', async (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    if (!name || !email || !password) {
      return res.status(400).json({ error: 'Missing fields' });
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(409).json({ error: 'Email already in use' });

    const hashedPassword = await bcrypt.hash(password, 10);
    const user = await prisma.user.create({
      data: { name, email, hashedPassword },
    });

    const sessionToken = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '7d' });
    res.cookie('session', sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.json({ user: { id: user.id, email: user.email, name: user.name, imageUrl: user.imageUrl } });
  } catch (err) {
    console.error('[auth/register] error', err);
    res.status(500).json({ error: 'Register failed' });
  }
});

// Login with email & password
app.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Missing fields' });
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.hashedPassword) return res.status(401).json({ error: 'Invalid credentials' });
    const ok = await bcrypt.compare(password, user.hashedPassword);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

    const sessionToken = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '7d' });
    res.cookie('session', sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    res.json({ user: { id: user.id, email: user.email, name: user.name, imageUrl: user.imageUrl } });
  } catch (err) {
    console.error('[auth/login] error', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// Example of reading session cookie
app.get('/me', async (req, res) => {
  try {
    const token = req.cookies?.session;
    if (!token) return res.status(401).json({ error: 'No session' });
    const payload = jwt.verify(token, JWT_SECRET);
    const userId = payload.userId;
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        imageUrl: user.imageUrl,
      },
    });
  } catch (err) {
    return res.status(401).json({ error: 'Invalid session' });
  }
});

app.post('/auth/logout', (req, res) => {
  res.clearCookie('session', { httpOnly: true, sameSite: 'lax' });
  res.json({ ok: true });
});

app.listen(PORT, () => {
  console.log(`[server] listening on http://localhost:${PORT}`);
});


