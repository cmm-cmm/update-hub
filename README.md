# CLI Update Hub 3.2

TUI nhiều màu để kiểm tra và cập nhật công cụ CLI trên Windows. Tự quét khi khởi động, nhận diện nguồn cài, chạy nhiều tiến trình con cùng lúc, hiển thị log trực tiếp và lưu đầy đủ log ra đĩa.

**Repository:** [cmm-cmm/updatehub](https://github.com/cmm-cmm/updatehub) · **Lệnh chạy:** `updatehub` · **Gói npm:** `cli-update-hub` · **Phiên bản:** `3.2.0`

Xây bằng **TypeScript + React + Ink**, chạy trên **Node.js 22+**. Đã kiểm tra trên Windows với Node 26 và npm 12. Windows là nền tảng được hỗ trợ chính; npm/native có thể chạy trên hệ điều hành khác nhưng chưa kiểm thử.

## Tính năng chính

| Chức năng | Hành vi |
| --- | --- |
| Nhận diện công cụ | Claude, Codex, Copilot, Antigravity, Herdr, Git, Lazygit và CLI tùy chỉnh; nhận diện nguồn cài trước khi cập nhật |
| Nguồn package | npm global, pnpm, pipx, uv tool, .NET tools, Cargo và Homebrew khi có trên máy |
| TUI | Danh sách mặc định chỉ hiện phần mềm đã cài; cửa sổ Info, Worker, log và thanh thao tác; bố cục cố định khi di chuyển con trỏ |
| Worker song song | 1–16 worker, ưu tiên hàng đợi, tạm dừng/hủy riêng và khóa theo tài nguyên giữa các phiên |
| Giới hạn phiên bản | Patch/minor/major, khoảng phiên bản, bỏ qua một release và pin đích khi updater hỗ trợ |
| PHP portable | Chỉ một executable được cấu hình; staging, checksum, chuyển INI/extension tương thích, backup và rollback đầy đủ |
| Theo dõi và phục hồi | Journal từng bước, recovery khi gián đoạn, log xoay vòng và báo cáo đã che thông tin nhạy cảm |
| Tự động hóa | Chế độ không TUI/JSON, cache metadata, lịch chạy Windows và thông báo desktop |

Quản lý runtime Python chưa triển khai. Provider pipx/uv tool hiện có quản lý ứng dụng CLI riêng. Rollback của các nguồn khác phụ thuộc adapter; PHP portable có backup runtime/INI/ext đầy đủ.

Ứng dụng tự bỏ qua chính package `cli-update-hub` trong npm/pnpm global: không hiển thị, không truy vấn registry và không đưa vào U/Update All/Fix/Resume. Cập nhật updatehub từ terminal riêng sau khi thoát TUI.

Nếu chưa có profile PHP, lần quét đầu nhận diện PHP đang ưu tiên trong PATH, phân giải executable thực và INI đang nạp rồi ghim đúng một môi trường. Profile đã tắt hoặc có đường dẫn rõ ràng được giữ nguyên. Mở **S → P** để chọn lại PHP qua PATH/thư mục/executable hoặc dùng `updatehub --configure-php auto`; thay đổi cấu hình không nâng cấp PHP.

### Trạng thái cập nhật và hiệu suất

| Trạng thái | Ý nghĩa |
| --- | --- |
| CURRENT | Đã ở bản hiện tại hoặc mới hơn bản registry cung cấp |
| UNAVAILABLE | Cập nhật không khả dụng: gói local/file/link/git, gói private do người dùng quản lý hoặc registry không có release phù hợp |
| CHECK LATER | Chưa kiểm tra được: mất kết nối, quyền truy cập hoặc metadata không hợp lệ; không tự chạy updater |
| ERROR | Một tác vụ cập nhật/rollback đã thất bại; xem log và Fix |

Gói cài từ nguồn trên máy vẫn hiện phiên bản đang cài nhưng không bị truy vấn public registry hoặc đưa vào Update All. Npm registry miss được cache theo TTL; R/--refresh kiểm tra lại ngay. Lệnh --check trả exit 1 nếu có CHECK LATER, nhưng UNAVAILABLE không làm phiên kiểm tra thất bại.

Stdout/stderr được ghi đầy đủ và gửi cho chế độ văn bản, còn TUI nhận cập nhật gộp khoảng 15 lần/giây khi chỉ có output mới. Các bước quan trọng vẫn cập nhật ngay. HTTP metadata và tiến trình quét dùng chung giới hạn worker. Registry config được đọc một lần mỗi lượt quét; cache hit không khởi chạy lại metadata CLI. Npm list có ELSPROBLEMS vẫn giữ inventory đọc được thay vì làm mất toàn bộ danh sách.

Tài liệu: [PHP, policy, recovery và log](docs/runtime-management.md) · [Kết quả kiểm chứng 3.1.0](docs/validation-3.1.0.md).

**U** cập nhật ngay công cụ tại con trỏ; **A** chạy **Update All** cho toàn bộ công cụ đủ điều kiện; **I** mở **Info**; **E** mở **Fix Update**. Thanh nút có **Q Exit** để thoát và lưu log.

## Chạy ngay

### Lấy mã nguồn từ GitHub

Repository được đặt ở chế độ **private**. Tài khoản dùng để clone cần được cấp quyền truy cập.

```powershell
gh repo clone cmm-cmm/updatehub
cd updatehub
npm ci
npm run build
npm start -- --demo
```

Hoặc clone bằng Git: `git clone https://github.com/cmm-cmm/updatehub.git`. Bỏ `--demo` khi muốn quét công cụ thật. Chế độ quét không tự cập nhật; U/A hoặc các cờ thực thi mới bắt đầu cập nhật.

### Phát triển và kiểm tra

```powershell
npm run dev -- --demo
npm run check
npm test
npm run build
```

Mã nguồn nằm trong `src/`, kiểm thử trong `test/`, script đóng gói/thông báo/lịch chạy trong `scripts/`, tài liệu trong `docs/`. Bộ kiểm chứng 3.1.0 có 98 bài kiểm thử đạt, cùng kiểm thử cập nhật/rollback PHP thật trên bản sao cô lập.

Dependency lockfile được lưu trong repo; dùng `npm ci` để cài theo lockfile. Không commit cấu hình máy thật, `.env`, thông tin đăng nhập, log hoặc thư mục dữ liệu runtime. Repo dùng `UNLICENSED`, chưa cấp giấy phép phân phối lại và chưa phát hành package lên npm registry.

### Cài bằng npm từ bản build

Yêu cầu Node.js 22 trở lên. Trong thư mục dự án:

```powershell
npm run package
npm install -g ".\release\cli-update-hub-3.2.0.tgz"
updatehub --version
updatehub
```

File `release/cli-update-hub-3.2.0.tgz` có thể chép sang máy khác và cài bằng cùng lệnh `npm install -g <đường-dẫn-file>`. npm tải dependencies khi cài; không cần TypeScript hay mã nguồn trên máy đích. Sau khi cài, dùng `updatehub --demo`, `updatehub --check`, `updatehub --help`; các cờ giống `npm start -- ...` bên dưới. Trên PowerShell có thể dùng `updatehub.cmd` nếu policy của máy chặn shim `.ps1`.

Gói chứa JavaScript đã build, cấu hình ví dụ và script thông báo/lịch chạy. Config, log, cache, lịch sử và dependencies trên máy phát triển được loại khỏi tarball. `prepack` tự build lại khi chạy `npm pack`; `npm run package` lưu tarball vào `release/`.

Dữ liệu mặc định nằm tại **`%LOCALAPPDATA%\updatehub`** trên Windows: `update-hub.config.json`, `preferences.json`, `history/`, `logs/`, `transactions/` và `locks/`. Chạy từ thư mục khác vẫn dùng chung dữ liệu. `--config`, `--data-dir`, `--log-dir` cho phép đổi nơi lưu; khóa tài nguyên và journal thật luôn dùng thư mục trung tâm để hai cấu hình không cập nhật trùng nguồn cài. Lần chạy mặc định sẽ nhập cấu hình/lựa chọn/lịch sử cũ từ workspace nếu file trung tâm tương ứng chưa có; không ghi đè dữ liệu đã có. Log lịch sử cũ vẫn tham chiếu đường dẫn cũ. Gỡ gói bằng `npm uninstall -g cli-update-hub` giữ lại dữ liệu.

Bản build hiện dùng để cài từ file; package vẫn có `private: true`. Để phát hành lên npmjs cần chọn tên/scope thuộc tài khoản của bạn, quyết định giấy phép, bỏ `private` và đăng nhập npm trước khi publish. Hướng dẫn chính thức: [npm pack](https://docs.npmjs.com/cli/v11/commands/npm-pack/) và [bin/files trong package.json](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/).

### Chạy từ mã nguồn

Trong thư mục dự án:

```powershell
.\start.ps1
```

Hoặc mở `start.cmd`. Launcher cài dependencies nếu cần, build rồi mở TUI. Terminal tối thiểu **65 × 24**, nên dùng **Windows Terminal 120 × 36 trở lên**, font Cascadia Mono và nền tối.

Cách chạy thủ công:

```powershell
npm ci
npm run build
npm start
```

Ứng dụng tự quét khi mở. Di chuyển con trỏ đến công cụ rồi nhấn **U** để cập nhật công cụ đó; **A** cập nhật tất cả mục đủ điều kiện ngay, bỏ qua bộ lọc và lựa chọn. Cả hai thao tác chạy trực tiếp trong worker. Có thể đánh dấu bằng **Space** rồi nhấn **N** để cập nhật riêng các mục đánh dấu. Nhấn **I** xem thông tin, **W** xem worker, **Q** thoát. Các phím này nhận cả chữ thường và chữ hoa, không cần giữ Shift. Muốn kiểm tra bằng dữ liệu mô phỏng:

```powershell
npm start -- --demo
```

Xem bố cục [dashboard](docs/preview.txt), [Info](docs/preview-info.txt) và [Worker](docs/preview-workers.txt). Màu sắc và animation hiển thị trong TUI thực tế; dữ liệu demo không phải phiên bản hiện hành.

## Các chế độ

```powershell
# Tự quét rồi cập nhật; 6 worker
npm start -- --yes --workers 6

# Chỉ quét và in kết quả, không cập nhật
npm start -- --check
npm start -- --check --json

# Xem các lệnh sẽ chạy, không thực thi cập nhật
npm start -- --yes --dry-run --no-tui

# Chạy tự động trong Task Scheduler / terminal không tương tác
npm start -- --yes --no-tui

# Cấu hình và thư mục log riêng
npm start -- --config "D:\my-config.json" --log-dir "D:\update-logs"

# Bỏ các dòng npm global bổ sung
npm start -- --no-npm

# Chọn nguồn bổ sung hoặc tắt toàn bộ nguồn bổ sung
npm start -- --providers pnpm,dotnet,cargo
npm start -- --no-providers

# Nhóm, chính sách và lịch sử
npm start -- --group "AI CLI" --yes
npm start -- --same-major --yes
npm start -- --history
npm start -- --history --json
npm start -- --resume
npm start -- --check --export result.json

# Chỉ duyệt kế hoạch, không cập nhật
npm start -- --plan
npm start -- --plan --json

# Xem kế hoạch cập nhật tất cả / thực hiện sau khi đã xem
npm start -- --update-all
npm start -- --update-all --yes

# Nhận diện lỗi và xem phương án sửa / thực hiện sửa
npm start -- --fix all
npm start -- --fix all --yes
npm start -- --fix pnpm:@pnpm/exe --yes --dry-run

# Kiểm tra metadata mới / không dùng cache / hiện toàn bộ danh mục hỗ trợ
npm start -- --check --refresh
npm start -- --check --no-cache
npm start -- --check --all-supported
```

`--no-npm` vẫn cho phép cập nhật một CLI có sẵn như Codex nếu CLI đó thực sự được cài qua npm. Không có TTY thì ứng dụng tự dùng chế độ văn bản; chỉ cập nhật khi có `--yes` hoặc `--resume`. `--check` luôn chỉ quét, kể cả nếu có `--yes`; không dùng cùng `--resume`.

## Công cụ và nguồn cập nhật

| Công cụ | Cách xử lý |
| --- | --- |
| Claude Code | npm nếu CLI thuộc npm global; bản native dùng `claude update` |
| Codex CLI | npm hoặc WinGet khi xác định được nguồn; bản đi kèm Codex app hiển thị `MANAGED`, cập nhật qua ứng dụng |
| GitHub Copilot | npm, WinGet hoặc `copilot update`; VS Code shim dùng updater của CLI đang được shim gọi |
| Antigravity CLI (`agy`) | Đọc phiên bản và manifest chính thức trên Windows; chỉ dùng `update` / `--update` nếu được công bố trong `agy --help`; các bản tự cập nhật nền hiển thị nguồn `auto` |
| Herdr | `herdr update`; nếu nhận diện được đường dẫn Scoop/Chocolatey thì dùng package manager |
| Lazygit, Git | WinGet trên Windows; hỗ trợ nhận diện Scoop/Chocolatey theo đường dẫn cài |
| npm global | Tự liệt kê mọi gói bằng `npm list -g --depth=0 --json`, so với dist-tag `latest`, cập nhật từng gói |
| pnpm global | Gói thường dùng `pnpm add -g`; chính pnpm (`pnpm` / `@pnpm/exe`) dùng `pnpm self-update` và xác minh bằng `pnpm --version` |
| pipx | Đọc `pipx list --json`, kiểm tra PyPI, cập nhật bằng `pipx upgrade` |
| uv tool | Đọc `uv tool list`, kiểm tra PyPI, cập nhật bằng `uv tool upgrade` |
| .NET tools | Đọc `dotnet tool list --global`, kiểm tra NuGet, cập nhật từng tool |
| Cargo | Đọc `cargo install --list`, kiểm tra crates.io, cập nhật bằng `cargo install --locked` |
| Homebrew | Đọc `brew info --json=v2 --installed`, cập nhật formula/cask riêng; bỏ qua formula đã pin |
| CLI khác | Nhấn C để thêm ngay trong TUI, hoặc khai báo `customTools` |

Danh sách chỉ hiển thị CLI tìm thấy trong PATH và package đã có trong inventory của nguồn cài. CLI chưa có, kể cả CLI tùy chỉnh, được bỏ qua trong cả TUI và kết quả JSON. Bản đi kèm ứng dụng khác, bản từ git/URL hoặc chưa xác định nguồn được ghi `MANAGED`; thêm cấu hình riêng nếu cần. Cập nhật package được xác minh bằng inventory của đúng manager; CLI native được xác minh qua PATH.

**Z** chuyển giữa **installed only** và **all supported**. Chế độ tất cả thêm các CLI tích hợp/custom chưa tìm thấy với trạng thái `MISSING`; các mục này chỉ để xem, không được chọn cập nhật và không tự cài đặt. Z đưa nhóm/bộ lọc/tìm kiếm về tất cả để danh mục không bị che. Lựa chọn hiển thị được ghi nhớ; mặc định mới luôn chỉ hiện công cụ đã cài. CLI có cờ `--all-supported`; không có cờ này thì JSON vẫn chỉ trả công cụ đã tìm thấy. Danh mục không liệt kê toàn bộ registry npm/PyPI.

Bố cục dùng chiều cao cố định cho bảng, vùng chi tiết, worker và log; di chuyển con trỏ hoặc nhận output dài chỉ thay nội dung bên trong. Ứng dụng lấy kích thước terminal hiện tại và tính lại bố cục khi bạn resize cửa sổ. Terminal nhỏ dùng thanh thống kê gọn và ít dòng log hơn; terminal rộng có thêm vùng chi tiết. Dòng cuối và cột cuối được chừa trống để tránh Windows Console tự cuộn.

## Update All và Fix Update

**U/u** cập nhật ngay đúng công cụ đang được con trỏ trỏ tới, kể cả khi chưa đánh dấu. **A/a** chạy **UPDATE ALL** ngay cho mọi mục đủ điều kiện trong toàn bộ inventory, kể cả khi đã bỏ chọn hoặc đang bị tìm kiếm/nhóm/bộ lọc che. Mục chưa cài, đã ở phiên bản hiện hành, `HELD`, `MANAGED` và công cụ bị tắt không được cập nhật. Policy cùng major và bỏ qua phiên bản vẫn áp dụng. Hệ thống vẫn pin phiên bản khi adapter hỗ trợ, kiểm tra phiên bản trước/sau và ghi log. Cả U và A không mở màn hình xác nhận. **N/n** chạy các mục đánh dấu; **Ctrl+A** chọn/bỏ chọn trong bộ lọc. `--dry-run` chỉ ghi lệnh cho mọi thao tác. CLI `--update-all` vẫn chỉ xem kế hoạch; thêm `--yes` để thực hiện. Không kết hợp `--group` với `--update-all`.

**I/i** mở **INFO** với thẻ phiên bản/nguồn cài, màu trạng thái và ba tab **1 Overview**, **2 Commands**, **3 Runtime**. Overview có PATH, policy, metadata và rollback; Commands có lệnh kiểm tra/cập nhật; Runtime có Node, nền tảng và vị trí cấu hình/dữ liệu/log. Dùng 1/2/3 hoặc ←→ đổi tab, ↑↓/PgUp/PgDn hoặc Home/End cuộn nội dung. Terminal rộng có thêm bảng tóm tắt bên phải. Enter/D mở log đầy đủ của công cụ; Esc về danh sách; Q Exit thoát ứng dụng. Tab đưa focus vào các nút, ←→ chọn rồi Enter thực hiện. Info vẫn mở được khi worker đang chạy hoặc danh sách trống. Trong chi tiết, I mở Info; N bỏ qua phiên bản.

Thanh nút dashboard gồm **Update**, **Update All**, **Info**, **Jobs**, **Fix**, **Exit**. Tab chuyển lần lượt bảng → log → thanh nút; dùng ←→ và Enter khi focus ở thanh nút. Q Exit dừng các tiến trình đang chạy, chờ ghi kết quả và thoát. Trên Info/Worker, dùng Esc để quay về dashboard.

**E** trên dashboard mở danh sách lỗi hiện tại và lỗi cập nhật thật gần nhất còn khớp nguồn cài/phiên bản sau khi mở lại ứng dụng. E trong chi tiết chỉ xem công cụ đó. D xem lỗi đầy đủ và hướng dẫn; Enter duyệt kế hoạch sửa mục đang trỏ; A duyệt tất cả phương án được hỗ trợ. Mục cần xử lý thủ công có nhãn hướng dẫn.

| Lỗi nhận diện | Cách xử lý |
| --- | --- |
| `ERR_PNPM_GLOBAL_PNPM_INSTALL` khi cập nhật chính pnpm | Dùng `pnpm self-update <version>` theo adapter đã sửa |
| npm `EINTEGRITY`, archive/cache hỏng | Chạy `npm cache verify`, sau đó thử lại updater theo phiên bản đã duyệt |
| Chỉ mục nguồn WinGet bị thiếu/lỗi | `winget source update --disable-interactivity`, sau đó thử lại updater |
| Kết nối tạm thời, HTTP 429/502/503/504 | Thử lại bằng retry/backoff đang cấu hình |
| Quyền truy cập, tệp đang dùng, đăng nhập/chứng chỉ, PATH trùng, lỗi khác | Hiển thị hướng dẫn; dùng Y chẩn đoán, sửa nguyên nhân rồi R quét lại |

Các bước sửa được duyệt cùng lệnh cập nhật, chạy trong worker và khóa tài nguyên của nguồn cài, có thể hủy và ghi log lệnh/output/mã thoát. Nếu bước sửa thất bại hoặc bị hủy thì updater không chạy. Dry-run chỉ ghi lệnh, không sửa cache hay phần mềm. Đây là các cách xử lý lỗi đã nhận diện; kết quả còn phụ thuộc nguyên nhân thực tế và nguồn cài. CLI `--fix all` hoặc `--fix <tool-id>` chỉ xem; `--yes` thực hiện, `--plan` luôn chỉ xem và `--json` xuất cả hướng dẫn lẫn kế hoạch.

Chính npm/pnpm được cập nhật sau các tác vụ sử dụng chúng. Pnpm self-update chạy từ một thư mục tạm trống để tránh sửa trường `packageManager` của dự án; đọc phiên bản đang hoạt động thay vì tin inventory `@pnpm/exe` cũ. Xem [hành vi self-update chính thức](https://pnpm.io/cli/self-update), [npm cache verify](https://docs.npmjs.com/cli/v8/commands/npm-cache/) và [WinGet source update](https://learn.microsoft.com/en-us/windows/package-manager/winget/source).

`CURRENT` khi quét nghĩa là không có bản cao hơn trong nguồn đang kiểm tra. `AVAILABLE` nghĩa là đã tìm thấy bản mới. `CHECK+UPD` nghĩa là updater chính thức sẽ kiểm tra kênh và cài nếu cần khi nhấn U; cột `LATEST` để trống khi không có API kiểm tra riêng. Không dùng phiên bản npm để suy đoán kênh stable/preview của một bản native.

Antigravity hiện dùng cơ chế [tự cập nhật nền và khóa updater](https://antigravity.google/docs/cli/troubleshooting/). Manifest Windows lấy từ endpoint được công bố trong [bộ cài PowerShell chính thức](https://antigravity.google/cli/install.ps1). Update Hub không thay thế thủ công binary của những bản chỉ có updater nền.

## Phím tắt

| Phím | Thao tác |
| --- | --- |
| ↑/↓ hoặc J/K | Di chuyển trong bảng / log đang focus |
| Space | Chọn / bỏ chọn công cụ |
| A / a | Update All: cập nhật ngay tất cả mục đủ điều kiện, bỏ qua bộ lọc/lựa chọn |
| U / u | Cập nhật ngay công cụ tại con trỏ |
| Ctrl+A | Chọn / bỏ chọn các mục có thể cập nhật trong danh sách đang lọc |
| I / i | Info: thông tin công cụ, runtime, policy và vị trí log |
| N / n | Cập nhật ngay các mục đánh dấu |
| E | Fix Update: lỗi, phương án sửa và hướng dẫn |
| Z | Hiện/ẩn CLI hỗ trợ chưa được tìm thấy; mặc định chỉ hiện công cụ đã cài |
| W | Điều khiển worker và hàng đợi |
| X | Mở kế hoạch rollback nếu có adapter và điểm khôi phục |
| Y | Chẩn đoán PATH, phiên bản từng bản và quyền ghi |
| Enter hoặc D | Mở chi tiết, đường dẫn, lệnh, phiên bản trước/sau và toàn bộ log |
| H | Lịch sử; Enter mở phiên rồi mở log của từng công cụ |
| S | Cài đặt worker, retry, thông báo, policy mặc định và nguồn quét |
| C | Form thêm CLI tùy chỉnh bằng executable và mảng arguments JSON |
| V | Lọc tất cả / có bản mới / đang chạy hoặc chờ / lỗi / được chọn |
| O | Sắp xếp mặc định / tên / trạng thái / nguồn / ưu tiên |
| g / G | Đổi nhóm và chọn nhóm đó / lưu các mục đánh dấu thành nhóm mới |
| P | Tăng ưu tiên công cụ đang chọn, tuần hoàn 0–9 |
| M / N trong chi tiết | Bật/tắt giới hạn cùng major / bỏ qua hoặc bỏ bỏ qua bản mới nhất |
| T | Chạy lại mục lỗi/hủy của phiên hiện tại |
| B | Quét lại và tiếp tục công việc từ lịch sử |
| r / Shift+R | Quét có cache / buộc lấy metadata mới |
| + / - | Tăng / giảm số worker, 1–16, kể cả khi đang chạy |
| [ / ] | Chuyển trang worker nếu cửa sổ không đủ chỗ hiển thị tất cả |
| / | Tìm theo tên, nguồn cài hoặc nhóm; Enter kết thúc nhập |
| Tab | Chuyển focus bảng → log → thanh nút; ←→ chọn nút và Enter thực hiện |
| PgUp / PgDn | Cuộn lịch sử log |
| F | Lọc log của công cụ đang chọn |
| l / L | Chữ thường trở về log trực tiếp / Shift+L mở lịch chạy Windows |
| Esc | Dừng worker và hủy hàng đợi; khi rảnh thì xóa tìm kiếm |
| Ctrl+C | Dừng tác vụ đang chạy; khi rảnh thì thoát |
| Q | Dừng worker, lưu kết quả và thoát |
| ? | Mở / đóng trợ giúp |

## Worker và ghi log

Mặc định **4 worker**. Mỗi job tạo tiến trình con thật, đọc stdout/stderr theo luồng để UI vẫn phản hồi. Các job độc lập chạy song song. Mỗi nguồn ghi npm, WinGet, Scoop hoặc Chocolatey chỉ chạy một tác vụ ghi cùng lúc để tránh tranh chấp thư mục cài đặt và installer. Việc nâng cấp chính npm luôn thực hiện cuối cùng. Các truy vấn npm khi quét được chạy song song.

Các nguồn mới cũng có khóa riêng. Job có ưu tiên cao hơn chạy trước; những job cùng ưu tiên giữ thứ tự. Trạng thái `LOCK npm` / `LOCK winget` cho biết mục đang chờ nguồn cài. Mặc định thử lại tối đa 2 lần với chờ 2s, 4s cho lỗi mạng tạm thời; không tự thử lại lỗi quyền, tham số, checksum hoặc lỗi xác minh phiên bản. Worker hiển thị `RETRY` trong khi chờ. Hai phiên Update Hub cùng data directory không cập nhật đồng thời; khóa của tiến trình đã thoát được thu hồi khi mở phiên mới.

Bảng **WORKERS** luôn hiện, kể cả trên terminal hẹp. Mỗi worker có ID `W01`–`W16` cố định, tên tác vụ hiện tại, giai đoạn `CHECK` / `FIX` / `UPDATE` / `VERIFY`, thời gian chạy và output gần nhất. Nếu CLI in phần trăm, worker hiển thị số và thanh tiến độ tương ứng; nếu không, hiển thị giai đoạn và animation chờ. Phần trăm của toàn phiên tính từ số tác vụ hoàn tất. Worker rảnh do đang chờ khóa package manager vẫn hiện riêng; số mục trong hàng đợi nằm ở tiêu đề. Dùng `[` và `]` để xem các trang worker khi cần. Giới hạn worker cũng áp dụng cho tiến trình quét.

Màn hình **W / Worker Control** có bốn thẻ thống kê **Active / Queued / Done / Errors**, các ô worker nhiều màu kèm tiến trình, thời gian và output gần nhất. Terminal rộng hiển thị lưới hai cột và **Task Inspector** cho tác vụ đang chọn. Tab hoặc 1/2 đổi giữa Workers và Queue; ↑↓/←→ chọn, PgUp/PgDn chuyển trang, Home/End tới đầu/cuối. Hàng đợi hiển thị phiên bản, nguồn cài, ưu tiên và khóa đang chờ. Các nút cuối màn hình: Space Pause/Resume, X Stop riêng, +/- Size, Esc Back và Q Exit. Thanh tiến độ toàn phiên hiển thị số tác vụ hoàn tất; worker chỉ hiển thị phần trăm khi tiến trình cung cấp dữ liệu.

Trong **W**, Tab chuyển workers/queue. **X** dừng riêng worker hoặc bỏ job đang chờ; **Space** tạm ngừng/tiếp tục nhận job mới; **+/-** đổi giới hạn; **P** đổi ưu tiên job đang chờ. Giảm giới hạn không dừng job đang chạy: slot dư nghỉ sau khi hoàn tất. Hủy riêng một worker không hủy các worker khác.

Mỗi lệnh có timeout; nhấn Esc để kết thúc cây tiến trình trên Windows và hủy job chưa chạy. Dừng installer không hoàn tác các thay đổi nó đã thực hiện: nhấn R để kiểm tra lại trước khi thử tiếp. Với bộ cài cần quyền quản trị, chạy terminal bằng Administrator nếu tác vụ báo thiếu quyền; ứng dụng không tự nâng quyền hay tự đóng các CLI đang mở.

Mỗi phiên tạo một thư mục `logs/<thời gian>-<id>/`:

```text
session.jsonl       Sự kiện có timestamp, tool, level, message
claude.log          Lệnh, stdout, stderr, exit code, xác minh phiên bản
npm_pm2.log         Log riêng cho từng gói npm
summary.json        Kết quả gần nhất, phiên bản, trạng thái, thời gian từng job
```

TUI giữ 1.000 sự kiện gần nhất trong bộ nhớ; log trên đĩa được ghi liên tục. Đường dẫn log hiện trong TUI và in lại khi thoát. Exit code: `0` hoàn tất, `1` có lỗi công cụ / tham số, `130` tác vụ bị hủy.

Nhấn Enter trên công cụ để đọc toàn bộ log có xuống dòng theo chiều rộng cửa sổ. ↑↓/PgUp/PgDn cuộn, Home đến đầu, End/F theo dõi phần mới. Lịch sử lưu phiên bản trước/sau, số lần thử, thời gian, kết quả và operation ID để không trộn log của các lượt cập nhật trong cùng một TUI.

## Duyệt kế hoạch và rollback

Màn hình kế hoạch dùng cho Fix Update và rollback; CLI `--plan` cũng cho xem trước lệnh. U/A/N trên dashboard chạy trực tiếp. Kế hoạch hiển thị hiện tại → đích, nguồn cài, thay đổi major/minor/patch, lệnh và khả năng rollback. **Space/A** chỉnh phạm vi, **D** xem lệnh dài đầy đủ, **Esc** hủy. Đổi major có nhãn `! MAJOR`; native chưa công bố bản đích có nhãn `UNKNOWN`.

Adapter có pin dùng phiên bản đích cụ thể. Với cập nhật trực tiếp hoặc từ kế hoạch, worker đọc lại bản đang cài; nếu khác bản đã quét thì dừng mục đó và yêu cầu quét lại. Chế độ tự động `--yes` và lịch update không mở màn hình duyệt.

Điểm khôi phục theo phiên bản lưu trước lệnh cập nhật thật ở `<data-dir>/rollback/`. **X** trên dashboard hoặc chi tiết mở kế hoạch rollback; Enter thực hiện và xác minh phải khớp đúng bản đích. Adapter npm, pnpm, Cargo, .NET lưu phiên bản/nguồn cài, không sao lưu binary; bản cũ phải còn được registry cung cấp. Native/WinGet/uv/pipx/Homebrew cần adapter rollback riêng. Custom tool có thể khai báo `rollbackCommand`. Riêng PHP portable có backup đầy đủ runtime/INI/ext và manifest hash, lưu cạnh thư mục PHP; journal trung tâm ghi vị trí phục hồi.

```powershell
# Chỉ xem kế hoạch khôi phục
npm start -- --rollback npm:pm2

# Thực hiện rõ ràng phiên bản khôi phục đã lưu
npm start -- --rollback npm:pm2 --yes
npm start -- --rollback npm:pm2 --yes --dry-run
```

Không tạo điểm khôi phục từ demo/dry-run, không tự rollback sau lỗi và không tự tiếp tục rollback bị dừng. Sau rollback, quét lại để kiểm tra nguồn cài.

## Cache và chẩn đoán

Mặc định cache metadata registry **900 giây**. Phiên bản đang cài và inventory luôn đọc mới. **r** dùng metadata còn hạn; **Shift+R** hoặc `--refresh` thử lấy mới. Nếu truy vấn mới lỗi mạng và cacheFallback bật, có thể dùng bản cũ với nhãn **STALE** và thời điểm kiểm tra. `◷` trong danh sách là cache còn hạn, `!` là stale; chi tiết/kế hoạch có timestamp. `--no-cache` bỏ cả cache và fallback trong lượt đó. Lỗi 404/quyền registry và thao tác hủy không được che bằng cache. TTL/fallback chỉnh trong S.

**Y** hiển thị thứ tự các bản CLI trong PATH, đường dẫn thực, phiên bản từng bản, khả năng ghi thư mục và hướng xử lý lỗi. Chẩn đoán thử tạo rồi xóa file tạm trong thư mục cài liên quan; không tự sửa PATH/ACL hay đóng ứng dụng khác. Ghi được thư mục không bảo đảm thay được executable đang chạy. Package cung cấp tên executable khác tên package có thể chỉ kiểm tra được inventory/thư mục nguồn cài.

```powershell
npm start -- --diagnose git
npm start -- --diagnose npm:pm2 --json
```

## Ghi nhớ và tiếp tục công việc

`<data-dir>/preferences.json` lưu worker, lựa chọn, tìm kiếm, bộ lọc, nhóm và cách sắp xếp. `<data-dir>/history/` lưu checkpoint từng lượt. Mặc định data directory dùng chung tại `%LOCALAPPDATA%\updatehub`; `--data-dir` chọn chỗ khác. Demo dùng thư mục con `demo/`, không lẫn với phiên thật.

Lựa chọn đã bật vẫn được ghi nhớ sau cập nhật. `B` quét lại rồi chạy công việc chưa hoàn tất; `--resume` có cùng luồng tự động. Công cụ đã cập nhật bên ngoài hoặc đã gỡ được ghi nhận bằng một lượt kiểm tra tiếp tục; lịch sử gốc giữ nguyên. `T` chạy lại mục lỗi/hủy của phiên hiện tại.

## Nhóm và chính sách phiên bản

Nhấn `g` để đổi giữa tất cả, AI CLI, Git tools, npm và nhóm riêng. Việc đổi nhóm đồng thời giới hạn các mục được đánh dấu; N chạy các mục đánh dấu trên toàn phiên, U chỉ chạy mục tại con trỏ, A chạy tất cả mục đủ điều kiện. Nhấn `G` để lưu những mục đang đánh dấu thành nhóm mới. Mẫu ID hỗ trợ dấu `*` ở cuối, ví dụ `npm:*`.

Trong chi tiết công cụ, `M` bật giới hạn cùng major; `N` bỏ qua/bỏ bỏ qua phiên bản latest; `P` thay ưu tiên. Tất cả lưu vào `policies` trong config. Có thể bật same-major mặc định ở S hoặc chỉ cho một lượt bằng `--same-major`.

Với npm/pnpm/.NET/Cargo/uv và WinGet, adapter có lệnh pin phiên bản đích. Nếu không có phiên bản phù hợp hoặc adapter không thể bảo đảm giới hạn, trạng thái là `HELD`, không tự cập nhật. pipx/Homebrew/native không có lệnh pin đã được hỗ trợ trong adapter mặc định; có thể thêm `pinCommand` tùy chỉnh có `{version}`. Với WinGet/Homebrew chỉ biết latest của nguồn hiện tại, bỏ qua latest sẽ giữ lại công cụ. Các nguồn Python/NuGet/Cargo dùng registry công khai; bản cài từ git, URL hoặc constraint riêng nên dùng custom adapter.

## Lịch chạy và thông báo

Nhấn **Shift+L** trên dashboard để cấu hình Enabled, giờ HH:mm và chế độ check/update. Enter áp dụng thật vào Task Scheduler. Tắt Enabled rồi Enter để gỡ task của workspace này. Mặc định lịch tắt; chưa chọn giờ thì đề xuất 09:00 giờ Windows hiện tại.

```powershell
# Xem cấu hình sẽ đăng ký, không tạo task
npm start -- --schedule check --at 09:00 --schedule-preview

# Tạo lịch kiểm tra và thông báo mỗi ngày
npm start -- --schedule check --at 09:00

# Hoặc cập nhật các lựa chọn đã lưu
npm start -- --schedule update --at 18:00

npm start -- --schedule status
npm start -- --schedule remove

# Bật thông báo cho một lượt / kiểm tra thông báo desktop
npm start -- --check --notify
npm start -- --notify-test
```

Task chạy PowerShell với cửa sổ ẩn, không lưu mật khẩu hay nâng quyền, và dùng phiên đăng nhập Windows hiện tại. Máy cần bật và tài khoản đã đăng nhập. Thông báo dùng Windows notification area; việc hiển thị còn phụ thuộc cài đặt thông báo của Windows. Check báo số bản mới đã xác định; native ở trạng thái CHECK+UPD cần updater chính thức kiểm tra riêng. Update dùng lựa chọn đã lưu và ghi log như chạy trực tiếp.

Tài liệu nguồn: [pnpm global](https://github.com/pnpm/pnpm.io/blob/main/docs/global-packages.md), [pipx](https://pipx.pypa.io/stable/reference/cli.html), [uv](https://docs.astral.sh/uv/reference/cli/), [.NET tools](https://learn.microsoft.com/en-us/dotnet/core/tools/dotnet-tool-list), [Cargo](https://doc.rust-lang.org/cargo/commands/cargo-install.html), [Homebrew](https://docs.brew.sh/Manpage), [Task Scheduler](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtasktrigger), [Windows NotifyIcon](https://learn.microsoft.com/en-us/dotnet/api/system.windows.forms.notifyicon.showballoontip).

## Cấu hình

Sao chép `update-hub.config.example.json` thành `%LOCALAPPDATA%\updatehub\update-hub.config.json`, hoặc dùng `--config <file>` cho cấu hình riêng. Ví dụ thêm GitHub CLI và bỏ một gói npm:

```json
{
  "workers": 4,
  "timeoutSeconds": 600,
  "scanTimeoutSeconds": 45,
  "includeNpm": true,
  "ignoredNpm": ["cf"],
  "disabledTools": [],
  "customTools": [
    {
      "id": "gh",
      "name": "GitHub CLI",
      "command": "gh",
      "versionCommand": ["gh", "--version"],
      "updateCommand": ["winget", "upgrade", "--id", "GitHub.cli", "--exact", "--source", "winget", "--silent", "--disable-interactivity", "--accept-source-agreements", "--accept-package-agreements"],
      "resource": "winget"
    }
  ]
}
```

Các lệnh là **mảng executable và từng argument**, không phải chuỗi shell. `latestCommand` tùy chọn phải in phiên bản mới nhất ra stdout; nếu bỏ qua thì công cụ có trạng thái `CHECK+UPD`. `resource` dùng để chia sẻ khóa với các công cụ cùng package manager, ví dụ `npm` hoặc `winget`. Dùng cùng `id` với một built-in để thay thế adapter mặc định; `disabledTools` nhận ID như `claude`, `git`, `npm:pm2`.

Form C dùng cùng cấu trúc; nhấn Tab để đổi trường và Enter để lưu, quét lại. `pinCommand` là mảng có placeholder `{version}` cho policy. Ví dụ `"pinCommand": ["winget", "upgrade", "--id", "GitHub.cli", "--exact", "--version", "{version}"]`. Xem file example để biết toàn bộ trường mới như `providers`, `retries`, `retryDelaySeconds`, `policies`, `groups` và `schedule`.

Các trường cache: `"cacheTtlSeconds": 900`, `"cacheFallback": true`. `rollbackCommand` trong form/config là mảng executable/arguments chứa `{version}`; chỉ khai báo khi lệnh thực sự hỗ trợ cài lại bản cũ mà giữ đúng nguồn và kiểu cài đặt.

## Phát triển và kiểm tra

```powershell
npm run dev -- --demo
npm run check
npm test
npm run build
npm run preview
```

Kiểm thử bao gồm giới hạn worker, khóa nguồn cài và khóa giữa các phiên, hủy hàng đợi, timeout và dừng tiến trình thật, log UTF-8, xác minh phiên bản và target policy, sáu adapter, retry, priority, lưu cấu hình, lịch sử/resume, payload scheduler/thông báo và luồng bàn phím của các màn hình. Test dùng fake updater hoặc dữ liệu mô phỏng; không nâng cấp phần mềm hay tạo lịch chạy thật trên máy.

Mã chính: `src/discovery.ts` nhận diện và kiểm tra, `src/pool.ts` điều phối worker, `src/process.ts` quản lý tiến trình, `src/engine.ts` điều khiển và xác minh, `src/ui.tsx` giao diện.
