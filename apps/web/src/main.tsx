import { X } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { CHANNEL_SPEC } from "./build";
import { Brand } from "./common";
import { Welcome } from "./library";
import { session } from "./session";
import { TooltipProvider } from "./ui/tooltip";
import { Workspace } from "./Workspace";
import "@fontsource-variable/source-sans-3";
import "@fontsource-variable/source-serif-4";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "./style.css";
import "./workspace.css";
import "./review.css";

document.title = CHANNEL_SPEC.productName;
document.documentElement.classList.toggle("dark", localStorage.getItem("bookbind.theme") === "dark");
function App() {
  const data = useSyncExternalStore(session.subscribe, session.snapshot);
  useEffect(() => {
    if (!data.book) return window.bookbind?.onClose(async () => true);
  }, [data.book]);
  return (
    <TooltipProvider delayDuration={350}>
      {window.bookbind?.remoteHost && (
        <div className="remote-notice" role="status">
          Remote library · Your projects and notes are stored and processed on{" "}
          {window.bookbind.remoteHost}.
        </div>
      )}
      {data.loading || (!data.online && !data.book) ? (
        <div className="opening">
          <Brand />
          <p role="status">{data.loading ? "Opening your library…" : "Reconnecting to your library…"}</p>
        </div>
      ) : data.book ? (
        <Workspace
          key={data.book.project.id}
          book={data.book}
          projects={data.projects}
          catalog={data.catalog}
          catalogStatus={data.catalogStatus}
          progress={data.progress}
          previews={data.previews}
          online={data.online}
        />
      ) : (
        <Welcome />
      )}
      {data.error && (
        <div className="error-bar" role="alert">
          <span>{data.error}</span>
          <button type="button" aria-label="Dismiss error" onClick={() => session.report(null)}>
            <X size={16} />
          </button>
        </div>
      )}
    </TooltipProvider>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing workspace root.");
createRoot(root).render(<App />);
session.start();
