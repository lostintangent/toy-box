import { generateUUID } from "@/shared/utils";

const CLIENT_ID_STORAGE_KEY = "toybox_client_id";
let inMemoryClientId: string | null = null;

/**
 * Get or create a tab-scoped client ID.
 *
 * IDs are stored in sessionStorage so each browser tab gets its own PTY while
 * still reconnecting across refreshes in that tab. Where there's no storage, as
 * on the server, or it can't be read or written, the ID lives in memory.
 */
export function getOrCreateClientId(): string {
  try {
    const storage = window.sessionStorage;
    const existing = storage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing) return existing;

    const clientId = generateUUID();
    storage.setItem(CLIENT_ID_STORAGE_KEY, clientId);
    return clientId;
  } catch {
    return (inMemoryClientId ??= generateUUID());
  }
}
