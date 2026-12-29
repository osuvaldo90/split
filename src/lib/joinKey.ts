/**
 * The secret this browser joins a bill with. It is saved before the join is
 * sent, so if the answer never arrives and the page is reloaded, joining again
 * carries on as the same person (see participants.join).
 */

const STORAGE_KEY_PREFIX = "split_join_key_";

/** This browser's key for joining a bill, made and saved on first use. */
export function getJoinKey(sessionCode: string): string {
  const storageKey = `${STORAGE_KEY_PREFIX}${sessionCode}`;
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) return saved;
  } catch {
    // Without localStorage every join gets a new key, which works like no key
  }
  const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  try {
    localStorage.setItem(storageKey, key);
  } catch {
    // See above
  }
  return key;
}

/** Forget the key once the join is confirmed. */
export function clearJoinKey(sessionCode: string): void {
  try {
    localStorage.removeItem(`${STORAGE_KEY_PREFIX}${sessionCode}`);
  } catch {
    // Nothing was saved
  }
}
