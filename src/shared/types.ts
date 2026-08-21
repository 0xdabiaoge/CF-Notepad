export type ID = string;

export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}

export interface SessionUser {
  id: string;
  username: string;
  csrfToken: string;
}

export interface SecurityQuestion {
  id: string;
  question: string;
  sortOrder: number;
  createdAt?: string;
}

export interface SecurityQuestionInput {
  question: string;
  answer: string;
}

export interface Notebook {
  id: string;
  parentId: string | null;
  name: string;
  color: string;
  sortOrder: number;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
  noteCount?: number;
}

export interface NoteSummary {
  id: string;
  notebookId: string | null;
  title: string;
  excerpt: string;
  isFavorite: boolean;
  isPinned: boolean;
  isArchived: boolean;
  deletedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  tags: Tag[];
  attachmentCount: number;
  openTaskCount: number;
}

export interface Note extends NoteSummary {
  content: Record<string, unknown>;
  contentText: string;
  source: string;
  noteDate: string | null;
  attachments: Attachment[];
}

export interface Attachment {
  id: string;
  noteId: string;
  fileName: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  createdAt: string;
}

export interface SessionInfo {
  tokenHash: string;
  userAgent: string;
  ipPrefix: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export interface AuthEvent {
  id: string;
  eventType: string;
  success: boolean;
  userAgent: string;
  ipPrefix: string;
  detail: string;
  createdAt: string;
}
