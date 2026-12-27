import { ComponentChildren, createContext } from "preact";
import { useCallback, useContext, useState } from "preact/hooks";
import { api, useServerEvents } from "../api.ts";
import { navigate, useRoute } from "../router.ts";

interface Toast {
  id: number;
  kind: "info" | "error";
  text: string;
}

const ToastContext = createContext<
  (text: string, kind?: "info" | "error") => void
>(() => {});
export const useToast = () => useContext(ToastContext);

export function Layout(
  { children, onLogout }: { children: ComponentChildren; onLogout: () => void },
) {
  const route = useRoute();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const pushToast = useCallback(
    (text: string, kind: "info" | "error" = "info") => {
      const id = Date.now() + Math.random();
      setToasts((t) => [...t, { id, kind, text }]);
      setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
    },
    [],
  );

  const sseState = useServerEvents(true, () => {});

  const logout = async () => {
    try {
      await api.api.auth.logout.$post();
    } catch {
      // best effort
    }
    onLogout();
  };

  const linkCls = (active: boolean) =>
    `px-3 py-1 rounded text-sm ${
      active ? "bg-gray-700 text-white" : "text-gray-300 hover:text-white"
    }`;

  return (
    <ToastContext.Provider value={pushToast}>
      <div class="min-h-screen bg-gray-950 text-gray-100">
        <nav class="bg-gray-900 border-b border-gray-800 px-4 py-2 flex items-center gap-2">
          <span class="font-bold text-emerald-400 mr-4">⛏ BDS Manager</span>
          <button
            type="button"
            class={linkCls(route.path === "/")}
            onClick={() => navigate("/")}
          >
            Dashboard
          </button>
          <button
            type="button"
            class={linkCls(route.path === "/users")}
            onClick={() => navigate("/users")}
          >
            Users
          </button>
          <button
            type="button"
            class={linkCls(route.path === "/library")}
            onClick={() => navigate("/library")}
          >
            Packs & Worlds
          </button>
          <button
            type="button"
            class={linkCls(route.path === "/settings")}
            onClick={() => navigate("/settings")}
          >
            Settings
          </button>
          <div class="flex-1" />
          <span
            class={`text-xs px-2 py-1 rounded ${
              sseState === "connected"
                ? "bg-emerald-900 text-emerald-300"
                : sseState === "reconnecting"
                ? "bg-yellow-900 text-yellow-300"
                : "bg-gray-800 text-gray-400"
            }`}
          >
            {sseState === "connected"
              ? "● live"
              : sseState === "reconnecting"
              ? "◌ reconnecting"
              : "○ offline"}
          </span>
          <button
            type="button"
            class="px-3 py-1 text-sm text-gray-300 hover:text-white"
            onClick={logout}
          >
            Logout
          </button>
        </nav>
        <main class="p-4 max-w-6xl mx-auto">{children}</main>
        <div class="fixed bottom-4 right-4 flex flex-col gap-2 z-50">
          {toasts.map((t) => (
            <div
              key={t.id}
              class={`px-4 py-2 rounded shadow-lg text-sm ${
                t.kind === "error"
                  ? "bg-red-800 text-red-100"
                  : "bg-gray-800 text-gray-100"
              }`}
            >
              {t.text}
            </div>
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}
