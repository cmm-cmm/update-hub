import { isApplicationTool } from './application.js';
export type Command = [string, ...string[]];
export type Status = 'checking' | 'outdated' | 'current' | 'ready' | 'missing' | 'managed' | 'held' | 'unavailable' | 'check-failed' | 'error' | 'queued' | 'waiting' | 'updating' | 'updated' | 'rolled-back' | 'cancelled' | 'dry-run';
export type ProviderId = 'pnpm' | 'pipx' | 'uv' | 'dotnet' | 'cargo' | 'brew';
export type ListFilter = 'all' | 'updates' | 'running' | 'errors' | 'selected';
export type ListSort = 'default' | 'name' | 'status' | 'source' | 'priority';
export type UpdateLevel = 'patch' | 'minor' | 'major';
export interface ToolPolicy { sameMajor?: boolean; sameMinor?: boolean; level?: UpdateLevel; range?: string; ignoredVersions?: string[]; priority?: number }
export interface PhpConfig { enabled: boolean; executable: string; source: 'portable'; ini?: string; requiredExtensions?: string[]; extraFiles?: string[] }
export interface PhpBuild { version: string; api: string; zendApi: string; extensionBuild: string; zendBuild: string; architecture: string; threadSafety: string; compiler: string; debug: string }
export interface PhpRuntime { executable: string; directory: string; ini: string; build: PhpBuild; modules: string[]; zendModules: string[]; scanned: string[]; extensionDirectory: string; archive?: { url: string; sha256: string; packageVersion: string }; revisionUpdate?: boolean; extensions: { name: string; action: 'KEEP' | 'REUSE' | 'BLOCKED'; detail: string }[] }
export interface Preferences {
  workers?: number;
  selected: Record<string, boolean>;
  query: string;
  filter: ListFilter;
  group: string;
  sort: ListSort;
  showMissing?: boolean;
}
export interface Tool {
  id: string;
  name: string;
  group: 'CLI' | 'NPM' | 'PNPM' | 'PYTHON' | 'DOTNET' | 'CARGO' | 'BREW' | 'CUSTOM';
  command?: string;
  path?: string;
  versionCommand?: Command;
  current: string;
  latest: string;
  manager: string;
  status: Status;
  detail: string;
  selected: boolean;
  update?: Command;
  resource?: string;
  elapsed?: number;
  workerId?: number;
  packageName?: string;
  availableVersions?: string[];
  target?: string;
  pinTemplate?: Command;
  unrestrictedUpdate?: Command;
  sourceDetail?: string;
  sourceStatus?: Status;
  priority?: number;
  previous?: string;
  attempts?: number;
  waitingFor?: string;
  inventory?: ProviderId;
  cache?: CacheInfo;
  diagnostics?: DiagnosticReport;
  rollbackTemplate?: Command;
  action?: 'update' | 'rollback';
  rollbackFrom?: string;
  approvedCurrent?: string;
  repair?: RepairSteps;
  php?: PhpRuntime;
}
export interface RepairSteps { kind: 'pnpm-self' | 'npm-cache' | 'winget-source' | 'retry'; reason: string; commands: Command[] }
export interface RepairOption { toolId: string; name: string; error: string; detail: string; repair?: RepairSteps }
export interface CacheInfo { checkedAt: string; source: 'live' | 'cache' | 'stale'; reason?: string }
export interface DiagnosticReport {
  checkedAt: string;
  activePath?: string;
  candidates: { path: string; realPath?: string; version?: string; active: boolean; error?: string }[];
  permissions: { path: string; writable: boolean | null; detail: string }[];
  findings: { level: 'info' | 'warning' | 'error'; message: string; remedy: string }[];
}
export interface PlanItem { tool: Tool; signature: string; selected: boolean; change: 'major' | 'minor' | 'patch' | 'same' | 'unknown' | 'downgrade'; command?: Command; rollback: string; repair?: RepairSteps }
export interface WorkerSlot {
  id: number;
  status: 'idle' | 'running' | 'done' | 'error' | 'cancelled';
  stage: 'idle' | 'checking' | 'repairing' | 'updating' | 'verifying' | 'retrying' | 'waiting' | 'done' | 'prepare' | 'download' | 'backup' | 'migrate' | 'validate' | 'activate' | 'rollback';
  toolId?: string;
  name: string;
  startedAt?: number;
  elapsed: number;
  completed: number;
  lastLine: string;
  progress?: number;
  attempt?: number;
}
export interface CustomTool {
  id: string;
  name: string;
  command: string;
  versionCommand?: Command;
  latestCommand?: Command;
  updateCommand: Command;
  resource?: string;
  pinCommand?: Command;
  rollbackCommand?: Command;
}
export interface Config {
  workers: number;
  timeoutSeconds: number;
  scanTimeoutSeconds: number;
  includeNpm: boolean;
  ignoredNpm: string[];
  disabledTools: string[];
  customTools: CustomTool[];
  providers: ProviderId[];
  retries: number;
  retryDelaySeconds: number;
  notify: boolean;
  sameMajor: boolean;
  policies: Record<string, ToolPolicy>;
  groups: Record<string, string[]>;
  schedule: { enabled: boolean; time: string; mode: 'check' | 'update' };
  cacheTtlSeconds: number;
  cacheFallback: boolean;
  updateLevel?: UpdateLevel;
  php?: PhpConfig;
  logs: { retentionDays: number; maxTotalMB: number; maxFileMB: number; rotations: number };
}
export interface LogEntry { time: string; tool: string; level: 'info' | 'stdout' | 'stderr' | 'error'; message: string; operation?: string }
export interface RunResult { code: number; stdout: string; stderr: string; cancelled: boolean; timedOut: boolean }
export interface RunOptions { signal?: AbortSignal; timeoutMs?: number; onLine?: (line: string, stream: 'stdout' | 'stderr') => void; env?: Record<string, string | undefined>; cwd?: string }
export type Runner = (command: Command, options?: RunOptions) => Promise<RunResult>;
export const canUpdate = (tool: Tool) => !isApplicationTool(tool) && Boolean(tool.update) && ['outdated', 'ready', 'error', 'cancelled', 'dry-run'].includes(tool.status);
