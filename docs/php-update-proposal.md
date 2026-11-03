# Đề xuất hỗ trợ PHP local và chuyển extension

Ngày kiểm tra: 2026-11-03. Đây là kết quả kiểm tra và thiết kế đề xuất; chưa triển khai adapter PHP, nâng cấp PHP hoặc thay đổi cấu hình máy.

## Kết quả trên máy hiện tại

| Thuộc tính | Bản được ưu tiên trong PATH | Bản thứ hai trong PATH |
| --- | --- | --- |
| Executable | `C:\php\php.exe` | `C:\Users\minhpham\.frankenphp\php.exe` |
| Phiên bản | 8.2.6 | 8.5.10 |
| Kiến trúc / thread safety | x64 / TS | x64 / TS |
| Compiler | Visual C++ 2019 / VS16 | Visual C++ 2022 / VS17 |
| PHP API | 20220829 | 20250925 |
| PHP Extension Build | API20220829,TS,VS16 | API20250925,TS,VS17 |
| Zend Extension Build | API420220829,TS,VS16 | API420250925,TS,VS17 |
| Debug build | no | no |
| Cấu hình nạp | `C:\php\php.ini` | `C:\Users\minhpham\.frankenphp\php.ini` |
| Thư mục extension | `C:\php\ext` | `C:\Users\minhpham\.frankenphp\ext` |

Kiểm tra bằng `where php`, từng executable với `-v`, `--ini`, và chỉ lọc các trường build cần thiết từ `-i`. Bản trong `.frankenphp` cũng có `frankenphp.exe` cùng thư mục; cần xác định quan hệ quản lý của bộ cài trước khi bật nâng cấp trực tiếp thư mục này.

Bản 8.2.6 đang nạp `sqlsrv` và `pdo_sqlsrv` từ DLL dành cho PHP 8.2 TS x64. Thư mục ext còn chứa DLL SQL Server x86; không được suy luận rằng mọi file trong ext đều phù hợp với runtime x64. Extension được bật và extension chỉ có file trên đĩa cần được quản lý riêng.

## Các điểm cần bổ sung trong updatehub

1. `src/discovery.ts`: chưa có PHP trong builtins; `findExecutable` chỉ chọn kết quả đầu tiên. Cần inventory nhiều bản PHP, định danh theo đường dẫn thật và chỉ rõ bản đang hoạt động.
2. `src/policy.ts` và `src/types.ts`: mới có `sameMajor`. Policy này cho phép từ 8.5 sang 8.6. Cần `sameMinor` hoặc dải phiên bản `8.5.x` để cập nhật patch.
3. `src/discovery.ts`: phép so sánh chung xem `8.5.12-1` là prerelease semver. Nếu `-1` là revision của nhà đóng gói thì cần tách `phpVersion` và `packageRevision`; không dùng chuỗi này làm ABI hay giả định `php -v` sẽ in revision đó.
4. `src/engine.ts`: hiện xác minh phiên bản sau lệnh cập nhật. PHP cần kiểm tra thêm INI thực sự được nạp, extension bị thiếu, startup warning, DLL phụ thuộc và bản PHP thực sự hoạt động sau chuyển đổi.
5. `src/plan.ts`: rollback hiện dựa trên lệnh cài lại phiên bản. PHP local cần checkpoint toàn bộ runtime, cấu hình, extension ngoài và vị trí kích hoạt.

Đã kiểm tra bằng hàm hiện có: `compare('8.5.12', '8.5.12-1')` trả `current`; `sameMajor: true` vẫn chọn 8.6.0 từ 8.5.9. Đây là lý do PHP cần xử lý phiên bản theo nguồn cài và giới hạn minor.

## Quy tắc chuyển extension

Ví dụ 8.5.9 → 8.5.12 có thể tái sử dụng extension ngoài nếu tương thích. Cùng `8.5.x` mới là một điều kiện; còn cần đối chiếu PHP/Zend API, TS/NTS, x86/x64, debug build, compiler/runtime ABI và phụ thuộc DLL. Với đích `8.5.12-1`, trước hết phải xác định ý nghĩa `-1` từ nguồn cài.

| Loại | Xử lý đề xuất |
| --- | --- |
| Extension được biên dịch sẵn trong runtime | Nhận diện từ runtime đích; không thêm lệnh nạp DLL trùng |
| DLL đi kèm gói PHP mới | Giữ DLL của gói mới, chuyển trạng thái bật/tắt và cấu hình cần thiết |
| Extension ngoài như Xdebug, Redis, Imagick, SQLSRV | Ưu tiên bản do nhà phát hành cung cấp cho runtime đích; có thể tái sử dụng DLL cũ nếu đủ bằng chứng tương thích và nạp thử thành công |
| DLL chỉ có trên đĩa, chưa bật | Giữ riêng trạng thái; chỉ mang sang khi xác minh được, không tự bật |
| DLL sai ABI, thiếu phụ thuộc, không rõ nguồn | Ghi trạng thái BLOCKED và lý do; nếu là extension bắt buộc thì giữ bản PHP đang hoạt động |

Không ghi đè thư mục ext mới bằng toàn bộ ext cũ. Các DLL chuẩn như curl, intl, OpenSSL và thư viện phụ thuộc phải đi cùng gói đích phù hợp. Không tải DLL từ URL lấy trực tiếp trong thông báo lỗi.

Với PHP 8.2 → 8.5 trên máy này, không tái sử dụng DLL SQL Server 8.2. Cần driver cho PHP 8.5 TS x64 và ODBC tương thích. Điều này là nâng minor và đổi API/compiler, nằm ngoài cập nhật patch tự động.

## Luồng cập nhật đề xuất

1. **Discover**: lấy executable thật, nguồn cài, cấu hình đang nạp, thư mục INI bổ sung, danh sách module thường/Zend, các file extension và fingerprint build. Đánh dấu portable, package-manager hoặc bộ công cụ quản lý.
2. **Resolve**: chọn phiên bản trong nhánh đã cấu hình, giữ TS/NTS và kiến trúc, xác minh metadata và checksum từ nguồn tin cậy. Nguồn cài quản lý bản PHP phải được tôn trọng.
3. **Backup**: lưu runtime cũ, INI và các file ngoài runtime được tham chiếu; manifest chứa hash và đường dẫn phục hồi. Checkpoint dùng chung data directory của updatehub.
4. **Stage**: giải nén vào thư mục tạm riêng, xử lý đường dẫn archive để không thoát thư mục. Không sửa bản đang hoạt động trong bước này.
5. **Migrate**: chuyển các thiết lập INI cần giữ, extension đang bật và thứ tự phụ thuộc; sửa `extension_dir` cho runtime đích. Duy trì cách nạp INI bổ sung khi có. So sánh với cấu hình đích để xử lý directive đã thay đổi.
6. **Validate**: gọi executable staging bằng đường dẫn tuyệt đối, INI staging và môi trường scan INI được kiểm soát; tránh vô tình nạp lại INI/ext của bản cũ. Chạy kiểm tra phiên bản, module thường/Zend và startup warnings; đối chiếu danh sách bắt buộc. Có thể thêm smoke test của dự án/Composer nếu được cấu hình.
7. **Activate**: chỉ chuyển phiên bản sau khi kiểm tra đạt. Có khóa cho PHP và journal ghi bền; không đổi khi executable/dịch vụ đang giữ file mà phương thức kích hoạt không hỗ trợ. Sau bước chuyển, cập nhật đường dẫn staging thành đường dẫn cài cuối và kiểm tra lại.
8. **Verify / Rollback**: đọc lại bản đang hoạt động và danh sách extension. Nếu lỗi sau kích hoạt, khôi phục checkpoint và xác minh bản cũ; giữ cả log kiểm tra thất bại.

CLI kiểm tra thành công chưa chứng minh Apache/IIS/FrankenPHP đã sử dụng cùng executable hoặc INI. Cần adapter riêng để phát hiện SAPI/dịch vụ liên quan, kiểm tra cấu hình và có hook restart phù hợp; không tự restart mọi dịch vụ.

U vẫn chạy ngay công cụ tại con trỏ; A vẫn chạy ngay các mục đủ điều kiện. Các bước kiểm tra và migration nằm trong worker, không cần thêm popup xác nhận. Nếu điều kiện chưa đủ thì mục PHP báo HELD/BLOCKED cùng lý do. Không âm thầm bỏ extension bắt buộc để đánh dấu cập nhật thành công.

## Giao diện và cải tiến theo thứ tự ưu tiên

1. **Inventory nhiều bản PHP + policy patch**: mỗi bản một dòng, có nhãn ACTIVE/SHADOWED/MANAGED; Update All chỉ cập nhật các bản đã bật quản lý. Mặc định pin nhánh hiện tại.
2. **Migration extension/INI có staging và rollback**: trước tiên hỗ trợ PHP portable Windows; tách adapter cho Scoop/WinGet và bộ công cụ như Laragon/Herd/FrankenPHP sau khi xác định nguồn quản lý.
3. **Tab Extensions trong Info**: tên, phiên bản, kiến trúc, nguồn, đang bật hay chưa, tình trạng KEEP/REPLACE/REUSE/BLOCKED và lỗi nạp. Có bản diff INI đã che giá trị nhạy cảm.
4. **Worker theo bước**: Download → Verify checksum → Backup → Migrate → Test → Activate → Verify. Có dung lượng tải thực, số extension xử lý và thời gian; không tạo phần trăm giả khi không biết tổng.
5. **Fix PHP và kiểm tra môi trường**: sai `extension_dir`, INI bị PATH/PHPRC che, thiếu ODBC/VC runtime, mismatch DLL. Ưu tiên chẩn đoán và cách sửa có nguồn rõ ràng; giữ module bắt buộc và nguồn cài đúng.

Hướng lâu dài là dùng adapter thao tác theo nhiều bước thay cho chỉ một `updateCommand`, có hooks chuẩn cho prepare, backup, verify và rollback. Cùng cơ chế có thể hỗ trợ migration cấu hình cho runtime khác.

## Kiểm thử trước khi bật cập nhật thật

- 8.5 patch cùng ABI: DLL ngoài hợp lệ được giữ; DLL chuẩn dùng bản mới; trạng thái bật/tắt được bảo toàn.
- Sai TS/NTS, x86/x64, API, compiler hoặc debug: chặn tái sử dụng DLL.
- Cấu hình có đường dẫn tuyệt đối, nhiều INI, PHPRC và PHP_INI_SCAN_DIR: staging không nạp nhầm cấu hình đang hoạt động.
- Có startup warning dù exit code 0, thiếu extension bắt buộc hoặc DLL phụ thuộc: không kích hoạt.
- Download sai checksum, archive path traversal, hết dung lượng, hủy tác vụ, process crash và file đang bị khóa: khôi phục hoặc giữ bản cũ và ghi journal đúng.
- Hai PHP trong PATH: U tác động đúng bản theo đường dẫn; không nâng 8.2 thành 8.5 do dùng chung tên `php`.
- Update All giữ giới hạn nhánh, không sửa runtime do công cụ khác quản lý khi chưa có adapter.
- Kiểm thử archive PHP/extension thật trong thư mục cô lập, không dùng C:\php hoặc bộ FrankenPHP đang cài làm nơi thử nghiệm.

## Tài liệu nguồn

- [PHP: Installing a PHP extension on Windows](https://www.php.net/manual/en/install.pecl.windows.php): điều kiện chọn DLL, cấu hình nạp và lỗi phụ thuộc/build.
- [PHP: The configuration file](https://www.php.net/manual/en/configuration.file.php): thứ tự tìm INI, PHPRC, SAPI và PHP_INI_SCAN_DIR.
- [Microsoft PHP SQL Server driver requirements](https://learn.microsoft.com/en-us/sql/connect/php/system-requirements-for-the-php-sql-driver?view=sql-server-ver17): biến thể driver theo phiên bản PHP, thread safety, kiến trúc và yêu cầu ODBC.
- [PHP Installer for Extensions](https://github.com/php/pie): installer chính thức cho extension; tích hợp khi package tương ứng hỗ trợ runtime đích, không giả định mọi DLL đều đã có package.
