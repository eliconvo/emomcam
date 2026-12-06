import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { WorkoutRecorder } from "./routes/index";
import "./styles.css";

const queryClient = new QueryClient();
const rootElement = document.getElementById("root");

if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <WorkoutRecorder />
      </QueryClientProvider>
    </StrictMode>,
  );
}
