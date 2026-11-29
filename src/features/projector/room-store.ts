import type { ProjectorRoom } from "./types.ts";

const ACTIVE_KEY = "astrid.projector.active.v1";
const RECENT_KEY = "astrid.projector.recent.v1";

export function loadActiveRoom(): ProjectorRoom | null {
  try {
    const raw = localStorage.getItem(ACTIVE_KEY);
    return raw ? (JSON.parse(raw) as ProjectorRoom) : null;
  } catch {
    return null;
  }
}

export function saveActiveRoom(room: ProjectorRoom | null) {
  if (room) localStorage.setItem(ACTIVE_KEY, JSON.stringify(room));
  else localStorage.removeItem(ACTIVE_KEY);
}

export function loadRecentRooms(): ProjectorRoom[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as ProjectorRoom[]) : [];
  } catch {
    return [];
  }
}

export function rememberRecentRoom(room: ProjectorRoom) {
  const recent = loadRecentRooms()
    .filter((item) => item.roomId !== room.roomId)
    .slice(0, 7);
  localStorage.setItem(RECENT_KEY, JSON.stringify([room, ...recent]));
}
