import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { PwaUpdatePrompt } from './components/PwaUpdatePrompt.tsx';
import { ThemeProvider } from './lib/theme.tsx';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <ThemeProvider>
      <App />
      <PwaUpdatePrompt />
    </ThemeProvider>
  </ErrorBoundary>,
);
