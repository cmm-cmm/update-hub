# Quản lý runtime và phục hồi — updatehub 3.1

## Dữ liệu dùng chung

Windows mặc định `%LOCALAPPDATA%\updatehub`; nền tảng khác dùng `$XDG_DATA_HOME/updatehub` hoặc `~/.local/share/updatehub`. Cấu hình và khóa dùng chung giữa các workspace trong cùng tài khoản hệ điều hành. Các cờ `--config`, `--data-dir`, `--log-dir` vẫn được giữ. Khóa tài nguyên và transaction journal thật luôn nằm ở thư mục trung tâm, kể cả khi đổi data directory. Khóa theo nguồn cài (npm, WinGet…) hoặc executable PHP; các nguồn độc lập vẫn chạy song song. Worker chờ khóa có thể hủy mà không chạy installer.

Khi chạy mặc định, cấu hình và dữ liệu `.update-hub` cũ trong workspace được nhập nếu file đích chưa tồn tại. Không ghi đè cấu hình trung tâm. Log lịch sử cũ giữ đường dẫn cũ. Không di chuyển/xóa dữ liệu cũ. Demo tách dữ liệu, khóa và transaction.

## Giới hạn phiên bản

```json
{
  "updateLevel": "minor",
  "policies": {
    "npm:typescript": { "level": "patch", "range": ">=5.9.0 <5.10.0" },
    "npm:pm2": { "level": "major", "ignoredVersions": ["7.0.0"] },
    "php": { "level": "patch", "priority": 8 }
  }
}
```

`patch` giữ major/minor; `minor` giữ major; `major` cho phép thay major. `range` là SemVer range, được áp dụng cùng các giới hạn khác. `sameMajor`/`sameMinor` cũ tiếp tục giới hạn; ràng buộc chặt hơn được ưu tiên. Nếu updater không pin được đích thì giữ HELD thay vì chạy vượt policy. Mặc định không khai báo updateLevel giữ hành vi trước đây; Settings cho phép chọn level mặc định, Detail → V đổi level của công cụ.

```powershell
updatehub --level patch --plan
updatehub --level patch --yes --no-tui
```

PHP dùng phiên bản runtime để xét nhánh; revision của gói Windows được giữ riêng, ví dụ package `8.5.12-1` chứa runtime `8.5.12`. Nguồn metadata và checksum là releases.json chính thức. Khi runtime đã đúng patch nhưng chưa có receipt xác minh revision, updatehub đề xuất cài gói đã xác minh một lần. Receipt ghi package version, archive checksum và hash php.exe. Không dùng `-1` như SemVer prerelease. Chưa thay bộ so sánh/adapter Python trong bản này.

## Chỉ một PHP đã cấu hình

Từ 3.1.2, máy chưa có profile PHP sẽ dùng đúng mục PHP đầu tiên trong PATH khi quét. Ứng dụng đọc PHP_BINARY để phân giải shim/wrapper, lấy INI đang nạp bằng --ini và lưu profile tuyệt đối. Không dò/nâng cấp các PHP còn lại. Profile có sẵn hoặc enabled:false không bị tự thay bằng PATH mới. Nếu profile cũ trỏ tới đường dẫn không tồn tại, thông báo hướng dẫn cấu hình lại thay vì đổi sang PHP khác.

Mở Settings bằng S rồi P để nhập auto, thư mục hoặc executable, chọn INI và bật lại/tắt profile. Ctrl+A chọn Auto PATH trong form; Enter nhận diện và lưu, không cập nhật PHP. Nhận đường dẫn có dấu cách, dấu nháy, ~ và biến môi trường kiểu %PHP_HOME%. Profile cũ không khai báo ini cũng được đọc INI thực tế thay vì giả định luôn nằm ngay cạnh php.exe.

```powershell
updatehub --configure-php auto
updatehub --configure-php C:\php\php.exe
updatehub --plan
updatehub
```

Lệnh cấu hình chỉ lưu đường dẫn, không cập nhật PHP. Từ đó U và A chỉ tác động đúng executable đã ghim. Không đi tìm PHP thay thế khi đường dẫn này mất, không đổi PATH và không cập nhật FrankenPHP/PHP khác. Có thể sửa profile trong config trung tâm:

```json
{
  "php": {
    "enabled": true,
    "source": "portable",
    "executable": "C:\\php\\php.exe",
    "ini": "C:\\php\\php.ini",
    "requiredExtensions": ["sqlsrv", "pdo_sqlsrv"],
    "extraFiles": []
  }
}
```

Chỉ hỗ trợ cập nhật PHP portable Windows chính thức, php.ini thực trong runtime, extension_dir là thư mục ext trong runtime. PHP được nhận diện phiên bản trước khi kiểm tra điều kiện cập nhật: thiếu INI hoặc kiểu cài chưa hỗ trợ vẫn có dòng PHP cùng lý do HELD. Không thay PHP do Herd/Laragon/FrankenPHP/Scoop/installer quản lý, INI ngoài runtime hoặc INI scan bổ sung. Python runtime, package và venv không bổ sung trong bản này; các provider pipx/uv có sẵn vẫn giữ hành vi cũ.

### Luồng worker PHP

1. Kiểm tra profile cố định, phiên bản thực, build và hash toàn bộ thư mục gốc.
2. Tạo staging riêng cùng ổ đĩa; tải ZIP từ downloads.php.net qua HTTPS và kiểm tra SHA-256 chính thức. Lỗi truyền tạm thời được retry/backoff theo cấu hình, có thể tiếp tục bằng HTTP Range; toàn bộ dữ liệu vẫn phải đúng checksum. Timeout tải dùng timeoutSeconds. Giới hạn dung lượng và từ chối đường dẫn ZIP thoát thư mục/tên Windows không an toàn.
3. Kiểm tra cùng nhánh, PHP/Zend API, TS/NTS, kiến trúc, compiler và debug build.
4. Giữ DLL đi kèm gói mới; chỉ sao chép DLL ngoài đang bật còn thiếu trong gói mới. Giữ cấu hình INI và sửa đường dẫn về runtime đích. File ngoài như CA bundle/DLL phụ thuộc cần khai báo extraFiles; không được ghi đè file chuẩn của gói mới. DLL không bật được giữ trong backup, không tự bật.
5. Nạp thử INI và toàn bộ module đã bật/cấu hình bắt buộc. Warning dù exit 0 vẫn thất bại. Staging không được nạp INI/extension từ bản cũ.
6. Kiểm tra thư mục gốc chưa bị thay đổi. Journal ghi trước mỗi bước chuyển. Đổi tên nguyên thư mục cũ thành `.updatehub-backup-<transaction>` rồi đưa staging vào đúng đường dẫn cũ.
7. Xác minh tại đường dẫn cuối. Nếu thất bại/hủy sau khi backup đã chuyển, khôi phục thư mục cũ và kiểm tra lại. Bản lỗi được giữ riêng để chẩn đoán.

PHP đang mở/được dịch vụ giữ file có thể khiến Windows từ chối chuyển thư mục. Không tự kill/restart dịch vụ. Việc CLI kiểm thử thành công chưa chứng minh Apache/IIS đã nạp lại runtime; người quản lý dịch vụ thực hiện restart theo cấu hình triển khai.

Info → EXT hiển thị build, INI, danh sách module và trạng thái KEEP/REUSE. Các module KEEP phải được giữ sau cập nhật; DLL chuẩn dùng bản mới. Bấm X trên dashboard để xem và thực hiện rollback đầy đủ nếu backup còn nguyên. Backup có manifest SHA-256; bị sửa thì chặn phục hồi tự động. Backup/runtime lỗi không bị tự xóa theo chính sách log.

## Journal và recovery

```powershell
updatehub --transactions
updatehub --transactions --json
updatehub --recover <transaction-id>
updatehub --recover all
```

Journal ghi bền từng bước bằng file tạm, fsync file và rename; fsync thư mục được thử khi hệ điều hành hỗ trợ. Phiên gián đoạn giữ trạng thái running và chặn cập nhật mới trên cùng tài nguyên. Info → JOURNAL hiển thị các phiên gần nhất; nút R Recover xuất hiện khi rảnh và có phiên gián đoạn.

PHP phục hồi từ backup đúng profile và xác minh checksum/phiên bản cũ; không tự thử lại cập nhật. Nếu PHP gốc chưa bị chuyển thì xác minh nó còn nguyên. Adapter lệnh npm/native chỉ đọc lại phiên bản/inventory để ghi nhận tình trạng sau gián đoạn; không hứa phục hồi binary hay tự chạy lại installer. Sau recovery nhấn R trên dashboard để quét lại trước khi cập nhật tiếp.

## Log và báo cáo

```json
{ "logs": { "retentionDays": 14, "maxTotalMB": 200, "maxFileMB": 5, "rotations": 3 } }
```

Log ghi theo lô tối đa khoảng 100 ms/64 KiB; lỗi, checkpoint và thoát ứng dụng flush ngay. Mỗi file được xoay vòng, giữ số bản rotations; reader lịch sử đọc các JSONL xoay vòng. Giới hạn theo dung lượng áp dụng ở ranh giới lô, nên một lô có thể vượt ngưỡng file. Lúc khởi động dọn phiên log cũ theo ngày/tổng dung lượng; không dọn phiên còn hoạt động hoặc thư mục không đúng định dạng do ứng dụng tạo. maxTotalMB là mục tiêu cho các phiên đã đóng, không xóa log đang chạy để ép giới hạn.

Che password/token/api-key trong giá trị log, URL có credential, Bearer, một số đối số lệnh và giá trị secret từ biến môi trường. Áp dụng cho summary, history, journal và báo cáo; cấu hình gốc không bị thay giá trị dùng để chạy lệnh. Quy tắc nhận diện không đảm bảo mọi định dạng secret tự tạo đều được nhận ra; xem lại báo cáo trước khi chia sẻ.

```powershell
updatehub --check --report report.json
updatehub --update-all --yes --report report.json --no-tui
```

Báo cáo chứa công cụ, trạng thái, log gần nhất và transaction đã được che thông tin nhạy cảm. --export và JSON đầu ra cũng được che. Log trước 3.1 giữ nguyên; không tự sửa các phiên cũ trên đĩa.

Nguồn: [PHP Windows releases/checksum](https://downloads.php.net/~windows/releases/releases.json), [PHP extension Windows](https://www.php.net/manual/en/install.pecl.windows.php), [PHP INI](https://www.php.net/manual/en/configuration.file.php).
