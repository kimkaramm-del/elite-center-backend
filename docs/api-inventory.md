# API Inventory

## Public routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Health status |
| GET | `/api/catalog` | Public catalog |
| GET | `/api/news` | Public news |
| POST | `/api/news/:id/reaction` | React to news |
| POST | `/api/notifications/device` | Register notification installation |
| GET/PUT | `/api/profile` | Student profile |
| POST | `/api/auth/google/student` | Google student login |
| POST | `/api/auth/google/teacher` | Google teacher login |
| GET | `/api/session` | Restore session |
| POST | `/api/logout` | Revoke session |
| POST | `/api/verify-code` | Institute code login |
| POST | `/api/requests` | Submit registration request |
| GET | `/api/my-requests` | User registration requests |
| GET | `/api/requests/:id` | Registration request status |

## Student and community routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/community/posts` | Paginated visible posts |
| GET | `/api/community/mine` | Visible posts owned by current account |
| POST | `/api/community/posts` | Create post |
| DELETE | `/api/community/posts/:id` | Delete owned post |
| POST | `/api/community/posts/:id/reaction` | Toggle reaction |
| POST | `/api/community/posts/:id/comments` | Add comment |
| POST | `/api/community/posts/:id/bookmark` | Toggle bookmark |
| POST | `/api/community/posts/:id/report` | Report post |
| GET | `/api/community/saved` | Saved posts |
| GET | `/api/announcements` | Active announcements |
| GET | `/api/notifications` | User notifications |
| POST | `/api/notifications/read-section` | Mark section read |
| POST | `/api/notifications/:id/read` | Mark notification read |
| GET | `/api/marks` | Student marks |

## Teacher routes

The API includes teacher learning-content, profile, attendance, schedule, guidance, and assignments paths under `/api/teacher/*`, plus teacher notification and community access.

## Admin and staff routes

The dashboard uses `/api/admin/*` routes for:

- Login and session
- Dashboard data
- Catalog and settings
- Registration requests
- Subscriptions
- Teacher profiles
- Attendance
- Marks and XLSX imports
- Announcements
- Community reports and post moderation
- Rewards and schedule
- Audit and staff management

Staff routes include `/api/staff/login`, `/api/staff/logout`, and role-filtered staff operations.

## Authentication model

- Admin: in-memory token session plus secure cookie
- Student: signed opaque bearer/cookie session stored in JSON
- Teacher: Firebase Google identity linked to a teacher profile
- Staff: bearer token session with role restrictions

The server does not have a shared database-backed session table today. Sessions live in memory and legacy JSON.

## Community visibility behavior

The feed endpoint filters posts where `post.hiddenAt == null`. It does not filter posts by grade or subscription. It excludes deleted/hidden posts and reports are separate moderation records.

Existing tests pass for student create/list/mine/delete and client response behavior, but no test proves a three-account live sequence across account switching.

