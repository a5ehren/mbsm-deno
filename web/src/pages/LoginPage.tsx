import { useEffect, useState } from "preact/hooks";
import { api, ApiError, unwrap } from "../api.ts";

export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [lockSeconds, setLockSeconds] = useState(0);

  useEffect(() => {
    if (lockSeconds <= 0) return;
    const t = setTimeout(() => setLockSeconds((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [lockSeconds]);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy || lockSeconds > 0) return;
    setBusy(true);
    setError("");
    try {
      const res = await api.api.auth.login.$post({ json: { password } });
      await unwrap(res);
      onLogin();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429 && err.retryAfterSeconds) {
          setLockSeconds(err.retryAfterSeconds);
          setError(`Too many attempts. Locked for ${err.retryAfterSeconds}s.`);
        } else {
          setError(err.message);
        }
      } else {
        setError("Login failed");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="min-h-screen bg-gray-950 flex items-center justify-center">
      <form
        onSubmit={submit}
        class="bg-gray-900 border border-gray-800 rounded-lg p-8 w-80 flex flex-col gap-4"
      >
        <h1 class="text-xl font-bold text-emerald-400 text-center">
          ⛏ BDS Manager
        </h1>
        {error && (
          <div class="bg-red-900/50 border border-red-700 text-red-200 text-sm rounded p-2">
            {error}
          </div>
        )}
        {lockSeconds > 0 && (
          <div class="text-yellow-300 text-sm text-center">
            Try again in {lockSeconds}s…
          </div>
        )}
        <input
          type="password"
          class="bg-gray-800 border border-gray-700 rounded px-3 py-2 text-gray-100 focus:outline-none focus:border-emerald-500"
          placeholder="Password"
          value={password}
          onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
          autofocus
        />
        <button
          type="submit"
          disabled={busy || !password || lockSeconds > 0}
          class="bg-emerald-600 hover:bg-emerald-500 disabled:bg-gray-700 disabled:text-gray-500 text-white rounded px-3 py-2 font-medium"
        >
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
