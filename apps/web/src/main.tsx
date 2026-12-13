import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { WorkbenchShell } from './shell/WorkbenchShell.tsx';
import './theme/misty-sky.css';

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <WorkbenchShell />
    </StrictMode>,
  );
}
