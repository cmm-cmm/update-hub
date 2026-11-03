#!/usr/bin/env node
import React from 'react';
import { parseArgs } from 'node:util';
import { resolve, join } from 'node:path';
import { render } from 'ink';
import { loadConfig, saveConfig, validateConfig, atomicJson } from './config.js';
import { Engine } from './engine.js';
import { SessionLog } from './log.js';
import { App } from './ui.js';
import { Store } from './store.js';
import { scheduleAction, schedulePayload } from './scheduler.js';
import { notifyDesktop } from './notify.js';
import type { ProviderId } from './types.js';
import { displayCommand } from './process.js';
import { applicationDirectory, migrateLegacy } from './paths.js';
import { sanitized, redact } from './secrets.js';
import { applicationVersion } from './application.js';
import { locatePhp } from './php-location.js';
import { run } from './process.js';
import { findExecutable } from './discovery.js';

const help = `CLI UPDATE HUB — TUI cập nhật CLI và npm global

  updatehub                       Tự quét, mở TUI, U cập nhật mục đang trỏ
  updatehub --yes                 Tự quét rồi cập nhật các mục được chọn
  updatehub --check               Quét và in bảng, không cập nhật
  updatehub --check --json        Kết quả quét dạng JSON
  updatehub --yes --no-tui        Cập nhật tự động với log văn bản
  updatehub --dry-run --yes       Chỉ ghi lệnh dự kiến
  updatehub --demo                TUI với dữ liệu mô phỏng
  updatehub --history             Xem các phiên đã lưu
  updatehub --resume              Quét lại rồi chạy tác vụ chưa hoàn tất
  updatehub --plan                Duyệt kế hoạch, không cập nhật
  updatehub --update-all          Xem kế hoạch toàn bộ công cụ đủ điều kiện
  updatehub --update-all --yes    Cập nhật tất cả, bỏ qua bộ lọc/lựa chọn đã lưu
  updatehub --fix all             Xem lỗi và kế hoạch sửa được hỗ trợ
  updatehub --fix all --yes       Sửa rồi thử lại các cập nhật được hỗ trợ
  updatehub --fix pnpm:@pnpm/exe --yes  Sửa một công cụ theo ID
  updatehub --plan --json         Xuất kế hoạch và lệnh cụ thể
  updatehub --rollback npm:pm2    Xem kế hoạch khôi phục
  updatehub --rollback npm:pm2 --yes  Thực hiện rollback đã chỉ định
  updatehub --diagnose git        Chẩn đoán PATH, phiên bản và quyền ghi
  updatehub --group "AI CLI" --yes  Chỉ cập nhật nhóm
  updatehub --same-major --yes    Giới hạn cùng major cho updater có pin
  updatehub --level patch --yes   Chỉ nâng patch, giữ nguyên major/minor
  updatehub --configure-php C:\\php\\php.exe  Ghim một PHP portable được quản lý
  updatehub --configure-php auto   Ghim PHP đang ưu tiên trong PATH và INI đang nạp
  updatehub --transactions        Xem journal và các bước bị gián đoạn
  updatehub --recover <id|all>     Khôi phục PHP / kiểm tra lại updater bị gián đoạn
  updatehub --check --report report.json  Xuất báo cáo đã che thông tin nhạy cảm
  updatehub --schedule check --at 09:00  Kiểm tra và thông báo hằng ngày
  updatehub --schedule update --at 18:00 Cập nhật lựa chọn đã lưu
  updatehub --schedule status     Xem task của workspace này
  updatehub --schedule remove     Gỡ task của workspace này

  --workers <1..16>   Số tiến trình song song, mặc định 4
  --config <path>     Cấu hình JSON (mặc định data directory dùng chung)
  --log-dir <path>    Thư mục log (mặc định <data-dir>/logs)
  --no-npm           Bỏ quét các gói npm global bổ sung
  --no-tui           Chế độ văn bản, phù hợp scheduler/CI
  --providers <ids>   pnpm,pipx,uv,dotnet,cargo,brew
  --no-providers     Bỏ quét các nguồn bổ sung
  --notify           Thông báo desktop khi có bản mới hoặc update xong
  --notify-test      Gửi thông báo thử, không quét/update
  --data-dir <path>  Cấu hình/lịch sử (mặc định %LOCALAPPDATA%/updatehub)
  --level <level>    patch / minor / major; PHP luôn giữ cùng minor
  --report <path>    Báo cáo chẩn đoán JSON đã che token/password
  --export <path>    Xuất kết quả phiên ra JSON
  --schedule-preview In payload lịch chạy, không đăng ký task
  --refresh          Buộc kiểm tra metadata mới; có thể fallback khi offline
  --no-cache         Không dùng cache và không fallback trong lượt này
  --all-supported    Hiện cả công cụ hỗ trợ chưa được tìm thấy
  --version, -v      Phiên bản ứng dụng
  --help             Hướng dẫn

  Phím TUI: U cập nhật mục đang trỏ · A Update All (chạy ngay)
            I Info · W Workers · Q Exit · E Fix Update
            Space chọn · Ctrl+A chọn trong bộ lọc · N cập nhật mục đánh dấu
            Enter chi tiết · W điều khiển worker
            X rollback · Y chẩn đoán · Z hiện/ẩn công cụ chưa cài
            H lịch sử · S cài đặt · C thêm CLI · L lịch chạy
            R refresh bỏ cache · r quét có cache · T thử lỗi · B tiếp tục
`;
async function main(): Promise<void> {
  const { values } = parseArgs({ options: {
    yes: { type: 'boolean', short: 'y' }, check: { type: 'boolean' }, json: { type: 'boolean' },
    demo: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, workers: { type: 'string', short: 'w' },
    config: { type: 'string' }, 'log-dir': { type: 'string' }, 'no-npm': { type: 'boolean' },
    'no-tui': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
    history: { type: 'boolean' }, resume: { type: 'boolean' }, group: { type: 'string' },
    'same-major': { type: 'boolean' }, providers: { type: 'string' }, 'no-providers': { type: 'boolean' },
    notify: { type: 'boolean' }, 'notify-test': { type: 'boolean' }, 'data-dir': { type: 'string' },
    export: { type: 'string' }, schedule: { type: 'string' }, at: { type: 'string' }, 'schedule-preview': { type: 'boolean' },
    plan: { type: 'boolean' }, rollback: { type: 'string' }, diagnose: { type: 'string' },
    'update-all': { type: 'boolean' }, fix: { type: 'string' },
    refresh: { type: 'boolean' }, 'no-cache': { type: 'boolean' }, 'all-supported': { type: 'boolean' },
    level: { type: 'string' }, 'configure-php': { type: 'string' }, transactions: { type: 'boolean' }, recover: { type: 'string' }, report: { type: 'string' },
  } });
  if (values.version) { console.log(applicationVersion); return; }
  if (values.help) { console.log(help); return; }
  if (values.json && !values.check && !values.history && !values.plan && !values.diagnose && !values.rollback && !values.fix && !values['update-all'] && !values.transactions && !values.recover) throw new Error('--json cần đi kèm --check, --history, --plan, --diagnose, --rollback, --fix, --transactions, --recover hoặc --update-all.');
  if (values.resume && values.check) throw new Error('--resume không dùng cùng --check.');
  if (values.resume && values.plan) throw new Error('--resume không dùng cùng --plan; trong TUI dùng B để tiếp tục công việc.');
  if ([values.resume, values.rollback, values.diagnose, values.fix, values['update-all'], values.recover, values.transactions, values['configure-php']].filter(Boolean).length > 1) throw new Error('Chỉ dùng một thao tác cập nhật/khôi phục/cấu hình trong mỗi lệnh.');
  if ((values.recover || values['configure-php']) && (values.yes || values.check || values.plan || values['dry-run'] || values.demo)) throw new Error('--recover/--configure-php không dùng cùng --yes, --check, --plan, --dry-run hoặc --demo.');
  if (values.check && (values.rollback || values.fix || values['update-all'])) throw new Error('--check không dùng cùng --rollback, --fix hoặc --update-all; bỏ --yes để chỉ xem kế hoạch.');
  if (values.group && (values.fix || values['update-all'])) throw new Error('--group không dùng cùng --fix hoặc --update-all.');
  const central = applicationDirectory();
  const rootData = resolve(values['data-dir'] ?? central);
  if (!values.demo && !values['data-dir'] && !values.config) migrateLegacy(rootData, process.cwd());
  const configFile = resolve(values.config ?? join(rootData, 'update-hub.config.json'));
  const config = loadConfig(configFile, Boolean(values.config));
  if (values['configure-php']) {
    config.php = await locatePhp(values['configure-php'], run, new AbortController().signal, findExecutable);
    validateConfig(config); saveConfig(configFile, config);
    console.log(`Đã ghim PHP: ${config.php.executable}\nINI: ${config.php.ini ?? 'mặc định trong runtime'}\nConfig: ${configFile}\nChưa cập nhật PHP; các bản PHP khác nằm ngoài phạm vi.`); return;
  }
  const store = new Store(values.demo ? resolve(rootData, 'demo') : rootData, join(central, values.demo ? 'demo-locks' : 'locks'), values.demo ? join(rootData, 'demo', 'transactions') : join(central, 'transactions'));
  const preferences = store.preferences();
  if (!values.workers && !values.config && preferences.workers) config.workers = preferences.workers;
  if (values.history) {
    const history = store.history();
    if (values.json) console.log(JSON.stringify(sanitized(history), null, 2));
    else console.table(history.map(h => ({ id: h.id, started: h.startedAt, kind: h.kind, status: h.status, tools: h.tools.length, demo: h.demo, dryRun: h.dryRun })));
    return;
  }
  if (values['notify-test']) { await notifyDesktop('CLI Update Hub', 'Thông báo thử hoạt động.'); return; }
  if (values.workers !== undefined) {
    const n = Number(values.workers);
    if (!Number.isInteger(n) || n < 1 || n > 16) throw new Error('--workers phải là số nguyên từ 1 đến 16.');
    config.workers = n;
  }
  if (values['no-npm']) config.includeNpm = false;
  if (values['no-providers']) config.providers = [];
  if (values.providers !== undefined) config.providers = values.providers.split(',').map(p => p.trim()).filter(Boolean) as ProviderId[];
  if (values['same-major']) config.sameMajor = true;
  if (values.level !== undefined) config.updateLevel = values.level as typeof config.updateLevel;
  if (values.notify) config.notify = true;
  validateConfig(config);
  const logRoot = resolve(values['log-dir'] ?? join(rootData, values.demo ? 'demo/logs' : 'logs'));
  const schedulerContext = { project: process.cwd(), configFile, dataDir: rootData, logDir: logRoot };
  const schedule = { ...config.schedule, ...(values.at ? { time: values.at } : {}), ...(values.schedule === 'update' || values.schedule === 'check' ? { mode: values.schedule, enabled: true } : {}) } as typeof config.schedule;
  if (values.schedule || values['schedule-preview']) {
    if (values.demo) throw new Error('Demo không thay đổi lịch chạy hệ thống.');
    if (values.schedule && !['check', 'update', 'status', 'remove'].includes(values.schedule)) throw new Error('--schedule phải là check, update, status hoặc remove.');
    validateConfig({ ...config, schedule });
    if (values['schedule-preview']) { console.log(JSON.stringify(schedulePayload(schedulerContext, schedule), null, 2)); return; }
    if (!['check', 'update', 'status', 'remove'].includes(values.schedule!)) throw new Error('--schedule phải là check, update, status hoặc remove.');
    if (['check', 'update'].includes(values.schedule!)) saveConfig(configFile, config);
    const action = values.schedule === 'status' ? 'status' : values.schedule === 'remove' ? 'remove' : 'install';
    const result = await scheduleAction(action, schedulerContext, schedule);
    if (action !== 'status') { config.schedule = { ...schedule, enabled: action === 'install' }; saveConfig(configFile, config); }
    console.log(JSON.stringify(result, null, 2)); return;
  }
  const log = new SessionLog(logRoot, config.logs);
  const engine = new Engine(config, log, undefined, values.demo, { store, configFile: values.demo ? undefined : configFile, notify: notifyDesktop, cacheDisabled: values['no-cache'], autoPhp: true,
    schedule: async schedule => {
      if (values.demo) throw new Error('Demo không thay đổi lịch chạy hệ thống.');
      const result = await scheduleAction(schedule.enabled ? 'install' : 'remove', schedulerContext, schedule);
      return `${result.name}: ${result.state}${schedule.enabled ? ` · daily ${schedule.time} · ${schedule.mode}` : ''}`;
    },
  });
  const special = Boolean(values.plan || values.rollback || values.diagnose || values.fix || values['update-all'] || values.recover || values.transactions);
  const tui = !values.check && !special && !values['no-tui'] && process.stdin.isTTY && process.stdout.isTTY;
  let closing = false;
  let ui: ReturnType<typeof render> | undefined;
  const quit = async () => { if (closing) return; closing = true; await engine.close(); ui?.unmount(); };
  const interrupt = () => { if (engine.state.phase !== 'idle') engine.cancel(); else void quit(); };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', quit);
  let lastLog = '';
  if (!tui && !values.json) engine.on('change', state => {
    const entry = state.logs.at(-1);
    if (!entry) return;
    const identity = `${entry.time}:${entry.tool}:${entry.message}`;
    if (identity !== lastLog) { lastLog = identity; console.log(`${entry.time.slice(11, 19)} [${entry.tool}] ${entry.message}`); }
  });
  try {
    if (values.transactions) {
      if (values.json) console.log(JSON.stringify(sanitized(engine.transactions()), null, 2));
      else console.table(engine.transactions().map(t => ({ id: t.id, tool: t.toolId, status: t.status, step: t.step, before: t.current, target: t.target, error: t.error })));
      return;
    }
    if (tui) {
      ui = render(<App engine={engine} dryRun={values['dry-run']} onQuit={() => { void quit(); }}/>, {
        exitOnCtrlC: false, maxFps: 15, alternateScreen: true, incrementalRendering: true, interactive: true,
      });
    }
    if (values.resume) await engine.resume(values['dry-run']);
    else {
      await engine.scan(values.refresh);
      if (values.group) {
        if (!Object.hasOwn(engine.config.groups, values.group)) throw new Error(`Không có nhóm ${values.group}.`);
        engine.savePreferences({ group: values.group }); engine.selectGroup(values.group);
      }
      if (values.recover && !engine.lastCancelled) {
        await engine.recover(values.recover);
        if (values.json) console.log(JSON.stringify(sanitized(engine.transactions()), null, 2));
      } else if (values.diagnose && !engine.lastCancelled) {
        const report = await engine.diagnose(values.diagnose);
        console.log(JSON.stringify(sanitized(report), null, 2));
      } else if (values.fix && !engine.lastCancelled) {
        if (values.fix !== 'all' && !engine.state.tools.some(t => t.id === values.fix)) throw new Error(`Không tìm thấy công cụ ${values.fix}. Dùng --check --json để xem ID.`);
        const repairs = engine.repairOptions().filter(o => values.fix === 'all' || o.toolId === values.fix);
        const plan = engine.repairPlan(values.fix === 'all' ? undefined : [values.fix]);
        if (!values.json) {
          console.table(repairs.map(r => ({ id: r.toolId, mode: r.repair ? 'AUTO' : 'MANUAL', detail: r.detail, error: r.error })));
          console.table(plan.map(p => ({ name: p.tool.name, steps: [...(p.repair?.commands ?? []), ...(p.command ? [p.command] : [])].map(displayCommand).join(' → ') })));
          if (!repairs.length) console.log('Không có lỗi cần xử lý.');
        }
        if (values.yes && !values.plan && plan.length) await engine.executePlan(plan, values['dry-run']);
        if (values.yes && !values.plan && repairs.some(r => !r.repair)) process.exitCode = 1;
        if (values.json) console.log(JSON.stringify(sanitized({ repairs, plan, ...(values.yes && !values.plan ? { tools: engine.state.tools } : {}) }), null, 2));
      } else if ((values.plan || values.rollback || values['update-all']) && !engine.lastCancelled) {
        const plan = values.rollback ? engine.rollbackPlan(values.rollback) : values['update-all'] ? engine.planAll() : engine.plan();
        if (!values.json) console.table(plan.map(p => ({ name: p.tool.name, current: p.tool.current, target: p.tool.target ?? p.tool.latest, source: p.tool.manager, change: p.change, command: p.command ? displayCommand(p.command) : '—', rollback: p.rollback })));
        const execute = (values.rollback || values['update-all']) && values.yes && !values.plan;
        if (execute && plan.length) await engine.executePlan(plan, values['dry-run']);
        if (values.json) console.log(JSON.stringify(sanitized(execute ? { plan, tools: engine.state.tools } : plan), null, 2));
      } else if (values.yes && !values.check && !closing && !engine.lastCancelled) await engine.update(values['dry-run']);
      else if (values.check && config.notify && !values.demo && !engine.lastCancelled) {
        const available = engine.state.tools.filter(t => t.status === 'outdated').length;
        const errors = engine.state.tools.filter(t => t.status === 'error').length;
        try { await notifyDesktop('CLI Update Hub', `${available} công cụ có bản mới · ${errors} lỗi kiểm tra. Native updater có thể cần kiểm tra riêng.`); }
        catch (e) { engine.write('notify', String(e), 'error'); }
      }
    }
    const outputTools = engine.listTools(values['all-supported']);
    if (values.export) atomicJson(resolve(values.export), sanitized({ logDirectory: log.directory, tools: outputTools }));
    if (tui) await ui!.waitUntilExit();
    else {
      if (special) { if (!values.json) console.log(`Logs: ${log.directory}`); }
      else if (values.json) console.log(JSON.stringify(sanitized({ logDirectory: log.directory, tools: outputTools }), null, 2));
      else {
        console.table(outputTools.map(t => ({ name: t.name, installed: t.current, latest: t.latest, source: t.manager, status: t.status, metadata: t.cache?.source ?? '—', checked: t.cache?.checkedAt ?? '—' })));
        console.log(`Logs: ${log.directory}`);
        if (!values.check && !values.yes) console.log('Chạy trong terminal để mở TUI, hoặc thêm --yes --no-tui để cập nhật.');
      }
    }
    if (engine.failed || engine.state.tools.some(t => t.status === 'error')) process.exitCode = 1;
    if (engine.lastCancelled || engine.state.tools.some(t => t.status === 'cancelled')) process.exitCode = 130;
  } finally {
    await engine.close(); ui?.unmount();
    if (values.report) atomicJson(resolve(values.report), engine.report());
    process.off('SIGINT', interrupt); process.off('SIGTERM', quit);
    if (tui) console.log(`Logs: ${log.directory}`);
  }
}
main().catch(error => { console.error(redact(`Update Hub: ${error instanceof Error ? error.message : String(error)}`)); process.exitCode = 1; });
