# Frontend — hướng dẫn tích hợp backend

Thư mục này dành cho web app (Next.js + React + TypeScript theo plan §4). Backend đã chạy được và có test. Tài liệu này mô tả mọi thứ frontend cần để kết nối với backend.

- **TypeScript client đã sinh sẵn** trong [`src/gen/`](src/gen), từ `proto/` bằng `protoc-gen-es` v2. Bạn không cần tự viết type hay fetch thủ công.
- **Tham chiếu đầy đủ từng RPC** (quyền cần có, mã lỗi): [`../docs/API.md`](../docs/API.md).

## 1. Khởi tạo

```bash
npx create-next-app@latest . --ts --tailwind --app --src-dir   # giữ nguyên src/gen
npm i @connectrpc/connect@^2 @connectrpc/connect-web@^2 @bufbuild/protobuf@^2
npm i oidc-client-ts livekit-client maplibre-gl zustand @tanstack/react-query
npm i -D @bufbuild/protoc-gen-es@^2           # để chạy `make proto-ts` khi proto đổi
```

> Các phiên bản đã được kiểm chứng gọi backend thật: `@bufbuild/protobuf` 2.17, `@connectrpc/connect` 2.x.

Bật backend để phát triển (xem [README gốc](../README.md)):

| Cách | Lệnh | Auth |
|---|---|---|
| Nhanh, không cần Keycloak | `make infra && make run-backend-devauth` + `make run-sim` | `Authorization: Bearer dev:<user>` |
| Giống production | `make up` | Token thật từ Keycloak |

API ở `http://localhost:8080`. CORS đã cho phép `http://localhost:3000` (đổi qua `ORGCS_CORS_ALLOWED_ORIGINS`).

## 2. Đăng nhập (Keycloak OIDC + PKCE)

| Tham số | Giá trị dev |
|---|---|
| Authority | `http://localhost:8180/realms/orgcs` |
| Client ID | `orgcs-web` (public client, PKCE S256) |
| Redirect URI | `http://localhost:3000/*` |
| Users | `viewer`, `researcher`, `operator`, `operator2`, `maintainer`, `admin`, `outsider` — mật khẩu `dev-password` |

```ts
// src/lib/auth.ts
import { UserManager, WebStorageStateStore } from "oidc-client-ts";

export const userManager = new UserManager({
  authority: process.env.NEXT_PUBLIC_OIDC_AUTHORITY ?? "http://localhost:8180/realms/orgcs",
  client_id: "orgcs-web",
  redirect_uri: `${window.location.origin}/auth/callback`,
  post_logout_redirect_uri: window.location.origin,
  response_type: "code",
  scope: "openid profile email",
  automaticSilentRenew: true,
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
});
```

Sau khi đăng nhập, gọi `IdentityService.GetMe` để lấy `roles`, `groups` và **`permissions`**. Dùng `permissions` để ẩn hoặc hiện tính năng (xem §6). Server vẫn kiểm tra lại mọi quyền.

## 3. Tạo client

```ts
// src/lib/api.ts
import { createClient, type Interceptor } from "@connectrpc/connect";
import { createConnectTransport } from "@connectrpc/connect-web";
import { FleetService } from "@/gen/orgcs/api/v1/fleet_service_pb";
import { TelemetryService } from "@/gen/orgcs/api/v1/telemetry_service_pb";
import { MissionService } from "@/gen/orgcs/api/v1/mission_service_pb";
import { ControlService } from "@/gen/orgcs/api/v1/control_service_pb";
import { MediaService } from "@/gen/orgcs/api/v1/media_service_pb";
import { AuditService, AlertService } from "@/gen/orgcs/api/v1/audit_service_pb";
import { IdentityService } from "@/gen/orgcs/api/v1/identity_service_pb";

let getToken: () => Promise<string | undefined> = async () => undefined;
export const setTokenProvider = (fn: typeof getToken) => { getToken = fn; };

const auth: Interceptor = (next) => async (req) => {
  const token = await getToken();                 // userManager.getUser() → access_token, hoặc "dev:operator"
  if (token) req.header.set("Authorization", `Bearer ${token}`);
  return next(req);
};

const transport = createConnectTransport({
  baseUrl: process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080",
  useBinaryFormat: true,                          // protobuf nhị phân: nhẹ hơn JSON cho telemetry
  interceptors: [auth],
});

export const api = {
  identity: createClient(IdentityService, transport),
  fleet: createClient(FleetService, transport),
  telemetry: createClient(TelemetryService, transport),
  mission: createClient(MissionService, transport),
  control: createClient(ControlService, transport),
  media: createClient(MediaService, transport),
  audit: createClient(AuditService, transport),
  alerts: createClient(AlertService, transport),
};
```

Lưu ý: gọi API chỉ từ **client component**. Realtime không chạy qua SSR.

## 4. Các stream realtime

Có 4 server-stream. Mỗi stream gửi **snapshot đầy đủ trước**, sau đó gửi các thay đổi. Vì vậy khi mất kết nối, chỉ cần mở lại stream, không cần reload app (exit gate Stage 4).

| Stream | Dùng cho |
|---|---|
| `FleetService.WatchFleet` | Danh sách robot, connectivity `ONLINE/STALE/OFFLINE/NEVER_SEEN`, capability |
| `TelemetryService.WatchTelemetry` | Vị trí, heading, tốc độ, pin, mode, mission progress (`maxRateHz` mặc định 10, tối đa 50) và `FreshnessChange` |
| `ControlService.WatchControl` | Lease thay đổi, kết quả lệnh, setpoint bị edge từ chối |
| `AlertService.WatchAlerts` | Alert mở/ack/clear |

```ts
// Mẫu reconnect có backoff, dùng chung cho mọi stream
export async function watchForever<T>(
  open: (signal: AbortSignal) => AsyncIterable<T>,
  onMessage: (m: T) => void,
  signal: AbortSignal,
) {
  let backoff = 500;
  while (!signal.aborted) {
    try {
      for await (const m of open(signal)) { backoff = 500; onMessage(m); }
    } catch (e) {
      if (signal.aborted) return;
      console.warn("stream lost, reconnecting", e);
    }
    await new Promise((r) => setTimeout(r, backoff + Math.random() * 250));
    backoff = Math.min(backoff * 2, 10_000);
  }
}

// Dùng:
watchForever(
  (signal) => api.telemetry.watchTelemetry({ robotIds: [], maxRateHz: 10, includeHealth: true }, { signal }),
  (m) => {
    switch (m.update.case) {
      case "state":     store.setState(m.update.value); break;      // StateSnapshot
      case "health":    store.setHealth(m.update.value); break;
      case "freshness": store.setFreshness(m.update.value); break;  // FRESH / STALE / OFFLINE
    }
  },
  abortController.signal,
);
```

Server **không xếp hàng dữ liệu cũ**. Nếu browser chậm, server chỉ giữ bản mới nhất cho mỗi robot. Một client tụt quá xa sẽ bị ngắt với lỗi `unavailable` và chỉ cần reconnect.

## 5. Màn hình → API

| Màn hình (plan §10.1) | API chính |
|---|---|
| **Overview** | `WatchFleet`, `WatchTelemetry` (tất cả robot, 1–2 Hz), `WatchAlerts` |
| **Live Operations** | `WatchTelemetry` (robot đang chọn, 10 Hz), `ListCameras` + `OpenCameraSession`, `WatchControl`, `AcquireLease` / `RenewLease` / `SendSetpoint` / `IssueCommand` |
| **Missions** | `CreateMission`, `UpdateMission` (có `expectedRevision`), `ValidateMission` (truyền `plan` để validate trực tiếp khi đang vẽ), `PublishMission`, `UploadMission`, `ListUploads`, `ImportQgcPlan` / `ExportQgcPlan`. Start, pause, abort đi qua `ControlService.IssueCommand` |
| **Replay & Analytics** | `GetStateHistory` (server tự downsample theo `maxPoints`), `ListRobotEvents` |
| **Robots** | `ListRobots`, `GetRobot`, `RegisterRobot`, `UpdateRobot`, `SetRobotEnabled` |
| **Alerts & Audit** | `ListAlerts`, `AcknowledgeAlert`, `ListAuditEntries` (cần `audit.view`), `ListCommands` |

### Teleoperation (bắt buộc làm đúng — đây là đường an toàn)

```text
AcquireLease(robotId)              → lease.leaseId, lease.renewIntervalMs
  ├─ setInterval(RenewLease, renewIntervalMs)   // nếu lỗi FAILED_PRECONDITION → mất quyền, tắt joystick
  ├─ IssueCommand{arm, confirmed:true}         // hiện dialog xác nhận trước
  ├─ IssueCommand{setMode:{mode:"MANUAL"}, confirmed:true}   // UAV: "OFFBOARD"
  ├─ khi đang giữ dead-man: SendSetpoint mỗi 50–100 ms (10–20 Hz)
  │     setpoint.frame = capability.frame (FRAME_BODY_FLU), giá trị ≤ capability.limits
  ├─ thả dead-man / tab ẩn (visibilitychange) / blur / gamepad mất → NGỪNG GỬI ngay
  │     (edge watchdog tự HOLD robot sau ~500 ms, không cần gửi lệnh gì)
  └─ ReleaseLease khi rời màn hình
```

- **Không bao giờ retry `SendSetpoint`.** Lỗi thì bỏ qua, gói sau sẽ thay thế.
- **Nút STOP** = `IssueCommand{stopMotion:{}}`. Lệnh này không cần lease và không cần xác nhận. Luôn hiển thị khi user có quyền `control.stop`. Ghi rõ trên UI rằng đây là STOP qua mạng, **không thay thế E-stop vật lý**.
- Các lệnh nguy hiểm (`arm`, `takeoff`, `missionStart`, `setMode`, `returnHome`) cần `confirmed: true`. Thiếu cờ này server trả `COMMAND_STATUS_DENIED`.
- Lệnh có ACK: `CommandRecord.status` có thể là `ACCEPTED` (edge đã nhận) hoặc `APPLIED` (đã quan sát được hiệu lực). Đừng hiển thị hai trạng thái này giống nhau.
- `state.control.watchdogTripped = true` nghĩa là phiên điều khiển vừa bị edge ngắt. Hiển thị cảnh báo này.

### Mission

- `MissionRecord.status`: `DRAFT` → `VALIDATED` → `PUBLISHED`. Đây chỉ là trạng thái **trên server**.
- `MissionUpload.status`: `PENDING` → `ACKNOWLEDGED` (robot đã lưu, checksum khớp) → `ACTIVE` → `COMPLETED / ABORTED / FAILED`. Đây là trạng thái **trên robot**. Không được trộn hai loại trạng thái này (plan §6.2).
- `ValidationIssue.itemIndex` dùng để tô đỏ đúng waypoint trên bản đồ (`-1` là lỗi cấp mission).
- Mission start: `IssueCommand{missionStart:{missionId, version, checksum}}`. Lấy `checksum` từ `MissionVersion.mission.checksum`.

### Camera (LiveKit)

```ts
import { Room, RoomEvent } from "livekit-client";
const s = await api.media.openCameraSession({ robotId, cameraId: "front" });
const room = new Room({ adaptiveStream: true });
room.on(RoomEvent.TrackSubscribed, (track) => { if (track.kind === "video") track.attach(videoEl); });
await room.connect(s.livekitUrl, s.token);       // token chỉ có quyền subscribe đúng 1 camera, hết hạn sau 10 phút
```

Hiển thị trạng thái stream: đang kết nối, live, đứng hình. Không được coi một frame đứng yên là "live" (plan §9.4). Lấy token mới trước `expiresAt`.

## 6. Quy tắc UI bắt buộc

1. **Freshness**: luôn hiển thị `FRESH / STALE / OFFLINE` và `ageMs`. Dữ liệu `STALE/OFFLINE` không được trông giống dữ liệu live.
2. **`state.quality = DATA_QUALITY_SIMULATED`** và `identity.simulated = true`: gắn nhãn "SIM" rõ ràng.
3. **`positionValid = false`**: không vẽ marker như vị trí thật. Có thể làm mờ marker hoặc hiện vị trí cuối kèm cảnh báo.
4. **Theo capability**: chỉ hiện nút hoặc điều khiển có trong `robot.capabilities` (ví dụ `controls[].kind`, `cameras`, `modes`, `missions.itemKinds`). Không hard-code theo loại xe.
5. **Theo quyền**: dùng `GetMe().permissions` (`control.lease`, `control.command`, `control.stop`, `mission.edit`, `mission.publish`, `mission.upload`, `fleet.manage`, `fleet.maintain`, `audit.view`, `alert.ack`...). Lưu ý: `admin` **không** có quyền teleop.
6. **Panel theo loại xe**: `state.vehicle.case` là `"ugv" | "usv" | "uav"`. USV có surge/sway/yaw-rate/clearance, UAV có altitude/climb/landedState, UGV có tốc độ bánh.
7. **Heading** là độ, chiều kim đồng hồ từ hướng Bắc thật. Vận tốc body theo frame FLU (x tiến, y trái).

## 7. Mã lỗi

| Code | Ý nghĩa | UI nên làm gì |
|---|---|---|
| `unauthenticated` | Token thiếu hoặc hết hạn | Refresh token, nếu không được thì login lại |
| `permission_denied` | Thiếu quyền | Ẩn hoặc vô hiệu tính năng |
| `not_found` | Không tồn tại **hoặc không có quyền xem** (cố ý không phân biệt) | Báo "không tìm thấy" |
| `failed_precondition` | Trạng thái không cho phép (lease đang bị giữ, robot offline, mission invalid...) | Hiện `message` cho user |
| `aborted` | Xung đột revision | Tải lại mission rồi thử lại |
| `invalid_argument` | Dữ liệu sai (setpoint vượt giới hạn...) | Hiện lỗi ở form |
| `unavailable` | Mất link robot, hoặc stream bị tụt | Retry hoặc reconnect |

## 8. Khi proto thay đổi

```bash
make proto-ts        # sinh lại src/gen từ ../proto (cần cài @bufbuild/protoc-gen-es)
```

Không sửa tay file trong `src/gen/`.

## 9. Gợi ý cấu trúc thư mục

```text
frontend/src/
├── app/                    # Next.js routes: (auth)/, overview/, live/[robotId]/, missions/, robots/, alerts/, admin/
├── gen/                    # ĐỪNG SỬA — code sinh từ proto
├── lib/                    # api.ts, auth.ts, stream.ts (watchForever), format.ts (đơn vị, freshness)
├── stores/                 # zustand: fleet, telemetry (latest per robot), control, alerts
├── features/
│   ├── map/                # MapLibre: marker, heading cone, track, geofence, mission editor
│   ├── telemetry/          # gauges, uPlot charts
│   ├── teleop/             # dead-man, gamepad, lease lifecycle, STOP
│   ├── camera/             # LiveKit viewer
│   └── missions/           # editor, validation panel, upload/run status
└── components/ui/          # shadcn/ui
```

## 10. Giao diện đã triển khai

Không chạy lại `create-next-app`: app đã có tại đây. Chạy `npm ci && npm run dev`, mở **http://localhost:3000**.

- **Backend connection** trên thanh trên cùng: chọn `Development auth` + tài khoản để dùng `make run-backend-devauth`, hoặc chọn **Keycloak · OIDC PKCE** để đăng nhập qua Keycloak. Backend đang dùng OIDC sẽ từ chối token dev; không tự chuyển hoặc giả quyền.
- **Return to mock** quay lại demo độc lập; không trộn mock telemetry với dữ liệu API. Token OIDC nằm trong sessionStorage của oidc-client-ts. Dev auth chỉ nhớ cấu hình/tên tài khoản trong session của tab, không lưu vào localStorage.
- **Robots → Add robot**: chọn UGV/USV/UAV. Trong Mock có nút kết nối/ngắt simulator; trong Backend dùng `RegisterRobot`/`UpdateRobot` và quyền `fleet.manage`. Nút **Connection** giải thích edge agent kết nối ra backend; không yêu cầu dán credential NATS vào trình duyệt.
- **Missions**: bật **Add waypoints**, click để tạo và **kéo marker số để đổi vị trí**. Tuyến được cập nhật trong khi kéo. Undo dùng chung cho thêm, xóa, sửa và kéo waypoint; có thể dùng phím mũi tên khi focus marker. Chế độ Backend validate qua RPC, tô waypoint lỗi, lưu draft với revision, publish, upload và hiển thị riêng trạng thái server/robot.
- **Sáng/tối**: biểu tượng mặt trời/mặt trăng trên thanh trên cùng hoặc Settings → Theme.
- **English/한국어**: chọn ngôn ngữ trên thanh trên cùng hoặc Settings → Language. Theme, ngôn ngữ, mock registry và waypoint draft được lưu trong trình duyệt.
- Teleop API chỉ hiện theo permission/capability, cần lease được renew; các nút hướng là dead-man: giữ để gửi setpoint mới ở 10 Hz, thả/blur/tab ẩn/pointer cancel/gamepad mất kết nối thì dừng gửi. Setpoint không retry. Arm và đổi mode có dialog xác nhận. STOP qua mạng không cần lease và luôn hiện khi có `control.stop`.
- Camera Backend dùng LiveKit token theo robot/camera, kiểm tra frame mới để phân biệt LIVE/FROZEN, làm mới phiên trước token hết hạn. Không dùng test pattern mock làm live video.

Cấu hình riêng frontend bằng `frontend/.env.local` dựa trên `frontend/.env.example`. Origin CORS phải cấu hình phía backend trong `.env` ở root; frontend không thể tự bỏ qua CORS. Bản đồ backend mặc định dùng nền OpenStreetMap online và tự đến GPS robot được chọn. `NEXT_PUBLIC_MAP_STYLE_URL` ưu tiên dùng map server tự host; cũng có thể cấu hình raster XYZ qua `NEXT_PUBLIC_MAP_TILE_URL` và attribution tương ứng qua `NEXT_PUBLIC_MAP_ATTRIBUTION`. Không đặt robot thật lên sơ đồ campus minh họa.

Kiểm tra frontend: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. Các test trình duyệt dùng Chrome; có thể đặt `CHROME_PATH`. Source API client nằm tại `src/lib/backend/`, UI backend tại `src/components/backend/`; không sửa `src/gen/` bằng tay.

### Bản đồ theo GPS

Backend: chọn robot → bản đồ đến GPS hợp lệ đầu tiên và theo dõi các cập nhật vị trí. Robot UGV/USV/UAV dùng cùng tọa độ WGS84; không cần đổi khu vực thủ công. Nút **Follow selected robot** bật/tắt tự bám; kéo/zoom bản đồ tạm ngừng bám; **Center selected robot** đưa robot về giữa và bật lại. Khi chỉnh mission, tự bám tạm dừng để không làm lệch thao tác kéo waypoint. GPS invalid/thiếu tọa độ thì giữ nguyên khu vực đang xem và không vẽ marker như một vị trí hợp lệ. Marker stale được làm mờ.

Bản demo online tải tile OpenStreetMap đúng viewport sau khi có GPS; dùng cache HTTP của trình duyệt, không tải trước hoặc tải offline hàng loạt. Attribution hiển thị trực tiếp trên bản đồ. Dịch vụ public là best-effort, không dùng làm nguồn bắt buộc cho vận hành/offline: cấu hình style/tiles tự host để triển khai theo master plan. Xem [OSM tile usage policy](https://operations.osmfoundation.org/policies/tiles/).
