import { createRoot } from "react-dom/client";

import { App } from "./docs-react-setup.tsx";

const element = document.getElementById("root");
if (element === null) {
  throw new Error("Missing application root element");
}

createRoot(element).render(<App />);
