import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { applyPatch, emptyScene, type Activity, type ChatMessage, type SceneDoc, type ServerMessage } from '@ai3d/shared';
import { loadScene, loadWorkspace, saveScene, saveWorkspace, type Workspace } from './storage';

export type Link = 'loading' | 'none' | 'connecting' | 'online' | 'offline' | 'gone';
const AI_IDLE_MS = 60_000;

/** Receives the scene from the server. All that is sent back is what the person says to the AI and what their camera measured. */
export function useWorkspace() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [doc, setDoc] = useState<SceneDoc>(emptyScene);
  const [activity, setActivity] = useState<Activity[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [link, setLink] = useState<Link>('loading');
  const [aiAt, setAiAt] = useState<number | null>(null);
  const [aiActive, setAiActive] = useState(false);
  const docRef = useRef(doc);

  useEffect(() => {
    void (async () => {
      const saved = await loadWorkspace().catch(() => null);
      if (!saved) return setLink('none');
      const cached = await loadScene().catch(() => null);
      if (cached) setDoc((docRef.current = cached));
      setLink('connecting');
      setWorkspace(saved);
    })();
  }, []);

  useEffect(() => {
    if (!workspace) return;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let save: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let stopped = false;
    let opened = false;

    const show = (next: SceneDoc) => {
      setDoc((docRef.current = next));
      clearTimeout(save);
      save = setTimeout(() => void saveScene(next), 1000);
    };
    const open = () => {
      clearTimeout(retry);
      const current = new WebSocket(`${workspace.server.replace(/^http/, 'ws')}/ws?token=${workspace.viewToken}`);
      socket = current;
      current.onmessage = (e) => {
        if (socket !== current) return;
        const m = JSON.parse(String(e.data)) as ServerMessage;
        if (m.type === 'snapshot') {
          attempts = 0;
          opened = true;
          setLink('online');
          setChat(m.chat ?? []);
          setActivity(m.activity);
          setAiAt(m.aiActiveAt);
          show(m.doc);
        } else if (m.type === 'patch') {
          const next = applyPatch(docRef.current, m.patch);
          if (!next) return reopen();
          setActivity((a) => [...a, m.activity].slice(-50));
          show(next);
        } else if (m.type === 'chat') {
          setChat((all) =>
            all.some((c) => c.id === m.message.id)
              ? all.map((c) => (c.id === m.message.id ? m.message : c))
              : [...all, m.message],
          );
        } else if (m.type === 'ai') setAiAt(m.at);
      };
      current.onclose = () => {
        if (stopped || socket !== current) return;
        const again = () => {
          retry = setTimeout(open, Math.min(30_000, 1000 * 2 ** attempts++));
        };
        setLink('offline');
        if (opened) {
          opened = false;
          return again();
        }
        // Refused outright: the server may have lost this workspace, which retrying cannot fix.
        void fetch(`${workspace.server}/api/workspace?token=${workspace.viewToken}`)
          .then(async (r) => r.status === 404 && (await r.json()).exists === false)
          .catch(() => false)
          .then((gone) => {
            if (stopped || socket !== current) return;
            if (gone) setLink('gone');
            else again();
          });
      };
    };
    const reopen = () => {
      const old = socket;
      socket = null;
      old?.close();
      open();
    };

    setLink('connecting');
    open();
    // Phones suspend the socket in the background: fetch a fresh snapshot on return.
    let wasAway = false;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') wasAway = true;
      else if (state === 'active' && wasAway) {
        wasAway = false;
        attempts = 0;
        reopen();
      }
    });
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(save);
      sub.remove();
      socket?.close();
    };
  }, [workspace]);

  // Shown for a minute after the last call: MCP clients do not hold a connection open.
  useEffect(() => {
    if (link !== 'online' || aiAt === null) return setAiActive(false);
    const left = AI_IDLE_MS - Math.max(0, Date.now() - aiAt);
    setAiActive(left > 0);
    const timer = setTimeout(() => setAiActive(false), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [aiAt, link]);

  const create = useCallback(async (address: string) => {
    const server = address.trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s/]+/.test(server)) throw new Error('Địa chỉ phải bắt đầu bằng http:// hoặc https://');
    let res: Response;
    try {
      res = await fetch(`${server}/api/workspaces`, { method: 'POST' });
    } catch {
      throw new Error('Không gọi được server. Kiểm tra địa chỉ và mạng.');
    }
    if (!res.ok) throw new Error(`Server trả lỗi ${res.status}`);
    const next: Workspace = { server, ...(await res.json()) };
    await saveWorkspace(next);
    setDoc((docRef.current = emptyScene()));
    setActivity([]);
    setChat([]);
    setAiAt(null);
    setWorkspace(next);
    return next;
  }, []);

  /** Throws with a message for the person when the server does not accept it. */
  const send = useCallback(async (to: Workspace, text: string, apiKey: string, photos: string[] = []) => {
    let res: Response;
    try {
      res = await fetch(`${to.server}/api/chat`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${to.editToken}`, 'X-Api-Key': apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, photos }),
      });
    } catch {
      throw new Error('Không gọi được server. Kiểm tra mạng rồi gửi lại.');
    }
    if (res.status === 409) throw new Error('AI đang làm dở. Đợi xong hoặc bấm Dừng.');
    if (!res.ok) throw new Error(`Server trả lỗi ${res.status}`);
  }, []);

  /** `json` is what the scanner made. The mesh comes back through the socket like any other change. */
  const addScan = useCallback(async (to: Workspace, json: string) => {
    let res: Response;
    try {
      res = await fetch(`${to.server}/api/scan`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${to.editToken}`, 'Content-Type': 'application/json' },
        body: json,
      });
    } catch {
      throw new Error('Không gửi được bản scan lên server. Kiểm tra mạng rồi quét lại.');
    }
    if (!res.ok) throw new Error(`Server không nhận bản scan (lỗi ${res.status}).`);
  }, []);

  const stop = useCallback((to: Workspace) => {
    void fetch(`${to.server}/api/chat/stop`, { method: 'POST', headers: { Authorization: `Bearer ${to.editToken}` } }).catch(() => {});
  }, []);

  return { workspace, doc, activity, chat, link, aiActive, create, send, addScan, stop };
}
