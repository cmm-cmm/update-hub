import React, { useEffect, useState } from 'react';
import { Box, Text, useInput } from 'ink';
import wrapAnsi from 'wrap-ansi';
import { displayCommand } from './process.js';
import type { Engine } from './engine.js';
import type { Tool, CustomTool, Config, ProviderId, PlanItem, DiagnosticReport, WorkerSlot } from './types.js';
import { readToolLog, type HistoryEntry } from './store.js';
import { policyFor, updateLevel } from './policy.js';
import { ActionBar, StatCard, Panel, progressBar, palette, type ActionButton } from './widgets.js';
import { redact } from './secrets.js';
import { applicationVersion } from './application.js';

const cyan = '#67e8f9', muted = '#94a3b8', yellow = '#fde68a', purple = '#c4b5fd';
function Row({ children, color = '#e2e8f0' }: { children?: React.ReactNode; color?: string }) {
  return <Box height={1} flexShrink={0} overflow="hidden"><Text color={color} wrap="truncate-end">{children ?? ' '}</Text></Box>;
}
function Screen({ width, height, title, footer, children }: { width: number; height: number; title: string; footer: string; children: React.ReactNode }) {
  return <Box width={width} height={height} paddingX={1} flexDirection="column" overflow="hidden"><Row color={cyan}>{title}</Row><Box height={height - 2} flexShrink={0} flexDirection="column" overflow="hidden">{children}</Box><Row color={muted}>{footer}</Row></Box>;
}
type Base = { width: number; height: number; engine: Engine; onBack: () => void; onQuit?: () => void };

export function DetailView({ width, height, engine, tool, directory, historical = false, operation, onBack, onRollback, onDiagnose, onRepair, onInfo }: Base & { tool: Tool; directory: string; historical?: boolean; operation?: string; onRollback?: () => void; onDiagnose?: () => void; onRepair?: () => void; onInfo?: () => void }) {
  const [raw, setRaw] = useState('');
  const [position, setPosition] = useState<number | undefined>();
  const [message, setMessage] = useState('');
  useEffect(() => {
    const read = () => { try { setRaw(readToolLog(directory, tool.id, operation)); } catch (e) { setRaw(String(e)); } };
    read(); const timer = setInterval(read, 750); return () => clearInterval(timer);
  }, [directory, tool.id, operation]);
  const policy = policyFor(engine.config, tool.id);
  const content = wrapAnsi(`COMMAND: ${tool.update ? displayCommand(tool.update) : '—'}\nPATH: ${tool.path ?? 'Package-manager inventory'}\nNOTE: ${tool.detail}\n\n${raw}`, Math.max(1, width - 6), { hard: true, trim: false }).split('\n');
  const logHeight = Math.max(3, height - 8), count = logHeight - 3;
  const max = Math.max(0, content.length - count);
  const top = Math.min(position ?? max, max);
  const act = (task: Promise<void>) => { void task.catch(e => setMessage(String(e))); };
  useInput((input, key) => {
    if (key.escape || input.toLowerCase() === 'q') { onBack(); return; }
    if (key.home) setPosition(0);
    else if (key.end || input.toLowerCase() === 'f') setPosition(undefined);
    else if (key.upArrow || input === 'k') setPosition(Math.max(0, top - 1));
    else if (key.downArrow || input === 'j') setPosition(Math.min(max, top + 1));
    else if (key.pageUp) setPosition(Math.max(0, top - count));
    else if (key.pageDown) setPosition(Math.min(max, top + count));
    else if (!historical && input.toLowerCase() === 'x') { try { onRollback?.(); } catch (e) { setMessage(String(e)); } }
    else if (!historical && input.toLowerCase() === 'y') onDiagnose?.();
    else if (!historical && input.toLowerCase() === 'e' && engine.state.phase === 'idle') onRepair?.();
    else if (!historical && input.toLowerCase() === 'i') onInfo?.();
    else if (!historical && engine.state.phase === 'idle') {
      if (input.toLowerCase() === 'm') act(engine.changePolicy(tool.id, { sameMajor: !policy.sameMajor }));
      if (input.toLowerCase() === 'p') act(engine.changePolicy(tool.id, { priority: ((policy.priority ?? 0) + 1) % 10 }));
      if (input.toLowerCase() === 'v') { const levels = ['patch', 'minor', 'major'] as const; act(engine.changePolicy(tool.id, { level: levels[(levels.indexOf(policy.level ?? 'major') + 1) % 3] })); }
      if (input.toLowerCase() === 'n' && tool.latest !== '—') {
        const ignored = policy.ignoredVersions ?? [];
        act(engine.changePolicy(tool.id, { ignoredVersions: ignored.includes(tool.latest) ? ignored.filter(v => v !== tool.latest) : [...ignored, tool.latest] }));
      }
    }
    if (key.ctrl && input === 'c') engine.cancel();
  });
  return <Screen width={width} height={height} title={`${historical ? 'HISTORY' : 'TOOL DETAILS'} / ${tool.name}`} footer="I Info · E Fix · Y chẩn đoán · X rollback · ↑↓ log · F theo dõi · M major · N bỏ bản · P ưu tiên · Esc về">
    <Row color={cyan}>Installed {tool.current} · Before {tool.previous ?? '—'} · Latest {tool.latest} · Target {tool.target ?? tool.latest}</Row>
    <Row color={muted}>Source {tool.manager} · {tool.status} · {tool.elapsed?.toFixed(1) ?? '—'}s · {tool.attempts ?? 0} attempts · priority {policy.priority ?? 0}</Row>
    <Row color={yellow}>Level: {updateLevel(policy, Boolean(tool.php))} · Range: {policy.range ?? '*'} · V đổi level · Ignored: {policy.ignoredVersions?.join(', ') || 'none'}</Row>
    <Row color={message ? yellow : tool.cache?.source === 'stale' ? yellow : muted}>{message || (tool.cache ? `${tool.cache.source.toUpperCase()} checked ${tool.cache.checkedAt} · ${directory}` : directory)}</Row>
    <Box height={logHeight} flexShrink={0} borderStyle="round" borderColor={purple} paddingX={1} flexDirection="column" overflow="hidden">
      <Row color={purple}>FULL LOG {top + 1}–{Math.min(content.length, top + count)} / {content.length} · {position === undefined ? 'following' : 'history'}</Row>
      {Array.from({ length: count }, (_, i) => <Row key={i}>{content[top + i]}</Row>)}
    </Box>
    <Row color={muted}>{historical ? 'Phiên lịch sử chỉ đọc.' : `Rollback: ${engine.rollbackInfo(tool.id).reason}`}</Row>
  </Screen>;
}

export function HistoryView({ width, height, engine, onBack }: Base) {
  const [entries, setEntries] = useState(() => engine.history());
  const [cursor, setCursor] = useState(0);
  const [opened, setOpened] = useState<HistoryEntry>();
  const [detail, setDetail] = useState<Tool>();
  const rows = Math.max(1, height - 6);
  const items = opened ? opened.tools : entries;
  const index = Math.min(cursor, Math.max(0, items.length - 1));
  const start = Math.floor(index / rows) * rows;
  useInput((input, key) => {
    if (detail) return;
    if (key.escape || input.toLowerCase() === 'q') { if (opened) { setOpened(undefined); setCursor(0); } else onBack(); return; }
    if (key.upArrow || input === 'k') setCursor(Math.max(0, index - 1));
    if (key.downArrow || input === 'j') setCursor(Math.min(items.length - 1, index + 1));
    if (input.toLowerCase() === 'r') setEntries(engine.history());
    if (key.return && items.length) {
      if (opened) setDetail(opened.tools[index]);
      else { setOpened(entries[index]); setCursor(0); }
    }
  }, { isActive: !detail });
  if (detail && opened) return <DetailView width={width} height={height} engine={engine} tool={detail} directory={opened.logDirectory} operation={opened.id} historical onBack={() => setDetail(undefined)}/>;
  return <Screen width={width} height={height} title={`HISTORY / ${opened ? opened.startedAt : `${entries.length} sessions`}`} footer="↑↓ chọn · Enter mở phiên / log công cụ · R làm mới · Esc về">
    <Row color={muted}>{opened ? `${opened.kind} · ${opened.status} · ${opened.logDirectory}` : 'Thời gian · tác vụ · kết quả · số công cụ · thời gian xử lý'}</Row>
    <Row color={yellow}>{opened?.demo ? 'DEMO' : opened?.dryRun ? 'DRY RUN' : 'Các phiên quét và cập nhật được lưu riêng; bản ghi giữ kết quả trước/sau.'}</Row>
    {Array.from({ length: rows }, (_, i) => {
      const item = items[start + i];
      if (!item) return <Row key={i} color={muted}>{i === 0 ? 'Chưa có lịch sử.' : ' '}</Row>;
      if (opened) { const t = item as Tool; return <Row key={i} color={start + i === index ? cyan : muted}>{start + i === index ? '›' : ' '} {t.name} · {t.previous ?? t.current} → {t.current} · {t.status} · {t.elapsed?.toFixed(1) ?? '—'}s</Row>; }
      const h = item as HistoryEntry;
      const seconds = h.endedAt ? Math.max(0, (Date.parse(h.endedAt) - Date.parse(h.startedAt)) / 1000).toFixed(1) : '—';
      return <Row key={i} color={start + i === index ? cyan : muted}>{start + i === index ? '›' : ' '} {new Date(h.startedAt).toLocaleString('vi-VN')} · {h.kind} · {h.status} · {h.tools.length} tools · {seconds}s {h.demo ? 'DEMO' : h.dryRun ? 'DRY' : ''}</Row>;
    })}
    <Row color={muted}>{items.length ? index + 1 : 0}/{items.length}</Row>
    <Row color={muted}>B trên dashboard: quét lại rồi chạy các tác vụ chưa hoàn tất của phiên trước.</Row>
  </Screen>;
}

export function SettingsView({ width, height, engine, onBack, onPhp }: Base & { onPhp?: () => void }) {
  const [draft, setDraft] = useState(() => structuredClone(engine.config));
  const [cursor, setCursor] = useState(0);
  const [message, setMessage] = useState('');
  const providers: ProviderId[] = ['pnpm', 'pipx', 'uv', 'dotnet', 'cargo', 'brew'];
  const labels = [`Workers: ${draft.workers}`, `Retry network failures: ${draft.retries}`, `Retry delay: ${draft.retryDelaySeconds}s`, `Desktop notifications: ${draft.notify ? 'ON' : 'OFF'}`, `Same-major policy by default: ${draft.sameMajor ? 'ON' : 'OFF'}`, `Metadata cache TTL: ${draft.cacheTtlSeconds}s`, `Use stale cache on network errors: ${draft.cacheFallback ? 'ON' : 'OFF'}`, `Default update level: ${draft.updateLevel ?? 'major'} (PHP: patch)`, `Keep logs: ${draft.logs.retentionDays} days`, `Log storage target: ${draft.logs.maxTotalMB} MB`, ...providers.map(p => `${draft.providers.includes(p) ? '[x]' : '[ ]'} ${p}`)];
  useInput((input, key) => {
    if (key.escape) { onBack(); return; }
    if (input.toLowerCase() === 'p') { onPhp?.(); return; }
    if (key.upArrow) setCursor(c => Math.max(0, c - 1));
    if (key.downArrow) setCursor(c => Math.min(labels.length - 1, c + 1));
    if (key.leftArrow || key.rightArrow || input === ' ') {
      const delta = key.leftArrow ? -1 : 1;
      setDraft(d => {
        const next = structuredClone(d);
        if (cursor === 0) next.workers = Math.max(1, Math.min(16, next.workers + delta));
        else if (cursor === 1) next.retries = Math.max(0, Math.min(5, next.retries + delta));
        else if (cursor === 2) next.retryDelaySeconds = Math.max(0, Math.min(60, next.retryDelaySeconds + delta));
        else if (cursor === 3) next.notify = !next.notify;
        else if (cursor === 4) next.sameMajor = !next.sameMajor;
        else if (cursor === 5) next.cacheTtlSeconds = Math.max(0, Math.min(604800, next.cacheTtlSeconds + delta * 60));
        else if (cursor === 6) next.cacheFallback = !next.cacheFallback;
        else if (cursor === 7) { const levels = ['patch', 'minor', 'major'] as const; next.updateLevel = levels[(levels.indexOf(next.updateLevel ?? 'major') + delta + 3) % 3]; }
        else if (cursor === 8) next.logs.retentionDays = Math.max(1, Math.min(365, next.logs.retentionDays + delta));
        else if (cursor === 9) next.logs.maxTotalMB = Math.max(10, Math.min(10000, next.logs.maxTotalMB + delta * 10));
        else { const provider = providers[cursor - 10]; next.providers = next.providers.includes(provider) ? next.providers.filter(p => p !== provider) : [...next.providers, provider]; }
        return next;
      });
    }
    if (key.return) {
      try { engine.updateSettings({ workers: draft.workers, retries: draft.retries, retryDelaySeconds: draft.retryDelaySeconds, notify: draft.notify, sameMajor: draft.sameMajor, providers: draft.providers, cacheTtlSeconds: draft.cacheTtlSeconds, cacheFallback: draft.cacheFallback, updateLevel: draft.updateLevel, logs: draft.logs }); onBack(); }
      catch (e) { setMessage(String(e)); }
    }
  });
  return <Screen width={width} height={height} title="SETTINGS / CÀI ĐẶT" footer="↑↓ chọn · ←→ đổi · Enter lưu · P cấu hình PHP · Esc hủy">
    <Row color={muted}>Cấu hình/lịch sử dùng chung; PHP chỉ quản lý executable đã ghim.</Row>
    {labels.map((label, i) => <Row key={i} color={i === cursor ? cyan : muted}>{i === cursor ? '›' : ' '} {label}</Row>)}
    <Row color={yellow}>{message || 'Nguồn/policy mới có hiệu lực sau khi nhấn R để quét lại.'}</Row>
  </Screen>;
}

export function PhpSettingsView({ width, height, engine, onBack, onQuit = onBack }: Base) {
  const [executable, setExecutable] = useState(engine.config.php?.executable ?? 'auto');
  const [ini, setIni] = useState(engine.config.php?.ini ?? '');
  const [field, setField] = useState(0);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const actions: ActionButton[] = [
    { key: 'A', label: 'Auto PATH', run: () => { setExecutable('auto'); setIni(''); setField(0); } },
    { key: 'Enter', label: 'Save', color: palette.green, run: () => save(true) },
    ...(engine.config.php ? [{ key: 'D', label: 'Disable', color: yellow, run: () => save(false) }] : []),
    { key: 'Esc', label: 'Back', color: purple, run: onBack },
    { key: 'Q', label: 'Exit', color: palette.red, run: onQuit },
  ];
  const save = (enabled: boolean) => {
    if (saving) return;
    setSaving(true); setMessage('Đang nhận diện và ghim đúng một môi trường PHP…');
    void engine.configurePhp(executable, ini, enabled).then(onBack).catch(error => { setSaving(false); setMessage(String(error)); });
  };
  useInput((input, key) => {
    if (key.ctrl && input === 'c') { engine.cancel(); return; }
    if (key.ctrl && input === 'q') { onQuit(); return; }
    if (saving) return;
    if (key.escape) { onBack(); return; }
    if (key.tab || key.downArrow) { setField(n => (n + 1) % (actions.length + 2)); return; }
    if (key.upArrow) { setField(n => (n + actions.length + 1) % (actions.length + 2)); return; }
    if (key.ctrl && input === 'a') { actions[0].run(); return; }
    if (key.return) { if (field < 2) save(true); else actions[field - 2].run(); return; }
    if (field >= 2) {
      if (key.leftArrow || key.rightArrow) setField(n => 2 + (n - 2 + (key.leftArrow ? actions.length - 1 : 1)) % actions.length);
      return;
    }
    const edit = field === 0 ? setExecutable : setIni;
    if (key.backspace || key.delete) edit(value => value.slice(0, -1));
    else if (input && !key.ctrl && !key.meta) edit(value => (value + input).slice(0, 2000));
  });
  return <Screen width={width} height={height} title="PHP ENVIRONMENT / CẤU HÌNH" footer="Tab / ↑↓ chọn · Ctrl+A Auto PATH · Enter lưu · Esc về">
    <Row color={cyan}>Chỉ ghim một executable; không cập nhật PHP khác.</Row>
    <Row color={muted}>auto = PHP đang ưu tiên trong PATH; cũng nhận thư mục/php.exe.</Row>
    <Row/>
    <Row color={field === 0 ? cyan : purple}>1 / PHP executable hoặc auto</Row>
    <Row>{executable.slice(-(width - 5))}{field === 0 ? '▏' : ''}</Row>
    <Row/>
    <Row color={field === 1 ? cyan : purple}>2 / php.ini (để trống: nhận diện INI đang nạp)</Row>
    <Row>{ini.slice(-(width - 5)) || '—'}{field === 1 ? '▏' : ''}</Row>
    <Row/>
    <Row color={yellow}>{engine.config.php?.enabled === false ? 'Profile hiện đang tắt.' : engine.config.php ? 'Đã có profile; chỉ thay đổi khi lưu ở màn hình này.' : 'Chưa có profile; có thể chọn PHP từ PATH.'}</Row>
    <Row color={muted}>Nhận đường dẫn có dấu cách, dấu nháy và %PHP_HOME%.</Row>
    <Row color={muted}>Lưu cấu hình không nâng cấp PHP.</Row>
    <Row/>
    <Row color={yellow}>{saving ? 'Đang kiểm tra executable / INI và quét lại…' : message}</Row>
    <Row/>
    <ActionBar actions={actions} active={field >= 2 ? field - 2 : -1}/>
  </Screen>;
}

/** Accept JSON argument arrays so Windows paths, spaces and shell characters stay literal. */
export function CustomView({ width, height, engine, onBack }: Base) {
  const labels = ['ID', 'Tên hiển thị', 'Executable trong PATH', 'Version command (JSON array)', 'Latest command (JSON array, tùy chọn)', 'Update command (JSON array)', 'Resource lock (npm, winget…)', 'Pin command có {version} (JSON array, tùy chọn)', 'Rollback command có {version} (JSON array, tùy chọn)'];
  const [fields, setFields] = useState(['', '', '', '', '', '', '', '', '']);
  const [cursor, setCursor] = useState(0);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  useInput((input, key) => {
    if (saving) return;
    if (key.escape) { onBack(); return; }
    if (key.tab || key.downArrow) { setCursor(c => (c + 1) % fields.length); return; }
    if (key.upArrow) { setCursor(c => (c + fields.length - 1) % fields.length); return; }
    if (key.return) {
      try {
        const array = (s: string) => s.trim() ? JSON.parse(s) : undefined;
        const tool: CustomTool = { id: fields[0].trim(), name: fields[1].trim(), command: fields[2].trim(), versionCommand: array(fields[3]), latestCommand: array(fields[4]), updateCommand: array(fields[5]), resource: fields[6].trim() || undefined, pinCommand: array(fields[7]), rollbackCommand: array(fields[8]) };
        setSaving(true); void engine.addCustom(tool).then(onBack).catch(e => { setSaving(false); setMessage(String(e)); });
      } catch (e) { setMessage(`JSON/CLI không hợp lệ: ${String(e)}`); }
      return;
    }
    if (key.backspace || key.delete) setFields(f => f.map((v, i) => i === cursor ? v.slice(0, -1) : v));
    else if (input && !key.ctrl && !key.meta) setFields(f => f.map((v, i) => i === cursor ? (v + input).slice(0, 2000) : v));
  });
  return <Screen width={width} height={height} title="ADD CUSTOM CLI / THÊM CÔNG CỤ" footer="Tab / ↑↓ đổi trường · Nhập nội dung · Enter lưu và quét · Esc hủy">
    <Row color={muted}>Ví dụ update: ["winget","upgrade","--id","GitHub.cli","--exact"]</Row>
    {labels.map((label, i) => <React.Fragment key={i}><Row color={i === cursor ? cyan : muted}>{i === cursor ? '›' : ' '} {label}</Row><Row>{(fields[i] || '—').slice(-(width - 6))}{i === cursor ? '▏' : ''}</Row></React.Fragment>)}
    <Row color={yellow}>{saving ? 'Đang lưu và kiểm tra công cụ…' : message}</Row>
  </Screen>;
}

export function GroupView({ width, height, engine, onBack }: Base) {
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const ids = engine.state.tools.filter(t => t.selected).map(t => t.id);
  useInput((input, key) => {
    if (key.escape) { onBack(); return; }
    if (key.return) { try { engine.addGroup(name, ids); onBack(); } catch (e) { setMessage(String(e)); } return; }
    if (key.backspace || key.delete) setName(n => n.slice(0, -1));
    else if (!key.ctrl && input) setName(n => (n + input).slice(0, 60));
  });
  return <Screen width={width} height={height} title="SAVE GROUP / LƯU NHÓM" footer="Nhập tên · Enter lưu · Esc hủy">
    <Row color={muted}>Nhóm sẽ chứa {ids.length} công cụ đang được đánh dấu trên dashboard.</Row><Row color={cyan}>Tên nhóm: {name}▏</Row>
    {ids.slice(0, height - 7).map(id => <Row key={id} color={muted}>• {id}</Row>)}<Row color={yellow}>{message}</Row>
  </Screen>;
}

export function ScheduleView({ width, height, engine, onBack }: Base) {
  const [draft, setDraft] = useState(() => ({ ...engine.config.schedule }));
  const [time, setTime] = useState(draft.time);
  const [cursor, setCursor] = useState(0);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  useInput((input, key) => {
    if (saving) return;
    if (key.escape) { onBack(); return; }
    if (key.tab || key.downArrow) { setCursor(c => (c + 1) % 3); return; }
    if (key.upArrow) { setCursor(c => (c + 2) % 3); return; }
    if (cursor === 0 && (input === ' ' || key.leftArrow || key.rightArrow)) setDraft(d => ({ ...d, enabled: !d.enabled }));
    if (cursor === 2 && (input === ' ' || key.leftArrow || key.rightArrow)) setDraft(d => ({ ...d, mode: d.mode === 'check' ? 'update' : 'check' }));
    if (cursor === 1) {
      if (key.backspace || key.delete) setTime(t => t.slice(0, -1));
      else if (/^[0-9:]+$/.test(input)) setTime(t => (t + input).slice(0, 5));
    }
    if (key.return) {
      setSaving(true); void engine.configureSchedule({ ...draft, time }).then(onBack).catch(e => { setSaving(false); setMessage(String(e)); });
    }
  });
  return <Screen width={width} height={height} title="SCHEDULE / WINDOWS TASK SCHEDULER" footer="Tab / ↑↓ chọn · Space đổi · Nhập HH:mm · Enter áp dụng · Esc hủy">
    <Row color={cursor === 0 ? cyan : muted}>{cursor === 0 ? '›' : ' '} Enabled: {draft.enabled ? 'ON' : 'OFF'}</Row>
    <Row color={cursor === 1 ? cyan : muted}>{cursor === 1 ? '›' : ' '} Daily time (local): {time}{cursor === 1 ? '▏' : ''}</Row>
    <Row color={cursor === 2 ? cyan : muted}>{cursor === 2 ? '›' : ' '} Mode: {draft.mode === 'check' ? 'CHECK + thông báo' : 'UPDATE lựa chọn đã lưu + thông báo'}</Row>
    <Row color={muted}>Task chạy ẩn khi tài khoản Windows hiện tại đăng nhập.</Row><Row color={muted}>Enabled OFF + Enter gỡ task của workspace này.</Row><Row color={yellow}>{saving ? 'Đang áp dụng lịch chạy…' : message}</Row>
  </Screen>;
}

function TextView({ width, height, title, text, onBack, footer = '↑↓ / PgUp/PgDn cuộn · Home/End · Esc về' }: { width: number; height: number; title: string; text: string; onBack: () => void; footer?: string }) {
  const [offset, setOffset] = useState(0);
  const lines = wrapAnsi(text, Math.max(1, width - 3), { hard: true, trim: false }).split('\n');
  const rows = height - 3, max = Math.max(0, lines.length - rows), start = Math.min(offset, max);
  useInput((input, key) => {
    if (key.escape || input === 'q') onBack();
    else if (key.home) setOffset(0);
    else if (key.end) setOffset(max);
    else if (key.upArrow || input === 'k') setOffset(Math.max(0, start - 1));
    else if (key.downArrow || input === 'j') setOffset(Math.min(max, start + 1));
    else if (key.pageUp) setOffset(Math.max(0, start - rows));
    else if (key.pageDown) setOffset(Math.min(max, start + rows));
  });
  return <Screen width={width} height={height} title={title} footer={footer}><Row color={muted}>{start + 1}–{Math.min(lines.length, start + rows)} / {lines.length}</Row>{Array.from({ length: rows }, (_, i) => <Row key={i}>{lines[start + i]}</Row>)}</Screen>;
}

export function InfoView({ width, height, engine, tool, onBack, onDetails, onQuit = onBack }: Base & { tool?: Tool; onDetails: () => void }) {
  const [tab, setTab] = useState(tool ? 0 : 2);
  const [offset, setOffset] = useState(0);
  const [buttons, setButtons] = useState(false);
  const [action, setAction] = useState(0);
  const policy = tool ? policyFor(engine.config, tool.id) : undefined;
  const command = (cmd?: Tool['update']) => cmd ? redact(displayCommand(cmd)) : '—';
  const installed = engine.state.tools.filter(t => t.status !== 'missing').length;
  const statusColor = tool?.status === 'error' ? palette.red : tool?.status === 'unavailable' ? muted : ['held', 'outdated', 'cancelled', 'check-failed'].includes(tool?.status ?? '') ? yellow : ['checking', 'updating', 'ready'].includes(tool?.status ?? '') ? cyan : palette.green;
  const sections: { heading: string; text: string }[][] = [
    [
      { heading: '01 / INSTALLATION', text: tool ? `Source: ${tool.manager} / ${tool.group}\nPATH: ${tool.path ?? 'Package-manager inventory'}\nID: ${tool.id}\nStatus: ${tool.status}\n${tool.detail}` : 'Chọn một công cụ trong danh sách để xem thông tin.' },
      { heading: '02 / POLICY', text: `Level: ${updateLevel(policy ?? {}, Boolean(tool?.php))}${tool?.php ? ' (fixed PHP branch)' : ''} · Range: ${policy?.range ?? '*'} · Priority: ${policy?.priority ?? 0}\nIgnored: ${policy?.ignoredVersions?.join(', ') || 'none'}\nTarget: ${tool?.target ?? tool?.latest ?? '—'}${tool?.php?.archive ? `\nOfficial package: ${tool.php.archive.packageVersion}` : ''}` },
      { heading: '03 / SOURCE HEALTH', text: `Metadata: ${tool?.cache ? `${tool.cache.source.toUpperCase()} · checked ${tool.cache.checkedAt}${tool.cache.reason ? `\n${tool.cache.reason}` : ''}` : 'Không có metadata cache'}\nRollback: ${tool ? engine.rollbackInfo(tool.id).reason : 'Chưa chọn công cụ'}` },
    ],
    [
      { heading: '01 / VERSION CHECK', text: command(tool?.versionCommand) },
      { heading: '02 / UPDATE COMMAND', text: command(tool?.update) },
      { heading: '03 / EXECUTION', text: `Resource lock: ${tool?.resource ?? 'riêng công cụ'}\nBefore: ${tool?.previous ?? tool?.current ?? '—'} → Target: ${tool?.target ?? tool?.latest ?? '—'}\nAttempts: ${tool?.attempts ?? 0} · Elapsed: ${tool?.elapsed?.toFixed(1) ?? '—'}s\nTrong danh sách: U cập nhật mục đang trỏ; A Update All.` },
    ],
    [
      { heading: '01 / APPLICATION', text: `CLI Update Hub ${applicationVersion}\nRuntime: Node ${process.versions.node} · ${process.platform}/${process.arch}\nMode: ${engine.demo ? 'DEMO' : 'LIVE'} · Phase: ${engine.state.phase}\nWorkers: ${engine.state.workers} · Installed: ${installed}` },
      { heading: '02 / STORAGE', text: `Config: ${engine.options.configFile ?? 'Mặc định / trong bộ nhớ'}\nData: ${engine.options.store?.directory ?? 'Không lưu lịch sử'}\nLogs: ${engine.log.directory}` },
    ],
  ];
  const tabs = ['OVERVIEW', 'COMMANDS', 'RUNTIME'];
  if (tool?.php) {
    tabs.push('EXT');
    sections.push([
      { heading: '01 / CONFIGURED PHP ONLY', text: `${tool.php.executable}\nINI: ${tool.php.ini}\nExt: ${tool.php.extensionDirectory}\n${tool.php.build.extensionBuild} / ${tool.php.build.zendBuild}\n${tool.php.build.architecture} · ${tool.php.build.compiler}\nCác PHP khác không thuộc Update All.` },
      { heading: '02 / EXTENSION MIGRATION', text: tool.php.extensions.map(e => `${e.action.padEnd(7)} ${e.name} — ${e.detail}`).join('\n') || 'Không có extension.' },
    ]);
  }
  tabs.push('JOURNAL');
  const transactions = engine.transactions().filter(tx => !tool || tx.toolId === tool.id).slice(0, 12);
  sections.push([
    { heading: '01 / TRANSACTIONS', text: transactions.map(tx => `${tx.id}\n${tx.toolId}: ${tx.current} → ${tx.target} / ${tx.status} / ${tx.step}${tx.error ? `\n${tx.error}` : ''}`).join('\n\n') || 'Chưa có transaction cập nhật thật.' },
    { heading: '02 / RECOVERY & REPORT', text: 'updatehub --transactions\nupdatehub --recover <id>\nupdatehub --check --report report.json\nPHP: phục hồi file/INI/ext từ checkpoint.\nUpdater khác: đọc lại phiên bản; không tự chạy lại installer.' },
  ]);
  const innerWidth = width - 2, bodyHeight = height - 10;
  const sideWidth = width >= 110 ? 31 : 0;
  const mainWidth = innerWidth - (sideWidth ? sideWidth + 1 : 0);
  const lines = sections[Math.min(tab, sections.length - 1)].flatMap(section => [
    { text: section.heading, color: purple },
    ...wrapAnsi(section.text, Math.max(1, mainWidth - 4), { hard: true, trim: false }).split('\n').map(text => ({ text, color: palette.white })),
    { text: '', color: muted },
  ]);
  const rows = Math.max(1, bodyHeight - 3), max = Math.max(0, lines.length - rows), top = Math.min(offset, max);
  const changeTab = (next: number) => { setTab(next); setOffset(0); setButtons(false); };
  const actions: ActionButton[] = [
    { key: 'D', label: 'Logs', run: () => { if (tool) onDetails(); } },
    ...(engine.state.phase === 'idle' && transactions.some(tx => tx.status === 'running') ? [{ key: 'R', label: 'Recover', color: yellow, run: () => { const tx = transactions.find(t => t.status === 'running'); if (tx) void engine.recover(tx.id).catch(error => engine.message(String(error))); } }] : []),
    { key: 'Esc', label: 'Back', color: purple, run: onBack },
    { key: 'Q', label: 'Exit', color: palette.red, run: onQuit },
  ];
  useInput((input, key) => {
    if (key.escape) { onBack(); return; }
    if (input.toLowerCase() === 'q') { onQuit(); return; }
    if (key.ctrl && input === 'c') { engine.cancel(); return; }
    if (key.tab) { setButtons(v => !v); return; }
    if (buttons && (key.leftArrow || key.rightArrow)) { setAction(i => (i + (key.leftArrow ? actions.length - 1 : 1)) % actions.length); return; }
    if (buttons && key.return) { actions[Math.min(action, actions.length - 1)].run(); return; }
    if (input.toLowerCase() === 'r') { actions.find(a => a.key === 'R')?.run(); return; }
    if (/^[1-5]$/.test(input) && Number(input) <= tabs.length) { changeTab(Number(input) - 1); return; }
    if (key.leftArrow || key.rightArrow) { changeTab((tab + (key.leftArrow ? tabs.length - 1 : 1)) % tabs.length); return; }
    if (key.home) setOffset(0);
    if (key.end) setOffset(max);
    if (key.upArrow || input === 'k') setOffset(Math.max(0, top - 1));
    if (key.downArrow || input === 'j') setOffset(Math.min(max, top + 1));
    if (key.pageUp) setOffset(Math.max(0, top - rows));
    if (key.pageDown) setOffset(Math.min(max, top + rows));
    if (tool && (key.return || input.toLowerCase() === 'd')) onDetails();
  });
  return <Box width={width} height={height} paddingX={1} flexDirection="column" overflow="hidden">
    <Box height={3} flexShrink={0} borderStyle="round" borderColor={cyan} paddingX={1}><Text color={cyan} bold wrap="truncate-end">◈ INFO / {tool?.name ?? 'CLI Update Hub'} <Text color={statusColor}> ● {tool?.status.toUpperCase() ?? engine.state.phase.toUpperCase()}</Text></Text></Box>
    <Box height={1} flexShrink={0} gap={2}>{tabs.map((name, i) => <Text key={name} bold color={tab === i ? cyan : muted} backgroundColor={tab === i && !buttons ? '#173047' : undefined}>{`${i + 1} ${name}`}</Text>)}</Box>
    <Box height={4} flexShrink={0} gap={1}><StatCard label={tool ? 'Installed:' : 'INSTALLED'} value={tool?.current ?? `${installed} tools`} color={cyan}/><StatCard label={tool ? 'Latest / target:' : 'WORKERS'} value={tool?.target ?? tool?.latest ?? `${engine.state.workers} slots`} color={yellow}/><StatCard label={tool ? 'Source:' : 'MODE'} value={tool?.manager ?? (engine.demo ? 'DEMO' : 'LIVE')} color={purple}/></Box>
    <Box height={bodyHeight} flexShrink={0} gap={1}>
      <Panel width={mainWidth} height={bodyHeight} title={`${tabs[tab]} / ${top + 1}–${Math.min(lines.length, top + rows)} of ${lines.length}`} color={cyan}>{Array.from({ length: rows }, (_, i) => <Row key={i} color={lines[top + i]?.color}>{lines[top + i]?.text}</Row>)}</Panel>
      {sideWidth > 0 && <Panel width={sideWidth} height={bodyHeight} title="AT A GLANCE" color={purple}><Row color={statusColor}>● {tool?.status.toUpperCase() ?? engine.state.phase.toUpperCase()}</Row><Row>{tool?.name ?? 'CLI Update Hub'}</Row><Row color={muted}>{tool?.group ?? process.platform} / {engine.demo ? 'DEMO' : 'LIVE'}</Row><Row/><Row color={purple}>UPDATE PATH</Row><Row color={cyan}>CHECK → UPDATE → VERIFY</Row><Row/><Row color={muted}>1 Overview · 2 Commands</Row><Row color={muted}>3 Runtime & storage</Row><Row color={muted}>D Full logs · Q Exit</Row></Panel>}
    </Box>
    <Row color={muted}>1–{tabs.length} hoặc ←→ đổi tab · ↑↓ cuộn · Tab chọn nút</Row>
    <ActionBar actions={actions} active={buttons ? Math.min(action, actions.length - 1) : -1}/>
  </Box>;
}

export function PlanView({ width, height, engine, onBack, plan, dryRun = false, label }: Base & { plan: PlanItem[]; dryRun?: boolean; label?: string }) {
  const [items, setItems] = useState(() => structuredClone(plan));
  const [cursor, setCursor] = useState(0);
  const [full, setFull] = useState(false);
  const [message, setMessage] = useState('');
  const commandHeight = Math.max(4, Math.min(8, Math.floor((height - 7) / 3)));
  const rows = Math.max(1, height - commandHeight - 8);
  const index = Math.min(cursor, Math.max(0, items.length - 1));
  const selected = items[index];
  const start = Math.floor(index / rows) * rows;
  const chosen = items.filter(t => t.selected);
  const title = label ?? (items.some(t => t.repair) ? 'FIX UPDATE PLAN' : items.length && items.every(t => t.tool.action === 'rollback') ? 'ROLLBACK PLAN' : 'UPDATE PLAN');
  const commands = (p: PlanItem) => [...(p.repair?.commands ?? []).map(displayCommand), ...(p.command ? [displayCommand(p.command)] : [])].join('\n→ ');
  useInput((input, key) => {
    if (full) return;
    if (key.escape || input === 'q') { onBack(); return; }
    if (key.upArrow || input === 'k') setCursor(Math.max(0, index - 1));
    if (key.downArrow || input === 'j') setCursor(Math.min(items.length - 1, index + 1));
    if (input === ' ' && selected) setItems(data => data.map((p, i) => i === index ? { ...p, selected: !p.selected } : p));
    if (input.toLowerCase() === 'a') { const value = !items.every(i => i.selected); setItems(data => data.map(p => ({ ...p, selected: value }))); }
    if (input.toLowerCase() === 'd' && selected) setFull(true);
    if (key.return || input.toLowerCase() === 'u') {
      if (!chosen.length) { setMessage('Chưa chọn mục nào.'); return; }
      const task = engine.executePlan(items, dryRun); onBack(); void task.catch(e => engine.message(String(e)));
    }
  }, { isActive: !full });
  if (full && selected) return <TextView width={width} height={height} title="PLAN / FULL COMMAND" text={`${selected.tool.name}\n${selected.tool.current} → ${selected.tool.target ?? selected.tool.latest}\nSource: ${selected.tool.manager}\n${selected.repair?.reason ?? ''}\n${commands(selected)}\n\nRollback: ${selected.rollback}\n\n${selected.tool.detail}\n${selected.tool.cache ? `Metadata: ${JSON.stringify(selected.tool.cache)}` : ''}`} onBack={() => setFull(false)}/>;
  return <Screen width={width} height={height} title={`${title}${dryRun ? ' / DRY RUN' : ''}`} footer="↑↓ chọn · Space bỏ/chọn · A tất cả · D lệnh đầy đủ · Enter/U chạy kế hoạch · Esc hủy">
    <Row color={muted}>Duyệt phiên bản, nguồn cài và lệnh thực tế trước khi chạy.</Row><Row color={yellow}>{chosen.length}/{items.length} selected · {chosen.filter(p => p.change === 'major').length} major changes · {engine.state.workers} workers</Row>
    <Box height={rows + 2} borderStyle="round" borderColor={purple} paddingX={1} flexShrink={0} flexDirection="column" overflow="hidden">
      {Array.from({ length: rows }, (_, i) => {
        const p = items[start + i];
        return <Row key={i} color={start + i === index ? cyan : muted}>{p ? `${start + i === index ? '›' : ' '} ${p.selected ? '●' : '○'} ${p.change === 'major' ? '! MAJOR ' : ''}${p.tool.name} ${p.tool.current} → ${p.tool.target ?? p.tool.latest} [${p.tool.manager}] ${p.change === 'major' ? '' : p.change.toUpperCase()}` : i === 0 ? 'Chưa có công cụ được chọn để cập nhật.' : ' '}</Row>;
      })}
    </Box>
    <Box height={commandHeight} borderStyle="round" borderColor={cyan} paddingX={1} flexShrink={0} overflow="hidden"><Text color={cyan}>{selected ? commands(selected) : '—'}</Text></Box>
    <Row color={selected?.tool.cache?.source === 'stale' ? yellow : muted}>{selected?.tool.cache ? `${selected.tool.cache.source.toUpperCase()} checked ${selected.tool.cache.checkedAt}` : 'Native updater có thể tự chọn phiên bản theo kênh; UNKNOWN nghĩa là chưa biết đích.'}</Row>
    <Row color={message ? yellow : muted}>{message || selected?.repair?.reason || selected?.rollback}</Row>
  </Screen>;
}

export function RepairView({ width, height, engine, onBack, onPlan, id }: Base & { onPlan: (items: PlanItem[]) => void; id?: string }) {
  const [cursor, setCursor] = useState(0);
  const [full, setFull] = useState(false);
  const [message, setMessage] = useState('');
  const options = engine.repairOptions().filter(o => !id || o.toolId === id);
  const index = Math.min(cursor, Math.max(0, options.length - 1));
  const selected = options[index];
  const rows = Math.max(1, Math.floor((height - 7) / 2));
  const start = Math.floor(index / rows) * rows;
  const open = (ids?: string[]) => { const plan = engine.repairPlan(ids); if (plan.length) onPlan(plan); else setMessage('Chưa có cách sửa tự động phù hợp. D xem hướng dẫn, Esc quay về.'); };
  useInput((input, key) => {
    if (full) return;
    if (key.escape || input.toLowerCase() === 'q') { onBack(); return; }
    if (key.upArrow || input === 'k') setCursor(Math.max(0, index - 1));
    if (key.downArrow || input === 'j') setCursor(Math.min(options.length - 1, index + 1));
    if (input.toLowerCase() === 'd' && selected) setFull(true);
    if (key.return && selected) open([selected.toolId]);
    if (input.toLowerCase() === 'a') open(options.map(o => o.toolId));
  }, { isActive: !full });
  if (full && selected) return <TextView width={width} height={height} title={`FIX UPDATE / ${selected.name}`} text={`LỖI:\n${selected.error}\n\n${selected.detail}\n\n${selected.repair ? [...selected.repair.commands.map(displayCommand), '→ Chạy lại updater và xác minh phiên bản (xem kế hoạch).'].join('\n') : 'Cần xử lý thủ công rồi R quét lại.'}`} onBack={() => setFull(false)}/>;
  return <Screen width={width} height={height} title="FIX UPDATE / SỬA LỖI CẬP NHẬT" footer="↑↓ chọn · D lỗi/hướng dẫn · Enter kế hoạch sửa · A sửa tất cả · Esc về">
    <Row color={muted}>Nhận diện lỗi hiện tại và phiên cập nhật gần nhất; duyệt lệnh trước khi chạy.</Row>
    <Row color={yellow}>{options.length} lỗi · {options.filter(o => o.repair).length} hỗ trợ tự động · giữ nguyên policy và nguồn cài</Row>
    <Box height={rows * 2 + 2} flexShrink={0} borderStyle="round" borderColor={purple} paddingX={1} flexDirection="column" overflow="hidden">
      {Array.from({ length: rows }, (_, i) => { const option = options[start + i]; return <Box key={i} height={2} flexShrink={0} flexDirection="column"><Row color={start + i === index ? cyan : muted}>{option ? `${start + i === index ? '›' : ' '} ${option.name} · ${option.repair ? 'AUTO / ' + option.repair.kind : 'HƯỚNG DẪN'}` : i === 0 ? 'Không có lỗi cần xử lý. Nhấn Esc quay về.' : ' '}</Row><Row color={muted}>{option?.detail}</Row></Box>; })}
    </Box>
    <Row color={yellow}>{message || selected?.error}</Row>
    <Row color={muted}>Các bước sửa chạy trong worker, có log và hỗ trợ hủy.</Row>
  </Screen>;
}

export function WorkersView({ width, height, engine, onBack, onQuit = onBack }: Base) {
  const [mode, setMode] = useState<'workers' | 'queue'>('workers');
  const [cursor, setCursor] = useState(0);
  const queued = engine.state.tools.filter(t => t.status === 'queued').sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  const items = mode === 'workers' ? engine.state.workerSlots : queued;
  const index = Math.max(0, Math.min(cursor, items.length - 1));
  const bodyHeight = height - 10, innerWidth = width - 2;
  const sideWidth = width >= 125 ? 31 : 0;
  const listWidth = innerWidth - (sideWidth ? sideWidth + 1 : 0);
  const columns = mode === 'workers' && listWidth >= 95 ? 2 : 1;
  const cardHeight = mode === 'workers' ? 5 : 4;
  const rows = Math.max(1, Math.floor(bodyHeight / cardHeight));
  const capacity = rows * columns;
  const start = Math.floor(index / capacity) * capacity;
  const cardWidth = Math.floor((listWidth - (columns - 1)) / columns);
  const running = engine.state.workerSlots.filter(w => w.status === 'running').length;
  const failures = engine.state.tools.filter(t => t.status === 'error').length;
  const percent = engine.state.planned ? engine.state.completed / engine.state.planned * 100 : 0;
  const selectedSlot = mode === 'workers' ? engine.state.workerSlots[index] : undefined;
  const selectedTool = mode === 'queue' ? queued[index] : engine.state.tools.find(t => t.id === selectedSlot?.toolId);
  const stop = () => { if (mode === 'workers' && selectedSlot) engine.cancelWorker(selectedSlot.id); else if (selectedTool) engine.cancelQueued(selectedTool.id); };
  const actions: ActionButton[] = [
    { key: 'Space', label: engine.state.paused ? 'Resume' : 'Pause', color: yellow, run: () => engine.pauseQueue() },
    { key: 'X', label: 'Stop', color: palette.red, run: stop },
    { key: '+/-', label: 'Size', run: () => engine.setWorkers(1) },
    { key: 'Esc', label: 'Back', color: purple, run: onBack },
    { key: 'Q', label: 'Exit', color: palette.red, run: onQuit },
  ];
  useInput((input, key) => {
    if (key.escape) { onBack(); return; }
    if (input.toLowerCase() === 'q') { onQuit(); return; }
    if (key.tab) { setMode(m => m === 'workers' ? 'queue' : 'workers'); setCursor(0); }
    if (input === '1') { setMode('workers'); setCursor(0); }
    if (input === '2') { setMode('queue'); setCursor(0); }
    if (key.upArrow) setCursor(Math.max(0, index - columns));
    if (key.downArrow) setCursor(Math.max(0, Math.min(items.length - 1, index + columns)));
    if (key.leftArrow || input === 'k') setCursor(Math.max(0, index - 1));
    if (key.rightArrow || input === 'j') setCursor(Math.max(0, Math.min(items.length - 1, index + 1)));
    if (key.pageUp) setCursor(Math.max(0, index - capacity));
    if (key.pageDown) setCursor(Math.max(0, Math.min(items.length - 1, index + capacity)));
    if (key.home) setCursor(0);
    if (key.end) setCursor(Math.max(0, items.length - 1));
    if (input === ' ') engine.pauseQueue();
    if (input === '+' || input === '=') engine.setWorkers(1);
    if (input === '-') engine.setWorkers(-1);
    if (input.toLowerCase() === 'x') stop();
    if (input.toLowerCase() === 'p' && mode === 'queue' && queued[index]) void engine.changePolicy(queued[index].id, { priority: ((queued[index].priority ?? 0) + 1) % 10 }).catch(e => engine.message(String(e)));
    if (key.ctrl && input === 'c') engine.cancel();
  });
  return <Box width={width} height={height} paddingX={1} flexDirection="column" overflow="hidden">
    <Box height={3} flexShrink={0} borderStyle="round" borderColor={purple} paddingX={1}><Text color={purple} bold wrap="truncate-end">◈ WORKER CONTROL / {mode.toUpperCase()} <Text color={engine.state.paused ? yellow : cyan}>● {engine.state.paused ? 'PAUSED' : engine.state.phase === 'idle' ? 'IDLE' : 'LIVE'}</Text></Text></Box>
    <Box height={1} flexShrink={0}><Text color={mode === 'workers' ? cyan : muted}>1 WORKERS </Text><Text color={mode === 'queue' ? cyan : muted}> 2 QUEUE </Text><Text color={muted}> · Tab đổi · page {Math.floor(index / capacity) + 1}/{Math.max(1, Math.ceil(items.length / capacity))}</Text></Box>
    <Box height={4} flexShrink={0} gap={1}><StatCard label="ACTIVE" value={`${running}/${engine.state.workers}`} color={cyan}/><StatCard label="QUEUED" value={`${queued.length}`} color={yellow}/><StatCard label="DONE" value={`${engine.state.completed}`} color={palette.green}/><StatCard label="ERRORS" value={`${failures}`} color={failures ? palette.red : muted}/></Box>
    <Box height={bodyHeight} flexShrink={0} gap={1}>
      <Box width={listWidth} height={bodyHeight} flexShrink={0} flexDirection="column" overflow="hidden">
        {Array.from({ length: rows }, (_, row) => <Box key={row} height={cardHeight} flexShrink={0} gap={1}>{Array.from({ length: columns }, (_, col) => {
          const at = start + row * columns + col;
          if (mode === 'queue') {
            const tool = queued[at];
            return tool ? <Box key={col} width={cardWidth} height={cardHeight} flexShrink={0} borderStyle="round" borderColor={at === index ? cyan : palette.border} paddingX={1} flexDirection="column" overflow="hidden"><Row color={at === index ? cyan : palette.white}>{at === index ? '›' : '○'} {tool.name} <Text color={yellow}> P{tool.priority ?? 0} · {tool.waitingFor ? `LOCK ${tool.waitingFor}` : 'READY'}</Text></Row><Row color={muted}>{tool.current} → {tool.target ?? tool.latest} · {tool.manager} · {tool.id}</Row></Box> : <Box key={col} width={cardWidth} height={cardHeight} flexShrink={0}>{row === 0 && <Text color={muted}>Hàng đợi trống. Job mới sẽ xuất hiện tại đây.</Text>}</Box>;
          }
          const slot = engine.state.workerSlots[at];
          return slot ? <WorkerCard key={col} slot={slot} width={cardWidth} selected={at === index}/> : <Box key={col} width={cardWidth} height={cardHeight} flexShrink={0}/>;
        })}</Box>)}
        <Row color={muted}>{engine.state.message}</Row>
      </Box>
      {sideWidth > 0 && <Panel width={sideWidth} height={bodyHeight} title="TASK INSPECTOR" color={purple}><Row color={cyan}>{selectedSlot ? `W${String(selectedSlot.id).padStart(2, '0')} / ${selectedSlot.stage.toUpperCase()}` : 'QUEUED TASK'}</Row><Row>{selectedTool?.name ?? selectedSlot?.name ?? 'Chưa có tác vụ'}</Row><Row color={muted}>{selectedTool?.manager ?? '—'} · priority {selectedTool?.priority ?? 0}</Row><Row/><Row color={purple}>RESOURCE</Row><Row color={yellow}>{selectedTool?.resource ?? '—'}</Row><Row color={muted}>{selectedTool?.waitingFor ? `Waiting: ${selectedTool.waitingFor}` : 'Khóa theo nguồn cài'}</Row><Row/><Row color={purple}>LATEST OUTPUT</Row>{wrapAnsi(selectedSlot?.lastLine ?? selectedTool?.detail ?? 'Chờ output…', sideWidth - 4, { hard: true }).split('\n').slice(0, Math.max(1, bodyHeight - 13)).map((line, i) => <Row key={i} color={muted}>{line}</Row>)}</Panel>}
    </Box>
    <Row color={cyan}>{progressBar(percent, Math.max(5, innerWidth - 28))} {engine.state.completed}/{engine.state.planned} · {Math.round(percent)}% · PgUp/PgDn</Row>
    <ActionBar actions={actions}/>
  </Box>;
}

function WorkerCard({ slot, width, selected }: { slot: WorkerSlot; width: number; selected: boolean }) {
  const color = slot.status === 'error' ? palette.red : slot.status === 'cancelled' ? yellow : slot.status === 'running' ? cyan : slot.status === 'done' ? palette.green : muted;
  const seconds = slot.status === 'running' ? (Date.now() - (slot.startedAt ?? Date.now())) / 1000 : slot.elapsed;
  return <Box width={width} height={5} flexShrink={0} borderStyle="round" borderColor={selected ? color : palette.border} paddingX={1} flexDirection="column" backgroundColor={selected ? '#102236' : undefined} overflow="hidden">
    <Row color={color}>{selected ? '›' : '○'} W{String(slot.id).padStart(2, '0')} {slot.name || 'Chờ tác vụ'} <Text bold>● {slot.status.toUpperCase()}</Text></Row>
    <Row color={color}>{slot.stage.toUpperCase()} · {seconds.toFixed(0)}s · {slot.progress !== undefined && slot.status === 'running' ? `${progressBar(slot.progress, Math.max(4, Math.min(12, width - 33)))} ${slot.progress.toFixed(0)}%` : `${slot.completed} done`}</Row>
    <Row color={muted}>{slot.lastLine || (slot.status === 'running' ? 'Đang chờ output…' : 'Sẵn sàng nhận tác vụ')}</Row>
  </Box>;
}

export function DiagnosticsView({ width, height, engine, onBack, id }: Base & { id: string }) {
  const [report, setReport] = useState<DiagnosticReport | undefined>(() => engine.state.tools.find(t => t.id === id)?.diagnostics);
  const [message, setMessage] = useState('Đang kiểm tra…');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const refresh = () => {
    setLoading(true); setMessage('Đang đọc PATH, --version và thử quyền ghi bằng file tạm…');
    void engine.diagnose(id).then(data => { if (data) setReport(data); setMessage(data ? `Checked ${data.checkedAt}` : engine.state.message); }).catch(e => setMessage(String(e))).finally(() => setLoading(false));
  };
  useEffect(() => { refresh(); }, [id]);
  const text = report ? [
    `ACTIVE: ${report.activePath ?? 'Không xác định'}`,
    ...report.candidates.map(c => `${c.active ? 'ACTIVE' : 'SHADOWED'} ${c.path}\n  real: ${c.realPath ?? '—'}\n  version: ${c.version ?? '—'} ${c.error ?? ''}`),
    '\nWRITE CHECKS', ...report.permissions.map(p => `${p.writable === null ? 'UNKNOWN' : p.writable ? 'WRITABLE' : 'DENIED'} ${p.path}\n  ${p.detail}`),
    '\nFINDINGS', ...report.findings.map(f => `${f.level.toUpperCase()}: ${f.message}\n  ${f.remedy}`),
  ].join('\n') : '';
  const lines = wrapAnsi(text, Math.max(1, width - 3), { hard: true, trim: false }).split('\n');
  const rows = height - 4, max = Math.max(0, lines.length - rows), start = Math.min(offset, max);
  useInput((input, key) => {
    if (key.escape || input === 'q') { onBack(); return; }
    if (input.toLowerCase() === 'r' && !loading) refresh();
    if (key.upArrow || input === 'k') setOffset(Math.max(0, start - 1));
    if (key.downArrow || input === 'j') setOffset(Math.min(max, start + 1));
    if (key.pageUp) setOffset(Math.max(0, start - rows));
    if (key.pageDown) setOffset(Math.min(max, start + rows));
    if (key.ctrl && input === 'c') engine.cancel();
  });
  return <Screen width={width} height={height} title={`SOURCE DIAGNOSTICS / ${id}`} footer="↑↓/PgUp/PgDn cuộn · R kiểm tra lại · Ctrl+C dừng kiểm tra · Esc về"><Row color={loading ? yellow : cyan}>{message}</Row><Row color={muted}>Không tự sửa PATH, ACL hay đóng ứng dụng khác.</Row>{Array.from({ length: rows }, (_, i) => <Row key={i}>{lines[start + i]}</Row>)}</Screen>;
}
