# Security Specification — SpatioCore Tech Work Tracker (Firestore)

## Core Data Invariants
1. **Default-Deny Safety Net**: Every unspecified path denies read and write access (`allow read, write: if false;`).
2. **Bootstrap Admin Protection**: Verified bootstrap admin emails (`spatiocoretech@outlook.com` and `mehtabahmed.isb@gmail.com`) MUST satisfy `email_verified == true` so an unverified Email/Password registration cannot claim admin rights.
3. **RBAC Isolation**: Admin-created `/tracker_users/{uid}` documents store `role` (`admin` | `employee`) and `active` (`bool`). Users cannot escalate their own `role` or reactivate their own account.
4. **Owner-Only 2FA Secrets & Append-Only Login Logs**: `/tracker_users/{uid}/private/security` is strictly readable, writable, and deletable only by `request.auth.uid == uid`. `/tracker_users/{uid}/login_logs/{logId}` is append-only (`create` strictly by owner with `request.time`, `update`/`delete` denied) and readable only by owner or tracker admin.
5. **Strict Session Ownership & Rolling 7-Day Active Login**: Employees and admins can only update their own `lastLoginAt`, `lastActiveAt`, `lastAuthProvider`, `authenticatorVerifiedAt`, and `sessionExpiresAt` timestamp for the rolling 7-day active login window without touching immutable fields (`uid`, `email`, `createdAt`, `role`, `active`).
6. **Public Website Protection**: `/inquiries`, `/quotes`, and `/subscriptions` allow validated public creates and restrict reads/writes to verified CMS admins. `/blog_posts` is publicly readable and editor/admin writable.
7. **Server Timestamps & Strict Keys**: Every tracker write enforces `hasAll` / `hasOnly`, strict string bounds, valid document IDs, and `request.time` for `createdAt`/`updatedAt`.
8. **Query Enforcement**: Every `allow list` rule enforces `resource.data.employeeId == request.auth.uid`, `resource.data.uid == request.auth.uid`, or `isTrackerAdmin()`.

## Red Team ("Dirty Dozen") Cases
1. Unauthenticated read on `/tracker_users/uid123` → DENIED.
2. Unverified Email/Password user claiming `email: "spatiocoretech@outlook.com"` creating admin profile → DENIED.
3. Employee updating own `tracker_users/{uid}` to set `role: "admin"` → DENIED.
4. Employee reading another employee's `/tracker_users/{otherUid}/private/security` → DENIED.
5. Admin reading another user's `/tracker_users/{otherUid}/private/security` → DENIED.
6. Employee listing `/tracker_sessions` without `employeeId == uid` filter → DENIED.
7. Employee updating a stopped `tracker_sessions/{id}` (`status == 'stopped'`) → DENIED.
8. Shadow field injection (`extraAdmin: true`) on `/tracker_users/{uid}` → DENIED.
9. Client-forged `createdAt` or `updatedAt` timestamp not equal to `request.time` → DENIED.
10. Oversized ID or string payload (`name` > 80 chars, `email` > 160 chars) → DENIED.
11. Unauthenticated read on `/inquiries` or `/quotes` → DENIED.
12. Employee modifying `/tracker_config/main` → DENIED.
