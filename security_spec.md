# Security Specification — StreamVault IPTV

## 1. Data Invariants
1. **Strict Ownership**: Every document under `/users/{userId}` and its subcollections (`playlists`, `backups`, `vaultKeys`) belongs strictly to `userId` (`ownerId == request.auth.uid == userId`). No user can read, list, create, update, or delete another user's profile, playlists, backups, or vault keys.
2. **Email Verification Gate**: All authenticated writes require `request.auth.token.email_verified == true`.
3. **Immutable Ownership & Timestamps**: `ownerId` and `createdAt` cannot be modified after creation. `createdAt` and `updatedAt` must equal `request.time`.
4. **Zero-Trust Key Whitelisting**: Every create operation enforces `hasAll` and `hasOnly`, and every update operation enforces `affectedKeys().hasOnly(...)` alongside full entity validation.
5. **Path Hardening**: All path IDs (`userId`, `playlistId`, `backupId`, `keyId`) must match `^[a-zA-Z0-9_\-]+$` and stay within 128 characters.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read/write to `/users/uid1`.
2. Cross-user read on `/users/victimUid/vaultKeys/key1` by `attackerUid`.
3. Cross-user list on `/users/victimUid/playlists` by `attackerUid`.
4. Unverified email (`email_verified: false`) attempting `create` on `/users/uid1/playlists/pl1`.
5. Spoofed `ownerId` (`ownerId: "victimUid"`) inside `/users/attackerUid/playlists/pl1`.
6. Shadow field injection (`isAdmin: true`) on `UserProfile` create.
7. Shadow field update (`ownerId` change) on `PlaylistSource` update.
8. Fake client timestamp (`createdAt: "2020-01-01T00:00:00Z"`) bypassing `request.time`.
9.Oversized string (`name` > 120 chars or `cipherPayload` > 400000 chars) attempting resource exhaustion.
10. Invalid `sourceType` enum (`"torrent"`) on `PlaylistSource`.
11. Malformed path ID (`"../../etc/passwd"` or 200-char ID) on `backupId`.
12. Modifying immutable `CloudBackup` payload after creation (backups are append-only / deletable, never silently mutated).
