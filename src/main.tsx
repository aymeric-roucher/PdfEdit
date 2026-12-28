import "@fontsource-variable/instrument-sans";
import { createRoot, hydrateRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./ui/App";
import { followLinks } from "./ui/router";

document.addEventListener("click", followLinks);
const root = document.getElementById("root")!;
if (import.meta.env.DEV) createRoot(root).render(<App />);
else hydrateRoot(root, <App initialPath={location.pathname.replace(/(.)\/$/, "$1")} />);
