import { useEffect, useState } from "preact/hooks";

export interface Route {
  path: string;
  params: Record<string, string>;
}

export function parseRoute(hash: string): Route {
  const path = hash || "/";
  const serverMatch = path.match(/^\/servers\/([^/]+)/);
  if (serverMatch) {
    return {
      path: "/servers/:id",
      params: { id: decodeURIComponent(serverMatch[1]) },
    };
  }
  if (path === "/settings") return { path: "/settings", params: {} };
  if (path === "/users") return { path: "/users", params: {} };
  if (path === "/library") return { path: "/library", params: {} };
  return { path: "/", params: {} };
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() =>
    parseRoute(location.pathname)
  );
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(location.pathname));
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);
  return route;
}

export function navigate(path: string) {
  history.pushState(null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}
