import type { DesktopBridge } from '../../types/electron-api';
export function semanticRanker(file: DesktopBridge['file']): ((pages: string[], queries: string[], signal?: AbortSignal) => Promise<number[][]>) | undefined;
