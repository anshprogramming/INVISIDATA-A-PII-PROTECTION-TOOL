# Team Task Manager

A full-stack web app for managing projects, tasks, and teams with role-based access control.

## Features
- Authentication (Signup/Login with JWT)
- Role-based access: Admin and Member
- Project & team management
- Task creation, assignment & status tracking
- Dashboard with overdue task detection
- Kanban board per project

## Tech Stack
- **Backend**: Node.js, Express, SQLite, JWT, bcrypt
- **Frontend**: Vanilla JS (single HTML file, no build step)
- **Deployment**: Railway

## Local Setup

```bash
npm install
node index.js
```

Open http://localhost:3000

**Default credentials:**
- Admin: `admin@demo.com` / `admin123`
- Member: `bob@demo.com` / `member123`

## API Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| POST | /auth/login | None | Login |
| POST | /auth/signup | None | Register |
| GET | /users | Admin | List users |
| POST | /users | Admin | Add user |
| DELETE | /users/:id | Admin | Remove user |
| GET | /projects | JWT | List projects |
| POST | /projects | Admin | Create project |
| DELETE | /projects/:id | Admin | Delete project |
| GET | /tasks | JWT | List tasks |
| POST | /tasks | Admin | Create task |
| PATCH | /tasks/:id | JWT | Update task |
| DELETE | /tasks/:id | Admin | Delete task |

