import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import "./index.css";
import { api, setOnUnauthorized, unwrap } from "./api.ts";
import { useRoute } from "./router.ts";
import { LoginPage } from "./pages/LoginPage.tsx";
import { Layout } from "./components/Layout.tsx";
import { DashboardPage } from "./pages/DashboardPage.tsx";
import { ServerDetailPage } from "./pages/ServerDetailPage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";
import { UsersPage } from "./pages/UsersPage.tsx";
import { LibraryPage } from "./pages/LibraryPage.tsx";

function App() {
  const [authState, setAuthState] = useState<
    "loading" | "unauthenticated" | "authenticated"
  >("loading");
  const route = useRoute();

  useEffect(() => {
    setOnUnauthorized(() => setAuthState("unauthenticated"));
    (async () => {
      try {
        const res = await api.api.auth.status.$get();
        const body = await unwrap<{ authenticated: boolean }>(res);
        setAuthState(body.authenticated ? "authenticated" : "unauthenticated");
      } catch {
        setAuthState("unauthenticated");
      }
    })();
  }, []);

  if (authState === "loading") {
    return (
      <div class="min-h-screen bg-gray-950 flex items-center justify-center text-gray-400">
        Loading…
      </div>
    );
  }

  if (authState === "unauthenticated") {
    return <LoginPage onLogin={() => setAuthState("authenticated")} />;
  }

  return (
    <Layout onLogout={() => setAuthState("unauthenticated")}>
      {route.path === "/servers/:id"
        ? <ServerDetailPage serverId={route.params.id} />
        : route.path === "/settings"
        ? <SettingsPage />
        : route.path === "/users"
        ? <UsersPage />
        : route.path === "/library"
        ? <LibraryPage />
        : <DashboardPage />}
    </Layout>
  );
}

render(<App />, document.getElementById("app")!);
