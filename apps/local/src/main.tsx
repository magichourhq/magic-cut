import { createRoot } from "react-dom/client";
import App from "./App";
import { initializeCodecs } from "./codec";
import { configureLocalRenderer } from "./renderer";
import "./brand.css";

const container = document.getElementById("root");
if (!container) throw new Error("Magic Cut application root is missing.");
configureLocalRenderer();

initializeCodecs()
	.then(() => createRoot(container).render(<App />))
	.catch((error: unknown) => {
		container.className = "magiccut-error";
		const title = document.createElement("h1");
		title.textContent = "Magic Cut could not initialize local codecs";
		const detail = document.createElement("p");
		detail.textContent = error instanceof Error ? error.message : String(error);
		container.replaceChildren(title, detail);
	});
