import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const DEFAULT_SECRET = process.env.JWT_SECRET || 'krikbuzz-dev-secret-change-in-prod';

export function signToken(user, secret = DEFAULT_SECRET) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role },
    secret,
    { expiresIn: '7d' }
  );
}

export function sanitizeUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
  };
}

export function signupUser(db, { email, password, name }, secret = DEFAULT_SECRET) {
  if (!email || !password || !name) {
    const err = new Error('email, password, and name are required');
    err.status = 400;
    throw err;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const trimmedName = String(name).trim();
  if (!normalizedEmail.includes('@') || String(password).length < 4 || !trimmedName) {
    const err = new Error('Invalid email, name, or password (min 4 chars)');
    err.status = 400;
    throw err;
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
  if (existing) {
    const err = new Error('Email already registered');
    err.status = 409;
    throw err;
  }

  const passwordHash = bcrypt.hashSync(String(password), 8);
  const info = db
    .prepare('INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, ?)')
    .run(normalizedEmail, passwordHash, trimmedName, 'fan');

  const user = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?').get(info.lastInsertRowid);
  const token = signToken(user, secret);
  return { token, user: sanitizeUser(user) };
}

export function loginUser(db, { email, password }, secret = DEFAULT_SECRET) {
  if (!email || !password) {
    const err = new Error('email and password are required');
    err.status = 400;
    throw err;
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);
  if (!row || !bcrypt.compareSync(String(password), row.password_hash)) {
    const err = new Error('Invalid email or password');
    err.status = 401;
    throw err;
  }

  const user = sanitizeUser(row);
  const token = signToken(user, secret);
  return { token, user };
}

export function createAuthMiddleware(secret = DEFAULT_SECRET) {
  function requireAuth(req, res, next) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Missing Bearer token' });
    }
    const token = header.slice(7).trim();
    try {
      req.user = jwt.verify(token, secret);
      return next();
    } catch {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
  }

  function requireAdmin(req, res, next) {
    if (!req.user || req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin role required' });
    }
    return next();
  }

  return { requireAuth, requireAdmin };
}
