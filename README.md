# PrivateHire Cars — Setup & Run Guide

PrivateHire Cars is a private hire minicab and chauffeur booking application built with a **Node.js / Express** backend, **PostgreSQL** (with automatic **pg-mem** in-memory fallback when no local database is running), and a responsive **HTML / CSS / JS + Vite** frontend.

---

## 1. Prerequisites

- **Node.js `>= 18`** (recommended: **Node.js 20 LTS**) and **npm**
- **Git**
- **Optional:** **PostgreSQL 16+** or **Docker Desktop** (not required — if PostgreSQL is not running locally, the backend automatically falls back to `pg-mem` with sample data so you can run and test immediately)

---

## 2. Quick Start for Teammates (Clone, Install & Run)

Follow these exact steps after downloading the project from GitHub:

### Step 1: Clone the repository
```bash
git clone https://github.com/longlong2606/PrivateHire_Cars.git
cd PrivateHire_Cars
```

### Step 2: Install dependencies for BOTH `backend` and `frontend`
> **Important:** You must run `npm install` in both `backend` and `frontend`, then return to the project root folder before launching the app.

```bash
# 1. Install Backend dependencies
cd backend
npm install

# 2. Install Frontend dependencies
cd ../frontend
npm install

# 3. Return to the project root directory (PrivateHire_Cars)
cd ..
```

*(Shortcut: from the root `PrivateHire_Cars` folder, you can also run `npm run install:all` to install root, backend, and frontend dependencies in one command.)*

### Step 3: Start the application with `run-all.bat`
1. Make sure you are in the **project root folder** (`PrivateHire_Cars`).
2. **Double-click `run-all.bat`** in File Explorer, or run it from a terminal in the root folder:
   - **CMD:** `run-all.bat`
   - **PowerShell:** `.\run-all.bat`

The script automatically frees ports `5000` and `5173` if they are in use and opens two terminal windows:
- **Frontend Web App (Vite):** [http://localhost:5173](http://localhost:5173)
- **Backend REST API (Express):** [http://localhost:5000/api](http://localhost:5000/api)

---

## 3. Environment Configuration (Optional)

Copy `backend/.env.example` to `backend/.env` if you want to customize database or email settings:

```bash
# Windows (CMD / PowerShell)
copy backend\.env.example backend\.env

# macOS / Linux
cp backend/.env.example backend/.env
```

Key variables in `backend/.env`:

| Variable | Description | Default / Notes |
| :--- | :--- | :--- |
| `PORT` | Backend API server port | `5000` |
| `APP_TIMEZONE` | Scheduling timezone | `Asia/Ho_Chi_Minh` |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Local PostgreSQL connection settings | `localhost`, `5432`, `scrum_db`, `postgres` |
| `DATABASE_URL` | Hosted PostgreSQL connection string (Render, Neon, Supabase, etc.) | Optional |
| `CLIENT_ORIGIN` | Allowed CORS origin for the frontend dev server | `http://localhost:5173` |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Gmail SMTP settings for real emails (requires a 16-character **App Password**) | Leave blank to log email previews to the console |

> **Note:** Never commit real passwords or secret tokens to a public repository. If `backend/.env` is omitted and no PostgreSQL server is running on `localhost:5432`, the app still starts normally using `pg-mem`.

---

## 4. Alternative Ways to Run

### Option A: Run via npm scripts (cross-platform)
- **Development mode (Frontend Vite + Backend Nodemon):**
  ```bash
  npm run dev
  ```
  Access the Web UI at [http://localhost:5173](http://localhost:5173) and API at [http://localhost:5000/api](http://localhost:5000/api).

- **Single server mode (Express serves both Frontend & API):**
  ```bash
  npm start
  ```
  Access both Web UI and API at [http://localhost:5000](http://localhost:5000).

### Option B: Run via Docker Compose
- **App container only (loads `backend/.env` if present):**
  ```bash
  docker compose up -d --build
  ```
- **App container + local PostgreSQL 16 container:**
  ```bash
  docker compose --profile local-db up -d --build
  ```
- **Stop containers:**
  ```bash
  docker compose down
  ```
Once running, open [http://localhost:5000](http://localhost:5000).

---

## 5. Key Application URLs

When running with `npm start` or Docker, replace `http://localhost:5173` with `http://localhost:5000`:

| Feature | Path |
| :--- | :--- |
| Home / Landing Page | `/index.html` or `/home.html` |
| Customer Registration | `/register.html` |
| Sign In | `/login.html` |
| Book a Journey | `/booking.html` |
| My Bookings & VAT Receipts | `/my-bookings.html` |
| Loyalty Offers & Vouchers | `/offers.html` |
| Notifications | `/notifications.html` |
| Customer Enquiries & Support | `/enquiries.html` |
| Customer Profile | `/profile.html` |
| Staff / Admin Dispatch Portal | `/staff.html` |
| Backend & DB Health Checks | `/api/health` and `/api/health/db` |

---

## 6. Automated Tests & Database Utilities

- **Run backend automated tests:**
  ```bash
  npm test --prefix backend
  ```
- **Inspect current database records:**
  ```bash
  npm run db:check
  ```
  *(Or double-click **`check-database.bat`** on Windows.)*
- **Reset/clean database records for fresh testing:**
  ```bash
  npm run db:clean
  ```
  *(Or double-click **`clean-database.bat`** on Windows.)*

---

## 7. Troubleshooting

- **`EADDRINUSE` on port `5000` or `5173`:** An older Node.js process is still running in the background. Close the old terminal window or run `run-all.bat` again to terminate conflicting processes automatically.
- **PostgreSQL connection not found:** Verify `DATABASE_URL` or `DB_HOST` / `DB_PORT` / `DB_NAME` / `DB_USER` / `DB_PASSWORD` in `backend/.env`. If you do not need an external database, simply leave PostgreSQL off and let the app use `pg-mem`.
- **Gmail SMTP authentication fails:** Gmail requires a **16-character App Password** (with 2-Step Verification enabled) in `SMTP_PASS`, not your regular Gmail password. If SMTP is left blank, email previews are logged to the backend console instead.
