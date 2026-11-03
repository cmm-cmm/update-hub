import React from 'react';
import { Box, Text } from 'ink';

export const palette = { cyan: '#67e8f9', purple: '#c4b5fd', green: '#86efac', yellow: '#fde68a', red: '#fda4af', muted: '#94a3b8', border: '#334155', white: '#e2e8f0', surface: '#0f172a' };
export interface ActionButton { key: string; label: string; color?: string; run: () => void }
export function ActionBar({ actions, active = -1 }: { actions: ActionButton[]; active?: number }) {
  return <Box height={1} flexShrink={0} gap={1} overflow="hidden">{actions.map((action, index) => <Text key={action.key} color={active === index ? '#0f172a' : action.color ?? palette.cyan} backgroundColor={active === index ? action.color ?? palette.cyan : palette.surface} bold wrap="truncate-end">{`[${action.key} ${action.label}]`}</Text>)}</Box>;
}
export function StatCard({ label, value, color = palette.cyan }: { label: string; value: string; color?: string }) {
  return <Box height={4} flexGrow={1} flexBasis={0} minWidth={0} flexShrink={0} borderStyle="round" borderColor={color} paddingX={1} flexDirection="column" overflow="hidden"><Text color={palette.muted} wrap="truncate-end">{label}</Text><Text color={color} bold wrap="truncate-end">{value}</Text></Box>;
}
export function Panel({ title, width, height, color = palette.border, children }: { title: string; width?: number; height: number; color?: string; children: React.ReactNode }) {
  return <Box width={width} height={height} flexGrow={width ? 0 : 1} minWidth={0} flexShrink={0} borderStyle="round" borderColor={color} paddingX={1} flexDirection="column" overflow="hidden"><Box height={1} flexShrink={0}><Text color={color} bold wrap="truncate-end">{title}</Text></Box>{children}</Box>;
}
export function progressBar(value: number, width: number): string {
  const filled = Math.round(Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0)) * width / 100);
  return '━'.repeat(filled) + '─'.repeat(width - filled);
}
