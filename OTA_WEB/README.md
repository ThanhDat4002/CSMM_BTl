#Hệ thống Quản lý Cập nhật Firmware Bảo mật

Hệ thống quản lý cập nhật Firmware từ xa (Over-The-Air) cho ESP32, tích hợp pipeline mã hóa đa tầng (AES-256-CTR, ECDSA-P256, ECIES) và bảng điều khiển (Dashboard) hiện đại.

---

##  Cấu trúc dự án 

Dự án được tổ chức theo cấu trúc tinh gọn, dễ quản lý:

*    **`dashboard/`**: Giao diện quản lý (React + Vite).
*   **`api/`**: Backend xử lý logic và Firebase Cloud Functions.
    *    **`core/`**: "Trái tim" của hệ thống (Mã hóa Crypto, Xác thực thiết bị).
*    **`tools/`**: Các công cụ tiện ích (Tạo hash mật khẩu, kiểm tra file).
*    **`.env`**: File cấu hình duy nhất cho toàn bộ hệ thống.
*    **`server.js`**: Server chạy local để phát triển và test.

---

##  Tính năng bảo mật (Crypto Pipeline)

Hệ thống bảo vệ Firmware qua 4 lớp:
1.  **Hashing**: SHA-256 đảm bảo tính toàn vẹn.
2.  **Signing**: ECDSA-P256 (Server Private Key) chống giả mạo nguồn gốc.
3.  **Encryption**: AES-256-CTR (Session Key) bảo mật nội dung.
4.  **Key Wrapping**: ECIES (Device Public Key) chuyển khóa an toàn đến từng thiết bị.

---

##  Hướng dẫn sử dụng 

### Bước 1: Thiết lập môi trường
1. Cài đặt thư viện:
   ```bash
   npm install
   cd dashboard && npm install
   cd ../api && npm install
   ```
2. Cấu hình file `.env` ở thư mục gốc (đã được liên kết tự động vào `api/`).

### Bước 2: Quản lý Mật khẩu Admin
Để đổi mật khẩu đăng nhập Dashboard:
1. Chạy lệnh:
   ```bash
   node tools/hashPassword.js MậtKhauCuaToi
   ```
2. Copy chuỗi `Hash` nhận được và dán vào biến `ADMIN_PASSCODE_HASH` trong file `.env`.

### Bước 3: Quản lý Key (Cặp khóa Server)
Hệ thống sử dụng cặp khóa ECDSA để ký Firmware.
*   **SERVER_PRIVATE_KEY**: Dùng để ký (Giữ bí mật tuyệt đối trên server).
*   **SERVER_PUBLIC_KEY**: Dùng để ESP32 xác thực chữ ký (Nạp vào code ESP32).

**Cách tạo lại khóa mới:**
1.  **Dùng công cụ tích hợp (Khuyên dùng):**
    ```bash
    node tools/generateKeys.js
    ```
    Sau đó copy kết quả dán vào file `.env`.
2.  **Dùng OpenSSL:**
    - Tạo Private Key: `openssl ecparam -name prime256v1 -genkey -noout -out private.pem`
    - Tạo Public Key: `openssl ec -in private.pem -pubout -out public.pem`
    - *Lưu ý: Khi đưa vào `.env`, phải thay các dòng mới bằng `\n`.*


### Bước 4: Thao tác trên Dashboard
Truy cập: [https://gkml-e9d59.web.app](https://gkml-e9d59.web.app)

3.  **Cập nhật Firmware**:
    *   Chọn file `.bin` từ máy tính.
    *   Nhập phiên bản (Version - số nguyên tăng dần).
    *   Chọn địa chỉ MAC của thiết bị đích.
    *   Nhấn **Release Firmware**: Hệ thống sẽ tự động Mã hóa -> Ký -> Đóng gói -> Upload lên Storage.

### Bước 5: Deploy hệ thống
Mỗi khi bạn có thay đổi về code hoặc cấu hình:
1. Build giao diện:
   ```bash
   cd dashboard && npm run build
   ```
2. Deploy lên Firebase:
   ```bash
   cd ..
   firebase deploy
   ```

---

##  Lưu ý quan trọng
*   **Phiên bản (Version)**: ESP32 sẽ chỉ cập nhật nếu `Version` trên server **lớn hơn** `Version` hiện tại của nó (Cơ chế Anti-Rollback).
*   **File `.env`**: Không bao giờ chia sẻ file này hoặc đẩy lên GitHub công khai.
*   **RTDB**: Trạng thái cập nhật của thiết bị sẽ được báo cáo thời gian thực về mục "OTA Status" trên Dashboard.


