# Current Database Schema

## Engine and file

- SQLite 3 through `better-sqlite3`
- Local file: `server/elite-center.sqlite`
- Render target: `/var/data/elite-center.sqlite`
- WAL mode with full synchronous writes

The database is a key/value wrapper:

```sql
CREATE TABLE app_data (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

The `value` column contains serialized JSON documents. This is not a relational schema.

## Stored keys

The implementation and migrated local database expose these keys:

| Key | Shape | Purpose |
|---|---|---|
| `catalog` | object | Grades, subjects, news, digital-course legacy data, settings |
| `requests` | array | Student registration requests |
| `subscriptions` | object with `codes` | Institute access codes and subscriptions |
| `newsReactions` | object with `reactions` | News reaction users |
| `community` | object | Posts, announcements, notifications, reports, bookmarks, marks, imports |
| `studentProfiles` | object with `profiles` | Editable student profile fields |
| `studentSessions` | object with `sessions` | Persisted student sessions |

Additional runtime keys used by source code include attendance, rewards, teacher profiles, Firebase links, and notification devices.

## Local entity counts

Read-only inspection produced these counts:

- Catalog: 6 grades, 1 news item, 3 legacy digital courses
- Registration requests: 1
- Subscriptions: 2
- Community posts: 0
- Announcements: 2
- Notifications: 5
- Reports: 0
- Bookmarks: 0
- Marks: 1
- Imports: 1

These counts are local repository data and must not be treated as production totals.

## Community document relationships

The `community` JSON document contains these implicit relationships:

- Post -> subscription via `subscriptionId`
- Post -> author object
- Post -> likes array of owner IDs
- Post -> comments array
- Comment -> subscription and author object
- Bookmark -> subscription ID + post ID
- Report -> subscription ID + post ID
- Mark -> subscription ID
- Notification -> subscription ID
- Announcement -> notification reference ID

There are no database foreign keys or uniqueness constraints on these JSON relationships.

## Migration constraints

- Preserve all existing JSON field names where practical
- Add D1 primary keys and foreign keys where relationships are established
- Verify one-to-many and report uniqueness at the application and database layers
- Define UTC timestamp handling consistently
- Add indexes for subscriptions, post visibility, marks, notifications, and reports
- Export and compare data before cutover
- Preserve the original SQLite database until verified rollback
- Student profile photo files are stored outside `app_data` under `student-photos/`; their metadata and objects require separate export, digest verification, R2 import, and rollback handling

