import type { BusinessActivityEntry, BusinessCheckpointInfo, BusinessInput, BusinessResult, TemplateBundle, StudioProject, StudioState, StudioRevision, StudioRunning } from './studio';
import type { ExportStylePreset } from './exportStyle';
import type { Chapter, TechnicalInput, TechnicalResult, TechnicalState, ChapterEdit, TechnicalActivity } from './technical';
import type { Registry, RegistryKind, RegistryRow } from './registry';
import type { FieldLibrary, FieldTemplate } from '../features/business/fieldTemplates';

export interface ModelListResult {
  success: boolean;
  message: string;
  models: string[];
}

export type ApiProtocol = 'openai-responses-compat' | 'openai-responses' | 'openai-chat' | 'anthropic'
  | 'openai_chat' | 'openai_responses' | 'anthropic_messages' | 'gemini_native';

export interface ModelConnectionConfig {
  base_url?: string;
  api_key?: string;
  model_name?: string;
  api_protocol?: ApiProtocol;
}

export interface ImageModelConfig extends ModelConnectionConfig {
  provider: string;
  status?: string;
  tested_at?: string;
  last_error?: string;
}

export interface ApiKeyPoolEntry extends ModelConnectionConfig {
  id: string;
  label?: string;
  api_key: string;
  enabled: boolean;
  max_concurrency?: number;
}

export interface ReviewRule { id: string; name: string; category: string; items: { id: string; name: string; prompt: string }[] }
export interface ReviewDecision { accepted: boolean; title?: string; evidence?: string }
export interface IndexedDoc {
  doc_id: number; doc_type: string | null; subject: string | null; brief: string | null;
  page_count: number | null; expiry_date: string | null; doc_date: string | null; sample_path: string;
}
export interface IndexPage { data: string; doc_id: number; first_page: number; last_page: number }
export interface IndexHealth {
  available: boolean; sourceMounted: boolean; message?: string;
  activeMode?: 'remote' | 'local'; fallbackReason?: string; indexRevision?: string; baseUrl?: string;
  stats?: { files?: number; ocr_done?: number; documents_parsed?: number } | null;
}
export interface TreeQuery {
  view: 'credit' | 'solution'; type?: string; subject?: string; offset?: number;
  limit?: number; expiryBefore?: string; minPages?: number;
}
export interface IndexTree { groups: { name: string; count: number }[]; items: IndexedDoc[]; total: number }

export interface EnterpriseKbConfig {
  mode: 'auto' | 'remote' | 'local'; base_url: string; api_key: string; local_root: string;
}

export interface AppConfig {
  api_key_pool_enabled?: boolean;
  api_key_pool?: ApiKeyPoolEntry[];
  enterprise_kb?: EnterpriseKbConfig;
  max_concurrency?: number;
  model_name?: string;
  api_key?: string;
  base_url?: string;
  api_protocol?: ApiProtocol;
  text_model_provider?: string;
  text_model_profiles?: Record<string, ModelConnectionConfig>;
  image_model?: ImageModelConfig;
  image_model_profiles?: Record<string, ImageModelConfig>;
  [key: string]: unknown;
}

export interface ReviewReference { doc_id: string; label: string; anchor: string }

export interface ReviewFinding {
  req_id: string;
  title: string;
  evidence: string;
  evidenceToken?: string;
  severity: 'mandatory_star' | 'scored' | 'general';
  status: 'pass' | 'fail' | 'needs_human_review' | 'not_found';
  bid_pages: number[];
  rfp_pages: number[];
  bid_refs?: ReviewReference[];
  rfp_refs?: ReviewReference[];
}

export interface ReviewEvent {
  stage: string;
  finding?: ReviewFinding;
  label?: string;
  count?: number;
  incomplete?: boolean;
  documents?: Array<{ doc_id: string; reviewId: string }>;
}

export interface ReviewFileResult {
  success: boolean;
  canceled?: boolean;
  message?: string;
  file_name?: string;
  file_content?: string;
  review_id?: string;
  file_path?: string;
  documents?: ReviewFileResult[];
  review_agent?: boolean;
  review_coverage?: Array<{ page: number; state: string }>;
  review_evidence?: Array<{ location: string; text: string }>;
}

export interface ReviewPreview {
  kind: 'image';
  data: string;
  name?: string;
  page?: number;
  total?: number;
}

export type ReviewDocumentPreview = ReviewPreview | {
  kind: 'word'; total: number; block: number; start: number; end: number;
  blocks: Array<{ number: number; markdown: string }>;
  toc: Array<{ title: string; level: number; start: number; end: number }>;
};

export interface ReviewScore {
  disclaimer: string;
  disqualifiers: string[];
  totalScore: number | null;
  maxScore: number | null;
  summary: string;
  items: Array<{ category: string; name: string; maxScore: number | null; estimatedScore: number | null;
    status: 'scored' | 'pending'; reason: string; suggestion: string }>;
}

export type ReviewRun = {
  bidId: string;
  tenderId?: string;
  tenderIds?: string[];
  query: string;
  reqId?: string;
} | { scoreSession: string; decisions: Record<string, ReviewDecision> };

export interface ReviewRunResult {
  finding?: ReviewFinding;
  summary?: string;
  score?: ReviewScore;
  scoreSession?: string;
  scoreNotice?: string;
}

export interface OperationResult {
  canceled?: boolean;
  success?: boolean;
  message?: string;
  fileName?: string;
}

type BridgeListener = (payload: unknown) => void;

// Methods used by the frontend have explicit payload and result types.
// The remaining methods describe the preload surface and accept opaque payloads.
export interface DesktopBridge {
  readonly appName: string;
  readonly platform: string;
  getVersion(): Promise<unknown>;
  getLatestVersion(): Promise<unknown>;
  openExternal(url: string): Promise<unknown>;
  checkUpdate(): Promise<unknown>;
  startUpdate(): Promise<unknown>;
  quitAndInstall(): Promise<unknown>;
  onUpdateProgress(callback: BridgeListener): () => void;
  onUpdateDownloaded(callback: BridgeListener): () => void;
  onUpdateError(callback: BridgeListener): () => void;
  workbench: {
    store(op:string,payload?:unknown):Promise<unknown>;
  };
  docIndex: {
    health(): Promise<IndexHealth>;
    search(options: {keyword:string;type?:string;after?:string;minPages?:number;maxPages?:number;limit?:number}): Promise<IndexedDoc[]>;
    info(id:number): Promise<IndexedDoc & {copies: {path:string}[]; evidence:unknown}>;
    sheet(id:number, first:number, last:number): Promise<IndexPage>;
    render(id:number, page:number): Promise<IndexPage>;
    virtualTree(options:TreeQuery): Promise<IndexTree>;
  };
  registry: {
    list(): Promise<{id:string;name:string}[]>;
    create(name:string): Promise<Registry>;
    load(companyId:string): Promise<Registry>;
    importFile(companyId:string,kind:RegistryKind): Promise<Registry|null>;
    save(companyId:string,kind:RegistryKind,rows:RegistryRow[],revision:number): Promise<Registry>;
  };
  review: {
    listRules(): Promise<ReviewRule[]>;
    saveRule(rule:ReviewRule): Promise<ReviewRule[]>;
    deleteRule(id:string): Promise<ReviewRule[]>;
    autoEvaluate(payload:{tender:string;bid:string;findings:ReviewFinding[];mode:'parse'|'score'}): Promise<{text:string}>;
  };
  bidStudio: {
    importTender(id?:string, file?:File): Promise<StudioState['tender']|null>;
    runningStatus(): Promise<StudioRunning>;
    load(id:string): Promise<StudioState>;
    save(id:string,patch:Pick<StudioState,'tender'>,revision:StudioRevision): Promise<StudioState>;
  };
  history: {
    list(): Promise<import('./studio').StudioProject[]>;
    read(id:string,kind:'technical'|'business'): Promise<unknown>;
  };
  technical: {
    read(project:string,id:string,revision:StudioRevision):Promise<Uint8Array>;
    create(chapter:Chapter,text:string,stylePreset?:ExportStylePreset):Promise<Uint8Array>;
    restyle(bytes:Uint8Array,stylePreset:ExportStylePreset):Promise<Uint8Array>;
    save(id:string,data:TechnicalState,revision:StudioRevision,edits:ChapterEdit[]):Promise<StudioState>;
    export(id:string,revision:StudioRevision):Promise<{path?:string;issues:import('./studio').BidException[]}>;
    run(id:string,input:TechnicalInput,revision:StudioRevision):Promise<TechnicalResult>;
    undo(id: string, revision: StudioRevision): Promise<StudioState>;
    cancel(id:string):Promise<boolean>;
    steer(id: string, message: string): Promise<boolean>;
    onProgress(callback:(state:{projectId:string;message:string;activity?:TechnicalActivity})=>void): () => void;
  };
  business: {
    loadFieldTemplates(companyId:string): Promise<FieldLibrary>;
    saveFieldTemplates(companyId:string, items:FieldTemplate[], revision:number): Promise<FieldLibrary>;
    extractFieldTemplates(companyId:string): Promise<(FieldTemplate & {verified:boolean})[] | null>;
    cancel(projectId:string): Promise<boolean>;
    steer(projectId: string, message: string): Promise<boolean>;
    chooseTemplates(projectId:string): Promise<TemplateBundle|null>;
    chooseSupplementDir(): Promise<{canceled:boolean; path:string}>;
    chooseFormatDocx(): Promise<{canceled:boolean; path:string; name:string}>;
    restoreTemplates(projectId:string): Promise<BusinessCheckpointInfo>;
    run(input:BusinessInput): Promise<BusinessResult>;
    openFolder(projectId:string): Promise<void>;
    onProgress(callback:(state:{projectId:string;message:string;entry?:BusinessActivityEntry})=>void): () => void;
  };
  config: {
    load(): Promise<AppConfig>;
    save(config: AppConfig): Promise<unknown>;
    listModels(config: { base_url?: string; api_key?: string; provider?: string; api_protocol?: ApiProtocol }): Promise<ModelListResult>;
    openConfigFolder(): Promise<unknown>;
  };
  ai: {
    testImageModel(config: unknown): Promise<unknown>;
  };
  file: {
    importDocument(callback?: (event: ReviewEvent) => void, role?: 'bid' | 'tender', useAgent?: boolean,
      multiple?: boolean, droppedFiles?: File[]): Promise<ReviewFileResult>;
    rankReviewPages(id: string, pages: string[], queries: string[]): Promise<number[][]>;
    cancelRankReviewPages(id: string): Promise<void>;
    runReviewAgent(id: string, payload: ReviewRun, callback?: (state: ReviewEvent) => void): Promise<string | ReviewRunResult>;
    stopReviewAgent(id: string): Promise<void>;
    steerReviewAgent(id: string, message: string): Promise<boolean>;
    previewReviewDocument(reviewId: string, role: 'bid' | 'tender', page: number | string): Promise<ReviewDocumentPreview>;
    openReviewDocument(reviewId: string, role: 'bid' | 'tender'): Promise<void>;
    previewReviewEvidence(token: string): Promise<ReviewPreview>;
    retryReviewPdfPage(reviewId: string, page: number, callback?: (event: ReviewEvent) => void): Promise<ReviewFileResult>;
  };
  export: {
    listPresets(): Promise<ExportStylePreset[]>;
    savePreset(preset:ExportStylePreset): Promise<ExportStylePreset[]>;
    deletePreset(id:string): Promise<ExportStylePreset[]>;
    exportReviewReport(payload: { bidId: string; tenderId?: string; tenderIds?: string[]; format: 'pdf' | 'docx'; decisions?:Record<string, ReviewDecision> }): Promise<OperationResult>;
  };
  bidderProfile: {
    open(payload?: unknown): Promise<unknown>;
    load(payload?: unknown): Promise<unknown>;
    save(payload?: unknown): Promise<unknown>;
    pickUpload(payload?: unknown): Promise<unknown>;
    removeUpload(payload?: unknown): Promise<unknown>;
    completion(payload?: unknown): Promise<unknown>;
    onRefresh(callback: BridgeListener): () => void;
  };
  project: {
    create(data: {name:string}): Promise<StudioProject>;
    list(): Promise<StudioProject[]>;
    get(projectId: string): Promise<unknown>;
    getActiveId(): Promise<string|null>;
    setActive(projectId: string): Promise<unknown>;
    update(projectId: string, updates: unknown): Promise<unknown>;
    remove(projectId: string): Promise<unknown>;
    migrateLegacy(): Promise<unknown>;

  };
}

declare global {
  interface Window {
    yibiao?: DesktopBridge;
    yibiaoBridge?: DesktopBridge;
    yibiaoClient?: Pick<DesktopBridge, 'appName' | 'platform'>;
  }
}
