import { EventEmitter } from 'node:events';
import { discover, compare, version, findExecutable, type DiscoveryContext } from './discovery.js';
import { displayCommand, run } from './process.js';
import { pool, PoolControl } from './pool.js';
import { SessionLog } from './log.js';
import { canUpdate, type Config, type LogEntry, type Runner, type Tool, type WorkerSlot, type Preferences, type ToolPolicy, type CustomTool, type PlanItem, type CacheInfo, type DiagnosticReport, type Command, type RepairOption } from './types.js';
import { Store, defaultPreferences, type HistoryEntry } from './store.js';
import { applyPolicy, policyFor, matchGroup } from './policy.js';
import { saveConfig, validateConfig } from './config.js';
import { transient, delay } from './retry.js';
import { verifyInventory, fetchJson, registryUrl } from './providers.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { MetadataCache, commandCacheKeys } from './cache.js';
import { createPlan, rollbackCommand, planSignature } from './plan.js';
import { diagnoseTool } from './diagnostics.js';
import { listSupported } from './catalog.js';
import { suggestRepair } from './repair.js';
import { isPnpmSelf } from './providers.js';
import { LockBusy } from './locks.js';
import { Journal, type Transaction, type Step } from './journal.js';
import { updatePhp, restorePhp, type downloadPhp } from './php.js';
import { sanitized, redact } from './secrets.js';
import { locatePhp } from './php-location.js';
import { unavailableMetadata, parseNpmLatest, UpdateUnavailable } from './update-availability.js';

const makeWorkers = (count: number): WorkerSlot[] => Array.from({ length: count }, (_, i) => ({
  id: i + 1, status: 'idle', stage: 'idle', name: '', elapsed: 0, completed: 0, lastLine: '',
}));

export interface State {
  tools: Tool[];
  logs: LogEntry[];
  phase: 'idle' | 'scanning' | 'updating';
  message: string;
  workers: number;
  workerSlots: WorkerSlot[];
  started: number;
  planned: number;
  completed: number;
  preferences: Preferences;
  paused: boolean;
}
export interface EngineOptions {
  store?: Store;
  configFile?: string;
  notify?: (title: string, message: string) => Promise<void>;
  schedule?: (schedule: Config['schedule']) => Promise<string>;
  cacheDisabled?: boolean;
  find?: DiscoveryContext['find'];
  phpDownload?: typeof downloadPhp;
  json?: DiscoveryContext['json'];
  autoPhp?: boolean;
}
export class Engine extends EventEmitter {
  state: State;
  private controller?: AbortController;
  private operation?: Promise<void>;
  private closing = false;
  lastCancelled = false;
  private activeHistory?: HistoryEntry;
  private historyScope?: Set<string>;
  private fatal = false;
  private dispatch = new PoolControl(4);
  private taskControllers = new Map<number, AbortController>();
  private cache?: MetadataCache;
  private metadata = new Map<string, CacheInfo>();
  private journal: Journal;
  private streamTimer?: ReturnType<typeof setTimeout>;
  private pendingLogs: LogEntry[] = [];
  private pendingScanTools?: Tool[];
  get failed(): boolean { return this.fatal; }
  constructor(readonly config: Config, readonly log: SessionLog, readonly runner: Runner = run, readonly demo = false, readonly options: EngineOptions = {}) {
    super();
    this.config = structuredClone(config);
    this.journal = options.store?.journal ?? new Journal(join(log.directory, 'transactions'));
    this.dispatch.limit = config.workers;
    if (options.store && !options.cacheDisabled) this.cache = new MetadataCache(join(options.store.directory, 'cache'));
    this.state = { tools: [], logs: [], phase: 'idle', message: 'Sẵn sàng', workers: config.workers, workerSlots: makeWorkers(config.workers), started: Date.now(), planned: 0, completed: 0, preferences: options.store?.preferences() ?? structuredClone(defaultPreferences), paused: false };
  }
  private publish(patch: Partial<State> = {}): void {
    clearTimeout(this.streamTimer); this.streamTimer = undefined;
    if (this.pendingLogs.length) { patch.logs = [...(patch.logs ?? this.state.logs), ...this.pendingLogs].slice(-1000); this.pendingLogs = []; }
    if (this.pendingScanTools) { if (!patch.tools) patch.tools = this.decorate(this.pendingScanTools); this.pendingScanTools = undefined; }
    if (patch.message !== undefined) patch.message = redact(patch.message);
    this.state = { ...this.state, ...patch };
    const active = new Set(this.state.workerSlots.filter(w => w.status === 'running').map(w => w.toolId));
    const resources = new Set(this.state.tools.filter(t => active.has(t.id)).map(t => t.resource));
    for (const tool of this.state.tools) tool.waitingFor = tool.status === 'queued' && resources.has(tool.resource) ? tool.resource : undefined;
    this.emit('change', this.state);
  }
  private streamChanged(): void {
    if (!this.streamTimer) { this.streamTimer = setTimeout(() => this.publish(), 67); this.streamTimer.unref(); }
  }
  message(message: string): void { this.publish({ message }); }
  updateSettings(patch: Partial<Pick<Config, 'workers' | 'retries' | 'retryDelaySeconds' | 'notify' | 'sameMajor' | 'providers' | 'cacheTtlSeconds' | 'cacheFallback' | 'updateLevel' | 'logs'>>): void {
    if (this.state.phase !== 'idle') return;
    const updated = validateConfig({ ...this.config, ...patch });
    Object.assign(this.config, updated); this.saveConfiguration();
    if (patch.logs) Object.assign(this.log.options, updated.logs);
    if (patch.workers !== undefined) { this.dispatch.limit = updated.workers; this.dispatch.changed(); this.publish({ workers: updated.workers, workerSlots: makeWorkers(updated.workers) }); }
    this.savePreferences({ workers: updated.workers });
    this.message('Đã lưu cài đặt. Nhấn R để áp dụng thay đổi nguồn/policy vào lần quét mới.');
  }
  savePreferences(patch: Partial<Preferences>): void {
    const preferences = { ...this.state.preferences, ...patch };
    this.options.store?.savePreferences(preferences);
    this.publish({ preferences });
  }
  private saveConfiguration(): void { if (this.options.configFile) saveConfig(this.options.configFile, this.config); }
  private decorate(tools: Tool[]): Tool[] {
    return tools.map(tool => {
      const t = applyPolicy(tool, policyFor(this.config, tool.id));
      t.detail = redact(t.detail); if (t.sourceDetail) t.sourceDetail = redact(t.sourceDetail);
      const metadataName = t.manager === 'pnpm' && isPnpmSelf(t.packageName ?? t.name) ? 'pnpm' : t.packageName ?? t.name;
      const remote = t.manager === 'npm' || t.manager === 'pnpm' ? this.metadata.get(`${t.manager}:${metadataName}`) : t.inventory ? this.metadata.get(registryUrl(t.inventory, t.packageName ?? t.name) ?? '') : t.id === 'agy' ? this.metadata.get('agy') : undefined;
      if (remote) t.cache = remote;
      const saved = this.state.preferences.selected[t.id];
      if (typeof saved === 'boolean') t.selected = saved && canUpdate(t);
      return t;
    });
  }
  async changePolicy(id: string, patch: ToolPolicy): Promise<void> {
    const changesTarget = ['sameMajor', 'sameMinor', 'level', 'range', 'ignoredVersions'].some(key => key in patch);
    if (this.state.phase !== 'idle' && changesTarget) return;
    validateConfig({ ...this.config, policies: { ...this.config.policies, [id]: { ...this.config.policies[id], ...patch } } });
    this.config.policies = { ...this.config.policies, [id]: { ...this.config.policies[id], ...patch } };
    this.saveConfiguration();
    if (changesTarget) await this.scan();
    else {
      const t = this.state.tools.find(t => t.id === id); if (t) t.priority = patch.priority;
      this.dispatch.changed(); this.publish({ message: `Đã đổi ưu tiên ${id}.` });
    }
  }
  async addCustom(tool: CustomTool): Promise<void> {
    if (this.state.phase !== 'idle') return;
    const updated = { ...this.config, customTools: [...this.config.customTools.filter(t => t.id !== tool.id), tool] };
    validateConfig(updated); this.config.customTools = updated.customTools; this.saveConfiguration(); await this.scan();
  }
  async configurePhp(input: string, ini?: string, enabled = true): Promise<void> {
    if (this.state.phase !== 'idle') throw new Error('Chờ tác vụ hiện tại kết thúc.');
    if (this.demo) throw new Error('Demo không thay đổi PHP thật.');
    if (!enabled) {
      if (!this.config.php) throw new Error('Chưa có profile PHP để tắt.');
      this.config.php = { ...this.config.php, enabled: false };
    } else {
      let profile: Config['php'];
      await this.start(async signal => {
        this.publish({ phase: 'scanning', message: 'Đang nhận diện executable và INI của PHP đã chọn…' });
        profile = await locatePhp(input || 'auto', this.runner, signal, this.options.find ?? findExecutable, ini);
      });
      if (!profile || this.failed || this.lastCancelled || this.closing) throw new Error(this.state.message || 'Không nhận diện được PHP.');
      const same = profile.executable.toLowerCase() === this.config.php?.executable.toLowerCase();
      const next = { ...this.config, php: { ...(same ? this.config.php : {}), ...profile } };
      validateConfig(next); this.config.php = next.php;
    }
    this.saveConfiguration(); await this.scan();
  }
  addGroup(name: string, ids: string[]): void {
    if (!name.trim() || name.trim() === 'all' || !ids.length) throw new Error('Nhóm cần tên khác all và ít nhất một công cụ đã chọn.');
    this.config.groups = { ...this.config.groups, [name.trim()]: [...new Set(ids)] }; this.saveConfiguration(); this.publish({ message: `Đã lưu nhóm ${name}.` });
  }
  selectGroup(name: string): void {
    if (this.state.phase !== 'idle') return;
    const patterns = name === 'all' ? ['*'] : this.config.groups[name];
    if (!patterns || !Array.isArray(patterns)) return;
    this.state.tools.forEach(t => { t.selected = canUpdate(t) && matchGroup(t, patterns); });
    this.rememberSelection();
  }
  toggleIds(ids: string[]): void {
    if (this.state.phase !== 'idle') return;
    const scope = this.state.tools.filter(t => ids.includes(t.id) && canUpdate(t));
    const value = !scope.every(t => t.selected);
    scope.forEach(t => { t.selected = value; }); this.rememberSelection();
  }
  private rememberSelection(): void {
    this.savePreferences({ selected: { ...this.state.preferences.selected, ...Object.fromEntries(this.state.tools.filter(canUpdate).map(t => [t.id, t.selected])) } });
  }
  history(): HistoryEntry[] { return this.options.store?.history() ?? []; }
  listTools(includeMissing = false): Tool[] { return listSupported(this.state.tools, this.config, includeMissing); }
  plan(): PlanItem[] { return createPlan(this.state.tools); }
  planAll(): PlanItem[] { return createPlan(this.state.tools.map(t => ({ ...t, selected: canUpdate(t) }))); }
  async updateTool(id: string, dryRun = false): Promise<void> {
    const tool = this.state.tools.find(t => t.id === id);
    const plan = tool ? createPlan([{ ...tool, selected: true }]) : [];
    if (!plan.length) { this.message('Công cụ đang trỏ không có cập nhật đủ điều kiện.'); return; }
    await this.executePlan(plan, dryRun);
  }
  async updateAll(dryRun = false): Promise<void> {
    const plan = this.planAll();
    if (!plan.length) { this.message('Không có công cụ đủ điều kiện cập nhật.'); return; }
    await this.executePlan(plan, dryRun);
  }
  repairOptions(): RepairOption[] {
    const previous = new Map<string, { tool: Tool; kind: HistoryEntry['kind'] }>();
    for (const entry of this.history().filter(h => h.kind !== 'scan' && !h.demo && !h.dryRun)) {
      for (const tool of entry.tools) if (!previous.has(tool.id)) previous.set(tool.id, { tool, kind: entry.kind });
    }
    return this.state.tools.flatMap(tool => {
      const last = previous.get(tool.id);
      const failed = last?.tool.status === 'error' && last.tool.manager === tool.manager && last.tool.packageName === tool.packageName
        && last.tool.current === tool.current ? last.tool : undefined;
      const error = tool.status === 'error' ? tool.detail : failed?.detail;
      if (!error) return [];
      if (last?.kind === 'rollback' && failed) return [{ toolId: tool.id, name: tool.name, error, detail: 'Lỗi rollback: xem log và chẩn đoán bằng Y; không tự chạy lại như một cập nhật.' }];
      return [suggestRepair(tool, error)];
    });
  }
  repairPlan(ids?: string[]): PlanItem[] {
    const options = this.repairOptions().filter(o => o.repair && (!ids || ids.includes(o.toolId)));
    return options.flatMap(option => createPlan(this.state.tools.filter(t => t.id === option.toolId).map(t => ({ ...t, selected: true })))
      .map(item => ({ ...item, repair: structuredClone(option.repair) })));
  }
  rollbackInfo(id: string): { supported: boolean; target?: string; reason: string } {
    const tool = this.state.tools.find(t => t.id === id);
    const point = this.options.store?.rollbackPoint(id);
    if (!tool) return { supported: false, reason: 'Không tìm thấy công cụ đã cài.' };
    if (tool.php) {
      const tx = this.phpRollbackPoint(id);
      return tx ? { supported: true, target: tx.current, reason: `Khôi phục toàn bộ PHP/INI/ext từ checkpoint ${tx.id}.` }
        : { supported: false, reason: 'Chưa có backup PHP hoàn tất tại profile đang cấu hình.' };
    }
    if (!rollbackCommand(tool, tool.current)) return { supported: false, reason: 'Adapter nguồn cài này chưa hỗ trợ rollback theo phiên bản.' };
    if (!point) return { supported: false, reason: 'Chưa có điểm khôi phục được ghi trước cập nhật.' };
    if (point.tool.manager !== tool.manager || point.tool.packageName !== tool.packageName) return { supported: false, reason: 'Nguồn cài đã thay đổi so với điểm khôi phục.' };
    if (tool.current === point.tool.current) return { supported: false, target: point.tool.current, reason: 'Đã ở phiên bản được lưu.' };
    if (!rollbackCommand(tool, point.tool.current)) return { supported: false, reason: 'Adapter này không hỗ trợ cài lại phiên bản cụ thể.' };
    return { supported: true, target: point.tool.current, reason: `Cài lại ${point.tool.current}; registry phải còn cung cấp phiên bản này.` };
  }
  transactions(): Transaction[] { return this.journal.list(); }
  private phpRollbackPoint(id: string): Transaction | undefined {
    const tool = this.state.tools.find(t => t.id === id);
    return this.journal.list().find(tx => tx.toolId === id && tx.status === 'complete' && tx.adapter === 'php' && tx.php && existsSync(tx.php.backup)
      && tx.target === tool?.current && tx.php.executable.toLowerCase() === this.config.php?.executable.toLowerCase());
  }
  async recover(id: string): Promise<void> {
    if (this.demo) throw new Error('Demo không khôi phục runtime thật.');
    if (this.state.phase !== 'idle') throw new Error('Chờ tác vụ hiện tại kết thúc.');
    const items = this.journal.list().filter(tx => tx.status === 'running' && (id === 'all' || tx.id === id));
    if (!items.length) throw new Error('Không có transaction bị gián đoạn tương ứng.');
    await this.start(async signal => {
      this.publish({ phase: 'updating', message: 'Đang khôi phục các transaction bị gián đoạn…' });
      for (const tx of items) {
        const release = this.options.store?.acquireResourceLock(tx.resource);
        try {
          if (tx.adapter === 'php') {
            if (!this.config.php?.enabled) throw new Error('Bật đúng profile PHP trước khi khôi phục.');
            await restorePhp(tx, this.config.php, this.journal, this.runner, true);
          } else {
            const tool = this.state.tools.find(t => t.id === tx.toolId);
            if (!tool) throw new Error(`Quét lại ${tx.toolId} trước khi xác nhận trạng thái. Không chạy lại installer tự động.`);
            const actual = await this.readInstalledVersion(tool, signal);
            this.journal.step(tx, 'verify', `Sau gián đoạn: ${actual}. Không tự chạy lại lệnh cài đặt.`);
            this.journal.finish(tx, 'recovered');
          }
          this.write(tx.toolId, `RECOVER ${tx.id}: ${tx.status}`);
        } finally { release?.(); }
      }
    });
  }
  report(): unknown {
    this.log.flush();
    return sanitized({ generatedAt: new Date().toISOString(), phase: this.state.phase, tools: this.state.tools,
      transactions: this.transactions(), logs: this.state.logs, logDirectory: this.log.directory });
  }
  rollbackPlan(id: string): PlanItem[] {
    const info = this.rollbackInfo(id);
    if (!info.supported) throw new Error(info.reason);
    const live = this.state.tools.find(t => t.id === id)!;
    const tool: Tool = { ...live, action: 'rollback', rollbackFrom: live.current, status: 'ready', selected: true, target: info.target,
      update: rollbackCommand(live, info.target!) };
    const plan = createPlan([tool]); plan[0].signature = planSignature(live); return plan;
  }
  async executePlan(plan: PlanItem[], dryRun = false): Promise<void> {
    if (this.state.phase !== 'idle') throw new Error('Chờ tác vụ hiện tại kết thúc.');
    const chosen = plan.filter(p => p.selected && p.command);
    if (!chosen.length) throw new Error('Chưa chọn mục nào trong kế hoạch.');
    for (const item of chosen) {
      const live = this.state.tools.find(t => t.id === item.tool.id);
      if (!live || planSignature(live) !== item.signature) throw new Error(`Kế hoạch ${item.tool.name} đã thay đổi. Hãy mở kế hoạch mới.`);
      if (item.tool.action === 'rollback' && !this.rollbackInfo(live.id).supported) throw new Error('Điểm khôi phục không còn phù hợp.');
      const expected = item.tool.action === 'rollback' ? rollbackCommand(live, this.rollbackInfo(live.id).target!) : createPlan([{ ...live, selected: true }])[0]?.command;
      if (JSON.stringify(item.command) !== JSON.stringify(expected) || (item.tool.action === 'rollback' ? item.tool.target !== this.rollbackInfo(live.id).target : item.tool.target !== live.target || item.tool.latest !== live.latest)) throw new Error('Lệnh/phiên bản trong kế hoạch đã bị thay đổi. Mở kế hoạch mới.');
      if (item.repair && (item.tool.action === 'rollback' || JSON.stringify(item.repair) !== JSON.stringify(this.repairPlan([live.id])[0]?.repair))) throw new Error('Phương án sửa lỗi đã thay đổi. Mở Fix Update để kiểm tra lại.');
    }
    const originals = new Map(this.state.tools.map(t => [t.id, { update: t.update, target: t.target, action: t.action, rollbackFrom: t.rollbackFrom, approvedCurrent: t.approvedCurrent, repair: t.repair }]));
    for (const tool of this.state.tools) {
      const item = chosen.find(p => p.tool.id === tool.id);
      tool.selected = Boolean(item);
      if (item) { tool.update = item.command; tool.target = item.tool.target ?? (item.tool.latest === '—' ? undefined : item.tool.latest); tool.action = item.tool.action; tool.rollbackFrom = item.tool.rollbackFrom; tool.approvedCurrent = tool.current; tool.repair = item.repair; if (tool.action === 'rollback') tool.status = 'ready'; }
    }
    try { await this.update(dryRun); }
    finally { for (const tool of this.state.tools) { const old = originals.get(tool.id); if (old) Object.assign(tool, old); if (['unavailable', 'check-failed'].includes(tool.status)) { tool.update = undefined; tool.unrestrictedUpdate = undefined; tool.target = undefined; } } this.publish(); }
  }
  async diagnose(id: string): Promise<DiagnosticReport | undefined> {
    if (this.state.phase !== 'idle') throw new Error('Dừng/chờ tác vụ cập nhật trước khi kiểm tra nguồn cài.');
    const tool = this.state.tools.find(t => t.id === id);
    if (!tool) throw new Error('Không tìm thấy công cụ.');
    let report: DiagnosticReport | undefined;
    await this.start(async signal => {
      this.publish({ phase: 'scanning', message: `Đang chẩn đoán PATH và quyền ghi: ${tool.name}…` });
      report = await diagnoseTool(tool, this.runner, signal, this.state.workers);
      report = sanitized(report); tool.diagnostics = report;
      this.write(tool.id, JSON.stringify(report)); this.publish({ message: `Chẩn đoán xong ${tool.name}.` });
    });
    return report;
  }
  pauseQueue(): void {
    if (this.state.phase === 'idle') return;
    this.dispatch.paused = !this.dispatch.paused;
    this.publish({ paused: this.dispatch.paused, message: this.dispatch.paused ? 'Đã tạm ngừng nhận job mới; các tiến trình đang chạy tiếp tục.' : 'Đã tiếp tục hàng đợi.' });
    this.dispatch.changed(); this.emit('worker-free');
  }
  cancelWorker(id: number): void {
    const controller = this.taskControllers.get(id);
    if (!controller) return;
    controller.abort(); this.write('system', `Đang dừng riêng worker W${String(id).padStart(2, '0')}.`);
  }
  cancelQueued(id: string): void {
    const tool = this.state.tools.find(t => t.id === id);
    if (tool?.status !== 'queued') return;
    tool.status = 'cancelled'; tool.detail = 'Đã bỏ tác vụ khỏi hàng đợi.'; tool.elapsed = 0;
    this.publish({ completed: this.state.completed + 1 }); this.dispatch.changed(); this.checkpoint();
  }
  private beginHistory(kind: HistoryEntry['kind'], dryRun = false, ids?: string[]): void {
    this.historyScope = ids ? new Set(ids) : undefined;
    this.activeHistory = { id: `${Date.now()}-${randomUUID().slice(0, 8)}`, startedAt: new Date().toISOString(), kind, status: 'running', dryRun, demo: this.demo, logDirectory: this.log.directory, tools: [] };
    this.checkpoint();
  }
  private checkpoint(): void {
    this.log.summary(this.state.tools, this.state.phase);
    if (!this.activeHistory || !this.options.store) return;
    this.activeHistory.tools = structuredClone(this.state.tools.filter(t => !this.historyScope || this.historyScope.has(t.id)));
    this.options.store.saveHistory(this.activeHistory);
  }
  async resume(dryRun = false, review = false): Promise<void> {
    if (this.state.phase !== 'idle') return;
    const entry = this.options.store?.unfinished();
    if (!entry) { this.message('Không có tác vụ chưa hoàn tất.'); return; }
    const ids = new Set(entry.tools.map(t => t.id));
    await this.scan();
    if (this.lastCancelled) return;
    const resolved = entry.tools.flatMap(prior => {
      const fresh = this.state.tools.find(t => t.id === prior.id);
      if (fresh && canUpdate(fresh)) return [];
      return [{ ...(fresh ?? prior), status: fresh?.status ?? 'missing', selected: false,
        detail: fresh ? `Kiểm tra lại khi tiếp tục: ${fresh.detail}` : 'Không còn tìm thấy công cụ trong lần quét mới.' } as Tool];
    });
    if (resolved.length) {
      const now = new Date().toISOString();
      this.options.store?.saveHistory({ id: `${Date.now()}-${randomUUID().slice(0, 8)}`, startedAt: now, endedAt: now,
        kind: 'update', status: 'complete', dryRun, demo: this.demo, logDirectory: this.log.directory, tools: resolved });
    }
    this.state.tools.forEach(t => { t.selected = ids.has(t.id) && canUpdate(t); });
    if (!this.state.tools.some(t => t.selected)) { this.message('Đã kiểm tra lại: các mục của phiên trước không còn cần hoặc không còn đủ điều kiện cập nhật.'); return; }
    if (!review) await this.update(dryRun);
  }
  async retryFailed(dryRun = false, review = false): Promise<void> {
    if (this.state.phase !== 'idle') return;
    this.state.tools.forEach(t => { t.selected = ['error', 'cancelled'].includes(t.status) && canUpdate(t); });
    if (!review) await this.update(dryRun);
  }
  async configureSchedule(schedule: Config['schedule']): Promise<void> {
    if (this.state.phase !== 'idle') return;
    validateConfig({ ...this.config, schedule });
    if (!this.options.schedule) throw new Error('Scheduler chưa được kết nối trong phiên này.');
    this.saveConfiguration();
    const result = await this.options.schedule(schedule);
    this.config.schedule = schedule; this.saveConfiguration(); this.message(result);
  }
  write(tool: string, message: string, level: LogEntry['level'] = 'info'): void {
    const entry = this.log.write(tool, level, message, this.activeHistory?.id);
    this.pendingLogs.push(entry);
    if (this.pendingLogs.length > 2000) this.pendingLogs = this.pendingLogs.slice(-1000);
    this.emit('log', entry);
    if (level === 'error') this.publish(); else this.streamChanged();
  }
  setWorkers(delta: number): void {
    const workers = Math.max(1, Math.min(16, this.state.workers + delta));
    const slots = this.state.workerSlots.filter(w => w.id <= workers || w.status === 'running');
    for (let id = 1; id <= workers; id++) if (!slots.some(w => w.id === id)) slots.push({ ...makeWorkers(1)[0], id });
    this.dispatch.limit = workers;
    this.publish({ workers, workerSlots: slots.sort((a, b) => a.id - b.id) });
    this.dispatch.changed(); this.emit('worker-free');
    this.config.workers = workers; this.saveConfiguration(); this.savePreferences({ workers });
  }
  private async acquireWorker(toolId: string, name: string, stage: WorkerSlot['stage'], signal: AbortSignal): Promise<WorkerSlot | undefined> {
    while (!signal.aborted) {
      const slot = !this.dispatch.paused && this.state.workerSlots.find(w => w.id <= this.state.workers && w.status !== 'running');
      if (slot) {
        Object.assign(slot, { status: 'running', stage, toolId, name, startedAt: Date.now(), elapsed: 0, lastLine: '', progress: undefined });
        this.publish();
        return slot;
      }
      await new Promise<void>(resolve => {
        const wake = () => { this.off('worker-free', wake); signal.removeEventListener('abort', wake); resolve(); };
        this.on('worker-free', wake); signal.addEventListener('abort', wake, { once: true });
      });
    }
  }
  private workerLine(slot: WorkerSlot, line: string): void {
    slot.lastLine = redact(line);
    const match = line.match(/(?:^|\s|\[)(\d{1,3}(?:\.\d+)?)\s*%/);
    if (match && Number(match[1]) <= 100) slot.progress = Number(match[1]);
    this.streamChanged();
  }
  private releaseWorker(slot: WorkerSlot, status: WorkerSlot['status']): void {
    slot.elapsed = (Date.now() - (slot.startedAt ?? Date.now())) / 1000;
    slot.status = status;
    if (status === 'done') { slot.stage = 'done'; slot.completed++; }
    this.taskControllers.delete(slot.id);
    this.publish({ workerSlots: this.state.workerSlots.filter(w => w.id <= this.state.workers || w.status === 'running') }); this.emit('worker-free');
  }
  toggle(id: string): void {
    if (this.state.phase !== 'idle') return;
    const t = this.state.tools.find(t => t.id === id);
    if (t && canUpdate(t)) t.selected = !t.selected;
    this.rememberSelection();
  }
  toggleAll(): void {
    if (this.state.phase !== 'idle') return;
    const eligible = this.state.tools.filter(canUpdate);
    const value = !eligible.every(t => t.selected);
    eligible.forEach(t => { t.selected = value; }); this.rememberSelection();
  }
  private start(task: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.operation || this.closing) return this.operation ?? Promise.resolve();
    this.controller = new AbortController();
    this.lastCancelled = false;
    this.fatal = false;
    this.operation = task(this.controller.signal).catch(error => {
      this.fatal = true;
      this.write('system', String(error), 'error'); this.publish({ message: `Lỗi: ${String(error)}` });
    }).finally(() => {
      try {
        this.lastCancelled = this.controller?.signal.aborted ?? false;
        if (this.activeHistory) {
          this.activeHistory.endedAt = new Date().toISOString();
          this.activeHistory.status = this.lastCancelled ? 'cancelled' : this.fatal || this.state.tools.some(t => (!this.historyScope || this.historyScope.has(t.id)) && t.status === 'error') ? 'error' : 'complete';
          this.checkpoint(); this.activeHistory = undefined;
        }
      } finally {
        this.operation = undefined;
        this.controller = undefined;
        this.dispatch.paused = false; this.dispatch.changed();
        this.publish({ phase: 'idle', paused: false });
        this.log.summary(this.state.tools, 'idle');
      }
    });
    return this.operation;
  }
  scan(force = false): Promise<void> {
    return this.start(async signal => {
      this.publish({ phase: 'scanning', tools: [], workerSlots: makeWorkers(this.state.workers), started: Date.now(), planned: 0, completed: 0, message: 'Đang quét CLI, nguồn cài và npm global…' });
      this.beginHistory('scan');
      this.metadata.clear();
      this.write('system', 'Bắt đầu quét; các lệnh quét không cập nhật phần mềm.');
      if (this.demo) {
        this.publish({ tools: this.decorate(demoTools()), message: 'DEMO • dữ liệu mô phỏng; không chạy lệnh cập nhật.' });
        this.write('system', 'Demo: 7 CLI và 5 gói npm global. Space chọn, U cập nhật mô phỏng.');
      } else {
        const cacheKey = commandCacheKeys();
        const scanRequests = new Map<string, Promise<Awaited<ReturnType<Runner>>>>();
        const trackedScan: Runner = async (command, options = {}) => {
          const metadata = ['npm', 'pnpm'].includes(command[0]) && command[1] === 'view';
          const key = `${command[0]}:${command[2]}`;
          const load: Runner = async (command, options = {}) => {
          const name = command[0] === 'npm' ? `npm ${command[1]} ${command[2] ?? ''}` : command.join(' ');
          const slot = await this.acquireWorker(command[0], name, 'checking', signal);
          if (!slot) return { code: -1, stdout: '', stderr: '', cancelled: true, timedOut: false };
          const task = new AbortController(); this.taskControllers.set(slot.id, task);
          let status: WorkerSlot['status'] = 'done';
          try {
            const result = await this.runner(command, { ...options, signal: AbortSignal.any([signal, task.signal]), onLine: (line, stream) => { this.workerLine(slot, line); options.onLine?.(line, stream); } });
            status = result.cancelled ? 'cancelled' : 'done';
            if (result.code !== 0 || result.timedOut) slot.lastLine = redact(`Kiểm tra chưa hoàn tất: ${result.stderr || result.stdout}`.slice(-500));
            return result;
          } finally { this.releaseWorker(slot, status); }
          };
          if (!metadata) return load(command, options);
          const requestKey = cacheKey(command);
          const priorRequest = scanRequests.get(requestKey); if (priorRequest) return priorRequest;
          const request = (async () => {
          if (!this.cache) return load(command, options);
          const valid = (value: unknown) => {
            try {
              const r = value as Awaited<ReturnType<Runner>>;
              if (unavailableMetadata(r)) return true;
              if (r.code !== 0 || r.cancelled || r.timedOut) return false;
              if (command[3] === 'dist-tags.latest') { parseNpmLatest(r.stdout); return true; }
              const input = JSON.parse(r.stdout); const values = Array.isArray(input) ? input.flat(Infinity) : [input];
              return values.every(v => typeof v === 'string' && /^v?\d+\.\d+/.test(v));
            } catch { return false; }
          };
          const cached = await this.cache.query(requestKey, async () => {
            const r = await load(command, options);
            if (r.cancelled || signal.aborted) throw new Error('Đã hủy.');
            if (unavailableMetadata(r)) return { ...r, stdout: redact(r.stdout), stderr: redact(r.stderr) };
            if (r.code !== 0 || r.timedOut) throw new Error(r.timedOut ? `metadata query timeout: ${r.stderr || r.stdout}` : r.stderr || r.stdout || 'metadata query failed');
            if (command[3] === 'dist-tags.latest') {
              try { parseNpmLatest(r.stdout); } catch (error) {
                if (error instanceof UpdateUnavailable) return { ...r, code: 1, stderr: 'ENOVERSIONS: Registry không cung cấp release.' };
                throw error;
              }
            }
            if (!valid(r)) throw new Error('Metadata version không hợp lệ.');
            return r;
          }, { ttlSeconds: this.config.cacheTtlSeconds, fallback: this.config.cacheFallback, force, signal,
            validate: valid });
          const prior = this.metadata.get(key);
          if (!prior || cached.info.source === 'stale' || prior.source !== 'stale') this.metadata.set(key, cached.info);
          if (cached.info.source !== 'live') this.write('cache', `${key}: ${cached.info.source} · checked ${cached.info.checkedAt}${cached.info.reason ? ` · ${cached.info.reason}` : ''}`);
          return cached.value;
          })();
          scanRequests.set(requestKey, request); return request;
        };
        const cachedJson = async (url: string, requestSignal: AbortSignal): Promise<unknown> => {
          const getJson = this.options.json ?? fetchJson;
          const load = async () => {
            const slot = await this.acquireWorker('metadata', `Metadata ${new URL(url).hostname}`, 'checking', requestSignal);
            if (!slot) throw new Error('Đã hủy kiểm tra metadata.');
            const task = new AbortController(); this.taskControllers.set(slot.id, task);
            const combined = AbortSignal.any([signal, requestSignal, task.signal, AbortSignal.timeout(this.config.scanTimeoutSeconds * 1000)]);
            try { return await getJson(url, combined); }
            finally { this.releaseWorker(slot, combined.aborted ? 'cancelled' : 'done'); }
          };
          if (!this.cache) return load();
          const result = await this.cache.query(url, load, { ttlSeconds: this.config.cacheTtlSeconds, fallback: this.config.cacheFallback, force, signal,
            validate: value => {
              if (!value || typeof value !== 'object') return false;
              const data = value as { version?: unknown; versions?: unknown; releases?: unknown };
              if (url.includes('downloads.php.net/')) return Object.values(value).some(v => v && typeof v === 'object' && typeof (v as { version?: unknown }).version === 'string');
              return url.includes('antigravity') ? typeof data.version === 'string' : url.includes('pypi.org') ? Boolean(data.releases && typeof data.releases === 'object') : Array.isArray(data.versions);
            } });
          this.metadata.set(url, result.info);
          if (url.includes('antigravity')) this.metadata.set('agy', result.info);
          if (result.info.source !== 'live') this.write('cache', `${url}: ${result.info.source} · ${result.info.checkedAt}`);
          return result.value;
        };
        let phpIssue: Tool | undefined;
        const find = this.options.find ?? findExecutable;
        if (this.options.autoPhp && this.config.php === undefined && !this.config.disabledTools.includes('php') && !this.config.customTools.some(t => t.id === 'php') && find('php')) {
          try {
            const profile = await locatePhp('auto', trackedScan, signal, find);
            validateConfig({ ...this.config, php: profile }); this.config.php = profile;
            try { this.saveConfiguration(); } catch (error) { this.write('php', `Đã ghim trong phiên nhưng không lưu được profile: ${error}`, 'error'); }
            this.write('php', `Đã ghim PHP đang ưu tiên trong PATH: ${profile.executable}${profile.ini ? `; INI: ${profile.ini}` : ''}. Các PHP khác nằm ngoài phạm vi.`);
          } catch (error) {
            if (!signal.aborted) phpIssue = { id: 'php', name: 'PHP / configured environment', group: 'CLI', path: find('php'), manager: 'php', current: '—', latest: '—', status: 'held', selected: false,
              detail: `${error} Mở S → P để cấu hình PHP.` };
          }
        }
        const tools = await discover({ config: { ...this.config, workers: this.state.workers }, run: trackedScan, signal, find: this.options.find,
          json: cachedJson,
          progress: tools => { this.pendingScanTools = tools; this.streamChanged(); }, log: (tool, message) => this.write(tool, message) });
        if (phpIssue) tools.push(phpIssue);
        this.publish({ tools: this.decorate(tools), message: signal.aborted ? 'Đã hủy quét. Nhấn R để quét lại.' : 'Quét xong • Enter xem chi tiết • U cập nhật • H lịch sử.' });
        if (tools.some(tool => tool.id === 'php' && tool.status === 'missing')) this.message('PHP đã ghim không tồn tại. S → P để cấu hình lại; không tự đổi sang PHP khác.');
        const interrupted = this.transactions().filter(tx => tx.status === 'running');
        if (interrupted.length) this.write('system', `${interrupted.length} transaction bị gián đoạn. Xem --transactions; dùng --recover <id> trước khi cập nhật cùng tài nguyên.`, 'error');
      }
      this.log.summary(this.state.tools, 'scanned');
    });
  }
  update(dryRun = false): Promise<void> {
    if (this.state.phase !== 'idle') return this.operation ?? Promise.resolve();
    const selected = this.state.tools.filter(t => t.selected && canUpdate(t)).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    if (!selected.length) { this.publish({ message: 'Chưa chọn công cụ có thể cập nhật.' }); return Promise.resolve(); }
    return this.start(async operationSignal => {
      selected.forEach(t => { t.previous = t.current; t.status = 'queued'; t.elapsed = undefined; t.workerId = undefined; t.attempts = 0; });
      this.publish({ phase: 'updating', workerSlots: makeWorkers(this.state.workers), planned: selected.length, completed: 0, started: Date.now(), message: dryRun ? 'DRY RUN • chỉ ghi lệnh, không thực thi.' : `Đang cập nhật ${selected.length} công cụ…` });
      this.beginHistory(selected.every(t => t.action === 'rollback') ? 'rollback' : 'update', dryRun, selected.map(t => t.id));
      const execute = async (t: Tool) => {
        if (t.status !== 'queued' || operationSignal.aborted) return;
        const slot = await this.acquireWorker(t.id, t.name, 'updating', operationSignal);
        if (!slot) return;
        if (t.status !== 'queued') { this.releaseWorker(slot, 'cancelled'); return; }
        const controller = new AbortController(); this.taskControllers.set(slot.id, controller);
        const signal = AbortSignal.any([operationSignal, controller.signal]);
        const start = Date.now();
        t.workerId = slot.id; t.status = 'updating'; this.publish();
        this.checkpoint();
        this.write(t.id, `$ ${displayCommand(t.update!)}`);
        let releaseResource: (() => void) | undefined;
        let tx: Transaction | undefined;
        const step = (phase: Step, detail: string) => {
          const stage = phase === 'preflight' ? 'checking' : phase === 'verify' ? 'verifying' : phase;
          const changed = slot.stage !== stage;
          if (tx && (tx.step !== phase || !tx.events.length)) this.journal.step(tx, phase, detail);
          slot.stage = stage;
          slot.lastLine = redact(detail); slot.progress = undefined; this.write(t.id, `[${phase}] ${detail}`);
          if (changed) { this.publish(); this.checkpoint(); } else this.streamChanged();
        };
        try {
          if (t.repair) {
            this.write(t.id, `FIX UPDATE [${t.repair.kind}]: ${t.repair.reason}`);
            for (const command of t.repair.commands) this.write(t.id, `[repair plan] $ ${displayCommand(command)}`);
          }
          if (dryRun) { t.status = 'dry-run'; t.detail = 'Đã ghi lệnh dự kiến; không thực thi.'; return; }
          if (this.demo) {
            await new Promise<void>(resolve => {
              let step = 0;
              const ticker = setInterval(() => {
                step++;
                this.workerLine(slot, `Demo: downloading ${Math.min(90, step * 15)}%`);
              }, 150);
              const timer = setTimeout(done, 650 + selected.indexOf(t) * 130);
              function done() { clearTimeout(timer); clearInterval(ticker); signal.removeEventListener('abort', done); resolve(); }
              signal.addEventListener('abort', done, { once: true });
            });
            if (signal.aborted) { t.status = 'cancelled'; t.detail = 'Đã hủy.'; return; }
            this.write(t.id, 'Downloading package…', 'stdout');
            this.write(t.id, 'Installed and verified successfully (demo).', 'stdout');
            t.current = t.target ?? (t.latest === '—' ? t.current : t.latest); t.status = t.action === 'rollback' ? 'rolled-back' : 'updated'; t.selected = false; t.detail = 'Cập nhật mô phỏng hoàn tất.'; return;
          }
          while (!signal.aborted && this.options.store && !releaseResource) {
            try { releaseResource = this.options.store.acquireResourceLock(t.resource ?? t.id); }
            catch (error) {
              if (!(error instanceof LockBusy)) throw error;
              slot.stage = 'waiting'; slot.lastLine = `Chờ khóa toàn máy: ${t.resource ?? t.id}`; this.publish(); await delay(0.15 * 1000, signal);
            }
          }
          signal.throwIfAborted();
          const interrupted = this.transactions().find(prior => prior.status === 'running' && prior.resource === (t.resource ?? t.id));
          if (interrupted) throw new Error(`Transaction ${interrupted.id} bị gián đoạn tại ${interrupted.step}. Dùng --recover ${interrupted.id} trước khi cập nhật.`);
          tx = this.journal.begin(t, t.php && t.action !== 'rollback' ? 'php' : 'command');
          step('preflight', 'Kiểm tra phiên bản thực trước khi thay đổi.');
          const expectedBefore = t.rollbackFrom ?? t.approvedCurrent;
          if (expectedBefore !== undefined) {
            slot.stage = 'checking'; this.publish();
            const installed = await this.readInstalledVersion(t, signal);
            if (signal.aborted) { t.status = 'cancelled'; t.detail = 'Đã hủy trước khi chạy lệnh cài đặt.'; return; }
            if (installed !== expectedBefore && installed === (t.target ?? t.latest)) {
              t.current = installed; t.status = t.action === 'rollback' ? 'rolled-back' : 'current'; t.selected = false;
              t.detail = `Phiên khác đã đưa công cụ về ${installed}; không chạy lại updater.`; this.write(t.id, t.detail); this.journal.finish(tx, 'complete'); return;
            }
            if (installed !== expectedBefore) throw new Error(`Phiên bản đang cài đã đổi từ ${expectedBefore} sang ${installed}; quét và duyệt lại kế hoạch.`);
          }
          step('prepare', `Đích ${t.target ?? t.latest}; khóa ${t.resource ?? t.id}.`);
          if (t.php) {
            if (!this.config.php?.enabled) throw new Error('PHP profile đã tắt.');
            if (t.action === 'rollback') {
              const point = this.phpRollbackPoint(t.id); if (!point) throw new Error('Không tìm thấy checkpoint PHP hợp lệ.');
              step('rollback', `Khôi phục checkpoint ${point.id}.`);
              await restorePhp(point, this.config.php, this.journal, this.runner);
              t.current = point.current; this.journal.finish(tx, 'complete');
            } else await updatePhp(t, { profile: this.config.php, journal: this.journal, tx, runner: this.runner, signal, timeoutMs: this.config.timeoutSeconds * 1000, step,
              download: this.options.phpDownload, retries: this.config.retries, retryDelaySeconds: this.config.retryDelaySeconds });
            t.status = t.action === 'rollback' ? 'rolled-back' : 'updated'; t.selected = false;
            t.detail = `${t.previous} → ${t.current}; PHP/INI/extension đã xác minh tại ${t.path}.`;
            t.sourceStatus = t.status; t.sourceDetail = t.detail; this.write(t.id, t.detail); return;
          }
          step('backup', 'Ghi phiên bản/lệnh rollback nếu nguồn cài hỗ trợ; adapter lệnh không sao lưu binary.');
          if (t.action !== 'rollback' && rollbackCommand(t, t.current)) this.options.store?.saveRollbackPoint(t);
          for (const command of t.repair?.commands ?? []) {
            slot.stage = 'repairing'; slot.lastLine = displayCommand(command); this.publish();
            if (signal.aborted) throw new Error('Đã hủy sửa lỗi.');
            this.write(t.id, `[repair] $ ${displayCommand(command)}`);
            const result = await this.runner(command, { signal, timeoutMs: this.config.timeoutSeconds * 1000,
              onLine: (line, stream) => { this.workerLine(slot, line); this.write(t.id, line, stream); } });
            this.write(t.id, `[repair] Process exit: ${result.code}${result.timedOut ? ' (timeout)' : ''}${result.cancelled ? ' (cancelled)' : ''}`);
            if (result.cancelled || signal.aborted) throw new Error('Đã hủy sửa lỗi.');
            if (result.code !== 0 || result.timedOut) throw new Error(`Fix Update không hoàn tất: ${(result.stderr || result.stdout || `Exit ${result.code}`).trim().slice(-500)}`);
          }
          let r: Awaited<ReturnType<Runner>>;
          step('activate', 'Chạy updater của nguồn cài; stdout/stderr và exit code được ghi log.');
          for (let attempt = 0; ; attempt++) {
            t.attempts = attempt + 1; slot.attempt = attempt + 1; slot.stage = 'updating'; this.publish();
            r = await this.runner(t.update!, { signal, timeoutMs: this.config.timeoutSeconds * 1000,
              onLine: (line, stream) => { this.workerLine(slot, line); this.write(t.id, line, stream); } });
            if (attempt >= this.config.retries || !transient(r) || signal.aborted) break;
            const seconds = this.config.retryDelaySeconds * 2 ** attempt;
            slot.stage = 'retrying'; slot.progress = undefined; slot.lastLine = `Lỗi mạng; thử lại lần ${attempt + 2} sau ${seconds}s.`;
            this.write(t.id, slot.lastLine); this.checkpoint();
            await delay(seconds * 1000, signal);
            if (signal.aborted) break;
          }
          this.write(t.id, `Process exit: ${r.code}${r.timedOut ? ' (timeout)' : ''}${r.cancelled ? ' (cancelled)' : ''}`);
          if (r.cancelled || signal.aborted) { t.status = 'cancelled'; t.detail = 'Đã dừng tiến trình; nhấn R để kiểm tra trạng thái cài đặt.'; return; }
          if (r.timedOut) throw new Error(`Hết thời gian chờ ${this.config.timeoutSeconds}s; tiến trình đã dừng.`);
          const noWingetUpgrade = t.manager === 'winget' && (r.code >>> 0) === 0x8a15002b;
          if (r.code !== 0 && !noWingetUpgrade) throw new Error(`Exit ${r.code}: ${(r.stderr || r.stdout || 'Xem log để biết chi tiết.').trim().slice(-500)}`);
          const before = t.current;
          let after = '';
          step('verify', 'Đọc lại inventory/phiên bản từ nguồn cài.');
          slot.stage = 'verifying'; slot.progress = undefined; slot.lastLine = 'Đang xác minh phiên bản sau cập nhật…'; this.publish();
          if (t.inventory && t.versionCommand) {
            const check = await this.runner(t.versionCommand, { signal, timeoutMs: this.config.scanTimeoutSeconds * 1000, onLine: (line, stream) => { this.workerLine(slot, line); this.write(t.id, line, stream); } });
            if (check.code !== 0 || check.timedOut) throw new Error('Không đọc được inventory sau cập nhật.');
            after = verifyInventory(t, check.stdout || check.stderr);
          } else if (t.manager === 'npm' && (t.packageName || t.group === 'NPM')) {
            const packageName = t.packageName ?? t.name;
            const command = ['npm', 'list', '-g', packageName, '--depth=0', '--json'] as [string, ...string[]];
            this.write(t.id, `$ ${displayCommand(command)}`);
            const check = await this.runner(command, { signal, timeoutMs: this.config.scanTimeoutSeconds * 1000, onLine: (line, stream) => { this.workerLine(slot, line); this.write(t.id, line, stream); } });
            if (check.code !== 0 || check.timedOut) throw new Error('Updater kết thúc nhưng không đọc được phiên bản npm sau cập nhật.');
            after = JSON.parse(check.stdout).dependencies?.[packageName]?.version ?? '';
          } else if (t.versionCommand) {
            this.write(t.id, `$ ${displayCommand(t.versionCommand)}`);
            const check = await this.runner(t.versionCommand, { signal, timeoutMs: this.config.scanTimeoutSeconds * 1000, onLine: (line, stream) => { this.workerLine(slot, line); this.write(t.id, line, stream); } });
            if (check.code !== 0 || check.timedOut) throw new Error('Updater kết thúc nhưng không xác minh được CLI sau cập nhật.');
            after = version(check.stdout);
          }
          if (signal.aborted) { t.status = 'cancelled'; t.detail = 'Đã hủy xác minh; nhấn R để quét lại.'; return; }
          if (!after) throw new Error('Không đọc được phiên bản sau cập nhật. Xem log và quét lại.');
          t.current = after;
          const target = t.target ?? t.latest;
          if (noWingetUpgrade) {
            t.status = 'unavailable'; t.selected = false; t.update = undefined; t.unrestrictedUpdate = undefined; t.target = undefined;
            t.detail = 'Cập nhật không khả dụng: WinGet không có bản nâng cấp phù hợp với bản cài này.';
            t.sourceStatus = t.status; t.sourceDetail = t.detail; this.write(t.id, t.detail); if (tx) this.journal.finish(tx, 'complete'); return;
          }
          if (t.action === 'rollback' && after !== target) throw new Error(`Rollback chưa khớp phiên bản đích ${target}; hiện tại ${after}.`);
          if (target !== '—' && compare(after, target) === 'outdated')
            throw new Error(`Updater kết thúc nhưng PATH vẫn chạy ${after}, bản mong đợi ${target}. Kiểm tra bản cài trùng hoặc mở terminal mới.`);
          t.status = t.action === 'rollback' ? 'rolled-back' : after === before ? 'current' : 'updated'; t.selected = false;
          t.detail = after === before ? `Đã kiểm tra bằng updater; phiên bản ${after} không đổi.` : `${before} → ${after}; đã xác minh.`;
          t.sourceStatus = t.status; t.sourceDetail = t.detail;
          this.write(t.id, t.detail);
          if (tx) this.journal.finish(tx, 'complete');
        } catch (error) {
          t.status = signal.aborted ? 'cancelled' : 'error'; t.detail = redact(`${tx ? `[${tx.step}] ` : ''}${String(error)}`); this.write(t.id, t.detail, 'error');
        } finally {
          if (tx?.status === 'running' && (tx.adapter !== 'php' || !tx.php)) this.journal.finish(tx, 'failed', t.detail);
          releaseResource?.();
          t.elapsed = (Date.now() - start) / 1000;
          slot.lastLine = t.detail;
          this.releaseWorker(slot, t.status === 'error' ? 'error' : t.status === 'cancelled' ? 'cancelled' : 'done');
          this.publish({ completed: this.state.completed + 1 });
          this.checkpoint();
        }
      };
      // Replace package managers only after jobs that use their executables finish.
      const live = { control: this.dispatch, priority: (t: Tool) => t.priority ?? 0, eligible: (t: Tool) => t.status === 'queued' };
      const self = (t: Tool) => t.id === 'npm:npm' || t.manager === 'pnpm' && isPnpmSelf(t.packageName ?? t.name);
      await pool(selected.filter(t => !self(t)), this.state.workers, t => t.resource, execute, operationSignal, live);
      if (!operationSignal.aborted) await pool(selected.filter(self), 1, t => t.resource, execute, operationSignal, live);
      for (const t of selected) if (t.status === 'queued') { t.status = 'cancelled'; t.detail = 'Đã hủy trước khi chạy.'; }
      const failed = selected.filter(t => t.status === 'error').length;
      this.publish({ completed: selected.filter(t => !['queued', 'updating', 'waiting'].includes(t.status)).length });
      this.write('system', `Hoàn tất: ${this.state.completed}/${selected.length} tác vụ; ${failed} lỗi${operationSignal.aborted ? '; đã hủy' : ''}.`);
      this.publish({ message: operationSignal.aborted ? 'Đã hủy. Log được lưu; nhấn R để kiểm tra lại.' : `Hoàn tất ${this.state.completed} tác vụ • ${failed} lỗi • U mục đang trỏ, A tất cả, E sửa lỗi.` });
      if (!dryRun && !this.demo && this.config.notify && this.options.notify) {
        try { await this.options.notify('CLI Update Hub', this.state.message); } catch (e) { this.write('notify', `Không gửi được thông báo: ${String(e)}`, 'error'); }
      }
    });
  }
  private async readInstalledVersion(t: Tool, signal: AbortSignal): Promise<string> {
    const command = t.inventory ? t.versionCommand : t.manager === 'npm' && (t.packageName || t.group === 'NPM') ? ['npm', 'list', '-g', t.packageName ?? t.name, '--depth=0', '--json'] as Command : t.versionCommand;
    if (!command) throw new Error('Không có lệnh xác minh bản đang cài.');
    this.write(t.id, `$ ${displayCommand(command)}`);
    const result = await this.runner(command, { signal, timeoutMs: this.config.scanTimeoutSeconds * 1000, onLine: (line, stream) => this.write(t.id, line, stream) });
    if (result.code !== 0 || result.timedOut || result.cancelled) throw new Error(`Không đọc được phiên bản: ${result.stderr || result.stdout}`);
    return t.inventory ? verifyInventory(t, result.stdout || result.stderr) : t.manager === 'npm' && (t.packageName || t.group === 'NPM') ? JSON.parse(result.stdout).dependencies?.[t.packageName ?? t.name]?.version ?? '' : version(result.stdout || result.stderr);
  }
  cancel(): void {
    if (!this.controller || this.controller.signal.aborted) return;
    this.controller.abort(); this.write('system', 'Đang dừng các tiến trình con và hủy hàng đợi…');
    this.dispatch.paused = false; this.dispatch.changed(); this.emit('worker-free');
    this.publish({ message: 'Đang dừng tiến trình…' });
  }
  async close(): Promise<void> { this.closing = true; this.cancel(); await this.operation; this.publish(); this.log.summary(this.state.tools, 'closed'); this.log.close(); }
}

export function demoTools(): Tool[] {
  const data: [string, string, string, string, string][] = [
    ['claude', 'Claude Code', '2.1.4', '2.1.8', 'native'], ['codex', 'Codex CLI', '0.110.0', '0.112.0', 'npm'],
    ['copilot', 'GitHub Copilot', '1.0.60', '1.0.91', 'winget'], ['agy', 'Antigravity CLI', '1.3.1', '1.4.4', 'native'],
    ['herdr', 'Herdr', '0.9.4', '0.9.5', 'native'], ['lazygit', 'Lazygit', '0.60.0', '0.61.0', 'winget'],
    ['git', 'Git', '2.56.0', '2.56.0', 'winget'], ['npm:typescript', 'typescript', '5.8.2', '5.9.3', 'npm'],
    ['npm:pnpm', 'pnpm', '10.0.0', '10.0.0', 'npm'], ['npm:pm2', 'pm2', '6.0.5', '7.1.1', 'npm'],
    ['npm:opencode-ai', 'opencode-ai', '1.19.0', '1.19.5', 'npm'], ['npm:npm', 'npm', '12.1.0', '12.2.1', 'npm'],
  ];
  return data.map(([id, name, current, latest, manager]) => ({
    id, name, current, latest, manager, group: id.startsWith('npm:') ? 'NPM' : 'CLI',
    status: compare(current, latest), selected: current !== latest,
    resource: manager === 'native' ? `native:${id}` : manager,
    update: manager === 'npm' ? ['npm', 'install', '-g', `${id === 'codex' ? '@openai/codex' : name}@latest`] : manager === 'winget' ? ['winget', 'upgrade', '--id', id] : [id, 'update'],
    detail: 'Dữ liệu mô phỏng • không đại diện phiên bản thực tế.',
  }));
}
