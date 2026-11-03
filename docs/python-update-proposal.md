# Đề xuất hỗ trợ Python runtime, package và môi trường ảo

Ngày kiểm tra: 2026-11-03. Phạm vi là kiểm tra và đề xuất; không nâng cấp runtime, cài package, chuyển PATH hay thay đổi môi trường Python trên máy.

## Kết quả kiểm tra máy

Python Install Manager đang quản lý bốn runtime CPython x64, bản thường có GIL:

| Runtime | Vị trí dưới `%LocalAppData%\Python` | User-site distributions |
| --- | --- | --- |
| 3.15.0, mặc định của manager | `pythoncore-3.15-64\python.exe` | 0 |
| 3.14.8 | `pythoncore-3.14-64\python.exe` | 0 |
| 3.13.16 | `pythoncore-3.13-64\python.exe` | 157 |
| 3.12.10 | `pythoncore-3.12-64\python.exe` | 31 |

Các alias `WindowsApps\python.exe`, `Local\Python\bin\python.exe` và tên `python3` cần được phân giải và gộp theo executable runtime, tránh hiển thị chúng thành những bản Python độc lập. `pip --version` trả pip 26.2.1 thuộc Python 3.15.

Mỗi CPython có pip trong môi trường base khi kiểm kê bằng chế độ isolated. Đọc riêng metadata của user-site phát hiện các package ở Python 3.13 và 3.12 nêu trên. Vì `-I` bỏ user-site, chỉ kiểm kê bằng `-I` sẽ bỏ sót phần quan trọng này. Các user-site được đọc trực tiếp bằng `importlib.metadata` mà không nạp startup hook hay import các package đó.

Python 3.12 có NumPy, OpenCV, PySide6 và các package khác; Python 3.13 có GDAL, PySide6 Essentials, PyNaCl và nhiều thư viện. Các package native cần được đối chiếu với runtime đích.

Ngoài ra có `C:\msys64\ucrt64\bin\python.exe`, Python 3.14.5, platform `mingw_x86_64_ucrt_gnu`, có GIL. Đây là Python thuộc hệ MSYS2, khác platform `win-amd64` của các bản CPython trên. Không thay runtime này bằng bộ cài CPython Windows thông thường.

Chưa thấy uv/pipx/Conda/Poetry/pyenv trong PATH của phiên kiểm tra. Workspace Auto Update Tool không có manifest Python hay `pyvenv.cfg`; không có dấu hiệu venv/Conda đang được kích hoạt trong shell. Đây không phải kết luận rằng các dự án khác trên toàn máy không có venv: chưa quét toàn bộ ổ đĩa.

## Những khoảng trống trong updatehub

1. `src/discovery.ts`: chưa có inventory Python runtime hay phân giải nhiều alias/runtime trên máy.
2. `src/providers.ts`: đã hỗ trợ ứng dụng qua `pipx` và `uv tool`, nhưng chưa hỗ trợ CPython, Python Install Manager, `uv python`, user-site pip hoặc project venv.
3. `src/policy.ts`: `sameMajor` chỉ giới hạn Python 3.x, không đủ giữ 3.13.x. Cần giới hạn minor/patch và kiểm tra `requires-python` của dự án.
4. `src/providers.ts` dùng SemVer cho metadata PyPI. Đã kiểm tra `parseRegistry('uv', {releases: {'1.0.0': [], '1.0.0.post1': [], '1!2.0.0': []}})` chỉ giữ `1.0.0`. Cần bộ so sánh PEP 440 và xử lý prerelease/postrelease/epoch đúng theo ecosystem.
5. Đọc bản mới từ PyPI hiện chưa đánh giá đầy đủ `Requires-Python`, wheel/platform/ABI, trạng thái yanked và phiên bản Python của môi trường ứng dụng. Latest trên registry có thể chưa cài được vào môi trường đang dùng.
6. Inventory pipx cần tách tên venv/alias khỏi tên distribution chuẩn để truy vấn registry đúng khi có suffix hoặc nhiều bản của một ứng dụng.
7. Xác minh chỉ bằng số phiên bản runtime chưa đủ. Cần kiểm tra package, entry point, interpreter gốc của venv và import native extension.

## Ba loại cập nhật phải được quản lý riêng

| Đối tượng | Hành vi đề xuất |
| --- | --- |
| Runtime Python | Cập nhật patch trong đúng nhánh và đúng nguồn quản lý |
| Package/ứng dụng | Cập nhật trong đúng interpreter/environment; tôn trọng lock và constraint |
| Môi trường ảo | Kiểm tra hoặc tạo lại khi cần; giữ liên hệ với dự án và runtime gốc |

Nâng Python không đồng nghĩa nâng mọi package lên latest. `python -m pip install --upgrade pip` chỉ cập nhật pip. Tất cả lệnh pip phải gắn với executable tuyệt đối của môi trường, tránh dùng `pip` trần đang trỏ về 3.15 cho một môi trường 3.12/3.13.

## Quy tắc tương thích và chuyển môi trường

- Patch cùng nhánh, ví dụ 3.13.a → 3.13.b: ưu tiên cập nhật runtime bằng manager hiện có, giữ package/site và kiểm tra lại. ABI CPython trong cùng minor có tính tương thích khi build cùng cách; vẫn phải kiểm tra package dùng API nội bộ và những ứng dụng quan trọng.
- Minor khác nhau, ví dụ 3.13 → 3.15: cài runtime song song; tạo môi trường mới và cài lại dependencies phù hợp. Không chuyển nguyên `site-packages`, `.pyd`, DLL hoặc `Scripts` sang nhánh mới.
- Wheel phải phù hợp implementation, Python tag, ABI và platform. Có Stable ABI cho một số extension; không mặc định mọi wheel hoặc `.pyd` là liên phiên bản.
- Phải phân biệt CPython/PyPy, x64/x86/ARM64, build thường/free-threaded, debug và MSYS2. Không âm thầm đổi loại build khi cập nhật patch.
- Venv có đường dẫn và entry point phụ thuộc nơi tạo. Tạo ở đường dẫn cuối cùng; không tạo `.venv.new` rồi mặc định đổi tên thành `.venv`. Nếu dùng môi trường theo phiên bản, giữ nguyên vị trí và chuyển tham chiếu cấu hình; nếu tái tạo `.venv`, cần chiến lược backup/restore đảm bảo khôi phục đúng đường dẫn gốc.
- Ưu tiên lockfile và manifest có sẵn. `pip freeze --all` là snapshot hỗ trợ khôi phục, không phải kết quả dependency solver hay lockfile đầy đủ. Gói editable, nguồn Git/local, extras, private index và marker cần được giữ riêng; che token trong log.

## Adapter và phạm vi Update All

Ưu tiên Python Install Manager vì máy đã sử dụng manager này. Adapter đọc `py list --format=json`, nhận diện tag/runtime thực và dùng update theo tag cụ thể. Không gọi update không có tag cho thao tác U, vì có thể tác động nhiều bản.

Local `py help install` đã xác nhận có `--update` và `--dry-run`. Không chạy chúng trong lần kiểm tra này. Sau cập nhật, kiểm tra cả base site-packages, user-site, Scripts và entry points; không suy luận từ việc installer trả exit 0.

Với nguồn khác:

- uv-managed Python: adapter riêng cho `uv python`, độc lập với adapter `uv tool`.
- MSYS2: hiển thị MANAGED, chỉ nâng qua quy trình hệ MSYS2/pacman phù hợp. Không đưa vào cập nhật Python độc lập vì phạm vi giao dịch có thể rộng hơn runtime.
- Conda: dùng adapter Conda và environment manifest, không thay runtime qua CPython installer hoặc dùng pip để nâng Python.
- Ứng dụng có Python nhúng: hiển thị nguồn quản lý của ứng dụng và loại khỏi cập nhật runtime thông thường.
- Python portable hoặc installer cũ: cần nhận diện nguồn và phương thức rollback trước khi bật tự cập nhật.

U cập nhật ngay đối tượng tại con trỏ. A chỉ chạy các profile đủ điều kiện: mặc định patch, nguồn nhận diện được và không đổi interpreter mặc định. Môi trường dự án và nâng minor cần được cấu hình phạm vi trước; không đưa tất cả venv trên máy vào Update All tự động. Không thêm popup xác nhận cho luồng cập nhật đã cấu hình.

## Luồng worker đề xuất

1. Inventory và liên kết runtime ↔ base/user-site ↔ venv ↔ dự án/ứng dụng.
2. Chọn đích theo minor/range, `Requires-Python`, platform và nguồn cài.
3. Snapshot runtime/profile, package metadata/lock, đường dẫn, alias và lệnh kiểm tra.
4. Kiểm tra khả năng giải dependencies/wheel trước; thiếu wheel không tự cài compiler hoặc âm thầm nâng package vượt constraint.
5. Cập nhật patch bằng adapter gốc, hoặc chuẩn bị runtime/môi trường song song khi nâng minor.
6. Xác minh `sys.executable`, phiên bản, prefix/base_prefix, pip đúng môi trường; chạy `pip check` nếu áp dụng, import test được cấu hình và kiểm tra entry points. `pip check` không thay thế import/application test.
7. Chỉ chuyển tham chiếu môi trường khi đạt; lỗi thì giữ hoặc phục hồi bản cũ. Có journal cho hủy tác vụ hoặc process crash, khóa theo môi trường và khóa riêng khi thay alias/runtime của manager.

Tải metadata và chuẩn bị wheel có thể song song; không chạy hai writer vào cùng một environment.

## Giao diện và thứ tự triển khai

1. **Python Inventory**: hiển thị năm runtime trên máy, nhánh, nguồn, executable thật, default và ABI; gộp alias trùng.
2. **Patch updater cho Python Install Manager**: profile 3.12.x/3.13.x/3.14.x/3.15.x, ghi log và xác minh package; giữ default 3.15.
3. **Tab Environments / Packages trong Info**: base/user-site/venv, package count, native extensions, runtime gốc, lockfile và lỗi phụ thuộc. Làm rõ 157 package của Python 3.13 và 31 package của Python 3.12 đang ở user-site.
4. **Migration project/venv**: chỉ quét root được cấu hình, giữ constraint/lock, tạo lại môi trường đúng đường dẫn và có rollback.
5. **Fix Python**: pip trỏ sai runtime, alias/PATH bị che, venv mất base interpreter, thiếu wheel hoặc DLL, lỗi dependency và profile free-threaded/Conda/MSYS2 không đúng.

Đồng thời nên sửa parser PyPI sang PEP 440 để các adapter pipx/uv hiện có không bỏ sót release hợp lệ.

## Các ca kiểm thử cần có

- WindowsApps/Python bin/py cùng trỏ một runtime: gộp dòng và U chỉ cập nhật đúng tag.
- Cập nhật patch giữ user-site hiện có, không đổi runtime mặc định.
- Minor mới không có wheel cho package bắt buộc hoặc không thỏa Requires-Python: chặn chuyển môi trường.
- Phân biệt CPython win-amd64 với Python MSYS2 cùng số phiên bản; không dùng chung binary extension.
- Nhận diện đúng build free-threaded, epoch/postrelease PEP 440, bản yanked và metadata thiếu/hỏng.
- Venv có đường dẫn tuyệt đối, editable package, lock và private index: không làm hỏng entry point hoặc lộ token.
- `pip check` qua nhưng import `.pyd` thất bại: không đánh dấu migration thành công.
- Hết dung lượng, hủy và process crash: checkpoint/rollback không xóa môi trường đang hoạt động.

## Tài liệu nguồn

- [Python on Windows / Python Install Manager](https://docs.python.org/3/using/windows.html)
- [Python virtual environments](https://docs.python.org/3/library/venv.html)
- [CPython API and ABI stability](https://docs.python.org/3/c-api/stable.html)
- [Wheel platform compatibility tags](https://packaging.python.org/en/latest/specifications/platform-compatibility-tags/)
- [PEP 440 version specifiers](https://packaging.python.org/en/latest/specifications/version-specifiers/)
- [pip freeze](https://pip.pypa.io/en/stable/cli/pip_freeze/)
- [uv Python management](https://docs.astral.sh/uv/guides/install-python/)
- [Python in MSYS2](https://www.msys2.org/docs/python/)
