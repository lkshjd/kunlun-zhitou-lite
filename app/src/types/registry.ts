export type RegistryKind = 'company' | 'people' | 'performance' | 'finance' | 'equipment';

export interface RegistryRow {
  id: string;
  fields: Record<string, string>;
}

export interface Registry {
  id: string;
  name: string;
  revision: number;
  tables: Record<RegistryKind, RegistryRow[]>;
}
