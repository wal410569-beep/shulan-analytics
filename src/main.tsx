import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { PwaUpdatePrompt } from './components/PwaUpdatePrompt.tsx';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
    <PwaUpdatePrompt />
  </ErrorBoundary>,
);
