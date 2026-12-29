import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import './index.css'
import './styles/shared.css'
import App from './App.tsx'
import { initEmpiricalXgModel } from './services/empiricalXgModel'

// Auto-reload once when a user's open tab hits a stale hashed chunk after a deploy.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'vite_preload_reload';
  if (sessionStorage.getItem(key)) return;
  sessionStorage.setItem(key, '1');
  event.preventDefault();
  window.location.reload();
});

// Kick off the empirical xG lookup load as early as possible so per-shot
// xG calls throughout the app can resolve to real empirical goal rates.
initEmpiricalXgModel().catch((err) => {
  console.warn('Empirical xG lookup failed to load at startup:', err);
});

// Create a client for React Query
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000, // 5 minutes
      gcTime: 10 * 60 * 1000, // 10 minutes (formerly cacheTime)
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
