import React, { useEffect, useState } from 'react';
import { Box, Text, useInput, useStdout } from 'ink';
import type { Engine, State } from './engine.js';
import type { Status, WorkerSlot, Tool, ListFilter, ListSort, PlanItem } from './types.js';
import { displayCommand } from './process.js';
import { matchGroup } from './policy.js';
import { DetailView, InfoView, HistoryView, SettingsView, PhpSettingsView, CustomView, GroupView, ScheduleView, PlanView, WorkersView, DiagnosticsView, RepairView } from './views.js';
import { ActionBar, type ActionButton } from './widgets.js';
import { applicationVersion } from './application.js';

const C = { cyan: '#67e8f9', purple: '#c4b5fd', green: '#86efac', yellow: '#fde68a', red: '#fda4af', muted: '#94a3b8', border: '#334155', white: '#e2e8f0' };
const statuses: Record<Status, [string, string]> = {
  checking: ['◌ CHECKING', C.cyan], outdated: ['↑ AVAILABLE', C.yellow], current: ['✓ CURRENT', C.green],
  ready: ['◇ CHECK+UPD', C.purple], missing: ['– MISSING', C.muted], managed: ['↗ MANAGED', C.muted],
  held: ['■ HELD', C.yellow],
  unavailable: ['– UNAVAILABLE', C.muted], 'check-failed': ['⚠ CHECK LATER', C.yellow],
  error: ['✕ ERROR', C.red], queued: ['· QUEUED', C.muted], waiting: ['· WAITING', C.yellow],
  updating: ['◉ UPDATING', C.cyan], updated: ['✓ UPDATED', C.green], cancelled: ['■ STOPPED', C.yellow], 'dry-run': ['◇ DRY RUN', C.purple],
  'rolled-back': ['↶ RESTORED', C.green],
};
const frames = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
const stages = { idle: 'IDLE', checking: 'CHECK', repairing: 'FIX', updating: 'UPDATE', verifying: 'VERIFY', retrying: 'RETRY', waiting: 'WAIT', done: 'DONE', prepare: 'PREPARE', download: 'DOWNLOAD', backup: 'BACKUP', migrate: 'MIGRATE', validate: 'TEST', activate: 'ACTIVATE', rollback: 'RESTORE' };
function useEngine(engine: Engine): State {
  const [state, setState] = useState(engine.state);
  useEffect(() => { engine.on('change', setState); setState(engine.state); return () => { engine.off('change', setState); }; }, [engine]);
  return state;
}
/** Explicit row heights keep selection and streamed output from resizing panes. */
function Line({ children, color = C.white, bold = false }: { children?: React.ReactNode; color?: string; bold?: boolean }) {
  return <Box height={1} minHeight={1} flexShrink={0} overflow="hidden"><Text color={color} bold={bold} wrap="truncate-end">{children ?? ' '}</Text></Box>;
}
function Cell({ text, width, color = C.white, bold = false }: { text: string; width: number; color?: string; bold?: boolean }) {
  return <Box width={width} height={1} flexShrink={0} overflow="hidden"><Text color={color} bold={bold} wrap="truncate-end">{text}</Text></Box>;
}
function Metric({ title, value, color }: { title: string; value: string; color: string }) {
  return <Box height={4} flexGrow={1} flexBasis={0} minWidth={0} flexShrink={0} borderStyle="round" borderColor={C.border} paddingX={1} flexDirection="column"><Line color={C.muted}>{title}</Line><Line bold color={color}>{value}</Line></Box>;
}
function Worker({ slot, width, lines, tick }: { slot: WorkerSlot; width: number; lines: number; tick: number }) {
  const running = slot.status === 'running';
  const color = slot.status === 'error' ? C.red : slot.status === 'cancelled' ? C.yellow : running ? C.cyan : slot.status === 'done' ? C.green : C.muted;
  const seconds = running ? (Date.now() - (slot.startedAt ?? Date.now())) / 1000 : slot.elapsed;
  const stage = running ? stages[slot.stage] : slot.status.toUpperCase();
  const progress = running && slot.progress !== undefined ? `${slot.progress.toFixed(0)}%` : '';
  const prefix = `W${String(slot.id).padStart(2, '0')} ${running ? frames[tick % frames.length] : slot.status === 'done' ? '✓' : '·'} `;
  const tail = ` ${stage}${running && (slot.attempt ?? 0) > 1 ? `#${slot.attempt}` : ''} ${progress} ${seconds.toFixed(0)}s`;
  const nameWidth = Math.max(1, width - prefix.length - tail.length);
  return <Box width={width} height={lines} flexShrink={0} flexDirection="column" overflow="hidden">
    <Box height={1} flexShrink={0}><Cell text={prefix} width={6} color={color}/><Cell text={slot.name || 'Chờ tác vụ'} width={nameWidth} color={color}/><Cell text={tail} width={Math.max(1, width - 6 - nameWidth)} color={color}/></Box>
    {lines > 1 && <Line color={C.muted}>{running && slot.progress !== undefined ? `${'━'.repeat(Math.round(slot.progress / 10))}${'─'.repeat(10 - Math.round(slot.progress / 10))} ` : ''}{slot.lastLine || (running ? 'Đang chờ output từ tiến trình…' : `${slot.completed} tác vụ hoàn tất`)}</Line>}
  </Box>;
}

export function App({ engine, onQuit, dryRun = false }: { engine: Engine; onQuit: () => void; dryRun?: boolean }) {
  const state = useEngine(engine);
  const { stdout: output } = useStdout();
  const stdout = output as NodeJS.WriteStream;
  const [size, setSize] = useState({ columns: stdout.columns || 110, rows: stdout.rows || 36 });
  const [tick, setTick] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [query, setQuery] = useState(state.preferences.query);
  const [search, setSearch] = useState(false);
  const [help, setHelp] = useState(false);
  const [focus, setFocus] = useState<'tools' | 'logs' | 'actions'>('tools');
  const [actionIndex, setActionIndex] = useState(0);
  const [filterLogs, setFilterLogs] = useState(false);
  const [logOffset, setLogOffset] = useState(0);
  const [workerPage, setWorkerPage] = useState(0);
  const [view, setView] = useState<'dashboard' | 'detail' | 'info' | 'history' | 'settings' | 'php' | 'custom' | 'group' | 'schedule' | 'plan' | 'workers' | 'diagnostics' | 'repair'>('dashboard');
  const [detailTool, setDetailTool] = useState<Tool>();
  const [plan, setPlan] = useState<PlanItem[]>([]);
  const [repairId, setRepairId] = useState<string>();
  const [diagnosticId, setDiagnosticId] = useState('');
  const busy = state.phase !== 'idle';
  useEffect(() => {
    const resize = () => setSize({ columns: stdout.columns || 110, rows: stdout.rows || 36 });
    stdout.on('resize', resize);
    return () => { stdout.off('resize', resize); };
  }, [stdout]);
  useEffect(() => {
    const timer = setInterval(() => setTick(n => n + 1), busy ? 150 : 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const installed = state.tools.filter(t => t.status !== 'missing');
  const showMissing = state.preferences.showMissing === true;
  const listFilter = state.preferences.filter;
  const group = state.preferences.group;
  const sort = state.preferences.sort;
  const filtered = engine.listTools(showMissing).filter(t => {
    if (group !== 'all' && !matchGroup(t, engine.config.groups[group] ?? [])) return false;
    if (listFilter === 'updates' && !['outdated', 'ready', 'held'].includes(t.status)) return false;
    if (listFilter === 'running' && !['updating', 'queued', 'waiting'].includes(t.status)) return false;
    if (listFilter === 'errors' && !['error', 'cancelled'].includes(t.status)) return false;
    if (listFilter === 'selected' && !t.selected) return false;
    return `${t.name} ${t.manager} ${t.group}`.toLowerCase().includes(query.toLowerCase());
  });
  if (sort === 'name') filtered.sort((a, b) => a.name.localeCompare(b.name));
  if (sort === 'source') filtered.sort((a, b) => a.manager.localeCompare(b.manager) || a.name.localeCompare(b.name));
  if (sort === 'priority') filtered.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  if (sort === 'status') filtered.sort((a, b) => a.status.localeCompare(b.status));
  const index = Math.max(0, Math.min(cursor, filtered.length - 1));
  const selected = filtered[index];
  // Leave Windows Console's final row/column unused to prevent autowrap scrolling.
  const width = Math.max(1, size.columns - 1), height = Math.max(1, size.rows - 1);
  const contentWidth = Math.max(1, width - 2);
  const compact = size.rows < 31;
  const workerHeight = compact ? 5 : size.rows >= 40 ? 9 : 7;
  const logHeight = compact ? 4 : size.rows >= 40 ? 7 : 6;
  const bodyHeight = Math.max(6, height - 2 - (compact ? 1 : 4) - workerHeight - logHeight - 4);
  const tableRows = Math.max(1, bodyHeight - (compact ? 4 : 6));
  const wide = size.columns >= 115 && bodyHeight >= 10;
  const inspectorWidth = wide ? 32 : 0;
  const tableOuterWidth = contentWidth - (wide ? inspectorWidth + 1 : 0);
  const tableWidth = Math.max(1, tableOuterWidth - 4);
  const showManager = tableWidth >= 76;
  const versionWidth = tableWidth >= 96 ? 16 : tableWidth >= 65 ? 12 : 10;
  const nameWidth = Math.max(1, tableWidth - 4 - versionWidth * 2 - 14 - (showManager ? 11 : 0));
  const visibleStart = Math.floor(index / tableRows) * tableRows;
  const visible = filtered.slice(visibleStart, visibleStart + tableRows);
  const logRows = logHeight - 3;
  const logs = state.logs.filter(l => !filterLogs || l.tool === selected?.id);
  const offset = Math.min(logOffset, Math.max(0, logs.length - logRows));
  const logEnd = logs.length - offset;
  const visibleLogs = logs.slice(Math.max(0, logEnd - logRows), logEnd);
  const active = state.workerSlots.filter(w => w.status === 'running');
  const checked = installed.filter(t => t.selected).length;
  const failures = installed.filter(t => t.status === 'error').length;
  const queued = installed.filter(t => t.status === 'queued').length;
  const workerColumns = contentWidth - 4 >= 68 ? 2 : 1;
  const workerLines = compact ? 1 : 2;
  const workerRows = Math.floor((workerHeight - 3) / workerLines);
  const workersPerPage = workerRows * workerColumns;
  const workerPages = Math.max(1, Math.ceil(state.workerSlots.length / workersPerPage));
  const page = Math.min(workerPage, workerPages - 1);
  const workerCellWidth = Math.floor((contentWidth - 4 - (workerColumns - 1)) / workerColumns);
  const searchFor = (value: string) => { setQuery(value); engine.savePreferences({ query: value }); setCursor(0); };
  const act = (task: Promise<void>) => { void task.catch(e => engine.message(String(e))); };
  const openRollback = (id: string) => { setPlan(engine.rollbackPlan(id)); setView('plan'); };
  const update = (all: boolean) => {
    if (busy) return;
    setLogOffset(0); setWorkerPage(0);
    if (all) act(engine.updateAll(dryRun));
    else if (selected) act(engine.updateTool(selected.id, dryRun));
    else engine.message('Chưa có công cụ tại con trỏ để cập nhật.');
  };
  const actions: ActionButton[] = [
    { key: 'U', label: 'Update', color: C.green, run: () => update(false) },
    { key: 'A', label: 'Update All', color: C.yellow, run: () => update(true) },
    { key: 'I', label: 'Info', run: () => { setDetailTool(selected); setView('info'); } },
    { key: 'W', label: 'Jobs', color: C.purple, run: () => setView('workers') },
    { key: 'E', label: 'Fix', run: () => { if (!busy) { setRepairId(undefined); setView('repair'); } } },
    { key: 'Q', label: 'Exit', color: C.red, run: onQuit },
  ];

  useInput((input, key) => {
    if (size.columns < 65 || size.rows < 24) {
      if (input.toLowerCase() === 'q') onQuit();
      else if (key.escape) { engine.cancel(); setView('dashboard'); }
      else if (key.ctrl && input === 'c') engine.cancel();
      return;
    }
    if (key.ctrl && input === 'c') { if (busy) engine.cancel(); else onQuit(); return; }
    if (search) {
      if (key.escape || key.return) setSearch(false);
      else if (key.backspace || key.delete) searchFor(query.slice(0, -1));
      else if (!key.ctrl && !key.meta && input) searchFor((query + input).slice(0, 80));
      return;
    }
    if (input.toLowerCase() === 'q') { onQuit(); return; }
    if (input === '?' || (help && key.escape)) { setHelp(v => !v); return; }
    if (help) return;
    if (focus === 'actions') {
      if (key.leftArrow) { setActionIndex(n => (n + actions.length - 1) % actions.length); return; }
      if (key.rightArrow) { setActionIndex(n => (n + 1) % actions.length); return; }
      if (key.return) { actions[actionIndex].run(); return; }
    }
    if (input.toLowerCase() === 'w') { setView('workers'); return; }
    if (input === '+' || input === '=') { engine.setWorkers(1); return; }
    if (input === '-') { engine.setWorkers(-1); return; }
    if (input.toLowerCase() === 'z') {
      setQuery(''); setCursor(0); engine.savePreferences({ showMissing: !showMissing, query: '', filter: 'all', group: 'all' }); return;
    }
    if (input.toLowerCase() === 'i') { setDetailTool(selected); setView('info'); return; }
    if ((key.return || input.toLowerCase() === 'd') && selected) { setDetailTool(selected); setView('detail'); return; }
    if (input.toLowerCase() === 'y' && selected && !busy) { setDiagnosticId(selected.id); setView('diagnostics'); return; }
    if (input.toLowerCase() === 'x' && selected && !busy) { try { openRollback(selected.id); } catch (e) { engine.message(String(e)); } return; }
    if (input.toLowerCase() === 'h') { setView('history'); return; }
    if (input === 'L' && !busy) { setView('schedule'); return; }
    if (input.toLowerCase() === 's' && !busy) { setView('settings'); return; }
    if (input.toLowerCase() === 'c' && !busy) { setView('custom'); return; }
    if (input === 'G' && !busy) { setView('group'); return; }
    if (input === 'g') {
      const groups = ['all', ...Object.keys(engine.config.groups)];
      const next = groups[(Math.max(0, groups.indexOf(group)) + 1) % groups.length];
      engine.savePreferences({ group: next }); engine.selectGroup(next); setCursor(0); return;
    }
    if (input.toLowerCase() === 'v') {
      const filters: ListFilter[] = ['all', 'updates', 'running', 'errors', 'selected'];
      engine.savePreferences({ filter: filters[(filters.indexOf(listFilter) + 1) % filters.length] }); setCursor(0); return;
    }
    if (input.toLowerCase() === 'o') {
      const sorts: ListSort[] = ['default', 'name', 'status', 'source', 'priority'];
      engine.savePreferences({ sort: sorts[(sorts.indexOf(sort) + 1) % sorts.length] }); setCursor(0); return;
    }
    if (key.escape) { if (busy) engine.cancel(); else { searchFor(''); setLogOffset(0); } return; }
    if (key.tab) { setFocus(f => f === 'tools' ? 'logs' : f === 'logs' ? 'actions' : 'tools'); return; }
    if (key.pageUp) { setLogOffset(n => n + logRows); return; }
    if (key.pageDown) { setLogOffset(n => Math.max(0, n - logRows)); return; }
    if (input === '[') { setWorkerPage(Math.max(0, page - 1)); return; }
    if (input === ']') { setWorkerPage(Math.min(workerPages - 1, page + 1)); return; }
    if (key.upArrow || input === 'k') {
      if (focus === 'logs') setLogOffset(n => n + 1); else setCursor(Math.max(0, index - 1));
      return;
    }
    if (key.downArrow || input === 'j') {
      if (focus === 'logs') setLogOffset(n => Math.max(0, n - 1)); else setCursor(Math.max(0, Math.min(filtered.length - 1, index + 1)));
      return;
    }
    if (input === '/') { setSearch(true); return; }
    if (input.toLowerCase() === 'f') { setFilterLogs(v => !v); setLogOffset(0); return; }
    if (input.toLowerCase() === 'l') { setLogOffset(0); return; }
    if (selected && input.toLowerCase() === 'p') { act(engine.changePolicy(selected.id, { priority: ((selected.priority ?? 0) + 1) % 10 })); return; }
    if (busy) return;
    if (input === ' ' && selected) engine.toggle(selected.id);
    else if (input.toLowerCase() === 'e') { setRepairId(undefined); setView('repair'); }
    else if (input.toLowerCase() === 'a') { if (key.ctrl) engine.toggleIds(filtered.map(t => t.id)); else update(true); }
    else if (input.toLowerCase() === 'r') { setLogOffset(0); void engine.scan(input === 'R'); }
    else if (input.toLowerCase() === 'u') update(false);
    else if (input.toLowerCase() === 'n') { const items = engine.plan(); if (items.length) act(engine.executePlan(items, dryRun)); else engine.message('Chưa đánh dấu công cụ có thể cập nhật.'); }
    else if (input.toLowerCase() === 'b') act(engine.resume(dryRun));
    else if (input.toLowerCase() === 't') act(engine.retryFailed(dryRun));
  }, { isActive: view === 'dashboard' || size.columns < 65 || size.rows < 24 });
  if (size.columns < 65 || size.rows < 24) return <Box width={width} height={height} flexDirection="column" overflow="hidden"><Line bold color={C.cyan}>CLI UPDATE HUB</Line><Line color={C.yellow}>Mở rộng terminal tối thiểu 65 cột × 24 dòng.</Line><Line color={C.muted}>Tác vụ vẫn chạy. Q thoát, Esc dừng worker.</Line></Box>;
  const onBack = () => setView('dashboard');
  const base = { width, height, engine, onBack, onQuit };
  if (view === 'detail' && detailTool) return <DetailView {...base} tool={state.tools.find(t => t.id === detailTool.id) ?? detailTool} directory={engine.log.directory} onInfo={() => setView('info')} onRollback={() => openRollback(detailTool.id)} onRepair={() => { setRepairId(detailTool.id); setView('repair'); }} onDiagnose={() => { setDiagnosticId(detailTool.id); setView('diagnostics'); }}/>;
  if (view === 'info') return <InfoView {...base} tool={state.tools.find(t => t.id === detailTool?.id) ?? detailTool} onDetails={() => { if (detailTool) setView('detail'); }}/>;
  if (view === 'history') return <HistoryView {...base}/>;
  if (view === 'settings') return <SettingsView {...base} onPhp={() => setView('php')}/>;
  if (view === 'php') return <PhpSettingsView {...base}/>;
  if (view === 'custom') return <CustomView {...base}/>;
  if (view === 'group') return <GroupView {...base}/>;
  if (view === 'schedule') return <ScheduleView {...base}/>;
  if (view === 'plan') return <PlanView {...base} plan={plan} dryRun={dryRun}/>;
  if (view === 'repair') return <RepairView {...base} id={repairId} onPlan={items => { setPlan(items); setView('plan'); }}/>;
  if (view === 'workers') return <WorkersView {...base}/>;
  if (view === 'diagnostics') return <DiagnosticsView {...base} id={diagnosticId}/>;

  const elapsed = ((Date.now() - state.started) / 1000).toFixed(0);
  const percent = state.planned ? state.completed / state.planned : 0;
  const barWidth = Math.max(1, contentWidth - 22);
  const fill = Math.round(percent * barWidth);
  const detailHeight = Math.max(1, Math.min(3, bodyHeight - 9));
  const commandHeight = Math.max(1, bodyHeight - 7 - detailHeight);
  const versionLabel = `${engine.demo ? '● DEMO' : dryRun ? '◇ DRY RUN' : '● LIVE'}  v${applicationVersion}`;
  const headerVersionWidth = Math.min(contentWidth, versionLabel.length + 1);
  return <Box flexDirection="column" width={width} height={height} paddingX={1} overflow="hidden">
    <Box height={1} flexShrink={0}><Cell text="◈ CLI UPDATE HUB / terminal control center" width={contentWidth - headerVersionWidth} color={C.cyan} bold/><Cell text={versionLabel} width={headerVersionWidth} color={engine.demo || dryRun ? C.yellow : C.green}/></Box>
    <Line color={C.muted}>{process.platform.toUpperCase()} / {size.columns}×{size.rows} / {state.workers} workers / {state.paused ? 'PAUSED' : busy ? `${frames[tick % frames.length]} ${state.phase.toUpperCase()} · ${elapsed}s` : 'IDLE'} / {new Date().toLocaleTimeString('vi-VN')}</Line>
    {compact ? <Line color={C.purple}>{installed.length} installed · {checked} selected · {active.length}/{state.workers} workers · {state.completed} done · {failures} errors</Line> :
      <Box height={4} flexShrink={0} gap={1}><Metric title="INSTALLED" value={`${installed.length} tools`} color={C.cyan}/><Metric title="SELECTED" value={`${checked} tools`} color={C.yellow}/><Metric title="WORKERS" value={`${active.length}/${state.workers} active`} color={C.purple}/><Metric title="RESULT" value={`${state.completed} done · ${failures} err`} color={failures ? C.red : C.green}/></Box>}
    <Box width={contentWidth} height={bodyHeight} flexShrink={0} gap={1} overflow="hidden">
      <Box width={tableOuterWidth} height={bodyHeight} flexShrink={0} flexDirection="column" borderStyle="round" borderColor={focus === 'tools' ? C.cyan : C.border} paddingX={1} overflow="hidden">
        {compact && (search || query) ? <Line color={C.yellow}>⌕ {query}{search ? '▏' : ''} · {filtered.length} tools</Line> : <Line color={C.cyan} bold>01 / INSTALLED TOOLS <Text color={C.muted}> {filtered.length ? `${index + 1}/${filtered.length}` : '0/0'} · Z {showMissing ? 'all supported' : 'installed only'}</Text></Line>}
        {!compact && <Line color={search ? C.yellow : C.muted}>{search ? '⌕ ' : '/ tìm: '}{query || (search ? '▏' : 'tên, nguồn cài…')}{search && query ? '▏' : ''} · V {listFilter} · g {group} · O {sort}</Line>}
        <Box height={1} flexShrink={0}><Cell text="" width={4}/><Cell text="PACKAGE" width={nameWidth} color={C.muted}/><Cell text="INSTALLED" width={versionWidth} color={C.muted}/><Cell text="LATEST" width={versionWidth} color={C.muted}/>{showManager && <Cell text="SOURCE" width={11} color={C.muted}/>}<Cell text="STATUS" width={14} color={C.muted}/></Box>
        {Array.from({ length: tableRows }, (_, row) => {
          const t = visible[row];
          if (!t) return <Line key={`empty-${row}`} color={C.muted}>{row === 0 ? busy ? 'Đang tìm công cụ đã cài…' : installed.length ? 'Không có kết quả phù hợp.' : 'Chưa tìm thấy công cụ. Nhấn R để quét lại.' : ' '}</Line>;
          const current = t.id === selected?.id;
          return <Box key={t.id} height={1} minHeight={1} flexShrink={0} backgroundColor={current ? '#172c40' : undefined}>
            <Cell text={`${current ? '›' : ' '} ${t.selected ? '●' : '○'} `} width={4} color={current ? C.cyan : C.muted}/>
            <Cell text={`${t.cache?.source === 'stale' ? '! ' : t.cache?.source === 'cache' ? '◷ ' : ''}${t.group === 'NPM' ? `npm / ${t.name}` : t.name}`} width={nameWidth} color={t.cache?.source === 'stale' ? C.yellow : current ? C.white : C.muted} bold={current}/>
            <Cell text={t.current} width={versionWidth}/><Cell text={t.target ?? t.latest} width={versionWidth} color={t.status === 'outdated' ? C.yellow : C.muted}/>
            {showManager && <Cell text={t.manager} width={11} color={C.purple}/>}
            <Cell text={t.waitingFor ? `· LOCK ${t.waitingFor}` : t.status === 'updating' ? `${frames[tick % frames.length]} W${String(t.workerId ?? 0).padStart(2, '0')} RUNNING` : t.status === 'checking' ? `${frames[tick % frames.length]} CHECKING` : statuses[t.status][0]} width={14} color={statuses[t.status][1]}/>
          </Box>;
        })}
        {!compact && <Line color={C.muted}>{filtered.length ? visibleStart + 1 : 0}–{Math.min(filtered.length, visibleStart + tableRows)} / {filtered.length} · ↑↓ cuộn · ◇ updater tự kiểm tra</Line>}
      </Box>
      {wide && <Box width={inspectorWidth} height={bodyHeight} flexShrink={0} flexDirection="column" borderStyle="round" borderColor={C.border} paddingX={1} overflow="hidden">
        <Line bold color={C.purple}>DETAILS</Line><Line bold>{selected?.name ?? 'Chưa chọn công cụ'}</Line><Line color={C.muted}>{selected?.group} / {selected?.manager}</Line><Line color={selected ? statuses[selected.status][1] : C.muted}>{selected ? statuses[selected.status][0] : '—'}</Line>
        <Box height={detailHeight} flexShrink={0} overflow="hidden"><Text color={C.muted}>{selected?.detail}</Text></Box>
        <Line color={C.purple}>COMMAND</Line><Box height={commandHeight} flexShrink={0} overflow="hidden"><Text color={C.cyan}>{selected?.update ? displayCommand(selected.update) : '—'}</Text></Box>
      </Box>}
    </Box>
    <Box height={2} flexShrink={0} flexDirection="column" overflow="hidden"><Line color={failures ? C.yellow : C.white}>{state.message}</Line><Line color={C.cyan}>{'━'.repeat(fill)}<Text color={C.border}>{'─'.repeat(barWidth - fill)}</Text><Text color={C.muted}> {state.completed}/{state.planned} tasks {Math.round(percent * 100)}%</Text></Line></Box>
    <Box height={workerHeight} flexShrink={0} flexDirection="column" borderStyle="round" borderColor={C.purple} paddingX={1} overflow="hidden">
      <Line bold color={C.purple}>02 / WORKERS <Text color={C.muted}> {active.length} active · {queued} queued{state.paused ? ' · PAUSED' : ''}{workerPages > 1 ? ` · [ ] page ${page + 1}/${workerPages}` : ' · W controls'}</Text></Line>
      {Array.from({ length: workerRows }, (_, row) => <Box key={row} height={workerLines} flexShrink={0} gap={1}>{Array.from({ length: workerColumns }, (_, col) => {
        const slot = state.workerSlots[page * workersPerPage + row * workerColumns + col];
        return slot ? <Worker key={slot.id} slot={slot} width={workerCellWidth} lines={workerLines} tick={tick}/> : <Box key={`empty-${col}`} width={workerCellWidth} height={workerLines} flexShrink={0}/>;
      })}</Box>)}
    </Box>
    <Box height={logHeight} flexShrink={0} flexDirection="column" borderStyle="round" borderColor={focus === 'logs' ? C.cyan : C.border} paddingX={1} overflow="hidden">
      <Line bold color={C.purple}>03 / LIVE LOG <Text color={C.muted}>{filterLogs ? selected?.name : 'all tools'} · {offset ? `history +${offset}` : 'following'} · F filter</Text></Line>
      {Array.from({ length: logRows }, (_, i) => {
        const l = visibleLogs[i];
        return l ? <Line key={`${l.time}-${i}`}><Text color={C.muted}>{l.time.slice(11, 19)} </Text><Text color={C.purple}>{l.tool} </Text><Text color={l.level === 'error' ? C.red : l.level === 'stderr' ? C.yellow : C.white}>{l.message}</Text></Line> : <Line key={`empty-${i}`} color={C.muted}>{i === 0 ? 'Log sẽ xuất hiện tại đây…' : ' '}</Line>;
      })}
    </Box>
    <Line color={C.muted}>{selected && !wide ? `${selected.name}: ${selected.detail}` : `LOGS ${engine.log.directory}`}</Line>
    <ActionBar actions={actions} active={focus === 'actions' ? actionIndex : -1}/>
    {help && <Box position="absolute" top={1} left={2} width={Math.min(86, width - 4)} height={Math.min(20, height - 2)} borderStyle="double" borderColor={C.purple} paddingX={1} flexDirection="column" backgroundColor="#0f172a" overflow="hidden">
      <Line bold color={C.cyan}>KEYBOARD / HƯỚNG DẪN</Line><Line>U: cập nhật mục đang trỏ · A: Update All (chạy ngay)</Line><Line>I: Info · E: Fix Update · N: cập nhật các mục đánh dấu</Line><Line>Space chọn mục · Ctrl+A chọn/bỏ chọn trong bộ lọc</Line><Line>Z hiện/ẩn chưa cài · Enter/D log · H lịch sử</Line><Line>W workers · X rollback · Y chẩn đoán nguồn cài</Line><Line>R refresh · r quét cache · +/- worker live</Line><Line>V lọc · O sắp xếp · g nhóm · G lưu nhóm</Line><Line>S cài đặt · C thêm CLI · L lịch chạy Windows</Line><Line>P ưu tiên · Trong chi tiết M cùng major, N bỏ qua bản</Line><Line>T thử mục lỗi · B tiếp tục công việc từ lịch sử</Line><Line>Tab bảng/log/nút · ←→ chọn nút · Enter thực hiện</Line><Line>↑↓/J/K di chuyển · / tìm · F lọc log · l log mới</Line><Line>Esc/Ctrl+C dừng · Q Exit</Line><Line color={C.yellow}>◷ = cache · ! = STALE; xem thời điểm ở chi tiết.</Line><Line color={C.purple}>? hoặc Esc để đóng</Line>
    </Box>}
  </Box>;
}
