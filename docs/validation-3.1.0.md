# Kiểm chứng updatehub 3.1.0

Ngày 2026-11-03, Windows, Node 26.8.1.

- TypeScript check/build thành công.
- Bộ kiểm thử 98 bài: luồng TUI cũ, U/A chạy ngay, màn hình cố định, giới hạn worker, policy patch/minor/range, khóa chung giữa hai phiên, journal/recovery, redaction, log rotation, PHP inventory chỉ một profile, checksum/ABI/extension validation, hủy tác vụ, rollback và đường dẫn ZIP không an toàn.
- Kiểm thử PHP thật bằng `npx tsx scripts/php-smoke.ts`: sao chép PHP portable hiện có vào thư mục TEMP riêng, chỉ cập nhật bản sao 8.2.6 → runtime 8.2.35 từ gói chính thức 8.2.35-1, xác minh 44 module gồm sqlsrv/pdo_sqlsrv, rồi rollback về 8.2.6. Hash php.exe/php.ini gốc được đối chiếu và không thay đổi. Thư mục thử được dọn sau khi kết thúc.
- Lượt tải thật đầu bị timeout, lượt tiếp theo đứt kết nối; runtime gốc của bản sao không bị thay đổi. Download đã có retry/backoff và hỗ trợ HTTP Range, giới hạn dung lượng và checksum cuối. Lượt kiểm thử thật sau đó thành công.
- Tarball cài npm global vào prefix TEMP riêng, dùng production dependencies: `updatehub --version`, `--help`, `--demo --check --json`, xuất report và tài liệu đi kèm hoạt động. Gỡ gói khỏi prefix thử bằng npm uninstall. Không cài vào global prefix thật.
- Cấu hình trung tâm được ghim vào C:\php\php.exe; không chạy cập nhật bản PHP này, PHP của FrankenPHP hay Python trên máy.

Giới hạn: adapter PHP dành cho portable Windows; không hỗ trợ thay PHP do bộ công cụ khác quản lý, INI ngoài runtime/INI scan bổ sung, hoặc tự restart SAPI/dịch vụ. Adapter lệnh khác chỉ có journal và rollback theo nguồn cài nếu được hỗ trợ; không có backup binary chung cho mọi phần mềm. Các ca ZIP lỗi/hủy/crash/ABI không tương thích dùng fixture cô lập, không gây lỗi có chủ đích trên PHP thật.
