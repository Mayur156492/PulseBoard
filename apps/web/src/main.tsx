import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App.js';
import { createApiClient } from './api/client.js';
import { createRealtimeClient, type RealtimeHandlers } from './api/realtime.js';
import { apiBaseUrl } from './config.js';
import './styles.css';

const container = document.getElementById('root');
if (container === null) {
  throw new Error('Cannot start PulseBoard: index.html is missing the #root container');
}

// Token is kept strictly in memory (never localStorage) to reduce XSS exposure.
let currentAuthToken: string | null = null;

const client = createApiClient({
  baseUrl: apiBaseUrl,
  getAuthToken: () => currentAuthToken,
});

const connectRealtime = (handlers: RealtimeHandlers) =>
  createRealtimeClient({ baseUrl: apiBaseUrl, token: currentAuthToken, ...handlers });

createRoot(container).render(
  <StrictMode>
    <App
      client={client}
      connectRealtime={connectRealtime}
      onAuthTokenChange={(token) => {
        currentAuthToken = token;
      }}
    />
  </StrictMode>,
);