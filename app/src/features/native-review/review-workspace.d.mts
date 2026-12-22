import type { ComponentType, ReactNode, KeyboardEvent } from 'react';
import type { ReviewDecision, ReviewEvent, ReviewFinding, ReviewDocumentPreview, ReviewScore } from '../../types/electron-api';

export interface ReviewDocument { name: string; text?: string; path?: string; reviewId: string; agent: boolean }
export interface ReviewMessage {
  id: string;
  type?: 'error' | 'review' | 'info';
  role?: 'user' | 'assistant';
  content?: string;
  importKind?: string;
  reviewStatus?: 'running' | 'stopping' | 'complete' | 'failed' | 'stopped';
  reviewFindings?: ReviewFinding[];
  reviewFiles?: { bid?: ReviewDocument; rfp?: ReviewDocument[]; documentIds?: Record<string, string> };
  reviewError?: string;
  reviewIncomplete?: boolean;
  reviewFindingsWarning?: number;
  reviewTrace?: ReviewEvent[];
  reviewScore?: ReviewScore;
  reviewScoreSession?: string;
  reviewScoreBasis?: string;
  reviewScoreProgress?: string;
  reviewScoreNotice?: string;
  retryReview?: () => void;
}
export function trackReviewEvent(history: ReviewEvent[], event: ReviewEvent): ReviewEvent[];
export function trackFinding(findings: ReviewFinding[], event: ReviewEvent): ReviewFinding[];
export const ReviewWorkspace: ComponentType<{
  bid: ReviewDocument | null; tender: ReviewDocument[];
  bidLoading: boolean; tenderLoading: boolean; busy: boolean; reviewing: boolean;
  selectBid: () => void; selectTender: () => void; removeBid: () => void; removeTender: (reviewId: string) => void;
  dropBid: (files: File[]) => void; dropTender: (files: File[]) => void;
  clear: () => void; startRevision?: () => void; revision?: ReactNode;
  messages: ReviewMessage[]; renderMessage: (message: ReviewMessage) => ReactNode;
  messagesEnd: React.RefObject<HTMLDivElement | null>; revise?: (message: ReviewMessage) => void;
  rulePanel?: ReactNode; hasRules?: boolean;
  request: string; setRequest: (value: string) => void;
  onRequestKey: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  templates: Array<{ id: string; label: string; prompt: string }>; applyTemplate: (prompt: string) => void;
  send: () => void; stop: () => void; confirmation?: ReactNode;
  rescore?: (job: ReviewMessage, decisions: Record<string, ReviewDecision>, basis: string) => Promise<void>;
  previewDocument?: (id: string, role: 'bid' | 'tender', page: number | string) => Promise<ReviewDocumentPreview>;
  openOriginal?: (id: string, role: 'bid' | 'tender') => Promise<void>;
}>;
