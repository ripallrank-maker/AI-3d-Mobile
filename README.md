# AI 3D Mobile

Ứng dụng xem 3D trên điện thoại, trong đó **chỉ AI mới sửa được cảnh**: AI bên ngoài qua MCP, hoặc chat ngay trong app. Không có AI thì app chỉ ở chế độ xem.

```
App AI ──> cloud của AI ──MCP (https)──> apps/server ──WebSocket──> apps/mobile
                                         chạy tool, giữ cảnh         chỉ xem
```

- `apps/mobile`: app Expo / React Native. Xoay, zoom, chọn vật thể, xem lịch sử, tải GLB.
- `apps/server`: MCP server (Streamable HTTP), lưu cảnh vào file, gửi thay đổi tới app.
- `packages/shared`: định dạng cảnh và phần dựng hình, dùng chung cho cả hai.

## Chạy thử

```sh
npm install
npm run server        # cổng 8787
npm run mobile        # mở bằng Expo Go, hoặc bấm w để xem trên web
```

1. Trong app, bấm **Kết nối AI**, nhập địa chỉ server (ví dụ `http://192.168.1.10:8787`) và bấm **Tạo không gian**.
2. Chép địa chỉ MCP và thêm vào AI.
   - Claude Code: `claude mcp add --transport http ai3d <địa chỉ>`
   - Claude web / mobile: thêm custom connector tại claude.ai/customize/connectors. Claude gọi từ cloud nên server **phải có địa chỉ https công khai, cổng 443**.
3. Nói với AI: “Tạo một cái bàn gỗ 4 chân”.

## Thử chỉ bằng điện thoại

`render.yaml` tạo một server miễn phí trên Render, có sẵn bản web của app ở trang chủ:

1. Mở `https://render.com/deploy?repo=https://github.com/ripallrank-maker/AI-3d-Mobile` và tạo service.
2. Mở địa chỉ `https://….onrender.com` vừa nhận được, bấm **Kết nối AI** → **Tạo không gian** → **Chép địa chỉ MCP**.
3. Thêm địa chỉ đó làm custom connector tại claude.ai/customize/connectors.

Gói miễn phí ngủ sau 15 phút không dùng và **mất hết cảnh** khi ngủ. Khi đó phải tạo không gian mới và đổi lại địa chỉ connector.

## Cài lên Android

Mỗi PR, GitHub Actions (workflow **CI**) build một file APK cho máy arm64. Mở lần chạy mới nhất, tải `ai-3d-mobile-apk` ở mục Artifacts, giải nén rồi cài. APK ký bằng khoá debug nên chỉ để thử, không đưa lên Play Store được.

## Đưa server lên mạng

`Dockerfile` ở thư mục gốc đóng gói server kèm bản web của app. Cần một proxy https phía trước và ổ đĩa lâu dài gắn vào `/data`. Chỉ chạy **một** bản server cho mỗi ổ đĩa.

| Biến | Ý nghĩa |
|---|---|
| `PORT` | Cổng, mặc định 8787 |
| `DATA_DIR` | Nơi lưu cảnh, mặc định `./data` |
| `WEB_DIR` | Thư mục bản web để phục vụ ở trang chủ, Docker đặt sẵn |
| `TRUST_PROXY` | Số proxy phía trước (thường là `1`), để giới hạn tạo không gian theo đúng IP |
| `EXPO_PUBLIC_SERVER_URL` | Đặt khi build app, để điền sẵn địa chỉ server |

## Chat trong app

Ô “Nhắn cho AI…” dùng Claude (`claude-opus-5-6`) với API key của chính người dùng, lấy tại [platform.claude.com](https://platform.claude.com/settings/keys) và **tính tiền riêng**, không nằm trong gói Claude Pro hay Max. Model này yêu cầu tổ chức cho phép lưu dữ liệu 30 ngày.

Vòng lặp AI chạy trên server và dùng đúng các MCP tool bên dưới, nên chuyển sang app khác thì AI vẫn làm tiếp. Key lưu trên máy người dùng và gửi kèm mỗi tin nhắn; server dùng xong là bỏ, không ghi ra file. Nếu bộ lọc an toàn từ chối nhầm, API tự chuyển lượt đó sang model khác (`fallbacks`).

## Scan cảnh

Nút **Scan** có hai cách:

- **Chụp ảnh, AI dựng lại** (web và Android): gửi tối đa 8 ảnh cho Claude qua chat. Kết quả là nhiều vật thể riêng, sửa tiếp được, kích thước ước lượng. Ảnh được thu nhỏ trên máy và server chỉ giữ trong bộ nhớ.
- **Quét bằng camera** (chỉ APK Android, máy hỗ trợ ARCore Depth): module `apps/mobile/modules/ar-scan` đo độ sâu khi bạn đi quanh cảnh, gộp thành một lưới có màu rồi gửi lên `POST /api/scan`. Server giản lược lưới xuống tối đa 40.000 tam giác. Kết quả là một khối liền, đúng kích thước thật nhưng bề mặt thô.

## MCP tools

`get_scene`, `create_objects`, `update_objects`, `transform_objects`, `duplicate_objects`, `delete_objects`, `boolean_operation`, `set_environment`, `render_view`, `undo`, `redo`.

`render_view` trả về ảnh để AI tự kiểm tra kết quả.

## Quyền truy cập

Mỗi không gian có hai mã tách biệt: mã sửa chỉ dùng được với MCP, mã xem chỉ dùng được để nhận cảnh và tải GLB. App nhận dữ liệu qua WebSocket và server bỏ qua mọi thứ gửi ngược lên đó. App chỉ gửi được tin nhắn cho AI và bản scan từ camera, không có lệnh sửa cảnh.

Địa chỉ MCP chứa mã sửa, nên ai có nó đều sửa được cảnh. Client nào hỗ trợ header thì có thể gọi `/mcp` với `Authorization: Bearer <mã>`.

## Giới hạn của bản MVP

- Chưa có OAuth hay tài khoản. Mất mã thì không mở lại được không gian.
- Mỗi không gian một cảnh, tối đa 500 vật thể. Lịch sử undo mất khi server khởi động lại.
- Chưa có texture, đổ bóng, phản xạ, animation, sửa từng đỉnh hay nhập file.

## Kiểm tra

```sh
npm test
npm run typecheck
```
