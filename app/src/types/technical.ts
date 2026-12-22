import type { ExportStylePreset } from './exportStyle';
import type { StudioState } from './studio';
export interface TechnicalActivity {
  kind:'status'|'action'|'thought';
  text:string;
}
export type TechnicalStep = TechnicalActivity & {time:string};
export interface Chapter {
  id:string; title:string; level:number; mode:'ai_free'|'manual'|'reference';
  strength:'exact'|'moderate'|'light'; reference:string;
  targetWords?:number; guidance?:string;
}
export interface Clause { title:string; quote:string; detail:string }
export interface TechnicalPreferences {
  length?:'concise'|'standard'|'detailed'; tableDensity?:'none'|'light'|'moderate';
  targetPages?:number; maxPages?:number;
}
export interface TechnicalInput {
  action:'analyze'|'outline'|'generate'|'ask'|'revise'|'reoutline'|'search'|'image'|'chat';
  prompt?:string; text?:string; chapter?:Chapter; chapters?:Chapter[]; clauses?:Clause[];
  selection?:string; activeChapterId?:string;
}
export interface TechnicalResult {
  text?:string; chapters?:Chapter[]; clauses?:Clause[]; image?:string;
  sources?:{docId:number;label:string;text:string}[];
  reply?:string; analysis?:string; edits?:ChapterEdit[];
  changedChapterIds?:string[]; outlineChanged?:boolean; clausesChanged?:boolean;
  checkIssues?: { missingChapters:string[]; placeholders:{id:string;matches:string[]}[];
    blindLeaks:{id:string;matches:string[]}[]; copiedChapters:string[];
    shortChapters?:{id:string;title:string;words:number;targetWords:number}[];
    pageSummary?:{estimatedPages:number;minPages:number;targetPages:number;maxPages:number|null;status:'under'|'ok'|'over'} };
  state?:StudioState; canUndo?:boolean;
}
export interface Proposal {
  chapterId:string; kind:'replace'|'outline'|'insert'|'image'; before:string; after:string;
  chapters?:Chapter[]; target?:string; replacement?:string;
}
export interface ChapterEdit {id:string; bytes:Uint8Array; sources?:TechnicalResult['sources']}
export interface TechnicalState {
  chapters:Chapter[]; clauses:Clause[]; analysis:string; stale?:boolean; stylePreset?:ExportStylePreset;
  preferences?:TechnicalPreferences;
  documents:Record<string,{token:string;sources?:TechnicalResult['sources'];empty?:true}>;
}
