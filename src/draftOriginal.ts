import type { FileRef } from "./api";

type Original = { path: string; key: JsonWebKey; iv: number[] };
export type DraftFile = FileRef & { thumbnail?: string; original?: Original };

const originals = new WeakMap<DraftFile, File>();
const cacheName = "aihub-draft-images-v1";
const lifetime = 24 * 60 * 60 * 1000;
const prefix = "/__draft_images__/";

function expired(path: string) {
  const created = Number(path.slice(prefix.length).split("-")[0]);
  return !path.startsWith(prefix) || !created || Date.now() - created > lifetime;
}

async function prune() {
  const cache = await caches.open(cacheName);
  for (const request of await cache.keys()) {
    if (expired(new URL(request.url).pathname)) await cache.delete(request);
  }
}
if (typeof caches !== "undefined") void prune().catch(() => {});

// Cache ciphertext only. The unique decryption key lives in the scoped tab draft.
export async function keepOriginal(draft: DraftFile, file: File) {
  originals.set(draft, file);
  try {
    const cache = await caches.open(cacheName);
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, await file.arrayBuffer());
    const path = prefix + Date.now() + "-" + crypto.randomUUID();
    await cache.put(path, new Response(encrypted));
    draft.original = { path, key: await crypto.subtle.exportKey("jwk", key), iv: Array.from(iv) };
  } catch {
    // In restricted browsers the current in-memory File is still usable.
  }
}

export async function readOriginal(draft: DraftFile) {
  let blob: Blob | undefined = originals.get(draft);
  if (!blob) {
    const ref = draft.original;
    if (!ref || expired(ref.path)) return;
    const response = await (await caches.open(cacheName)).match(ref.path);
    if (!response) return;
    const key = await crypto.subtle.importKey("jwk", ref.key, "AES-GCM", false, ["decrypt"]);
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(ref.iv) }, key,
      await response.arrayBuffer());
    blob = new Blob([bytes]);
  }
  const ext = draft.name.split(".").pop()?.toLowerCase();
  if (!ext || !["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return;
  const image = blob.slice(0, blob.size, "image/" + (ext === "jpg" ? "jpeg" : ext));
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(image);
  });
}

export function discardOriginals(key: string, remaining: DraftFile[] = []) {
  try {
    const previous: DraftFile[] = JSON.parse(sessionStorage.getItem(key) || "[]");
    if (!Array.isArray(previous)) return;
    for (const file of previous) {
      const path = file?.original?.path;
      if (path?.startsWith(prefix) && !remaining.some(f => f.original?.path === path))
        void caches.open(cacheName).then(cache => cache.delete(path)).catch(() => {});
    }
  } catch { /* Missing storage or a legacy draft. */ }
}
