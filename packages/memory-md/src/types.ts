export interface MemoryConfig {
  memoryDir: string;
  projectDir?: string;
  currentProjectName?: string | null;
}

export type MemoryTarget = "memory" | "identity" | "user" | "daily" | "project";

export interface SemanticSearchResult {
  score: number;
  filePath: string;
  heading: string;
  text: string;
  timestamp?: string;
}

export interface MonthGroup {
  month: string;
  fileCount: number;
  entryCount: number;
  files: Array<{ name: string; timestamps: string[] }>;
}

export interface ContextFile {
  name: string;
  content: string;
}

// File entry with timestamps - used for listing files
export interface FileEntry {
  name: string;
  timestamps: string[];
}

// Return type for listFilesGroupedByMonth
export interface GroupedFiles {
  root: FileEntry[];
  project: FileEntry[];
  monthly: MonthGroup[];
}

// Memory operation entry for session tracking
export interface SessionMemoryOperation {
  action: string;
  target: string;
  timestamp: string;
}

// Session state tracking
export interface SessionState {
  memoryOperations: SessionMemoryOperation[];
  lastDailyUpdate: string | null;
}

/** Arguments of the memory tool, matching its input schema. */
export interface MemoryInput {
  action: "read" | "write" | "edit" | "delete" | "search" | "list" | "reindex";
  target?: MemoryTarget;
  content?: string;
  mode?: "append" | "overwrite";
  date?: string;
  query?: string;
  max_results?: number;
  oldString?: string;
  newString?: string;
  timestamp?: string;
  period?: string;
  projectName?: string;
}
