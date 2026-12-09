import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { PlatformPortal, type PlatformRuntime } from "@/components/bedrijven/platform/Portal";
import { Toaster } from "@/components/ui/sonner";

/** Toont het platformbeheer in de pagina; de schermen krijgen alleen de meegegeven verbinding. */
export function mountPlatform(runtime: PlatformRuntime) {
  const element = document.getElementById("app");
  if (!element) return;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  createRoot(element).render(
    <QueryClientProvider client={queryClient}>
      <PlatformPortal runtime={runtime} />
      <Toaster richColors />
    </QueryClientProvider>,
  );
}
