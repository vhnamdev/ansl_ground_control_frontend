# ANSL Ground Control: web frontend

The web app of ANSL Ground Control (Next.js + React + TypeScript). It talks to the Go backend (`ansl_ground_control_backend`) through ConnectRPC with a typed client generated from the backend's `proto/` contracts.

- **Generated TypeScript client** in [`src/gen/`](src/gen) (`protoc-gen-es` v2). No hand-written types or fetch calls.
- **Per-RPC reference** (permissions, error codes): `docs/API.md` in the backend repository.

## 1. Running it

```bash
npm ci
npm run dev          # http://localhost:3000
```

Backend for development (from the backend repository):

| Mode | Command | Auth |
|---|---|---|
| Fast, no Keycloak | `make infra && make run-backend-devauth` + `make run-sim` | `Authorization: Bearer dev:<user>` |
| Production-like | `make up` | Real Keycloak tokens |

The API is at `http://localhost:8080`. The backend allows CORS from `http://localhost:3000` (`ORGCS_CORS_ALLOWED_ORIGINS` on the backend side).

Frontend settings go in `.env.local`, based on [`.env.example`](.env.example): map style or raster tiles (`NEXT_PUBLIC_MAP_STYLE_URL`, `NEXT_PUBLIC_MAP_TILE_URL`, `NEXT_PUBLIC_MAP_ATTRIBUTION`, satellite source), API URL and OIDC authority.

Checks: `npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm test` (Playwright, Chrome; set `CHROME_PATH` if needed), `npm run build`.

## 2. Sign-in (Keycloak OIDC + PKCE)

| Setting | Dev value |
|---|---|
| Authority | `http://localhost:8180/realms/orgcs` |
| Client ID | `orgcs-web` (public client, PKCE S256) |
| Redirect URI | `http://localhost:3000/*` |
| Users | `admin`, `member1`, `member2`, `viewer1`, password `dev-password` |

After sign-in the app calls `IdentityService.GetMe` for `roles`, `groups` and **`permissions`**, and uses the permissions to show or hide features. The server checks every permission again.

"Forgot password?" on the sign-in dialog sends a request to the admin (`RequestPasswordReset`); after approval Keycloak emails a reset link.

## 3. API client

`src/lib/backend/` builds one Connect transport (binary protobuf, which is lighter than JSON for telemetry) with an auth interceptor that adds the bearer token, and one client per service: identity, fleet, telemetry, mission, control, media, audit, alerts, users. API calls happen in **client components** only; nothing real-time goes through SSR.

## 4. Live streams

Four server streams. Each sends a **full snapshot first**, then changes, so after a disconnect the app just reopens the stream without reloading.

| Stream | Used for |
|---|---|
| `FleetService.WatchFleet` | Robot list, connectivity `ONLINE/STALE/OFFLINE/NEVER_SEEN`, capabilities |
| `TelemetryService.WatchTelemetry` | Position, heading, speed, battery, mode, mission progress, tuning parameters (`maxRateHz` default 10, max 50) and `FreshnessChange` |
| `ControlService.WatchControl` | Lease changes, command results, setpoints refused by the edge |
| `AlertService.WatchAlerts` | Alerts opened/acknowledged/cleared |

Streams reconnect with exponential backoff and jitter (0.5 s → 10 s). The server **never queues old data**: a slow browser only gets the latest value per robot, and a client that falls too far behind is dropped with `unavailable` and simply reconnects.

## 5. Screens

| Screen | Main APIs |
|---|---|
| **Overview / operations map** | `WatchFleet`, `WatchTelemetry`, `WatchAlerts`; satellite or vector basemap, one color per robot, driven path over the planned route, numbered waypoint pins, robot cards and camera on the full-screen map |
| **Robot panel** | `WatchTelemetry` (selected robot), `ListCameras` + `OpenCameraSession`, `WatchControl`, mode bar (`SetOperatingMode`), ownership and sharing |
| **Missions** | Place waypoints → **Upload** (create/update, validate, publish, upload in one step) → optional speed/turn-gain tuning while disarmed → **Start mission** (takes control, switches to Mission mode, starts). Import/export QGC plans |
| **Replay** | `GetStateHistory` for the selected robot over the last 15 minutes; isolated historical map and telemetry, Play/Pause, seek and 0.5×–4× playback; changing robot aborts the previous request |
| **Robots** | `ListRobots`, `GetRobot`, `RegisterRobot`, `UpdateRobot`, `ShareRobot`, `TransferRobot`, `SetRobotEnabled` |
| **Users** (admin) | `ListUsers`, `CreateUser`, `DeleteUser`, `ResetPassword`, password reset requests |
| **Alerts & audit** | `ListAlerts`, `AcknowledgeAlert`, `ListAuditEntries` (`audit.view`), `ListCommands`, `ListRobotEvents` |

### Teleoperation (the safety-critical path)

```text
AcquireLease(robotId)              → lease.leaseId, lease.renewIntervalMs
  ├─ RenewLease every renewIntervalMs     // FAILED_PRECONDITION → control lost, disable the controls
  ├─ IssueCommand{arm, confirmed:true}    // confirmation dialog first
  ├─ IssueCommand{setMode:{mode:"MANUAL"}, confirmed:true}
  ├─ while a direction is held: SendSetpoint every 100 ms (10 Hz)
  │     setpoint.frame = capability.frame (FRAME_BODY_FLU), values ≤ capability.limits
  ├─ release / blur / hidden tab / pointer cancel / gamepad lost → STOP SENDING at once
  │     (the edge watchdog holds the robot after ~500 ms, no command needed)
  └─ ReleaseLease when leaving the screen
```

- **`SendSetpoint` is never retried.** An error is ignored; the next packet replaces it.
- **STOP** = `IssueCommand{stopMotion:{}}`: no lease, no confirmation, always visible with `control.stop`. The UI says it is a network STOP, **not a physical E-stop**.
- Hazardous commands (`arm`, `takeoff`, `missionStart`, `setMode`, `returnHome`, `setOperatingMode`, `setParameter`) need `confirmed: true`, otherwise the server answers `COMMAND_STATUS_DENIED`.
- `ACCEPTED` (the edge received it) and `APPLIED` (the effect was observed) are shown differently.
- `state.control.watchdogTripped = true` means the edge just ended the control session; the UI warns about it.
- Every user action gets a request id that is reused on retry, so a network retry never sends a command twice.

### Missions

- `MissionRecord.status`: `DRAFT` → `VALIDATED` → `PUBLISHED`, the state **on the server**.
- `MissionUpload.status`: `PENDING` → `ACKNOWLEDGED` (stored on the robot, checksum matches) → `ACTIVE` → `COMPLETED / ABORTED / FAILED`, the state **on the robot**. The two are never mixed.
- `ValidationIssue.itemIndex` highlights the faulty waypoint on the map (`-1` is a mission-level issue).
- Mission start: `IssueCommand{missionStart:{missionId, version, checksum}}` with the checksum from `MissionVersion.mission.checksum`.

Mission progress reads `snapshots[robotId].state.mission` directly. Only robot-reported `COMPLETED` renders 100%; `FAILED` and `ABORTED` keep their own status and last reported progress. Pause/Resume/Abort require a supported capability, DRIVE permission, an owned lease and fresh connected telemetry. Confirmation checks authority again; an acknowledgement never substitutes for a telemetry state transition.

### Cameras (LiveKit)

`OpenCameraSession` returns a subscribe-only token for exactly one camera (10-minute expiry). The player tracks real frames to tell LIVE from FROZEN and renews the session before the token expires. Simulated test patterns are never shown as live video.

## 6. UI rules

1. **Freshness**: always show `FRESH / STALE / OFFLINE` and `ageMs`. Stale or offline data never looks live.
2. **Simulated data** (`DATA_QUALITY_SIMULATED`, `identity.simulated`): a clear SIM tag.
3. **`positionValid = false`**: no marker drawn as a real position; the map keeps its view.
4. **Capabilities drive the UI**: only show controls listed in `robot.capabilities` (`controls[].kind`, `cameras`, `modes`, `missions.itemKinds`). Nothing hard-coded per vehicle type.
5. **Permissions drive the UI**: `GetMe().permissions` (`control.lease`, `control.command`, `control.stop`, `mission.edit`, `mission.upload`, `fleet.maintain`, `user.manage`, `audit.view`, `alert.ack`...). The `admin` has **no** teleop.
6. **Per-vehicle panels**: `state.vehicle.case` is `"ugv" | "usv" | "uav"`.
7. **Heading** is in degrees clockwise from true north. Body velocity is FLU (x forward, y left).

## 7. Error codes

| Code | Meaning | What the UI does |
|---|---|---|
| `unauthenticated` | Missing or expired token | Refresh the token, otherwise sign in again |
| `permission_denied` | Not allowed | Hide or disable the feature |
| `not_found` | Missing **or not visible to you** (deliberately the same) | "Not found" |
| `failed_precondition` | Wrong state (lease held by someone else, robot offline, invalid mission...) | Show the `message` |
| `aborted` | Revision conflict | Reload the mission and try again |
| `invalid_argument` | Bad input (setpoint out of range...) | Show it on the form |
| `unavailable` | Robot link lost or the stream fell behind | Retry or reconnect |

## 8. When the contracts change

The client in `src/gen/` is generated from the backend's `proto/` (`make proto-ts` in the backend repository, which needs `@bufbuild/protoc-gen-es`). Never edit `src/gen/` by hand.

## 9. Layout

```text
src/
├── app/                    # Next.js app router entry, global styles (light/dark tokens)
├── gen/                    # DO NOT EDIT: generated from proto
├── lib/                    # stores (zustand), i18n (English/한국어), map helpers, robot colors
│   └── backend/            # API client, auth, streams, teleop session
└── components/
    ├── operations-map.tsx  # MapLibre map: markers, routes, pins, layers, full-screen mode
    ├── mission-planner.tsx # waypoint editing
    └── backend/            # panels backed by the API: missions, control, mode bar, camera,
                            # parameters, ownership, users, connection
tests/                      # Playwright end-to-end tests against a stubbed backend
```

## 10. Using the app

- **Sign in** from the dialog: Keycloak (OIDC PKCE), or development auth against `make run-backend-devauth`. A backend in OIDC mode rejects dev tokens; the app never fakes permissions.
- **Theme**: follows the OS until you pick light or dark (sun/moon button or Settings → Theme). **Language**: English or 한국어. Theme, language and the waypoint draft are kept in the browser.
- **Map**: selecting a robot flies to its first valid GPS fix and follows it. **Follow selected robot** toggles following; dragging or zooming pauses it; **Center selected robot** recenters and resumes. Waypoint editing pauses following. Invalid GPS keeps the current view. Stale markers are dimmed. **Expand map** fills the window with robot cards and the selected robot's camera on top of the map.
- **Basemaps**: the self-hosted style (`NEXT_PUBLIC_MAP_STYLE_URL`) is preferred; raster XYZ tiles and a satellite layer can be configured. Public tile servers are best effort only, see the [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
- **Missions**: turn on **Add waypoints**, click to add, **drag the numbered markers** to move them (arrow keys work on a focused marker), then **Upload** and **Start mission**.
- **Keyboard teleop**: acquire control first, then explicitly enable keyboard control in the focused panel. W/S move, A/D turn, Space sends network STOP. Release, focus loss, hidden tab, Escape and unmount stop input. Typing elsewhere never drives the robot. The runtime owns the lease; mounting a panel never releases it.
- **Teleop**: direction buttons are dead-man controls: hold to send fresh setpoints at 10 Hz; release, blur, a hidden tab, pointer cancel or a lost gamepad stops sending.

Current frontend verification and remaining integration work: [FRONTEND_STATUS.md](FRONTEND_STATUS.md).

## 11. Stream authentication and telemetry history

Protected requests never open without credentials. OIDC access tokens are checked before use; silent renewal is shared across concurrent callers and its result is validated. A stream can retry authentication once; repeated unauthenticated or permission-denied results stop reconnecting. The server closes streams at JWT expiry. Reconnection refreshes the principal and fleet; commands/setpoints are not replayed.

History and Replay preserve battery availability, data quality and SIM provenance. Available 0% is valid; unknown/missing/nonfinite samples show N/A and chart gaps. Charts use real timestamps. Older/aborted loads cannot overwrite a newer history window, and analytics refresh does not replace the live trail. An older backend with no metadata yields unknown values until backend rollout/migration. See [FRONTEND_STATUS.md](FRONTEND_STATUS.md) for actual software checks and integration limits.

## 12. Robot capabilities (Phase D)

Select a robot and open **Capabilities** in the telemetry panel to inspect its declaration: identity/adapter/protocol, commands, velocity limits/frame/watchdog, allowed modes, mission support, telemetry, sensors and cameras. Unknown, observation-only and invalid contracts have distinct labels. A listed capability does not grant permission or override leases, live safety checks or RC precedence. Controls and confirmations resolve the latest declaration; a changed velocity declaration stops the teleop send loop. See [ROBOT_CONTRACT.md](../docs/ROBOT_CONTRACT.md) and [FRONTEND_STATUS.md](FRONTEND_STATUS.md).

## 13. Modular configuration (Phase E)

Select a backend robot and open **Configuration**. The owner can include/edit telemetry, mission-default and camera modules, validate and confirm a new backend revision. Viewers can inspect saved data. Conflicts preserve the draft; reload and restore require explicit decisions. Restore appends a new revision and revalidates current capabilities.

Import/export uses schema 1 JSON for the selected robot, limited to 64 KiB. Import changes only the draft; it never saves or sends commands automatically. Saved settings now update GCS preferences: selected telemetry request rate/history, camera choice/overlay default, and defaults for new mission drafts/points. Existing mission drafts and the control lease remain unchanged. No NUC, PX4 or ROS2 setting is changed. An older backend without the new RPCs shows management unavailable. Older backend instances require the separate migration/rollout. The local Fleet API was activated on 2026-11-25; see [activation evidence](../docs/reports/2026-11-25-configuration-api-activation.md). See [MODULAR_CONFIGURATION.md](../docs/MODULAR_CONFIGURATION.md) and [FRONTEND_STATUS.md](FRONTEND_STATUS.md).

GCS preference integration details and fresh checks: [E completion report](../docs/reports/2026-11-25-phase-e-gcs-consumers.md). Other sessions load preferences on selection or explicit reload; no automatic mission publish/upload/start occurs.

## 14. Robot setup wizard (Phase G)

In backend mode, **Robots → Add robot** guides registration → Edge provisioning handoff → live-data/capability checks → GCS preferences. For an existing robot, open **Connection settings → Open setup wizard**. The existing enrollment runbook provisions credentials outside the browser; an already connected NUC needs no reinstall or key rotation.

Registration alone does not imply ONLINE. Finish requires an enabled online robot with fresh known-quality telemetry and valid capabilities; GPS may remain off and is shown separately. Viewer accounts can inspect setup; registration and preference writes retain backend permission checks. No control command, key rotation or NUC installation is performed by the wizard. See [workflow and limits](../docs/ROBOT_SETUP_WIZARD.md).

## 15. Keyboard, gamepad and RC priority (Phase H)

Keyboard and standard Gamepad API controllers share one remote-input session with on-screen buttons. Explicitly enable the chosen input; for gamepad, first center the left stick with LB released, then hold LB to drive forward/back/turn. Releasing LB stops input. Output respects conservative limits and current capabilities, with no mapped arm/mode buttons. Interruption requires deliberate re-enabling. A robot without BODY_FLU velocity capability shows an unavailable explanation.

Current frontend RC gates block local/RC MANUAL and stale RC data. An isolated regression found a missing velocity case in the independent Edge RC guard. The user-authorized source fix now rejects it; this fix is NOT_DEPLOYED on the NUC, and physical RC precedence remains unvalidated. See [manual-control contract and limits](../docs/MANUAL_CONTROL.md). No physical robot commands or NUC deployment are part of these UI checks.


### Forward-only UGV velocity candidate (source only)

The new Mission V2 profile advertises `forward_only` and `min_turn_radius_m`. Keyboard W+A/W+D and pointer curves combine forward motion with steering; A/D alone, S/reverse and gamepad pivot cannot request motion outside that contract. Backend/Edge enforce these limits independently. Use fresh armed HOLD and RC Mission selection; mode/arming are explicit actions. After teleop, observed disarm is required before native mission start. The running NUC has not been updated and CA readiness was INVALID during read-only observation. See [activation and trial limits](../docs/runbooks/UGV_VELOCITY_MV2.md).


**Deployment update 2026-11-25:** Fleet/Control/UGV201 Edge now run the reviewed velocity release; the real UI shows its directional limits. Source-only/mission-only notes above are historical. Physical movement/RC/CA acceptance remains unverified and CA currently reports INVALID. [Actual activation](../docs/reports/2026-11-25-velocity-activation.md).


### Corrected modes and manual authority (2026-11-26)

The required behavior is now [MANUAL_AUTHORITY.md](../docs/MANUAL_AUTHORITY.md): web MANUAL/MISSION/AI selection does not require RC; in Manual RC on blocks keyboard/gamepad/pointer and explicit fresh RC off permits them. Mission is automatic waypoint execution, AI is separate. New declarations use `WEB_RC_EXCLUSIVE` plus typed RC-link proof; old Mission-gated/RC-selected descriptions above are historical. Normal release sends one bounded zero request, never a retried moving sample. Source verification and firmware host tests do not authorize or establish a complete firmware build/flash/vehicle trial.
