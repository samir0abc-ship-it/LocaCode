import { useSyncExternalStore } from 'react';

/**
 * A tiny bridge between panels: the browser captures a screenshot and hands it to chat without
 * either panel importing the other. Attachments survive panel switches and are consumed on send.
 */
export interface ChatAttachment {
  id: string;
  name: string;
  dataUrl: string;
  path?: string;
  width: number;
  height: number;
  fullPage: boolean;
}

const MAX_ATTACHMENTS = 6;
let attachments: ChatAttachment[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const snapshot = (): ChatAttachment[] => attachments;

export function addChatAttachment(input: Omit<ChatAttachment, 'id'>): ChatAttachment {
  const attachment: ChatAttachment = {
    ...input,
    id: `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  };
  attachments = [...attachments, attachment].slice(-MAX_ATTACHMENTS);
  emit();
  return attachment;
}

export function removeChatAttachment(id: string): void {
  const next = attachments.filter((attachment) => attachment.id !== id);
  if (next.length === attachments.length) return;
  attachments = next;
  emit();
}

export function clearChatAttachments(): void {
  if (!attachments.length) return;
  attachments = [];
  emit();
}

export function useChatAttachments(): ChatAttachment[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
