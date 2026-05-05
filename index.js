const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'devsecret123';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// DB SETUP
const db = new sqlite3.Database('./data.db');
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    role TEXT DEFAULT 'member'
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    created_by INTEGER
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER,
    user_id INTEGER,
    UNIQUE(project_id, user_id)
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    title TEXT NOT NULL,
    description TEXT,
    status TEXT DEFAULT 'todo',
    assignee_id INTEGER,
    due_date TEXT,
    created_by INTEGER,
    FOREIGN KEY(project_id) REFERENCES projects(id)
  )`);

  // Seed admin
  db.get('SELECT id FROM users WHERE email = ?', ['admin@demo.com'], (err, row) => {
    if (!row) {
      const hash = bcrypt.hashSync('admin123', 10);
      db.run('INSERT INTO users (name, email, password, role) VALUES (?,?,?,?)',
        ['Alice Admin', 'admin@demo.com', hash, 'admin'], function() {
          // Seed member
          const hash2 = bcrypt.hashSync('member123', 10);
          db.run('INSERT INTO users (name, email, password, role) VALUES (?,?,?,?)',
            ['Bob Member', 'bob@demo.com', hash2, 'member']);
          // Seed project
          db.run('INSERT INTO projects (name, description, created_by) VALUES (?,?,?)',
            ['Website Redesign', 'Redesign the company website', 1], function() {
              const pid = this.lastID;
              db.run('INSERT INTO project_members (project_id, user_id) VALUES (?,?)', [pid, 1]);
              db.run('INSERT INTO project_members (project_id, user_id) VALUES (?,?)', [pid, 2]);
              db.run('INSERT INTO tasks (project_id, title, description, status, assignee_id, due_date, created_by) VALUES (?,?,?,?,?,?,?)',
                [pid, 'Design wireframes', 'Low-fi wireframes', 'done', 2, '2026-05-01', 1]);
              db.run('INSERT INTO tasks (project_id, title, description, status, assignee_id, due_date, created_by) VALUES (?,?,?,?,?,?,?)',
                [pid, 'Build homepage', 'HTML/CSS homepage', 'inprogress', 2, '2026-06-10', 1]);
              db.run('INSERT INTO tasks (project_id, title, description, status, assignee_id, due_date, created_by) VALUES (?,?,?,?,?,?,?)',
                [pid, 'SEO setup', 'Meta tags and sitemap', 'todo', 2, '2026-06-20', 1]);
            });
        });
    }
  });
});

// AUTH MIDDLEWARE
function auth(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error: 'Invalid token' }); }
}
function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

// AUTH
app.post('/auth/signup', (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'Missing fields' });
  const hash = bcrypt.hashSync(password, 10);
  db.run('INSERT INTO users (name, email, password) VALUES (?,?,?)', [name, email, hash], function(err) {
    if (err) return res.status(400).json({ error: 'Email already exists' });
    const token = jwt.sign({ id: this.lastID, email, role: 'member' }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: this.lastID, name, email, role: 'member' } });
  });
});

app.post('/auth/login', (req, res) => {
  const { email, password } = req.body;
  db.get('SELECT * FROM users WHERE email = ?', [email], (err, user) => {
    if (!user || !bcrypt.compareSync(password, user.password))
      return res.status(401).json({ error: 'Invalid credentials' });
    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
  });
});

// USERS
app.get('/users', auth, adminOnly, (req, res) => {
  db.all('SELECT id, name, email, role FROM users', [], (err, rows) => res.json(rows));
});
app.post('/users', auth, adminOnly, (req, res) => {
  const { name, email, password, role } = req.body;
  const hash = bcrypt.hashSync(password, 10);
  db.run('INSERT INTO users (name, email, password, role) VALUES (?,?,?,?)',
    [name, email, hash, role || 'member'], function(err) {
      if (err) return res.status(400).json({ error: 'Email exists' });
      res.json({ id: this.lastID, name, email, role: role || 'member' });
    });
});
app.delete('/users/:id', auth, adminOnly, (req, res) => {
  db.run('DELETE FROM users WHERE id = ?', [req.params.id], () => res.json({ ok: true }));
});

// PROJECTS
app.get('/projects', auth, (req, res) => {
  const q = req.user.role === 'admin'
    ? 'SELECT * FROM projects'
    : 'SELECT p.* FROM projects p JOIN project_members pm ON p.id=pm.project_id WHERE pm.user_id=?';
  db.all(q, req.user.role === 'admin' ? [] : [req.user.id], (err, rows) => res.json(rows));
});
app.post('/projects', auth, adminOnly, (req, res) => {
  const { name, description } = req.body;
  db.run('INSERT INTO projects (name, description, created_by) VALUES (?,?,?)',
    [name, description, req.user.id], function(err) {
      db.run('INSERT OR IGNORE INTO project_members (project_id, user_id) VALUES (?,?)', [this.lastID, req.user.id]);
      res.json({ id: this.lastID, name, description });
    });
});
app.post('/projects/:id/members', auth, adminOnly, (req, res) => {
  db.run('INSERT OR IGNORE INTO project_members (project_id, user_id) VALUES (?,?)',
    [req.params.id, req.body.user_id], () => res.json({ ok: true }));
});
app.delete('/projects/:id', auth, adminOnly, (req, res) => {
  db.run('DELETE FROM projects WHERE id = ?', [req.params.id]);
  db.run('DELETE FROM tasks WHERE project_id = ?', [req.params.id]);
  res.json({ ok: true });
});

// TASKS
app.get('/tasks', auth, (req, res) => {
  const q = req.user.role === 'admin' ? 'SELECT * FROM tasks' : 'SELECT * FROM tasks WHERE assignee_id = ?';
  db.all(q, req.user.role === 'admin' ? [] : [req.user.id], (err, rows) => res.json(rows));
});
app.get('/projects/:id/tasks', auth, (req, res) => {
  db.all('SELECT * FROM tasks WHERE project_id = ?', [req.params.id], (err, rows) => res.json(rows));
});
app.post('/tasks', auth, adminOnly, (req, res) => {
  const { project_id, title, description, assignee_id, due_date } = req.body;
  db.run('INSERT INTO tasks (project_id, title, description, assignee_id, due_date, created_by) VALUES (?,?,?,?,?,?)',
    [project_id, title, description, assignee_id, due_date, req.user.id], function(err) {
      res.json({ id: this.lastID, project_id, title, status: 'todo', assignee_id, due_date });
    });
});
app.patch('/tasks/:id', auth, (req, res) => {
  const { status, assignee_id, due_date, title } = req.body;
  const checkQ = req.user.role === 'admin'
    ? 'SELECT id FROM tasks WHERE id = ?'
    : 'SELECT id FROM tasks WHERE id = ? AND assignee_id = ?';
  const params = req.user.role === 'admin' ? [req.params.id] : [req.params.id, req.user.id];
  db.get(checkQ, params, (err, row) => {
    if (!row) return res.status(403).json({ error: 'Not allowed' });
    const updates = []; const vals = [];
    if (status) { updates.push('status=?'); vals.push(status); }
    if (assignee_id && req.user.role === 'admin') { updates.push('assignee_id=?'); vals.push(assignee_id); }
    if (due_date && req.user.role === 'admin') { updates.push('due_date=?'); vals.push(due_date); }
    if (title && req.user.role === 'admin') { updates.push('title=?'); vals.push(title); }
    if (!updates.length) return res.json({ ok: true });
    db.run(`UPDATE tasks SET ${updates.join(',')} WHERE id=?`, [...vals, req.params.id], () => res.json({ ok: true }));
  });
});
app.delete('/tasks/:id', auth, adminOnly, (req, res) => {
  db.run('DELETE FROM tasks WHERE id = ?', [req.params.id], () => res.json({ ok: true }));
});

app.get('/health', (req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

// Serve frontend for all other routes
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
