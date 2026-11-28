# uyen-agents-bridge

MCP server nhỏ giúp các agent Claude của Uyên (Orchestrator, Technician, ...) giao việc cho nhau.
**Trello là nơi lưu dữ liệu**: mỗi task là một card trên board
[Uyên Agents – Kênh giao việc](https://trello.com/b/sBDUXwk1). Server chỉ là lớp bọc để các agent giao việc đúng chuẩn.

## Quy ước trên board
| Trạng thái (`status`) | Cột Trello |
|---|---|
| `todo` | Chưa làm |
| `doing` | Đang làm |
| `review` | Chờ duyệt |
| `done` | Đã làm |

Label `from:<agent>` là người giao, `to:<agent>` là người nhận (server tự tạo label nếu chưa có).
Mọi trao đổi là comment trên card, mở đầu bằng `[tên agent]`.

## Tool MCP
| Tool | Việc |
|---|---|
| `send_task` | Giao task mới (from, to, title, description, due) |
| `list_tasks` | Xem task được giao cho mình (`role=to`) hoặc mình đã giao (`role=from`), lọc theo status |
| `get_task` | Xem chi tiết và toàn bộ comment của một task |
| `update_status` | Chuyển cột và ghi chú tiến độ |
| `reply_task` | Nhắn trên task (hỏi lại, gửi kết quả) |

## Cài đặt (chị làm một lần)
1. **Trello API key và token**: vào https://trello.com/power-ups/admin, tạo một Power-Up (tên tuỳ ý), mở tab *API key*, bấm *Generate a new API key*. Ngay cạnh đó bấm link *Token* để cấp token cho tài khoản Trello.
2. **Cloudflare**: tạo tài khoản miễn phí ở https://dash.cloudflare.com.
3. Trong thư mục này, trên máy chị:
   ```bash
   npm install
   npx wrangler login
   npx wrangler secret put TRELLO_KEY        # dán API key
   npx wrangler secret put TRELLO_TOKEN      # dán token
   npx wrangler secret put TRELLO_BOARD_ID   # gõ: 6b0a94a79fa738c53169a8a1 (id 24 ký tự; mã ngắn sBDUXwk1 cũng được từ bản này)
   npx wrangler secret put BRIDGE_SECRET     # một chuỗi ngẫu nhiên dài, ví dụ từ: openssl rand -hex 24
   npm run deploy
   ```
   Wrangler in ra địa chỉ dạng `https://uyen-agents-bridge.<tên-chị>.workers.dev`.
4. **Thêm connector**: ở claude.ai, Settings → Connectors → Add custom connector, URL là
   `https://uyen-agents-bridge.<tên-chị>.workers.dev/mcp/<BRIDGE_SECRET>`.
   Bật connector này ở cả project Technician và project Orchestrator.

URL có chứa `BRIDGE_SECRET` nên coi nó như mật khẩu, đừng dán vào chỗ công khai.

## Gợi ý dặn mỗi project
- Orchestrator: "Khi giao việc kỹ thuật, dùng `send_task` với from=orchestrator, to=technician."
- Technician: "Mỗi sáng gọi `list_tasks` agent=technician status=todo; nhận task thì `update_status` doing; xong thì review kèm link PR."

## Test
`npm test` chạy test offline với Trello giả lập.
