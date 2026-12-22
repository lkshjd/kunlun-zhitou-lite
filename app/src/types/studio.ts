import type { ExportStylePreset } from './exportStyle';
export interface TemplateBundle { token:string; names:string[] }
export interface BusinessCheckpointInfo {
  bundle: TemplateBundle | null;
  stages: string[];
  missingNames: string[];
}
export type BusinessRetryFrom = 'smart' | 'assemble' | 'evidence' | 'selection' | 'slots';
export type SourcePage = { slotId:string; label:string; source_page:number } &
  ({source_doc_id:number; source_supplement?:never} | {source_supplement:string; source_doc_id?:never});
export interface BusinessState { supplementDir?:string; formatDocx?:string }
export interface BidException { code:string; label:string; detail:string; slotId?:string; status?:'inserted-review' }
export interface BusinessResult extends BusinessState {
  layout?: {tables:number; images:number; toc:number; pageRefs:number; pages?:number; refreshed?:boolean; consecutiveBreaks:number[]};
  quote?:Record<string,string>[]; files:string[]; exceptions:BidException[]; sources:SourcePage[]; people:{id:string;name:string}[];
  folder:string; companyId:string; companyName?:string; fields:Record<string,string>; deadline:string;
}
export interface BusinessInput extends BusinessState {
  projectId:string; companyId:string; tender:string; templates:string; fields:Record<string,string>;
  order:string[]; deadline:string; stylePreset?:ExportStylePreset; quote?:Record<string,string>[]; retryFrom?:BusinessRetryFrom;
}
export interface StudioProject { id:string; name:string; updatedAt:string }
export interface StudioTender { name:string; text:string; source?:string; importToken?:string }
export interface StudioRevisions { tender:number; business:number; technical:number }
export type StudioRevision = number | StudioRevisions;
export type StudioMode = 'business' | 'technical';
export type StudioRunning = Record<StudioMode, string[]>;
export type StudioActivity = { running:string[]; dirty:string[] };
export interface StudioState { version:1; revision:number; revisions:StudioRevisions; tender:StudioTender; business?:BusinessResult; technical?:import('./technical').TechnicalState }

export type BusinessActivityEntry = { time: number; kind: 'thought' | 'action' | 'status'; text: string };
