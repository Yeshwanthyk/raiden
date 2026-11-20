import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

const Health = () => {
  const [status, setStatus] = useState("checking");

  useEffect(() => {
    void fetch("/api/health").then((response) =>
      setStatus(response.ok ? "ok" : `${response.status}`),
    );
  }, []);

  return (
    <main>
      <h1>raiden</h1>
      <p data-testid="health">health: {status}</p>
    </main>
  );
};

const root = document.querySelector("#root");

if (root) {
  createRoot(root).render(
    <StrictMode>
      <Health />
    </StrictMode>,
  );
}
