import { canUpdate, type RepairOption, type Tool } from './types.js';
import { transient } from './retry.js';
import { isPnpmSelf } from './providers.js';

/** Only allow known maintenance commands; never execute text extracted from an error. */
export function suggestRepair(tool: Tool, error: string): RepairOption {
  const result: RepairOption = { toolId: tool.id, name: tool.name, error, detail: '' };
  const manual = (detail: string) => ({ ...result, detail });
  if (tool.manager === 'php-portable') {
    if (/--recover|transaction.*gián đoạn/i.test(error)) return manual('Xem Info → JOURNAL hoặc --transactions; khôi phục đúng checkpoint bằng --recover <id>, sau đó R quét lại.');
    if (/ABI|compiler|architecture|debug|nhánh/i.test(error)) return manual('Build PHP không tương thích. Giữ nguyên nhánh, TS/NTS, kiến trúc và compiler; xem Info → EXT. Không sao chép DLL khác ABI.');
    if (/extension|startup|ODBC|DLL|INI/i.test(error)) return manual('Xem Info → EXT và log bước validate: kiểm tra DLL, ODBC/VC runtime, php.ini và extension_dir. Bản cũ được giữ/phục hồi; không tự bỏ extension bắt buộc.');
    if (/checksum|SHA-256/i.test(error)) return manual('Archive không khớp checksum chính thức. R quét metadata mới rồi thử lại; không bỏ kiểm tra checksum.');
  }
  if (!canUpdate(tool)) return manual(`Không chạy sửa: trạng thái ${tool.status}. Quét lại và kiểm tra policy/phiên bản trước.`);
  if (/EACCES|EPERM|permission denied|access denied|0x80070005/i.test(error)) return manual('Kiểm tra quyền ghi và PATH bằng Y; đóng ứng dụng đang dùng tệp. Chạy lại bằng tài khoản sở hữu bản cài.');
  if (/EBUSY|ENOTEMPTY|being used by another process|sharing violation|file.*locked/i.test(error)) return manual('Đóng ứng dụng/terminal đang giữ tệp rồi quét lại. Tool không tự dừng tiến trình khác hoặc xóa thư mục cài đặt.');
  if (/401\b|403\b|unauthorized|forbidden|authentication|certificate|SELF_SIGNED|CERT_HAS_EXPIRED/i.test(error)) return manual('Kiểm tra đăng nhập, token, proxy và chứng chỉ của nguồn cài rồi quét lại. Không bỏ xác thực hoặc kiểm tra TLS.');
  if (/PATH vẫn chạy|phiên bản đang cài đã đổi|không xác minh|không đọc được phiên bản|chưa khớp phiên bản/i.test(error)) return manual('Nhấn Y để kiểm tra PATH và bản cài trùng; mở terminal mới rồi R quét lại trước khi cập nhật.');
  if (tool.manager === 'pnpm' && isPnpmSelf(tool.packageName ?? tool.name) && /ERR_PNPM_GLOBAL_PNPM_INSTALL|pnpm self-update/i.test(error)) {
    result.repair = { kind: 'pnpm-self', reason: 'Dùng pnpm self-update thay cho pnpm add -g để cập nhật chính pnpm.', commands: [] };
  } else if (tool.manager === 'npm' && /EINTEGRITY|TAR_BAD_ARCHIVE|Z_DATA_ERROR|cache.*(?:corrupt|integrity)|(?:corrupt|integrity).*cache/i.test(error)) {
    result.repair = { kind: 'npm-cache', reason: 'Xác minh cache npm rồi thử lại cập nhật theo phiên bản đã duyệt.', commands: [['npm', 'cache', 'verify']] };
  } else if (tool.manager === 'winget' && /0x8a15000f|source data is missing|failed.*(?:open|update).*source|source.*(?:index|corrupt)/i.test(error)) {
    result.repair = { kind: 'winget-source', reason: 'Làm mới chỉ mục nguồn WinGet rồi chạy lại updater.', commands: [['winget', 'source', 'update', '--disable-interactivity']] };
  } else if (transient({ code: 1, stdout: '', stderr: error, cancelled: false, timedOut: false })) {
    result.repair = { kind: 'retry', reason: 'Lỗi kết nối tạm thời: thử lại updater với retry/backoff đã cấu hình.', commands: [] };
  } else return manual('Chưa có cách sửa tự động cho lỗi này. Xem log đầy đủ (Enter), chẩn đoán (Y), sửa nguồn cài rồi R quét lại hoặc T thử lại.');
  return { ...result, detail: result.repair.reason };
}
